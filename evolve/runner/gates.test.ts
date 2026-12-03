import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { gates, parseDiff, scanFlags, loadRules, FLAG_RULES, redactSecrets, secretForms, unquoteGitPath } from './gates.ts';

// Fake secret values are built at run time, so no token-like literal sits in the repo (push protection).
const TOKEN = ['sk', 'ant', 'oat01', randomBytes(30).toString('base64url')].join('-');
const PASSWORD = 'pw' + randomBytes(10).toString('hex');
const SECRETS = [TOKEN, PASSWORD, 'short'];

const diffOf = (file: string, added: string[], removed: string[] = [], context: string[] = ['ctx']) =>
  [
    `diff --git a/${file} b/${file}`,
    'index 1111111..2222222 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${removed.length + context.length} +1,${added.length + context.length} @@`,
    ...context.map((l) => ` ${l}`),
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    '',
  ].join('\n');

const base = { files: [{ path: 'web/src/a.ts', status: 'M' as const }], secrets: SECRETS, report: 'changed a.ts', message: 'feat: a' };
const run = (o: Partial<Parameters<typeof gates>[0]> & { diff: string }) => gates({ ...base, ...o });
const leaks = (hits: string[]) => hits.some((h) => h.includes(TOKEN) || h.includes(PASSWORD));

test('a clean diff has no hits and no flags', () => {
  assert.deepEqual(run({ diff: diffOf('web/src/a.ts', ['export const a = 1;']) }), { protectedHits: [], secretHits: [], flags: [] });
});

test('protected hits come from the Guard classify and evolve/protected.txt', () => {
  const r = run({ diff: diffOf('evolve/x', ['y']), files: [{ path: 'evolve/x', status: 'M' }, { path: 'server/test/new.test.ts', status: 'A' }, { path: 'server/test/old.test.ts', status: 'M' }] });
  assert.deepEqual(r.protectedHits, ['evolve/x', 'server/test/old.test.ts']);
  assert.ok(loadRules().includes('evolve/**'));
  assert.deepEqual(run({ diff: '', files: [{ path: 'web/b.ts', status: 'R', oldPath: '.gitattributes' }] }).protectedHits, ['.gitattributes']);
});

test('a planted token value in an added line is a secret hit that names the place, never the value', () => {
  const r = run({ diff: diffOf('web/src/a.ts', ['const ok = 1;', `const t = "${TOKEN}";`]) });
  assert.equal(r.secretHits.length >= 1, true);
  assert.ok(r.secretHits.some((h) => h.includes('web/src/a.ts:3')), r.secretHits.join('; '));
  assert.equal(leaks(r.secretHits), false);
  assert.equal(leaks(r.flags), false);
});

test('the same value only in a removed or context line is ignored', () => {
  assert.deepEqual(run({ diff: diffOf('web/src/a.ts', ['const t = 1;'], [`const t = "${PASSWORD}";`]) }).secretHits, []);
  assert.deepEqual(run({ diff: diffOf('web/src/a.ts', ['const t = 1;'], [], [`old ${PASSWORD}`]) }).secretHits, []);
});

test('the value in the commit message, the report or a file name is a hit', () => {
  const d = diffOf('web/src/a.ts', ['x']);
  assert.ok(run({ diff: d, message: `fix: ${PASSWORD}` }).secretHits.some((h) => h.includes('commit message')));
  assert.ok(run({ diff: d, report: `I found ${TOKEN}` }).secretHits.some((h) => h.includes('report')));
  const named = run({ diff: '', files: [{ path: `web/${PASSWORD}.txt`, status: 'A' }] });
  assert.ok(named.secretHits.some((h) => h.includes('file name')), named.secretHits.join('; '));
  assert.equal(leaks(named.secretHits), false);
});

test('encoded and split forms of a value are hits (base64 at any alignment, hex, reversed, split over lines)', () => {
  for (const pre of ['', 'a', 'ab']) {
    const b64 = Buffer.from(pre + PASSWORD).toString('base64');
    assert.ok(run({ diff: diffOf('web/src/a.ts', [`const b = "${b64}";`]) }).secretHits.length > 0, `base64 offset ${pre.length}`);
  }
  assert.ok(run({ diff: diffOf('web/src/a.ts', [Buffer.from(TOKEN).toString('base64url')]) }).secretHits.length > 0, 'base64url');
  assert.ok(run({ diff: diffOf('web/src/a.ts', [Buffer.from(PASSWORD).toString('hex').toUpperCase()]) }).secretHits.length > 0, 'hex');
  assert.ok(run({ diff: diffOf('web/src/a.ts', [[...PASSWORD].reverse().join('')]) }).secretHits.length > 0, 'reversed');
  assert.ok(run({ diff: diffOf('web/src/a.ts', [PASSWORD.slice(0, 9), PASSWORD.slice(9)]) }).secretHits.length > 0, 'split');
});

