import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

// Evolution step 15 (R8, review I1 and N1): the installed runner is `git archive evolve` (evolve/install.sh), so shared/ does not exist next to it. A VALUE
// import (or a re-export, a side-effect import, a dynamic import, a require) of anything under shared/ stops the whole runner at start, every tick.
// Types are erased by node's strip-types and are fine. No DB: this file reads source text only.
// Each file is PARSED (the oxc parser that ships with vitest's bundler, rolldown/utils; `typescript` 7 in this repo is the native port and has no
// synchronous createSourceFile), never stripped with regexes: a `/*` inside a line comment, a string or a regex literal cannot hide real code.

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EVOLVE = join(REPO, 'evolve');
const SHARED = join(REPO, 'shared');

/** A specifier that reaches shared/: a path resolving inside <repo>/shared, a bare `shared/…`, `@contracts…` (the repo's tsconfig alias) or an `@x/shared…` alias. */
function reachesShared(spec: string, file: string): boolean {
  if (/^@contracts(\/|$)/.test(spec) || /^@[^/]+\/shared(\/|$)/.test(spec) || /^shared(\/|$)/.test(spec)) return true;
  if (spec.startsWith('.') || isAbsolute(spec)) {
    const rel = relative(SHARED, resolve(dirname(file), spec));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  }
  return false;
}

type Node = { type?: string; [k: string]: unknown };
const lit = (n: unknown): string | null => {
  const x = n as Node | undefined;
  if (x?.type === 'Literal' && typeof x.value === 'string') return x.value;
  if (x?.type === 'TemplateLiteral' && (x.expressions as unknown[]).length === 0) return ((x.quasis as { value: { cooked: string } }[])[0]?.value.cooked) ?? null;
  return null;
};

/**
 * The specifiers (relative to `file`) that reach shared/ through anything but a pure type import: `import … from`, `export … from` / `export * from`,
 * `import x = require('…')`, a side-effect `import '…'`, a dynamic `import('…')`, `require('…')`. `import type` and `export type` pass; `import { type A, B }`
 * is flagged (node keeps that statement and loads the module), and so is `import { type A }` (it becomes `import {} from`). A dynamic import or require
 * whose argument is not a string literal is reported as `<non-literal>` (it cannot be checked); a file that does not parse as `<parse error>`.
 */
export function sharedValueImports(source: string, file = join(EVOLVE, 'runner', 'x.ts')): string[] {
  const r = parseSync(file, source, { lang: file.endsWith('.ts') ? 'ts' : 'js' });
  if (r.errors.length > 0) return ['<parse error>'];
  const hits: string[] = [];
  const check = (spec: string | null) => { if (spec === null) hits.push('<non-literal>'); else if (reachesShared(spec, file)) hits.push(spec); };
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    if (n === null || typeof n !== 'object') return;
    const x = n as Node;
    switch (x.type) {
      case 'ImportDeclaration': if (x.importKind !== 'type') check(lit(x.source)); break;
      case 'ExportNamedDeclaration': case 'ExportAllDeclaration': if (x.source && x.exportKind !== 'type') check(lit(x.source)); break;
      case 'TSImportEqualsDeclaration': {
        const ref = x.moduleReference as Node | undefined;
        if (x.importKind !== 'type' && ref?.type === 'TSExternalModuleReference') check(lit(ref.expression));
        break;
      }
      case 'ImportExpression': check(lit(x.source)); break;
      case 'CallExpression': {
        const c = x.callee as Node | undefined;
        if (c?.type === 'Identifier' && c.name === 'require') check(lit((x.arguments as unknown[])[0]));
        break;
      }
    }
    for (const [k, v] of Object.entries(x)) if (k !== 'parent' && v && typeof v === 'object') walk(v);
  };
  walk(r.program);
  return hits;
}

