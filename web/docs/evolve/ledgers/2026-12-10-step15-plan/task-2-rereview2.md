# Task 2 re-review 2 (fix round 2, N1), commit 84a42997

Verdict: clean. N1 is fixed. No new Critical or Important.

Scope: server/test/evolve15-runner-imports.test.ts only. I ran the guard's test (5/5 pass, non-DB). I also ran the file's own `sharedValueImports` and `sources` outside vitest, extracted verbatim into the scratchpad (`rolldown/utils` resolved to the lockfile's 1.2.19). I fed them probe snippets and the real tree.

## N1: fixed
Comment stripping is gone, so a `/*` in a comment, string, template or regex can no longer hide code. The guard parses each file with oxc (`rolldown/utils` `parseSync`, `lang` ts or js by extension) and walks the AST. rolldown 1.2.19 is in server/package-lock.json, so the dependency is pinned even though it is transitive.

## Forms flagged (probed)
- `import {...} from`, including `import { type A }`, and `import defer * as ns`
- side-effect `import '...'`
- `export {...} from`, including `export { type A } from`, and `export * from` / `export * as c from`
- `import c = require()`
- `import x from '...' with {type:'json'}`
- dynamic `import()` with a string or an expression-free template literal
- `require()` called as a plain identifier
- `<non-literal>` for `import()` and `require()` arguments that are not a plain literal. That includes `import((S))` with extra parentheses, which fails closed.
- Specifier match: `@contracts` and `@contracts/...`, `@x/shared...`, a bare `shared/...`, and relative or absolute paths that resolve inside `<repo>/shared`. Resolution is against the file's own directory. A `steps/` file therefore needs three `..`, and the self-test covers `evolve/shared` as not matching.

## Forms passed (probed)
- `import type`, `export type {...}`, `export type *`, `import type c = require()`
- `typeof import()` and `import().A` type positions (TSImportType, not a load)
- comments and strings that merely contain import text

## Walk and parse failures
- Nested nodes are visited. I probed `import()` and `require()` inside a function body, an arrow function inside an object inside an array, a class method, a decorator argument, and a for/switch/label/while body. All were caught.
- The self-test itself has no function-nested case. Its dynamic-import cases are top-level `await import()`. This is a nit; my probes show the walk handles it.
- A syntax error returns `<parse error>`, so the tree test fails. `return 1;` at top level also gives `<parse error>`, but `.ts` modules never have that. The tree test passes on all 59 files.
- Only syntactic errors are reported. Semantic errors, such as `with` in module code, are not. That is irrelevant here.

## Self-test and real tree
- The self-test includes the scrub.ts:5 shape (a `/*/` inside a line comment, then a doc block, then a value import). It also covers `'dir/*'`, `"dir/*"`, a template string and a `/\/*/` regex literal in front of an import.
- On the real `evolve/runner/steps/scrub.ts` the guard reports `[]`. After I turned its `import type { StepEventDto }` into a value import in memory, it reported `../../../shared/contracts/src/evolve-steps.ts`.
- All 59 files under evolve/ (.ts and .mjs, tests excluded) give no hits. The only other extensions are shell scripts and the extensionless `bin/` sh wrappers, which load nothing from shared/.

## Minor (not blocking)
- Not flagged: `(require)('...')`, `createRequire(import.meta.url)('...')`, a `file:` URL specifier, and `import.meta.resolve`.
  - The tree has one `createRequire(...)('playwright')` call (outcomes/journeys.mjs:221). It targets a non-shared package, so it is harmless.
  - If anyone wants it closed, flag a CallExpression whose callee is itself a CallExpression to `createRequire`.
- The tree test can only prove "no hit". The positive coverage comes from the self-test, which is adequate.

## Out of scope
None.