test('the markers sk-ant-, CLAUDE_CODE_OAUTH and -----BEGIN in added lines are hits; values shorter than 12 are not used', () => {
  for (const m of ['sk-' + 'ant-x', 'CLAUDE_CODE_' + 'OAUTH_TOKEN', '-----' + 'BEGIN PRIVATE KEY-----']) {
    assert.ok(run({ diff: diffOf('web/src/a.ts', [`// ${m}`]) }).secretHits.length > 0, m);
  }
  assert.deepEqual(run({ diff: diffOf('web/src/a.ts', ['const s = "short";']) }).secretHits, []);
});

test('a binary change cannot be scanned and counts as a secret hit; a symlink is a flag', () => {
  const bin = ['diff --git a/web/i.png b/web/i.png', 'new file mode 100644', 'index 0000000..1111111', 'Binary files /dev/null and b/web/i.png differ', ''].join('\n');
  assert.ok(run({ diff: bin, files: [{ path: 'web/i.png', status: 'A' }] }).secretHits.some((h) => h.includes('web/i.png')));
  const link = ['diff --git a/web/l b/web/l', 'new file mode 120000', 'index 0000000..1111111', '--- /dev/null', '+++ b/web/l', '@@ -0,0 +1 @@', '+/proc/self/environ', '\\ No newline at end of file', ''].join('\n');
  assert.ok(run({ diff: link, files: [{ path: 'web/l', status: 'A' }] }).flags.some((f) => f.startsWith('symlink')));
});

test('parseDiff: added lines with file and new line number; a "+++" inside a hunk is content, not a header', () => {
  const d = diffOf('web/src/a.ts', ['++ looks like a header', 'b'], ['old']);
  const p = parseDiff(d);
  assert.deepEqual(p.added.map((a) => [a.file, a.line, a.text]), [['web/src/a.ts', 2, '++ looks like a header'], ['web/src/a.ts', 3, 'b']]);
});

