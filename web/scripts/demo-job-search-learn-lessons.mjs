// Job Search (web/src/store/jobs.ts): a tick's 'Learned: …' step can show all three lessons. The lesson was picked with
// Math.floor(r * 10) % 3, but only rolls r >= .8 log a lesson, so the index was only 2 or 0 and 'filters reset after
// login' never appeared. The exported learnLesson(r) now splits [.8, 1) into three equal parts, one per lesson.
// 1. learnLesson() for rolls across [.8, 1): each third of the range gives a different lesson, all three come back.
// 2. tick() with stubbed time windows whose rolls are < .55, in [.55, .8), and in each third of [.8, 1): only rolls
//    >= .8 log a 'Learned: …' step, and its text is the lesson for that roll.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-learn-lessons.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const LESSONS = ['this site lazy-loads more jobs on scroll', 'filters reset after login', 'remote filter is in the second menu'];

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // 1. the picker
  const pick = await p.evaluate(async () => {
    const mod = await import('/src/store/jobs.ts');
    if (typeof mod.learnLesson !== 'function') return { error: 'learnLesson is not exported' };
    const parts = [[.8, .81, .83, .85, .86], [.87, .88, .9, .92, .93], [.94, .95, .97, .99, .9999]];
    return { lessons: mod.LEARN_LESSONS ? [...mod.LEARN_LESSONS] : null, parts: parts.map((rs) => rs.map((r) => mod.learnLesson(r))) };
  }).catch((e) => ({ error: String(e) }));
  check('the lesson picker ran', !pick.error, pick.error ?? '');
  if (!pick.error) {
    check('the three lessons are the expected texts', JSON.stringify(pick.lessons) === JSON.stringify(LESSONS), JSON.stringify(pick.lessons));
    pick.parts.forEach((got, i) => check(`every roll in part ${i + 1} of [.8, 1) gives “${LESSONS[i]}”`, got.every((t) => t === LESSONS[i]), JSON.stringify(got)));
    const all = new Set(pick.parts.flat());
    check('all three lessons come back across [.8, 1)', LESSONS.every((t) => all.has(t)) && all.size === 3, JSON.stringify([...all]));
  }

  // 2. tick with stubbed rolls (time windows chosen so the seeded roll falls in each range)
  const res = await p.evaluate(async () => {
    const { useJobs, learnLesson } = await import('/src/store/jobs.ts');
    const { seeded } = await import('/src/data/agents.ts');
    const SITE = 's-upwork', PAGE = 3;
    if (!useJobs.getState().sites.some((x) => x.id === SITE)) return { error: 'site s-upwork is not in the store' };
    const ranges = { low: [0, .55], open: [.55, .8], learn0: [.8, .86], learn1: [.875, .925], learn2: [.94, 1] };
    const out = [];
    let bucket = Math.floor(Date.now() / 4000) + 10;
    for (const [name, [lo, hi]] of Object.entries(ranges)) {
      let t = 0, r = -1;
      for (let i = 0; i < 20000; i++, bucket++) {
        const x = seeded(SITE + 0 + ':' + bucket)();
        if (x >= lo && x < hi) { t = bucket * 4000; r = x; bucket++; break; }
      }
      if (!t) return { error: `no window found for ${name}` };
      // no jobs for the site (no drafting or open bid), last run long before this window (no page in the seed)
      useJobs.setState((s) => ({
        sites: s.sites.map((x) => (x.id === SITE ? { ...x, state: 'scanning', page: PAGE, lastRunAt: t - 60_000 } : x)),
        jobs: s.jobs.filter((j) => j.siteId !== SITE),
      }));
      const realNow = Date.now;
      try { Date.now = () => t; useJobs.getState().tick(SITE); } finally { Date.now = realNow; }
      const steps = useJobs.getState().steps.filter((x) => x.siteId === SITE && x.at === t).map((x) => ({ kind: x.kind, text: x.text }));
      out.push({ name, r, steps, expected: r >= .8 ? `Learned: ${learnLesson(r)} — shared with Homepage-01` : null });
    }
    return { out };
  }).catch((e) => ({ error: String(e) }));
  check('the tick test ran', !res.error, res.error ?? '');
  if (!res.error) {
    const seen = new Set();
    for (const { name, r, steps, expected } of res.out) {
      const learned = steps.filter((x) => x.kind === 'learn' || x.text.startsWith('Learned: '));
      if (r < .8) {
        check(`tick with roll ${r.toFixed(3)} (${name}) logs no 'Learned: …' step`, steps.length > 0 && learned.length === 0, JSON.stringify(steps));
        if (name === 'open') check(`tick with roll ${r.toFixed(3)} opens the next results page`, steps.length === 1 && steps[0].kind === 'open' && steps[0].text === 'Opened results page 4', JSON.stringify(steps));
      } else {
        check(`tick with roll ${r.toFixed(3)} (${name}) logs one 'Learned: …' step with the lesson for that roll`, steps.length === 1 && learned.length === 1 && steps[0].text === expected, JSON.stringify(steps));
        const lesson = LESSONS[Number(name.slice(-1))];
        check(`tick with roll ${r.toFixed(3)} learned “${lesson}”`, steps[0]?.text === `Learned: ${lesson} — shared with Homepage-01`, JSON.stringify(steps));
        if (steps[0]) seen.add(steps[0].text);
      }
    }
    check('ticks logged all three lessons', seen.size === 3, JSON.stringify([...seen]));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
