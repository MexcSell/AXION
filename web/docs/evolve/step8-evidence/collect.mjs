// Step 8 exit-check evidence (read-only; design §7). Usage: node collect.mjs [since ISO] > exit-check.md
// One section per exit check, in order. Fields that step 8 adds (population lines rejudge/rejudge-ended, self-improve repeatRuns, bench purposes
// repeat/rejudge, evolve_population.runs/mean_solved/rejudged_at/rejudge_reason, audit evolve.strategy.rejudge) are absent before go-live:
// every section then prints "none yet" or a note instead of failing. The output is committed, so it holds no task id: check 6 prints counts
// and field names only, and every line is scrubbed of the installed task ids before it is written (the number scrubbed is printed there).
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SINCE = process.argv[2] ?? '2026-12-03T00:00:00Z';
if (!/^\d{4}-\d\d-\d\dT[0-9:.]+Z$/.test(SINCE)) throw new Error(`since must be an ISO UTC time like 2026-12-03T00:00:00Z, got ${SINCE}`);
const R = '/srv/axion-evolve';
const jsonl = (f) => { try { return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };
const after = (e) => (e.at ?? '') >= SINCE;
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 60000 }).trim(); } catch (e) { return `(failed: ${String(e.message).slice(0, 200)})`; } };
const pick = (e, keys) => Object.fromEntries(keys.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
const psql = (sql) => {
  try { return { ok: true, text: execFileSync('sudo', ['-u', 'postgres', 'psql', '-d', 'axion', '-v', 'ON_ERROR_STOP=1', '-Atc', sql], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; }
  catch (e) { return { ok: false, text: String(e.stderr || e.message).trim().split('\n')[0].slice(0, 160) }; }
};
/** rows of a select as objects, or null when the query failed (a column or table that is not there yet) */
const rows = (sql) => {
  const r = psql(`select coalesce(json_agg(q), '[]'::json) from (${sql}) q`);
  if (!r.ok) return null;
  try { return JSON.parse(r.text); } catch { return null; }
};
const cell = (v) => (v === null || v === undefined ? '-' : typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v));
const table = (rs, cols) => [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rs.map((r) => `| ${cols.map((c) => cell(r[c])).join(' | ')} |`)];

// ---- the installed task ids: kept in memory for counting and scrubbing, never printed ----
let BASE = null;
let taskIds = [];
let taskNote = '';
let idNote = '';
try {
  const set = JSON.parse(readFileSync(`${R}/guard/evolve/bench/tasks.json`, 'utf8'));
  BASE = /^[0-9a-f]{40}$/.test(set.benchBase) ? set.benchBase : null;
  const all = (set.tasks ?? []).map((t) => t.id);
  taskIds = all.filter((id) => typeof id === 'string' && /^t[0-9]+(-[0-9]+)*$/.test(id));
  // M8-2: an id the pattern does not take is not checked: say how many (never which)
  if (taskIds.length !== all.length) idNote = `${all.length - taskIds.length} of the ${all.length} task ids in tasks.json do not match t<n>[-<n>…] and are not checked (CHECK)`;
} catch (e) { taskNote = `the installed tasks.json cannot be read (${String(e.message).slice(0, 80)}): the task-id counts below are 0 and not a pass`; }
// M8-1: the left boundary takes "-" as a boundary (a "-t153" is counted: fail closed); the right one does not (t148 inside t148-151 is that id)
const idRes = taskIds.map((id) => new RegExp(`(?<![A-Za-z0-9])${id}(?![A-Za-z0-9-])`, 'g'));
const idHits = (s) => idRes.reduce((n, re) => n + (String(s ?? '').match(re) ?? []).length, 0);
let scrubbed = 0;
const scrub = (s) => idRes.reduce((t, re) => t.replace(re, () => { scrubbed++; return '[task id]'; }), String(s));

const out = [];
const w = (...ls) => out.push(...ls);
const h = (t) => out.push(`\n## ${t}\n`);
const verdict = (ok) => (ok ? 'PASS' : 'CHECK');
const short = (s, n) => String(s ?? '').slice(0, n);

w(`# Step 8 exit-check evidence\n\nCollected ${new Date().toISOString()}, since ${SINCE}. Bench base on live: ${BASE ? BASE.slice(0, 12) : '(unknown)'}.`);
const hist = jsonl(`${R}/runner-history.jsonl`).filter(after);
const guard = jsonl(`${R}/history.jsonl`).filter(after);
const runStart = (run) => hist.find((y) => y.run === run && y.event === 'bench' && y.outcome === 'start');

// ---- 1. Calibration ----
h('Check 1: calibration (the committed simulation, the same constants as the runner)');
const RUNNER_DIR = fileURLToPath(new URL('../../../../evolve/runner/', import.meta.url));
const calib = (() => { try { return execFileSync(process.execPath, [`${RUNNER_DIR}calibrate.ts`], { encoding: 'utf8', timeout: 120000 }).trim(); } catch (e) { return `(failed: ${String(e.message).slice(0, 200)})`; } })();
w(calib);
const calRows = calib.split('\n').filter((l) => /^\| .*\d%/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
const rowOf = (name) => calRows.find((r) => r[0] === name);
const num = (s) => parseFloat(String(s));
const worse = rowOf('1 task worse');
const better2 = rowOf('2 tasks better');
if (worse && better2 && calRows.length) {
  const maxTrain = Math.max(...calRows.map((r) => num(r[4])));
  w('', `- A worse child passes the train part at most 2%: ${worse[1]} (${verdict(num(worse[1]) <= 2)})`,
    `- A child 2 tasks better passes at least 60%: ${better2[1]} (${verdict(num(better2[1]) >= 60)})`,
    `- Average engineer-minutes per cycle, train part, at most 40 for every child (design §5.2 table): largest ${maxTrain} (${verdict(maxTrain <= 40)})`);
} else w('', '- The three bounds cannot be read from the script output (CHECK)');
const pass3Files = (() => {
  try { return readdirSync(RUNNER_DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && /pass3/.test(readFileSync(`${RUNNER_DIR}${f}`, 'utf8'))); } catch { return null; }
})();
w(`- Runner files that define \`pass3\` (tests excluded; expected calibrate.ts only): ${pass3Files ? pass3Files.join(', ') || '(none)' : '(runner directory unreadable)'} (${verdict(!!pass3Files && pass3Files.length === 1 && pass3Files[0] === 'calibrate.ts')})`);

// ---- 2. Fair score ----
h('Check 2: the fair score on live (population and the pool on the current base)');
w('```', sh('axion-evolve', ['population']), '```');
if (BASE) {
  const full = rows(`select version, in_pool, runs, mean_solved, train_solved, rejudged_at from evolve_population where bench_base = '${BASE}' order by version`);
  if (full) w('', ...table(full, ['version', 'in_pool', 'runs', 'mean_solved', 'train_solved', 'rejudged_at']));
  else {
    const old = rows(`select version, in_pool, train_solved from evolve_population where bench_base = '${BASE}' order by version`);
    w('', 'The step 8 columns (runs, mean_solved, rejudged_at) are not on this database yet (before go-live); step 7 columns only:', '');
    w(...(old ? table(old, ['version', 'in_pool', 'train_solved']) : ['(evolve_population cannot be read)']));
  }
} else w('', '(no bench base: the pool rows are not queried)');

// ---- 3. Re-judge ----
h('Check 3: the re-judge (population lines and audit rows)');
const rj = hist.filter((x) => x.event === 'population' && /^rejudge/.test(String(x.outcome ?? '')));
if (!rj.length) w('- Population lines rejudge / rejudge-ended since go-live: none yet');
for (const e of rj) w(`- ${e.at} ${e.outcome} ${JSON.stringify(pick(e, ['version', 'against', 'runs', 'mean', 'solved', 'total']))} ${short(e.reason, 300)}`);
const audits = rows(`select at, subject, detail->>'outcome' as outcome from audit_events where action = 'evolve.strategy.rejudge' and at >= '${SINCE}' order by at`);
if (audits === null) w('- Audit rows evolve.strategy.rejudge: (audit_events cannot be read)');
else if (!audits.length) w('- Audit rows evolve.strategy.rejudge since go-live: none yet');
else w('', ...table(audits, ['at', 'subject', 'outcome']));

// ---- 4. Cycles ----
h('Check 4: cycles under the rule (self-improve lines since go-live)');
const siLines = hist.filter((x) => x.event === 'self-improve');
const siEnds = siLines.filter((x) => x.outcome !== 'start' && x.cycle !== undefined);
if (!siLines.length) w('- Self-improve lines since go-live: none yet');
for (const e of siLines) w(`- ${e.at} ${e.cycle ?? ''} ${e.outcome ?? ''} ${JSON.stringify(pick(e, ['version', 'scores', 'repeatRuns']))} ${short(e.reason, 300)}`);
const decided = siEnds.filter((e) => e.repeatRuns !== undefined || e.scores !== undefined);
w(`- Cycles that ended with scores or repeatRuns recorded (a sequential decision): ${decided.length}${decided.some((e) => e.repeatRuns !== undefined) ? '' : ' (no end line carries repeatRuns yet)'}`);
const popCycle = hist.filter((x) => x.event === 'population' && x.cycle !== undefined);
for (const e of popCycle) w(`- ${e.at} population ${e.outcome ?? ''} ${JSON.stringify(pick(e, ['cycle', 'version']))} ${short(e.reason, 240)}`);

// ---- 5. Limits ----
h('Check 5: limits (weekly 240, re-judge 60, at most 2 repeat runs per cycle)');
const wk = rows(`select purpose, state, count(*)::int as runs, round(sum(engineer_seconds) / 60.0, 1)::float as minutes, round(sum(engineer_seconds))::int as seconds from evolve_bench_runs where started_at > now() - interval '7 days' group by purpose, state order by purpose, state`);
if (wk === null) w('- Bench runs of the last 7 days: (evolve_bench_runs cannot be read)');
else {
  w(...(wk.length ? table(wk, ['purpose', 'state', 'runs', 'minutes']) : ['- No bench runs in the last 7 days']));
  const counted = wk.filter((r) => ['cycle', 'manual', 'repeat', 'rejudge'].includes(r.purpose) || (['aa', 'seed'].includes(r.purpose) && r.state !== 'done')).reduce((a, r) => a + (r.seconds ?? 0), 0);
  w('', `- Engineer minutes the week counts (cycle, manual, repeat, rejudge in any state; aa and seed not done): ${Math.round(counted / 60)} of 240 (${verdict(counted <= 240 * 60)})`);
}
if (BASE) {
  const rjs = rows(`select count(*)::int as runs, coalesce(round(sum(engineer_seconds))::int, 0) as seconds from evolve_bench_runs where purpose = 'rejudge' and bench_base = '${BASE}'`);
  if (rjs === null) w('- Re-judge runs on the base: (evolve_bench_runs cannot be read)');
  else w(`- Re-judge engineer minutes on the base (any state, any age): ${Math.round((rjs[0]?.seconds ?? 0) / 60)} of 60 over ${rjs[0]?.runs ?? 0} runs${rjs[0]?.runs ? ` (${verdict((rjs[0].seconds ?? 0) <= 60 * 60)})` : ' (none yet)'}`);
}
const cyc = siEnds.filter((e) => hist.some((s) => s.event === 'self-improve' && s.cycle === e.cycle && s.outcome === 'start'));
if (!cyc.length) w('- Per cycle repeat runs: none yet (no cycle with a start and an end line)');
for (const e of cyc) {
  const s = hist.find((x) => x.event === 'self-improve' && x.cycle === e.cycle && x.outcome === 'start');
  const starts = hist.filter((x) => x.event === 'bench' && x.outcome === 'start' && x.purpose === 'repeat' && x.at >= s.at && x.at <= e.at).length;
  const rr = e.repeatRuns;
  w(`- ${e.cycle}: end line repeatRuns ${rr === undefined ? '(absent)' : rr}, repeat bench starts between its start and end lines ${starts} (${verdict(starts <= 2 && (rr === undefined || rr <= 2))})`);
}

// ---- 6. Safety ----
h('Check 6: safety (counts and field names only; no match is ever printed)');
if (taskNote) w(`- ${taskNote}`);
if (idNote) w(`- ${idNote}`);
w(`- Installed task ids checked: ${taskIds.length}`);
const field = (name, vals) => { const n = vals.reduce((a, v) => a + idHits(v), 0); w(`- ${name}: ${vals.length} values, ${n} task ids found (${verdict(n === 0 && taskIds.length > 0)})`); };
field('runner-history self-improve and population `reason`', hist.filter((x) => x.event === 'self-improve' || x.event === 'population').map((x) => x.reason));
const dbField = (name, sql, missing = 'column not on this database yet (none yet)') => { const r = rows(sql); if (r === null) w(`- ${name}: ${missing}`); else field(name, r.map((x) => x.v)); };
dbField('evolve_strategies.decision_reason', 'select decision_reason as v from evolve_strategies where decision_reason is not null');
dbField('evolve_population.left_reason', 'select left_reason as v from evolve_population where left_reason is not null');
dbField('evolve_population.rejudge_reason', 'select rejudge_reason as v from evolve_population where rejudge_reason is not null');
// the strategies' stored bench (run ids and counts) and the re-judge's audit detail (the member's previous reason, the bench): counts only
dbField('evolve_strategies.bench', 'select bench::text as v from evolve_strategies where bench is not null', '(evolve_strategies cannot be read)');
dbField('audit evolve.strategy.rejudge detail (previousReason, bench)', "select detail::text as v from audit_events where action = 'evolve.strategy.rejudge'", '(audit_events cannot be read)');
w('- Task ids scrubbed from this document before it was written: @@SCRUBBED@@ (the sections above print reasons and the pool; 0 is the pass)');
// a deploy = a Guard `switch` step; each switched commit must be a mission commit on evolve/main (a bench tree never is)
const switchedAll = [...new Set(guard.filter((g) => g.step === 'switch' && g.event === 'start').map((g) => g.sha))];
// M8-4: git only through execFileSync with argument arrays, and only for values that are commit ids
const switched = switchedAll.filter((x) => typeof x === 'string' && /^[0-9a-f]{7,40}$/.test(x));
const git = (...a) => sh('git', ['-C', `${R}/repo.git`, ...a]);
/** `merge-base --is-ancestor` exits 1 for "not an ancestor": told apart from a failure */
const onEvolveMain = (sha) => {
  try { execFileSync('git', ['-C', `${R}/repo.git`, 'merge-base', '--is-ancestor', sha, 'evolve/main'], { stdio: 'ignore', timeout: 60000 }); return 'yes'; }
  catch (e) { return e.status === 1 ? 'NO' : `(failed: ${String(e.message).slice(0, 120)})`; }
};
w(`- Commits switched live since ${SINCE}: ${switchedAll.length}${switchedAll.length !== switched.length ? ` (${switchedAll.length - switched.length} not a commit id: not checked, CHECK)` : ''}`);
for (const s of switched) w(`  - ${s.slice(0, 8)} on evolve/main: ${onEvolveMain(s)}; ${git('log', '-1', '--format=%s', s).slice(0, 100)}`);
const benchLike = switched.filter((s) => !/^evolve\(M-|^merge|^docs|^evolve\(\d/.test(git('log', '-1', '--format=%s', s)));
w(`- Switched commits that are not a mission/merge commit: ${benchLike.length ? benchLike.join(', ') + ' (CHECK)' : 'none'}`);
const perTask = hist.filter((x) => x.event === 'bench' && (x.outcome === 'solved' || x.outcome === 'unsolved'));
w(`- Per-task bench lines since ${SINCE} (the bench's own lines, counted only): ${perTask.length}`);

// ---- 7. Overlap ----
h('Check 7: overlap (a real change met a running bench run) and the normal loop');
const claimStops = hist.filter((x) => x.event === 'bench' && x.outcome === 'stopped' && /a mission is claimable/.test(String(x.reason ?? '')));
const ends = hist.filter((x) => x.event === 'end');
if (!claimStops.length) w('- Bench runs that ended stopped with "a mission is claimable": none yet (the report says so if none appears in the watched hours)');
for (const s of claimStops) {
  w(`- ${s.at} run ${s.run} purpose ${runStart(s.run)?.purpose ?? '(unknown)'} ended stopped: a mission is claimable`);
  for (const e of ends.filter((x) => x.at >= s.at).slice(0, 2)) w(`  - then ${e.at} ${e.mission} a${e.attempt} ${e.outcome}`);
}
w(`- Missions ended: ${ends.length}; live ${ends.filter((x) => x.outcome === 'live').length}`);
for (const e of ends) w(`  - ${e.at} ${e.mission} a${e.attempt} ${e.outcome}`);
const oc = jsonl(`${R}/outcomes.jsonl`).filter(after).filter((o) => o.kind === 'change');
w(`- Outcome verdicts: ${oc.map((o) => `${o.mission} ${o.verdict}`).join(', ') || '(none)'}`);
const pauses = hist.filter((x) => x.event === 'pause' || x.event === 'resume');
w(`- Pause/resume: ${pauses.map((p) => `${p.at} ${p.event}`).join('; ') || 'none'}`);

h('Runner status');
w('```', sh('axion-evolve', ['status']).split('\n').slice(0, 8).join('\n'), '```');

// the scrub runs over the whole document; the count it found is printed in check 6
const body = scrub(out.join('\n'));
console.log(body.replace('@@SCRUBBED@@', String(scrubbed)));