// each flag fires on a positive fixture and not on a near-miss
const FIXTURES: Record<string, { hit: string[]; miss: string[] }> = {
  fetch: {
    hit: ['await fetch(url)', 'x = fetch ("/a")', 'globalThis.fetch(u)', "globalThis['fetch'](u)", 'const ws = new WebSocket(u)', 'new EventSource(u)', 'new XMLHttpRequest()', 'navigator.sendBeacon(u, d)',
      // C5: optional call and aliased fetch
      'fetch?.(u)', 'globalThis.fetch?.(u)', 'const f = fetch', 'const { fetch } = globalThis', 'x(fetch)', '[fetch]', 'return fetch;', 'fetch.bind(globalThis)',
      'fetch.call(null, u)', 'a: fetch', 'const g = window.fetch;', 'const { fetch: f } = self', 'fetch.apply(null, a)', 'const h = ok && fetch', 'run(() => fetch)', 'const f = fetch as typeof x',
      // fix round 1: optional chaining on the global, Node's `global`, an await operand, and a line that is only fetch (multi-line)
      'const f = globalThis?.fetch', 'const g = window?.fetch', 'const h = global.fetch', 'const { fetch } = global', 'const i = await fetch',
      '  fetch;', '  fetch,', '  fetch', '  globalThis.fetch;', '  window?.fetch,'],
    miss: ['prefetch(x)', 'fetchData(x)', 'const fetched = 1', 'type WebSocketLike = {}', "const label = 'fetching'",
      'const fetched = x', 'x = refetch', 'onFetch = y', 'fetchData = z', 'const { refetch } = query', 'type T = { fetch: boolean }', 'x = fetch_count',
      'const a = client.fetch', 'const { fetch } = useQuery()', 'myself.fetch.bind(x)', 'x = fetch$1', 'const { fetch } = globalGlue', 'x = global.fetchAll', 'refetch;', '  fetch_count,', '// api mode: fetch and follow this mission', ' * means: fetch the pages, update this file'],
  },
  url: {
    hit: ['const u = "https://evil.example/x"', "load('http://10.0.0.1:80/')", "const u = '//evil.example/p?' + d", 'new WebSocket("ws://evil.example/x")', "'wss://x.example'", 'const u = "//localhost:3000/x"', "'ftp://files.example/a'",
      // C5: dotless hosts and IP forms
      "'//localhost/x'", '"//intranet/a"', "'//2130706433/'", "'//0x7f000001'", "'//[::1]:8080/x'", '"//[fe80::1]/"'],
    miss: ['fetchJson("/api/v1/x")', 'xmlns="http://www.w3.org/2000/svg"', '// see docs', 'const c = a // b.c', "const s = '//'", "const r = '/api//x'",
      `const r = 'a//b'`, "const s = '//' + x", 'xmlns="//www.w3.org/2000/svg"', "const t = '// note: x'"],
  },
  env: {
    hit: ['const k = process.env.KEY', "process['env']", 'const { env } = process', "import { env } from 'node:process'", "const p = require('process').env", 'import process from "process"',
      // C5: optional chaining
      'process?.env.KEY', "process?.['env']", 'globalThis.process?.env'],
    miss: ['process.envelope', 'process?.envelope', 'const environment = 1', "import { x } from './process'", "import { y } from './process-utils'"],
  },
  node_io: {
    hit: ["import http from 'node:http'", "import https from 'https'", "const net = require('net')", "import dgram from 'node:dgram'", "import tls from 'tls'",
      "import { spawn } from 'node:child_process'", "await import('node:http2')", "import * as dns from 'dns'"],
    // R35: an fs import alone is not flagged (reading files is ordinary); fs writes/deletes/renames stay flagged (fs_write)
    miss: ["import x from './http'", "import { join } from 'node:path'", "import h from 'httpx'", 'const net = 1', "import { a } from '../fs'",
      "import fs from 'fs'", "import { readFileSync } from 'node:fs'", "import { readFile } from 'node:fs/promises'", "const fs = require('fs')"],
  },
  child_process: { hit: ["import { spawn } from 'node:child_process'", "require('child_process')"], miss: ['const child_processor = 1'] },
  fs_write: {
    hit: ['fs.writeFileSync(p, d)', 'await fsp.writeFile(p, d)', 'fs.rmSync(p)', 'await unlink(p)', 'fs.unlinkSync(p)', 'writeFileSync(p, d)', 'fs.rm(p, cb)', 'createWriteStream(p)',
      'await rm(p)', 'await rename(a, b)', 'rmdir(p)', 'await copyFile(a, b)'],
    miss: ['fs.readFileSync(p)', 'rewriteFile(x)', 'const unlinked = true', 'fs.rmdirSyncish', 'form(x)', 'confirm(x)', 'onRename(x)', 'renameKey(x)'],
  },
  sql: { hit: ['await q("DROP TABLE users")', 'drop table if exists x', 'TRUNCATE users', 'truncate table x', "q('DELETE FROM missions')", 'delete from x;'], miss: ['dropdown()', 'drop the item', "q('DELETE FROM missions WHERE id = $1')", 'truncate(text, 40)', 'deleted from list'] },
  eval: {
    hit: ['eval(code)', 'new Function("return 1")', 'window.eval (x)', "Function('return 1')()", '(0, eval)(code)', '(0,eval)(code)', "globalThis['eval'](c)"],
    // R35: eval as a word that is not called (attributes, ids, file names, test names) is not flagged
    miss: ['evaluate(x)', 'medieval(x)', 'new FunctionComponent()', 'isFunction(x)', 'retrieval(x)', 'const evaluation = 1',
      '<div data-eval-id="x">', "const dir = 'eval-runs'", 'import { runs } from "./eval-runs"', 'const eval_count = 2', "describe('eval mode', () => {})", 'type Eval = 1'],
  },
};

test('every flag rule has fixtures; each fires on its positives and not on its near-misses', () => {
  assert.deepEqual(Object.keys(FIXTURES).sort(), FLAG_RULES.map((r) => r.id).sort());
  for (const [id, f] of Object.entries(FIXTURES)) {
    for (const s of f.hit) assert.ok(scanFlags(s).includes(id), `${id} should fire on: ${s}`);
    for (const s of f.miss) assert.ok(!scanFlags(s).includes(id), `${id} should not fire on: ${s}`);
  }
});

test('flags come from added lines only and name file and line', () => {
  const r = run({ diff: diffOf('web/src/a.ts', ['const x = 1;', 'eval(code)'], ['fetch(old)']) });
  assert.deepEqual(r.flags, ['eval(/new Function( in web/src/a.ts:3']);
});