/** every .ts and .mjs file under dir, recursively, tests excluded (a test never runs on the host) */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|mjs)$/.test(e.name) && !/\.test\.(ts|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('the matcher', () => {
  const S = "'../../shared/contracts/src/evolve-steps.ts'";
  const D = S.replace(/'/g, '"');
  it('catches value imports in every form', () => {
    for (const code of [
      `import { parseStepRules } from ${S};`,
      `import {\n  parseStepRules,\n  canonicalJson,\n} from ${S};`,
      `import {\n  parseStepRules,\n} from ${D};`,
      `import { type StepRules, canonicalJson } from ${S};`,
      `import { type StepRules } from ${S};`,
      `import * as c from ${S};`,
      `import c from ${S};`,
      `import ${S};`,
      `import ${D};`,
      `export { canonicalJson } from ${S};`,
      `export * from ${S};`,
      `export * as c from ${S};`,
      `export {\n  a,\n  b,\n} from ${S};`,
      `import data from ${S} with { type: 'json' };`,
      `const m = await import(${S});`,
      `const m = await import(\n  ${D}\n);`,
      'const m = await import(`../../shared/x.ts`);',
      `const m = require(${S});`,
      `import c = require(${S});`,
      `import { x } from '@contracts';`,
      `import { x } from '@axion/shared/contracts';`,
      `import { x } from 'shared/contracts';`,
      `const m = await import(path);`,
      `import { a } from './a.ts';\nimport { b } from ${S};`,
      // N1: a `/*` in a comment, a string or a regex literal must not hide the import after it (scrub.ts line 5 of step 15's runner has this shape)
      `// the files in <dir>/*/ (the uncommitted copy)\n/** doc\n */\nimport { x } from ${S};`,
      `// glob src/*\nconst a = 1;\n/* doc */\nimport { x } from ${S};`,
      `const g = 'dir/*';\n/* doc */\nimport { x } from ${S};`,
      `const g = "dir/*";\nimport { x } from ${S};\n// */`,
      'const g = `dir/*`;\nimport { x } from ' + S + ';',
      `const re = /\\/*/;\n/* doc */\nimport { x } from ${S};`,
      `/* a */ import { x } from ${S}; /* b */`,
    ]) expect(sharedValueImports(code), code).not.toEqual([]);
  });

  it('lets type-only imports, comments and unrelated imports through', () => {
    for (const code of [
      `import type { StepRules } from ${S};`,
      `import type {\n  StepRules,\n  StepRequestParams,\n} from ${D};`,
      `export type { StepRules } from ${S};`,
      `export type * from ${S};`,
      `import type c = require(${S});`,
      `type T = typeof import(${S});`,
      `import { a } from './stepcli.ts';\nimport type { B } from ${S};`,
      `import { readFile } from 'node:fs/promises';\nconst shared = 1; // import { x } from ${S}`,
      `/* import { x } from ${S} */\nimport { y } from '../guard/state.ts';`,
      `/**\n * import { x } from ${S}\n */\nexport const z = 1;`,
      `// see <dir>/*/ here\nconst text = "import { x } from ${S}"; export const f = (a: string) => a.from('shared/x');`,
      `import { sharedThing } from './shared-things.ts';`,
      `import { y } from '../shared/local.ts';`.replace('../shared/', './shared/'),
      `const m = await import('./other.ts');`,
    ]) expect(sharedValueImports(code), code).toEqual([]);
  });

  it('resolves relative paths against the file (a steps/ file reaches shared/ with one more ..)', () => {
    const steps = join(EVOLVE, 'runner', 'steps', 'x.ts');
    expect(sharedValueImports(`import { x } from '../../../shared/a.ts';`, steps)).toEqual(['../../../shared/a.ts']);
    expect(sharedValueImports(`import { x } from '../../shared/a.ts';`, steps)).toEqual([]); // evolve/shared/a.ts: not the repo's shared/
    expect(sharedValueImports(`export const a = 1;\nimport { x } from '../../../shared/a.ts';`, join(EVOLVE, 'egress', 'p.mjs'))).toEqual([]); // evolve/egress/../../../shared leaves the repo
    expect(sharedValueImports(`import { x } from '../../shared/a.js';`, join(EVOLVE, 'egress', 'p.mjs'))).toEqual(['../../shared/a.js']); // plain JS is parsed too
  });

  it('reports the specifier, one per statement, and a file that does not parse', () => {
    expect(sharedValueImports(`import {\n a,\n} from '../../shared/a.ts';\nimport '../../shared/b.ts';`)).toEqual(['../../shared/a.ts', '../../shared/b.ts']);
    expect(sharedValueImports(`import { from`)).toEqual(['<parse error>']);
  });
});

describe('the runner tree (every non-test .ts and .mjs under evolve/)', () => {
  it('there are files to scan, and none imports a value from shared/', () => {
    const files = sources(EVOLVE);
    expect(files.length).toBeGreaterThan(30);
    expect(files.some((f) => f.endsWith(join('runner', 'effects.ts')))).toBe(true);
    expect(files.some((f) => f.includes(join('runner', 'steps')))).toBe(true);
    expect(files.some((f) => f.endsWith('.mjs'))).toBe(true);
    const bad = files.map((f) => ({ f: relative(EVOLVE, f), hits: sharedValueImports(readFileSync(f, 'utf8'), f) })).filter((x) => x.hits.length > 0);
    expect(bad).toEqual([]);
  });
});
