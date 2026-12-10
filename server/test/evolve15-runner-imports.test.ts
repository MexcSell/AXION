import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Evolution step 15 (R8, review I1): the installed runner is `git archive evolve` (evolve/install.sh), so shared/ does not exist next to it. A VALUE
// import (or a re-export, a side-effect import, a dynamic import or a require) of anything under shared/ stops the whole runner at start, every
// tick. Types are erased by node's strip-types and are fine. No DB: this file reads source text only.

/** Source without comments (block comments, and line comments that start a line or follow whitespace; a `//` inside a URL string is kept). */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|\s)\/\/[^\n]*/g, '$1');
}
const reachesShared = (spec: string) => /(^|\/)shared(\/|$)/.test(spec) || /^@[^/]+\/shared/.test(spec);

/**
 * The specifiers that reach shared/ through something that is not a pure type import: `import … from '…'` and `export … from '…'` (any number of lines,
 * either quote; `import type` and `export type` are the only allowed forms, so `import { type A } from` is flagged: node keeps that import), a
 * side-effect `import '…'`, a dynamic `import('…')`, `require('…')`. A dynamic import or require whose argument is not a string literal is reported
 * as `<non-literal>` (it cannot be checked).
 */
export function sharedValueImports(source: string): string[] {
  const src = stripComments(source);
  const hits: string[] = [];
  for (const m of src.matchAll(/\b(import|export)\b(\s+type\b)?([^;'"`]*?)\bfrom\s*(['"])([^'"]*)\4/g)) {
    if (m[2] === undefined && reachesShared(m[5])) hits.push(m[5]);
  }
  for (const m of src.matchAll(/\bimport\s*(['"])([^'"]*)\1/g)) if (reachesShared(m[2])) hits.push(m[2]);
  for (const m of src.matchAll(/\b(?:import|require)\s*\(\s*([^)]*)\)/g)) {
    const lit = /^\s*(['"`])([^'"`]*)\1\s*$/.exec(m[1]);
    if (!lit) hits.push('<non-literal>');
    else if (reachesShared(lit[2])) hits.push(lit[2]);
  }
  return hits;
}

const EVOLVE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'evolve');
/** every .ts file under dir, recursively, tests excluded (a test never runs on the host) */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

describe('the matcher', () => {
  const S = "'../../shared/contracts/src/evolve-steps.ts'";
  it('catches value imports in every form', () => {
    for (const code of [
      `import { parseStepRules } from ${S};`,
      `import {\n  parseStepRules,\n  canonicalJson,\n} from ${S};`,
      `import {\n  parseStepRules,\n} from ${S.replace(/'/g, '"')};`,
      `import { type StepRules, canonicalJson } from ${S};`,
      `import * as c from ${S};`,
      `import c from ${S};`,
      `import ${S};`,
      `import ${S.replace(/'/g, '"')};`,
      `export { canonicalJson } from ${S};`,
      `export * from ${S};`,
      `export {\n  a,\n  b,\n} from ${S};`,
      `const m = await import(${S});`,
      `const m = await import(\n  ${S.replace(/'/g, '"')}\n);`,
      'const m = await import(`../../shared/x.ts`);',
      `const m = require(${S});`,
      `import { x } from '@axion/shared/contracts';`,
      `import { x } from 'shared/contracts';`,
      `const m = await import(path);`,
      `import { a } from './a.ts';\nimport { b } from ${S};`,
    ]) expect(sharedValueImports(code), code).not.toEqual([]);
  });

  it('lets type-only imports and unrelated imports through', () => {
    for (const code of [
      `import type { StepRules } from ${S};`,
      `import type {\n  StepRules,\n  StepRequestParams,\n} from ${S.replace(/'/g, '"')};`,
      `export type { StepRules } from ${S};`,
      `export type * from ${S};`,
      `import { a } from './stepcli.ts';\nimport type { B } from ${S};`,
      `import { readFile } from 'node:fs/promises';\nconst shared = 1; // import { x } from ${S}`,
      `/* import { x } from ${S} */\nimport { y } from '../guard/state.ts';`,
      `/**\n * import { x } from ${S}\n */\nexport const z = 1;`,
      `const text = 'see shared/ for the contract'; export const f = (a: string) => a.from('shared/x');`,
      `import { sharedThing } from './shared-things.ts';`,
      `const m = await import('./other.ts');`,
    ]) expect(sharedValueImports(code), code).toEqual([]);
  });

  it('reports the specifier, one per statement', () => {
    expect(sharedValueImports(`import {\n a,\n} from ${'\'../../shared/a.ts\''};\nimport ${'\'../../shared/b.ts\''};`)).toEqual(['../../shared/a.ts', '../../shared/b.ts']);
  });
});

describe('the runner tree (every non-test .ts under evolve/)', () => {
  it('there are files to scan, and none imports a value from shared/', () => {
    const files = sources(EVOLVE);
    expect(files.length).toBeGreaterThan(30);
    expect(files.some((f) => f.endsWith(join('runner', 'effects.ts')))).toBe(true);
    expect(files.some((f) => f.includes(join('runner', 'steps')))).toBe(true);
    const bad = files.map((f) => ({ f: f.slice(EVOLVE.length + 1), hits: sharedValueImports(readFileSync(f, 'utf8')) })).filter((x) => x.hits.length > 0);
    expect(bad).toEqual([]);
  });
});