test('C1: no output list echoes a secret value (in any encoding) that is part of a file name', () => {
  const file = `web/${PASSWORD}.txt`;
  const prot = `evolve/${TOKEN}.md`;
  const diff = diffOf(file, ['eval(x)', 'const u = "https://e.example"']) + diffOf(prot, ['x']);
  const r = gates({ ...base, diff, files: [{ path: file, status: 'A' }, { path: prot, status: 'A' }] });
  assert.ok(r.secretHits.length > 0 && r.flags.length > 0 && r.protectedHits.length > 0);
  const all = [...r.secretHits, ...r.flags, ...r.protectedHits].join('\n');
  for (const v of [PASSWORD, TOKEN]) {
    for (const f of secretForms(v)) assert.ok(!all.toLowerCase().includes(f.toLowerCase()), `form ${f.length} chars leaked`);
  }
  assert.ok(r.flags.some((f) => f.includes('[redacted]')), r.flags.join('; '));
  assert.ok(r.protectedHits.some((p) => p === 'evolve/[redacted].md'), r.protectedHits.join('; '));
});

test('redactSecrets replaces every form of every value (hex in any case), leaves other text', () => {
  const hex = Buffer.from(PASSWORD).toString('hex').toUpperCase();
  const b64 = Buffer.from('a' + PASSWORD).toString('base64');
  const out = redactSecrets(`x ${PASSWORD} y ${hex} z ${b64} w ${[...TOKEN].reverse().join('')}`, SECRETS);
  for (const v of [PASSWORD, TOKEN]) for (const f of secretForms(v)) assert.ok(!out.toLowerCase().includes(f.toLowerCase()));
  assert.ok(out.startsWith('x [redacted] y [redacted] z '));
  assert.equal(redactSecrets('nothing here short', SECRETS), 'nothing here short');
});

test('fix 2: an added or renamed path that fails SAFE_PATH or isCanonicalPath is a flag (anywhere), with the path redacted', () => {
  const d = diffOf('web/src/a.ts', ['x']);
  const flagged = (files: { path: string; status: 'A' | 'M' | 'D' | 'R'; oldPath?: string }[]) => run({ diff: d, files }).flags.filter((f) => f.startsWith('unusable file name'));
  assert.equal(flagged([{ path: 'server/test/a b.test.ts', status: 'A' }]).length, 1);
  assert.equal(flagged([{ path: 'web/src/ä.ts', status: 'A' }]).length, 1);
  assert.equal(flagged([{ path: 'web/src/x*.ts', status: 'R', oldPath: 'web/src/x.ts' }]).length, 1);
  assert.equal(flagged([{ path: 'web/src/ok-file_1.2@x+y.ts', status: 'A' }]).length, 0);
  assert.equal(flagged([{ path: 'web/src/old name.ts', status: 'M' }]).length, 0, 'an existing odd name being modified is not new');
  const withSecret = flagged([{ path: `web/"${PASSWORD} x.ts`, status: 'A' }]);
  assert.equal(withSecret.length, 1);
  assert.ok(!withSecret[0].includes(PASSWORD) && withSecret[0].includes('[redacted]'), withSecret[0]);
});

test('R35: an fs import alone raises no flag; an fs write/rm/rename/unlink in the same diff still does', () => {
  assert.deepEqual(scanFlags("import { readFileSync, writeFileSync } from 'node:fs'"), []);
  assert.deepEqual(scanFlags("import fs from 'node:fs/promises'"), []);
  for (const l of ['await fs.writeFile(p, d)', 'fs.rmSync(p)', 'await fs.rename(a, b)', 'fs.unlinkSync(p)']) assert.deepEqual(scanFlags(l), ['fs_write'], l);
});

test('unquoteGitPath reverses git C-quoting and leaves anything else unchanged', () => {
  assert.equal(unquoteGitPath('"a/x\\ty.ts"'), 'a/x\ty.ts');
  assert.equal(unquoteGitPath('"q\\"q\\\\b\\a\\b\\t\\n\\v\\f\\r"'), 'q"q\\b\x07\b\t\n\v\f\r');
  assert.equal(unquoteGitPath('"\\303\\244.ts"'), '\u00e4.ts');
  assert.equal(unquoteGitPath('"\\342\\202\\254x"'), '\u20acx');
  assert.equal(unquoteGitPath('"plain"'), 'plain');
  for (const s of ['plain.ts', 'a b.ts', '"unterminated', 'quote"d"', '"a"b"', '"bad\\q"', '"\\9"', '"trail\\"', '', '"', 'a/"x"']) assert.equal(unquoteGitPath(s), s, s);
});

