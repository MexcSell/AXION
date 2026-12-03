// The runner's diff gates (evolution step 2), run on the engineer's commit before anything is pushed. Pure; no I/O except
// loadRules (the runner's own installed evolve/protected.txt, never the candidate's).
//   protectedHits: the Guard's classify() on the changed paths (a hit → the mission waits for the owner).
//   secretHits:    any secret value (length ≥ 12; also base64/base64url at every alignment, hex, reversed, split over added
//                  lines) or the markers sk-ant- / CLAUDE_CODE_OAUTH / -----BEGIN in an added line, a file name, the commit
//                  message or the report; a binary change (cannot be scanned) counts too. A hit names the place, never the value,
//                  (also in the C-quoted form git writes in headers, --stat and errors: C5), and every output list (hits, flags, protected paths) has all secret forms replaced by [redacted] (C1).
//   flags:         a static scan of added lines (B1b): network calls, absolute/protocol-relative URLs, environment reads,
//                  Node network/process module imports (not fs: R35), child processes, file writes/deletes, destructive SQL, eval. A flag → the mission
//                  waits for the owner. A best-effort tripwire, not a sandbox: the checks run no-network, and the reviewer reads too.
// The diff must be `git diff` text (Task 4: `--text` so binary content is shown as lines, or it is caught as unscannable);
// `files` must list every changed path (from `git diff --name-status -z -M`).

import { readFileSync } from 'node:fs';
import { classify, isCanonicalPath, parseRules } from '../guard/classify.ts';
import type { ClassifyInput } from '../guard/classify.ts';

export type GateInput = {
  diff: string;
  files: ClassifyInput[];
  /** the values of every secrets/*.env entry; values shorter than 12 characters are ignored */
  secrets: string[];
  /** the engineer's report (shown on the mission page) */
  report: string;
  /** the commit message */
  message: string;
  /** protected rules; default: the runner's installed evolve/protected.txt */
  rules?: string[];
};
export type GateResult = { protectedHits: string[]; secretHits: string[]; flags: string[] };

const MIN_SECRET = 12;
/**
 * Characters a path may have to become a literal permission rule (no glob, escape, quote or bracket characters). The
 * Workshop refuses to run on a tree with another name under a modify: rule (R27), so a new such name is a flag here.
 */
export const SAFE_PATH = /^[A-Za-z0-9_.\/@+-]+$/;
const MARKERS = ['sk-ant-', 'CLAUDE_CODE_OAUTH', '-----BEGIN'];
const MAX_FLAGS = 50;

export function loadRules(file: string | URL = new URL('../protected.txt', import.meta.url)): string[] {
  return parseRules(readFileSync(file, 'utf8'));
}

const re = (r: RegExp) => (s: string) => r.test(s);
const SQL_CI = /\bdrop\s+(?:table|schema|database|index|view|materialized|column|constraint|trigger|function|type|extension|role|user|sequence|owned|policy)\b|\btruncate\s+table\b|\bdelete\s+from\b(?![^\n]*\bwhere\b)/i;

