# Task 8 review: F6, the release writing (S15-R8)

Branch s15-t8, commit 735d24a3. Files: evolve/runner/steps/f6-release.ts, f6-release.test.ts, fixtures/step14-events.json.
I re-ran `steps/f6-release.test.ts` (12 of 12 pass) and ran one scratch check, outside the tree, of the committed fixture's texts through the real installed-tree `stepScrubber`: all five outputs (section, unreleased, README line, notes, commands) come out unchanged.

## Verdict 1: spec compliance — compliant, with two noted deviations (both justified) and two items I cannot verify from the diff

| Requirement | Result |
|---|---|
| Stub replaced; `run(fx,args,out,err)` keeps its 4-parameter signature | ✅ (`run.length === 4` is tested) |
| `releaseTexts(f: ReleaseFacts)` returns the five fields; `ReleaseFacts` has exactly the brief's fields | ✅ f6-release.ts:17-18, 55 |
| Fixture holds the step 14 facts: 1.11.0, 2026-12-10, 7 of 8, check 6 failed, 45/45 kept, reserve 38, screening 114 of 114, v5 16 train / 8 holdout, weekly minimum 120, cycle reserve 110, migration 0074 | ✅ fixtures/step14-events.json; aggregates only |
| Notes contain 1.11.0, 2026-12-10, "Seven of the eight exit checks pass", "45 changes, all measured as kept", each item | ✅ test 1 (the changes bullet is "45 changes, all measured as kept after they went live") |
| README line equals `**Version:** 1.11.0 (2026-12-10); 1.12.0 in progress.` | ✅ test 2 and the file test; also matches README.md:7 |
| VERSION heading `## 1.11.0 (2026-12-10)` | ✅ |
| A 9xx id in an item is scrubbed | ✅ test "a 9xx id in an item is scrubbed from every file" (every file, not just the notes) |
| Commands in the brief's order, text of each as specified, `<sha>` left as a placeholder | ✅ deepEqual in test 3 |
| Output in `<stepsDir>/<n>/release/`, scrubbed with `stepScrubber` before written or stored | ✅ (each file is scrubbed again after the parts are scrubbed; modes 700/600 with chmod, tested) |
| One F6 event live, summary through `scrubSummary`, textMd scrubbed | ✅ (aggregates only: version, 4 counts) |
| Reproduction check (design check 5): same facts as 1.11.0 from the fixture, scrubber-clean | ✅ against VERSION.md 1.11.0 (lead, the five bullets and the changes bullet match in content; the "Design:" link and the example sentence about page-level improvements are omitted, disclosed) and my scrubber run above |
| Commands only text, never executed | ✅ no spawn/exec import; only `writeFile` |
| `import type` only from shared/ (R8) | ✅ imports are runner-local |
| Anti-gaming: no id, task text or per-task number in outputs/tests | ✅ tests use 9xx ids; the bad-fixture test checks the error text carries no content |
| "Consumes stepState and events" and "counts from the step's first event time" | ⚠️ deviation (concern 2): facts and `--since` come from flags. Justified, see below. |
| "one F6 event" for `run F6 [--fixture]` | ⚠️ deviation (concern 3): none with `--fixture`. Justified, see below. |
| Full suite and `tsc` clean | ⚠️ cannot verify from the diff; the report says 886 of 887 and tsc clean; the one failure is concern 1 |

## Verdict 2: task quality — Approved (no Critical, no Important; 5 Minor)

### Judgement on the implementer's concerns

1. **command.test.ts:63 (F2..F6 "not built") fails once F6 is real.** Accept. The brief's file list does not include command.test.ts, and the same assertion fails for every wave-3 task. It must be relaxed once at merge by the controller (for example: F9 and a bare `run` give usage; each of F2..F6 is dispatched, asserted by a stub-independent probe). Not a defect of this task. Flag it in the merge list so it is not missed (the merged tree must have the whole suite green).
2. **Live facts from flags, no events reader.** Accept. Verified: `RunnerEffects.missions` has no events reader and the step CLI list has no events command, so "from the step's events" cannot be met in the runner without a new CLI command, which is outside this task. The implementation is sound: step number and title from `stepState` (so a mistyped step cannot be written), changes counted from `readOutcomes()` (kind `change`, no demo/injected/uncounted, `at >= --since`), all other facts validated by `parseReleaseFacts`. The cost is that `--since`, `--checks` and `--item` are typed by the caller; the controller owns that at close. The design's close step (about 1 h) tolerates it. If the owner wants the site to drive F6 later, a `step-events` read command is the follow-up.
3. **`--fixture` records no event.** Accept; it is what the design says ("Step 14 is not backfilled into the live tables"), and a `step-event` for step 14 would be refused `no_such_step`. The run says so on stdout. The exit-check wording in the brief ("one F6 event") applies to the live path, which is tested.
4. **`runWith(fx,args,out,err,{root,stepsDir})` added.** Accept. It mirrors `stepCommand`'s `deps` (command.ts:34, 55-58), `run` stays 4-parameter and delegates with defaults, and tests need temp dirs for the scrubber's tree and steps directory. `installedRoot()` resolves to the repo root the same way command.ts does (verified: three levels up from steps/).