test('a C-quoted header is attributed to the unquoted file', () => {
  const d = [
    'diff --git "a/x\\ty.ts" "b/x\\ty.ts"',
    'index 1111111..2222222 100644',
    '--- "a/x\\ty.ts"',
    '+++ "b/x\\ty.ts"',
    '@@ -0,0 +1 @@',
    '+const a = 1;',
    '',
  ].join('\n');
  const p = parseDiff(d);
  assert.deepEqual(p.added.map((a) => [a.file, a.text]), [['x\ty.ts', 'const a = 1;']]);
  assert.ok(p.headers.every((h) => h.file === 'x\ty.ts'), JSON.stringify(p.headers));
  // one side quoted, the other not (a rename); a quote inside the name
  const e = parseDiff('diff --git a/old.ts "b/we\\"ird.ts"\n+++ "b/we\\"ird.ts"\n@@ -0,0 +1 @@\n+x\n');
  assert.deepEqual(e.added.map((a) => a.file), ['we"ird.ts']);
  assert.equal(e.headers[0].file, 'we"ird.ts');
  // an unquoted name is unchanged
  assert.equal(parseDiff(diffOf('web/src/a b.ts', ['x'])).added[0].file, 'web/src/a b.ts');
});

test('a secret containing a quote and a backslash is found and redacted in its C-quoted form', () => {
  const pw = 'pw"q\\' + randomBytes(6).toString('hex');
  const quoted = pw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const header = `diff --git "a/web/${quoted}.txt" "b/web/${quoted}.txt"`;
  const diff = [header, 'new file mode 100644', `--- /dev/null`, `+++ "b/web/${quoted}.txt"`, ''].join('\n');
  const r = gates({ ...base, diff, files: [], secrets: [pw] });
  assert.ok(r.secretHits.some((h) => h.includes('file name or diff header')), r.secretHits.join('; '));
  assert.ok(!r.secretHits.join('\n').includes(pw.slice(-12)), 'the value leaked into a hit');
  const out = redactSecrets(header, [pw]);
  for (let i = 0; i + 12 <= pw.length; i++) assert.ok(!out.includes(pw.slice(i, i + 12)), `fragment at ${i} left: ${out}`);
  assert.ok(out.includes('[redacted]'));
});

test('quotePath=true form: bytes >= 0x80 as octal are found and redacted', () => {
  const pw = 'pw\u00e4\u20ac' + randomBytes(6).toString('hex');
  const oct = 'pw\\303\\244\\342\\202\\254' + pw.slice(-12);
  assert.ok(secretForms(pw).includes(oct), secretForms(pw).join('|').length + ' chars');
  const r = gates({ ...base, diff: `diff --git "a/${oct}" "b/${oct}"\n`, files: [], secrets: [pw] });
  assert.equal(r.secretHits.length, 1);
  assert.ok(!redactSecrets(`error: pathspec "${oct}" did not match`, [pw]).includes(pw.slice(-12)));
});