// R35: fs / fs/promises are not in this list (reading files is ordinary code); their writes, deletes and renames are the
// fs_write flag below
const NODE_IO = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+)['"`](?:node:)?(?:http|https|http2|net|dgram|tls|dns|dns\/promises|child_process|worker_threads|cluster|vm|inspector)['"`]/;

// fetch called (also optionally: fetch?.(u)), by name in a bracket, or new WebSocket/EventSource/XMLHttpRequest, sendBeacon(
const FETCH_CALL = /\bfetch\s*(?:\?\.\s*)?\(|\[\s*['"`]fetch['"`]\s*\]|\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest)\b|\bsendBeacon\s*\(/;
// a bare `fetch` (or globalThis./window./self.fetch, not a property of something else) taken as a value: assigned, passed,
// in an array, a property value (not prose: `mode: fetch and follow`), returned, an operand, bound/called through .bind/.call/.apply, or destructured from the global
const FETCH = String.raw`(?:\b(?:globalThis|window|self|global)\s*\??\.\s*|(?<![\w$.]))fetch(?![\w$])`;
const FETCH_ALIAS = new RegExp(
  String.raw`(?:[=(\[,:?]|=>|&&|\|\||\?\?|\b(?:return|await)\b)\s*${FETCH}(?!\s*\()(?!\s*\.(?!\s*(?:bind|call|apply)\b))(?!\s+(?!as\b|satisfies\b)[A-Za-z])`
  + String.raw`|${FETCH}\s*\.\s*(?:bind|call|apply)\b`
  // an added line that is only `fetch` (the statement or call continues on a neighbouring line)
  + String.raw`|^\s*${FETCH}\s*[;,)\]]*\s*$`,
);
// `{ …name… } = <global>` (destructuring). The braces are matched with [^{}]* and the inner text tested separately: a single
// pattern with two [^}]* around the name takes cubic time on a crafted line, and a regex cannot be interrupted by a timer.
const destructured = (name: string, from: string) => {
  const inner = new RegExp(String.raw`(?<![\w$.])${name}(?![\w$])`);
  const outer = new RegExp(String.raw`\{([^{}]*)\}\s*=\s*(?:${from})\b`, 'g');
  return (s: string) => { for (const m of s.matchAll(outer)) if (inner.test(m[1])) return true; return false; };
};
const ENV_ACCESS = /\bprocess\s*(?:\??\.\s*env\b|(?:\?\.\s*)?\[\s*['"`]env['"`]\s*\])|(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+)['"`](?:node:)?process['"`]/;
const FETCH_DESTRUCTURED = destructured('fetch', 'globalThis|window|self|global');
const ENV_DESTRUCTURED = destructured('env', 'process');

export const FLAG_RULES: { id: string; label: string; test: (line: string) => boolean }[] = [
  {
    id: 'fetch',
    label: 'network call (fetch(, WebSocket, …)',
    test: (s) => FETCH_CALL.test(s) || FETCH_ALIAS.test(s) || FETCH_DESTRUCTURED(s),
  },
  // absolute URLs of any network scheme, and protocol-relative ones in a string ('//host.x/…', "//host:port", '//localhost/x',
  // '//2130706433/', '//[::1]:80');
  // XML namespace URIs (svg markup) are identifiers, never fetched
  {
    id: 'url',
    label: 'absolute URL',
    test: re(/\b(?:https?|wss?|ftp):\/\/(?!www\.w3\.org\/)[^\s'"`<>)]|['"`]\/\/(?!www\.w3\.org\/)(?:\[[0-9A-Fa-f:.]+\]|[\w-]+)(?=[.:\/'"`?#]|$)/i),
  },
  {
    id: 'env',
    label: 'process.env',
    test: (s) => ENV_ACCESS.test(s) || ENV_DESTRUCTURED(s),
  },
  { id: 'node_io', label: 'Node network/process module import', test: re(NODE_IO) },
  { id: 'child_process', label: 'child_process', test: re(/\bchild_process\b/) },
  {
    id: 'fs_write',
    label: 'fs write/delete',
    test: re(/\b(?:fs|fsp|promises)\s*\.\s*(?:write\w*|append\w*|rm|rmSync|rmdir|rmdirSync|unlink\w*|rename\w*|truncate\w*|copyFile\w*|cp|cpSync|createWriteStream)\b|\b(?:writeFileSync|writeFile|writeSync|appendFileSync|appendFile|createWriteStream|rmSync|rmdirSync|rmdir|rm|rename|renameSync|copyFile|copyFileSync|unlink|unlinkSync)\s*\(/),
  },
  // DROP <object>, TRUNCATE TABLE, DELETE FROM without WHERE on the line (any case); bare TRUNCATE x only in upper case,
  // since truncate(text, 40) is a common helper
  { id: 'sql', label: 'destructive SQL', test: (s) => SQL_CI.test(s) || /\bTRUNCATE\s+["\w]/.test(s) },
  // R35: eval called (`eval(`, `(0, eval)`), not eval as a word (data-eval-id, eval-runs); kept beside the ruling's two forms:
  // the bracket call globalThis['eval'] and Function( with or without new (the plan's `new Function(`)
  { id: 'eval', label: 'eval(/new Function(', test: re(/\beval\s*\(|\(\s*0\s*,\s*eval\s*\)|\[\s*['"`]eval['"`]\s*\]|\bFunction\s*\(/) },
];

// S11-R1: Playwright's request context (`p.request`, `ctx.request`, `page.request`) in a browser test script. `.request.get(` and
// `.request.post(` are not flags; `.request.fetch(` is the same kind of call and is treated the same, for the fetch rule only
const REQUEST_FETCH = /\.\s*request\s*\.\s*fetch\s*\(/g;
const BROWSER_TEST_DIR = 'web/scripts/';

/**
 * ids of the flag rules that fire on one line of text. `file` (the added line's path) is optional: in a file under web/scripts/ the
 * fetch rule does not see `.request.fetch(` (every other rule, the absolute-URL one too, sees the line as it is, and a bare
 * `fetch(` elsewhere on the line still fires); anywhere else, or with no file, nothing changes.
 */
export function scanFlags(text: string, file?: string): string[] {
  const fetchText = file?.startsWith(BROWSER_TEST_DIR) ? text.replace(REQUEST_FETCH, '.request.get(') : text;
  return FLAG_RULES.filter((r) => r.test(r.id === 'fetch' ? fetchText : text)).map((r) => r.id);
}

export type DiffLine = { file: string; line: number; text: string };
export type ParsedDiff = { added: DiffLine[]; headers: { file: string; text: string }[] };

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/**
 * Reverses git's C-quoting of a path (`"…"` with \" \\ \a \b \t \n \v \f \r and \ooo octal bytes, decoded as UTF-8; git quotes a name
 * with such characters unless core.quotePath=false keeps bytes >= 0x80 as they are). Anything else, including a malformed
 * quoted string, is returned unchanged.
 */
export function unquoteGitPath(s: string): string {
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) return s;
  const body = s.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < body.length;) {
    const c = body[i];
    if (c === '"') return s;
    if (c !== '\\') {
      const ch = String.fromCodePoint(body.codePointAt(i)!);
      bytes.push(...Buffer.from(ch));
      i += ch.length;
      continue;
    }
    const n = body[i + 1];
    if (n !== undefined && Object.hasOwn(C_ESCAPES, n)) { bytes.push(C_ESCAPES[n]); i += 2; continue; }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4))?.[0];
    if (oct === undefined || parseInt(oct, 8) > 255) return s;
    bytes.push(parseInt(oct, 8));
    i += 4;
  }
  return Buffer.from(bytes).toString('utf8');
}

function headerPath(line: string): string | null {
  if (line.startsWith('+++ ')) {
    const raw = line.slice(4);
    const p = raw.startsWith('"') ? unquoteGitPath(raw) : raw.replace(/\t.*$/, '');
    return p === '/dev/null' ? null : p.replace(/^b\//, '');
  }
  if (line.startsWith('diff --git ')) {
    if (line.endsWith('"')) {
      // the b-side name is C-quoted: its opening quote is the nearest unescaped one going back from the end
      for (let j = line.length - 2; j > 'diff --git '.length; j--) {
        if (line[j] !== '"') continue;
        let k = j - 1;
        while (line[k] === '\\') k--;
        if ((j - 1 - k) % 2 === 0) {
          const p = unquoteGitPath(line.slice(j));
          if (p !== line.slice(j)) return p.replace(/^b\//, '');
          break;
        }
      }
    }
    const i = line.lastIndexOf(' b/');
    return i > 0 ? line.slice(i + 3) : line.slice('diff --git '.length);
  }
  return null;
}

/** Added lines (with the new-side line number) and the header lines of a unified git diff. Hunk lengths decide what is content. */
export function parseDiff(diff: string): ParsedDiff {
  const added: DiffLine[] = [];
  const headers: { file: string; text: string }[] = [];
  let file = '';
  let oldLeft = 0;
  let newLeft = 0;
  let line = 0;
  for (const raw of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const c = raw[0];
      if (c === '+') { added.push({ file, line, text: raw.slice(1) }); line++; newLeft--; continue; }
      if (c === '-') { oldLeft--; continue; }
      if (c === '\\') continue;
      // a context line (' ', or an empty line when trailing whitespace was stripped)
      oldLeft--; newLeft--; line++;
      continue;
    }
    const m = HUNK.exec(raw);
    if (m) {
      oldLeft = m[1] === undefined ? 1 : Number(m[1]);
      newLeft = m[3] === undefined ? 1 : Number(m[3]);
      line = Number(m[2]);
      continue;
    }
    if (raw === '') continue;
    const p = headerPath(raw);
    if (p !== null) file = p;
    headers.push({ file, text: raw });
  }
  return { added, headers };
}

function b64Cores(v: string, url: boolean): string[] {
  const out: string[] = [];
  for (let k = 0; k < 3; k++) {
    const enc = Buffer.from('\0'.repeat(k) + v).toString(url ? 'base64url' : 'base64').replace(/=+$/, '');
    // drop the characters that also depend on the bytes before (prefix) and after (the last partial group)
    const core = enc.slice(Math.ceil((k * 8) / 6), enc.length - 3);
    if (core.length >= MIN_SECRET) out.push(core);
  }
  return out;
}

type Needle = { what: string; forms: string[]; ci: boolean };

const secretValues = (secrets: string[]) => [...new Set(secrets.map((s) => s.trim()).filter((s) => s.length >= MIN_SECRET))];

/** `v` as git C-quotes it inside "…": `" \` and control characters escaped; with `quotePath` also every byte >= 0x80 as \ooo */
function cEscape(v: string, quotePath: boolean): string {
  let out = '';
  for (const b of Buffer.from(v)) {
    const named = Object.entries(C_ESCAPES).find(([, code]) => code === b)?.[0];
    if (named !== undefined) out += `\\${named}`;
    else if (b < 0x20 || b === 0x7f || (quotePath && b >= 0x80)) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(b);
  }
  // bytes >= 0x80 left as they are (quotePath=false) were copied as Latin-1 characters above: decode them back
  return quotePath ? out : Buffer.from(out, 'latin1').toString('utf8');
}

/**
 * the forms a value is searched (and redacted) in: as is, reversed, hex (index 2; any case), base64 and base64url cores, then
 * the C-escaped forms git writes in diff headers, --stat and error texts (core.quotePath false and true) when they differ
 */
export function secretForms(v: string): string[] {
  return [...new Set([v, [...v].reverse().join(''), Buffer.from(v).toString('hex'), ...b64Cores(v, false), ...b64Cores(v, true), cEscape(v, false), cEscape(v, true)])];
}

function needles(secrets: string[]): Needle[] {
  const list: Needle[] = secretValues(secrets).map((v, i) => ({ what: `secret value #${i + 1}`, forms: secretForms(v), ci: false }));
  for (const m of MARKERS) list.push({ what: m, forms: [m], ci: true });
  return list;
}

function found(text: string, n: Needle): boolean {
  if (n.ci) { const t = text.toLowerCase(); return n.forms.some((f) => t.includes(f.toLowerCase())); }
  const lower = text.toLowerCase();
  // hex may be upper or lower case; everything else is exact
  return n.forms.some((f, i) => (i === 2 ? lower.includes(f) : text.includes(f)));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `text` with every form of every secret value (length ≥ 12) replaced by [redacted]; longest forms first, hex in any case.
 * Used for everything that may be shown (gate output, CLI errors, reviewer concerns); never on what is scanned.
 */
export function redactSecrets(text: string, secrets: string[]): string {
  const forms = secretValues(secrets).flatMap((v) => secretForms(v).map((f, i) => ({ f, ci: i === 2 })));
  forms.sort((a, b) => b.f.length - a.f.length);
  let out = text;
  for (const { f, ci } of forms) out = out.replace(new RegExp(escapeRe(f), ci ? 'gi' : 'g'), '[redacted]');
  return out;
}

export function gates(o: GateInput): GateResult {
  const rules = o.rules ?? loadRules();
  const protectedHits = classify(o.files, rules).hits;
  const { added, headers } = parseDiff(o.diff);
  const ns = needles(o.secrets);
  const secretHits: string[] = [];
  const hit = (s: string) => { if (!secretHits.includes(s)) secretHits.push(s); };

  for (const n of ns) {
    for (const a of added) if (found(a.text, n)) hit(`${n.what} in added line ${a.file}:${a.line}`);
    for (const h of headers) if (found(h.text, n)) hit(`${n.what} in a file name or diff header (${h.file})`);
    for (const f of o.files) {
      for (const p of [f.path, f.oldPath]) if (p !== undefined && found(p, n)) hit(`${n.what} in a file name`);
    }
    // a value split over consecutive added lines of one file
    const byFile = new Map<string, string>();
    for (const a of added) byFile.set(a.file, (byFile.get(a.file) ?? '') + a.text);
    for (const [file, joined] of byFile) {
      if (found(joined, n) && !secretHits.some((s) => s.startsWith(`${n.what} in added line ${file}:`))) hit(`${n.what} in added lines of ${file}`);
    }
    if (found(o.message, n)) hit(`${n.what} in the commit message`);
    if (found(o.report, n)) hit(`${n.what} in the report`);
  }
  for (const h of headers) {
    if (/^Binary files .* differ$/.test(h.text) || h.text === 'GIT binary patch') hit(`binary change in ${h.file} (cannot be scanned for secrets)`);
  }

  const flags: string[] = [];
  const flag = (s: string) => { if (!flags.includes(s)) flags.push(s); };
  for (const h of headers) {
    if (/^(?:new file mode|new mode) 120000$/.test(h.text)) flag(`symlink ${h.file}`);
  }
  // a new name (added, renamed, or any status other than M/D) must be usable as a literal rule: redacted before quoting
  for (const f of o.files) {
    if (f.status === 'M' || f.status === 'D') continue;
    if (!isCanonicalPath(f.path) || !SAFE_PATH.test(f.path)) {
      flag(`unusable file name (characters outside [A-Za-z0-9_./@+-], or not canonical): ${JSON.stringify(redactSecrets(f.path, o.secrets))}`);
    }
  }
  for (const a of added) {
    for (const id of scanFlags(a.text, a.file)) flag(`${FLAG_RULES.find((r) => r.id === id)!.label} in ${a.file}:${a.line}`);
  }
  if (flags.length > MAX_FLAGS) {
    const more = flags.length - MAX_FLAGS;
    flags.length = MAX_FLAGS;
    flags.push(`… ${more} more`);
  }
  const clean = (l: string[]) => [...new Set(l.map((x) => redactSecrets(x, o.secrets)))];
  return { protectedHits: clean(protectedHits), secretHits: clean(secretHits), flags: clean(flags) };
}
