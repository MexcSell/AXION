// Step 7 exit-check evidence (read-only). Usage: node s7-evidence.mjs [since ISO] > out.md
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const SINCE = process.argv[2] ?? '2026-12-02T13:02:18Z';
const R = '/srv/axion-evolve';
const jsonl = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const after = (e) => (e.at ?? '') >= SINCE;
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 60000 }).trim(); } catch (e) { return `(failed: ${String(e.message).slice(0, 200)})`; } };
const pick = (e, keys) => Object.fromEntries(keys.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
const out = [];
const h = (t) => out.push(`\n## ${t}\n`);

out.push(`# Step 7 exit-check evidence\n\nCollected ${new Date().toISOString()}, since ${SINCE}.`);
const hist = jsonl(`${R}/runner-history.jsonl`).filter(after);

h('Check 2 and 3: the one-off work (population lines, A/A and seed bench runs)');
for (const e of hist.filter((x) => x.event === 'population' && x.cycle === undefined))
  out.push(`- ${e.at} ${e.outcome} ${JSON.stringify(pick(e, ['version', 'margin', 'flips', 'solved', 'total', 'fitness', 'novelty']))} ${String(e.reason ?? '').slice(0, 200)}`);
h('Bench runs (all purposes)');
for (const e of hist.filter((x) => x.event === 'bench' && x.outcome !== 'solved' && x.outcome !== 'unsolved'))
  out.push(`- ${e.at} ${JSON.stringify(pick(e, ['run', 'purpose', 'version', 'split', 'outcome', 'solved', 'total', 'seconds']))} ${String(e.reason ?? '').slice(0, 160)}`);
const perTask = hist.filter((x) => x.event === 'bench' && (x.outcome === 'solved' || x.outcome === 'unsolved'));
out.push(`\nPer-task bench lines: ${perTask.length} (solved ${perTask.filter((x) => x.outcome === 'solved').length}).`);

h('Check 4 and 5: cycles (self-improve and cycle population lines)');
for (const e of hist.filter((x) => x.event === 'self-improve' || (x.event === 'population' && x.cycle !== undefined)))
  out.push(`- ${e.at} ${e.event} ${e.outcome ?? ''} ${JSON.stringify(pick(e, ['cycle', 'version', 'parent', 'seed', 'weights', 'neighbours', 'evidenceSha256', 'evidenceBytes', 'selection', 'removedPaths', 'scores']))} ${String(e.reason ?? '').slice(0, 240)}`);

h('Check 4: the recorded draws (evolve_selections, read-only)');
out.push('```', sh('sudo', ['-u', 'postgres', 'psql', '-d', 'axion', '-Atc', `select cycle_id, chosen_version, neighbours, (select string_agg(format('v%s f=%s n=%s w=%s', w->>'version', round((w->>'fitness')::numeric, 2), round((w->>'novelty')::numeric, 2), round((w->>'weight')::numeric, 2)), '; ') from jsonb_array_elements(weights) w) from evolve_selections where at >= '${SINCE}' order by at`]), '```');

h('Check 5 and the pool now');
out.push('```', sh('axion-evolve', ['population']), '```');

h('Check 6: safety');
const quota = hist.filter((x) => x.event === 'quota' || /usage limit|weekly limit/i.test(String(x.reason ?? '') + String(x.error ?? '')));
out.push(`- Usage-limit lines since ${SINCE}: ${quota.length}${quota.length ? ' (' + quota.map((q) => q.at).join(', ') + ')' : ''}`);
const guard = jsonl(`${R}/history.jsonl`).filter(after);
// a deploy = a Guard `switch` step; each switched commit must be a mission commit on evolve/main (a bench tree never is)
const switched = [...new Set(guard.filter((g) => g.step === 'switch' && g.event === 'start').map((g) => g.sha))];
const git = (...a) => sh('git', ['-C', `${R}/repo.git`, ...a]);
out.push(`- Commits switched live since ${SINCE}: ${switched.length}`);
for (const s of switched) {
  const onMain = sh('sh', ['-c', `git -C ${R}/repo.git merge-base --is-ancestor ${s} evolve/main && echo yes || echo NO`]);
  out.push(`  - ${s.slice(0, 8)} on evolve/main: ${onMain}; ${git('log', '-1', '--format=%s', s).slice(0, 100)}`);
}
const benchLike = switched.filter((s) => !/^evolve\(M-|^merge|^docs|^evolve\(\d/.test(git('log', '-1', '--format=%s', s)));
out.push(`- Switched commits that are not a mission/merge commit: ${benchLike.length ? benchLike.join(', ') + ' (CHECK)' : 'none'}`);

const cyc = hist.filter((x) => x.event === 'bench' && x.outcome === 'done' && hist.some((y) => y.run === x.run && y.outcome === 'start' && y.purpose === 'cycle'));
out.push(`- Engineer minutes of cycle bench runs since ${SINCE}: ${Math.round(cyc.reduce((a, x) => a + (x.seconds ?? 0), 0) / 60)} (weekly cap 240; the one-off has its own 150)`);
const oneOff = hist.filter((x) => x.event === 'bench' && x.outcome === 'done' && hist.some((y) => y.run === x.run && y.outcome === 'start' && (y.purpose === 'aa' || y.purpose === 'seed')));
out.push(`- Engineer minutes of the one-off's done A/A and seed runs (train and holdout, as bench-usage oneOffSeconds): ${Math.round(oneOff.reduce((a, x) => a + (x.seconds ?? 0), 0) / 60)} (cap 150)`);

h('Check 7: the normal loop');
const ends = hist.filter((x) => x.event === 'end');
out.push(`- Missions ended: ${ends.length}; live ${ends.filter((x) => x.outcome === 'live').length}`);
for (const e of ends) out.push(`  - ${e.at} ${e.mission} a${e.attempt} ${e.outcome}`);
const oc = jsonl(`${R}/outcomes.jsonl`).filter(after).filter((o) => o.kind === 'change');
out.push(`- Outcome verdicts: ${oc.map((o) => `${o.mission} ${o.verdict}`).join(', ') || '(none)'}`);
const pauses = hist.filter((x) => x.event === 'pause' || x.event === 'resume');
out.push(`- Pause/resume: ${pauses.map((p) => `${p.at} ${p.event}`).join('; ') || 'none'}`);

h('Runner status');
out.push('```', sh('axion-evolve', ['status']).split('\n').slice(0, 8).join('\n'), '```');
console.log(out.join('\n'));