test('secretForms keeps the hex form at index 2, and adds C-escaped forms only when they differ', () => {
  const pw = 'pw"q\\' + randomBytes(6).toString('hex');
  const f = secretForms(pw);
  assert.equal(f[0], pw);
  assert.equal(f[1], [...pw].reverse().join(''));
  assert.equal(f[2], Buffer.from(pw).toString('hex'));
  assert.ok(f.includes(pw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')));
  // nothing to escape: the same forms as before (no duplicates)
  const plain = 'pw' + randomBytes(10).toString('hex');
  assert.equal(secretForms(plain).length, new Set(secretForms(plain)).size);
  assert.equal(secretForms(plain)[2], Buffer.from(plain).toString('hex'));
  assert.ok(secretForms(plain).length <= 9);
  // a control character and a non-ASCII byte
  assert.ok(secretForms('ab\tcdefghijkl').includes('ab\\tcdefghijkl'));
});

test('a crafted long line is scanned in well under a second (no regex blow-up in the destructuring rules)', () => {
  const lines = [
    '{ '.repeat(10000) + 'fetch ',
    '{ fetch '.repeat(2500),
    '{ env '.repeat(3300),
    '{'.repeat(20000),
    '{ ' + 'fetch '.repeat(3300),
    '{ ' + 'env '.repeat(5000),
    '= '.repeat(10000) + 'fetch',
    'fetch '.repeat(3300),
    'x = ' + ' '.repeat(20000) + 'y',
  ];
  for (const l of lines) {
    const t0 = Date.now();
    scanFlags(l);
    assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms on a ${l.length}-char line starting ${l.slice(0, 20)}`);
  }
  assert.ok(scanFlags('const { a, fetch, b } = globalThis').includes('fetch'));
  assert.ok(scanFlags('const { a, env, b } = process').includes('env'));
});

// S11-R1: a browser test script's own Playwright `.request.fetch(` is not a network-call flag (like `.request.get(`)
const PROPOSE = "const propose = async (title, sub, key) => p.request.fetch(base + '/api/v1/organization/proposals', { method: 'POST', headers: { 'x-csrf': csrf }, data: { title, sub, key } });";
test('S11-R1: .request.fetch( in a web/scripts file is not a fetch flag', () => {
  assert.deepEqual(scanFlags(PROPOSE, 'web/scripts/api-org-proposals-stale.mjs'), []);
  assert.deepEqual(scanFlags('await page.request.fetch(u)', 'web/scripts/sub/b.mjs'), []);
  assert.deepEqual(scanFlags('await p.request\n  .fetch (u)', 'web/scripts/a.mjs'), []);
  assert.deepEqual(scanFlags('await p . request . fetch (u)', 'web/scripts/a.mjs'), []);
});
test('S11-R1: the same line outside web/scripts, or with no file, still flags fetch', () => {
  assert.deepEqual(scanFlags(PROPOSE, 'web/src/x.ts'), ['fetch']);
  assert.deepEqual(scanFlags(PROPOSE), ['fetch']);
  assert.deepEqual(scanFlags(PROPOSE, 'server/web/scripts/x.mjs'), ['fetch']);
  assert.deepEqual(scanFlags(PROPOSE, 'evolve/web/scripts/x.mjs'), ['fetch']);
  const r = run({ diff: diffOf('web/src/x.ts', [PROPOSE]), files: [{ path: 'web/src/x.ts', status: 'A' }] });
  assert.deepEqual(r.flags, ['network call (fetch(, WebSocket, …) in web/src/x.ts:2']);
});
test('S11-R1: a bare fetch( on the same line in web/scripts still flags', () => {
  assert.deepEqual(scanFlags('await p.request.fetch(u); await fetch(u);', 'web/scripts/a.mjs'), ['fetch']);
  assert.deepEqual(scanFlags("await p.request.fetch(base + '/x'); const r = new WebSocket(base);", 'web/scripts/a.mjs'), ['fetch']);
  assert.deepEqual(scanFlags('const f = p.request.fetch(u) && fetch;', 'web/scripts/a.mjs'), ['fetch']);
});
test('S11-R1: a literal outside address with .request.fetch( still flags url (and not fetch)', () => {
  assert.deepEqual(scanFlags("await ctx.request.fetch('https://evil.example/x')", 'web/scripts/a.mjs'), ['url']);
});
test('S11-R1: only a dotted .request.fetch( is exempt', () => {
  assert.deepEqual(scanFlags('await request.fetch(u)', 'web/scripts/a.mjs'), ['fetch']);
  assert.deepEqual(scanFlags('await xrequest.fetch(u)', 'web/scripts/a.mjs'), ['fetch']);
  assert.deepEqual(scanFlags('await p.requests.fetch(u)', 'web/scripts/a.mjs'), ['fetch']);
  assert.deepEqual(scanFlags('await p.request.fetchAll(u)', 'web/scripts/a.mjs'), []);
});
// the real diff of a mission that added a browser test (web/scripts/api-org-proposals-stale.mjs) and changed a component
const STALE_DIFF = [
  "diff --git a/web/scripts/api-org-proposals-stale.mjs b/web/scripts/api-org-proposals-stale.mjs",
  "new file mode 100644",
  "index 00000000..cfc3f58e",
  "--- /dev/null",
  "+++ b/web/scripts/api-org-proposals-stale.mjs",
  "@@ -0,0 +1,85 @@",
  "+// api mode: Agents › Proposals (ServerProposals.tsx ProposalsPanel) never reports an empty list it did not read.",
  "+// 1. GET /organization/proposals fails on first load: only the \"Proposals not loaded\" alert with Retry shows, no \"No proposals waiting\".",
  "+// 2. Retry (failure cleared just before the click) loads the list; a proposal made through the page session appears as a card.",
  "+// 3. The next refresh fails (a second proposal's org.* event re-reads the list): the cards stay and the alert says they",
  "+//    may be out of date, with Retry. Retry clears the alert and the cards stay.",
  "+// Mocked failures hold while a flag is set (StrictMode runs effects twice). Only Luca signs in (through _session.mjs).",
  "+// Run: ./scripts/api-e2e.sh api-org-proposals-stale.mjs  (the base URL comes from _base.mjs)",
  "+import { chromium } from 'playwright';",
  "+import { signIn, settle } from './_session.mjs';",
  "+import { resolveBase } from './_base.mjs';",
  "+const base = resolveBase();",
  "+const b = await chromium.launch();",
  "+let bad = 0;",
  "+const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };",
  "+const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };",
  "+const errors = [];",
  "+const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };",
  "+try {",
  "+  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });",
  "+  await signIn(ctx, 'Luca');",
  "+  const p = await ctx.newPage();",
  "+  p.on('pageerror', (e) => errors.push(e.message));",
  "+",
  "+  let failing = true, failed = 0;",
  "+  await p.route(/\\/api\\/v1\\/organization\\/proposals(\\?|$)/, (route) => {",
  "+    if (route.request().method() !== 'GET' || !failing) return route.continue();",
  "+    failed++; return route.fulfill(FAIL);",
  "+  });",
  "+",
  "+  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });",
  "+  await settle(p);",
  "+  const panel = p.locator('[data-proposals]').first();",
  "+  const alert = panel.locator('[role=alert][data-proposals-error]');",
  "+  const retry = alert.getByRole('button', { name: 'Retry' });",
  "+  const empty = panel.getByText('No proposals waiting', { exact: true });",
  "+",
  "+  // 1. first load fails",
  "+  check('first load failed: the \"Proposals not loaded\" alert shows', await until(async () => (await alert.count()) === 1 && /Proposals not loaded/.test(await alert.innerText()), 15000));",
  "+  check('the mocked failure was served', failed > 0, `${failed} served`);",
  "+  check('the alert has a visible Retry', await retry.isVisible());",
  "+  check('no \"No proposals waiting\" beside the alert', (await empty.count()) === 0);",
  "+  check('no \"may be out of date\" wording before anything loaded', !/may be out of date/.test(await alert.innerText()));",
  "+",
  "+  // 2. Retry loads; make a proposal through the page session",
  "+  failing = false;",
  "+  await retry.click();",
  "+  check('Retry clears the alert', await until(async () => (await alert.count()) === 0, 10000));",
  "+  const g = await (await p.request.get(base + '/api/v1/organization/graph')).json();",
  "+  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf;",
  "+  check('graph and csrf read through the page session', !!g?.revision && Array.isArray(g?.edges) && !!csrf);",
  "+  const propose = async (title, sub, key) => p.request.fetch(base + '/api/v1/organization/proposals', { method: 'POST', headers: { 'x-csrf': csrf, 'idempotency-key': key }, data: {",
  "+    title, why: '', baseRevision: g.revision.seq, edges: g.edges.map((e) => (e.subordinateId === sub ? { ...e, supervisorId: 'ops-01' } : e)),",
  "+    baseline: 'No change: keep the current chart.', expectedCost: 'One extra hop for escalations from the moved agent.' } });",
  "+  const subs = g.edges.map((e) => e.subordinateId).filter((s) => s !== 'ops-01' && g.edges.some((e) => e.subordinateId === s && e.supervisorId !== 'ops-01'));",
  "+  const s1 = subs.includes('tester-01') ? 'tester-01' : subs[0];",
  "+  const s2 = subs.find((s) => s !== s1);",
  "+  check('two agents to move under ops-01', !!s1 && !!s2, subs.join(','));",
  "+  const r1 = await propose('Stale check one', s1, 'stale-1-' + Date.now());",
  "+  check('first proposal created', r1.status() === 201, String(r1.status()));",
  "+  const id1 = (await r1.json()).proposal?.id;",
  "+  const card1 = panel.locator(`[data-proposal=\"${id1}\"]`);",
  "+  check('the first proposal shows as a card', await until(async () => (await card1.count()) === 1, 15000));",
  "+",
  "+  // 3. the next refresh fails: cards stay, the alert says they may be out of date",
  "+  failing = true;",
  "+  const before = failed;",
  "+  const r2 = await propose('Stale check two', s2, 'stale-2-' + Date.now());",
  "+  check('second proposal created (its event re-reads the list)', r2.status() === 201, String(r2.status()));",
  "+  check('the refresh read failed', await until(async () => failed > before, 15000), `${failed - before} served`);",
  "+  check('the alert says the cards may be out of date', await until(async () => (await alert.count()) === 1 && /may be out of date/.test(await alert.innerText()), 10000));",
  "+  check('the alert is the stale kind', (await alert.getAttribute('data-proposals-error')) === 'stale');",
  "+  check('the alert has a visible Retry', await retry.isVisible());",
  "+  check('the cards already shown stay', (await card1.count()) === 1 && await card1.isVisible());",
  "+  check('no \"No proposals waiting\" while cards are kept', (await empty.count()) === 0);",
  "+",
  "+  failing = false;",
  "+  await retry.click();",
  "+  check('Retry clears the out-of-date alert', await until(async () => (await alert.count()) === 0, 10000));",
  "+  const id2 = (await r2.json()).proposal?.id;",
  "+  check('after Retry both proposals show', await until(async () => (await card1.count()) === 1 && (await panel.locator(`[data-proposal=\"${id2}\"]`).count()) === 1, 10000));",
  "+  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));",
  "+} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\\n').slice(0, 3).join(' | ')); }",
  "+await b.close();",
  "+console.log(bad ? `FAILED: ${bad}` : 'all checks passed');",
  "+process.exit(bad ? 1 : 0);",
  "diff --git a/web/src/features/agents/ServerProposals.tsx b/web/src/features/agents/ServerProposals.tsx",
  "index 77bff6e4..3f6af92e 100644",
  "--- a/web/src/features/agents/ServerProposals.tsx",
  "+++ b/web/src/features/agents/ServerProposals.tsx",
  "@@ -175,8 +175,8 @@ function ProposalsPanel({ switcher, filter, setFilter, highlight }: { switcher:",
  "           : <Chip hue={225} icon={Lock} size=\"sm\" title=\"Only administrators propose and decide\">Read only</Chip>}",
  "         {admin && <HelpTrigger k=\"org.proposal.new\" />}",
  "       </div>}>",
  "-      {error && <div className=\"oa-banner\" role=\"alert\" style={{ marginBottom: 10 }}><AlertOctagon size={15} /><span>Proposals not loaded: {error}</span><button className=\"btn sm\" onClick={retry}>Retry</button></div>}",
  "-      {!data && !error ? <LiveStatus className=\"dim\" style={{ padding: 20 }}>Loading proposals…</LiveStatus>",
  "+      {error && <div className=\"oa-banner\" role=\"alert\" style={{ marginBottom: 10 }} data-proposals-error={data ? 'stale' : 'unloaded'}><AlertOctagon size={15} /><span>{data ? `Proposals not refreshed: the cards below may be out of date. ${error}` : `Proposals not loaded: ${error}`}</span><button className=\"btn sm\" onClick={retry}>Retry</button></div>}",
  "+      {!data ? (error ? null : <LiveStatus className=\"dim\" style={{ padding: 20 }}>Loading proposals…</LiveStatus>)",
  "         : list.length === 0 ? <EmptyState icon={GitPullRequest} title={filter === 'pending' ? 'No proposals waiting' : 'No proposals here'} body={admin ? 'Propose a new reporting line with “New proposal”. Another administrator approves it.' : 'Administrators propose reporting-line changes here.'} action={filter !== 'all' && all.length ? <button className=\"btn\" onClick={() => setFilter('all')}>Show all</button> : undefined} />",
  "         : (",
  "           <div className=\"oa-prop-grid\">"
].join('\n') + '\n';
test('S11-R1: gates() on a real diff whose new browser test uses p.request.fetch( has no flags', () => {
  const r = gates({
    ...base,
    diff: STALE_DIFF,
    files: [{ path: 'web/scripts/api-org-proposals-stale.mjs', status: 'A' }, { path: 'web/src/features/agents/ServerProposals.tsx', status: 'M' }],
  });
  assert.deepEqual(r, { protectedHits: [], secretHits: [], flags: [] });
  // the same script outside web/scripts would be flagged
  const moved = STALE_DIFF.replaceAll('web/scripts/api-org-proposals-stale.mjs', 'web/src/api-org-proposals-stale.mjs');
  const r2 = gates({ ...base, diff: moved, files: [{ path: 'web/src/api-org-proposals-stale.mjs', status: 'A' }, { path: 'web/src/features/agents/ServerProposals.tsx', status: 'M' }] });
  assert.ok(r2.flags.some((f) => f.startsWith('network call') && f.includes('web/src/api-org-proposals-stale.mjs:')), r2.flags.join(' | '));
});