### Extra checks asked for

- **Aggregates only / scrubber:** the written files hold the fixture or flag facts, counts, the step's number and title and fixed words. Every part (title, failed, items) is scrubbed before composing, and every file again before writing; the event text is the scrubbed notes cut to 200 000; the event summary is five numbers/short strings via `scrubSummary`. Confirmed unchanged under the installed tree's scrubber for the fixture.
- **Commands shown as text only:** yes; no process spawn anywhere. commands.txt has `<sha>` and the real notes path.
- **Shell-special stripping of the title:** sufficient for a paste-ready command. Both commands put the title inside double quotes; the set removed is `" $ \` \\ !` plus CR/LF (and the title was already refused if it has any control character, `oneLine`, before it gets here). `<`, `>`, `(`, `)`, `;`, `&`, `|`, `'` and `—` are inert inside double quotes. Version, next and date are fixed regexes, `step` is an integer, so nothing else is free text. One gap: see Minor 1.
- **No secret or token value:** nothing reads the environment, a token or a credential file. The runner holds no GitHub credentials; `gh` runs in the controller's shell. The only free text is the step title (from the step table) and `--failed`/`--item`/fixture strings; these are scrubbed for task identifiers but not for secret shapes (Minor 4).

### Findings

**Critical:** none.

**Important:** none.

**Minor**

1. f6-release.ts:111-112 / writing `commands.txt` (`c.replace('<notes>', notesPath)`): a title that contains the literal text `<notes>` has its own occurrence replaced (first match) and the real `--notes-file <notes>` stays unreplaced; I confirmed this with a title "a <notes> b <sha>" (the `<sha>` text in a title likewise looks like the placeholder). Fix: replace only the final placeholder (`c.replace(/ --notes-file <notes>$/, ` --notes-file ${notesPath}`)`, using a function replacement so a `$` in the path is never read as a pattern), or also strip `<` and `>` from the title in `safe`. Add a test.
2. f6-release.ts, `DATE` and the live path: `--date 2026-99-99` passes the regex; `--next` need not be above `--version`; `--checks 8/8` with a `--failed` text (or 7/8 with none) is accepted and reads contradictory. Fix: check the date with `Date.parse` round trip, compare version parts, and refuse `failed.length > 0` when passed equals total (and say nothing is wrong, in the notes, when failed is empty and passed < total, or refuse that too).
3. f6-release.test.ts: the design's check 5 is "scrubber-clean" under the real tree, but the tests only use a synthetic tree (9xx ids), which proves the scrubber is applied, not that the committed fixture is clean under the installed sets. Fix: one test building `stepScrubber(<installed root>, <empty temp dir>)` and asserting every text of the fixture comes out unchanged (I did this by hand and it passes). Note the installed-tree sets can grow, so a later bench set could make this test fail for a legitimate reason; that is the point of the check.
4. f6-release.ts (scrub step): free-text flags/items are scrubbed for task identifiers only, not for secret or e-mail shapes. The caller is the controller, so low risk; if cheap, pass them through the runner's existing secret redaction (`redactSecrets` as loop.ts uses) before storing, so a pasted token in `--item` cannot reach the notes or an event.
5. f6-release.ts, `writeFile(join(dir, name), ...)`: files are written in place (not atomic) and follow an existing symlink at that name. The directory is 700 and runner-owned, so not exploitable; atomic write (temp file + rename) would be tidier. Also `commands.txt` leaves the notes path unquoted (fine for `/srv/axion-evolve/steps/<n>/release/notes.md`; quote it if the root ever has spaces).

### Merge notes for the controller

- Relax `evolve/runner/steps/command.test.ts:63` (the "not built" loop) at merge, once all of F2..F6 are real.
- F6 live usage: `axion-evolve step run F6 --version <v> --next <v> --checks <p>/<t> --since <ISO> [--date <d>] [--failed <text>]... [--item <text>]...`; the controller supplies the facts and pastes the commands from `<stepsDir>/<n>/release/commands.txt`, replacing `<sha>`.
