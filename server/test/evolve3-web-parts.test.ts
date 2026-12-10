import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
// the web has no test runner of its own: its pure parts render here with the react and react-dom the web ships (no types from this side)
// @ts-ignore
import { createElement } from '../../web/node_modules/react/index.js';
// @ts-ignore
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js';
// @ts-ignore the server's tsconfig has no jsx setting (it is a protected file); vitest compiles the files with the web's
import { LimitsForm, BenchForm, PauseCard, IdeasSwitch, limitErrors, limitsPatch, benchErrors, benchPatch, benchSavedText } from '../../web/src/features/evolution/EvolutionSettings.tsx';
// @ts-ignore
import { ScorecardView, ofLimit, ChangesList, ThumbButtons, OriginBadge, MissionOriginByline, addedByLabel, mergeVote, fmtDuration, fmtRate } from '../../web/src/features/evolution/Scorecard.tsx';
// @ts-ignore
import { EvolveReport, EVOLVE_STATE } from '../../web/src/features/mission/EvolveReport.tsx';
import { ROUTE_TABS, NAV } from '../../web/src/config/nav.ts';
import { SETTINGS_ICONS } from '../../web/src/config/settings-icons.ts';
import { EVOLVE_LIMITS, EVOLVE_LIMIT_MINS, EVOLVE_BENCH_CYCLES, EVOLVE_BENCH_WEEKLY, EVOLVE_PAUSE_REASON_MAX } from '../../shared/contracts/src/index.ts';
import type { EvolveSettings, EvolveRunnerStatus, EvolveScorecardDto, EvolveChangeDto } from '../../shared/contracts/src/index.ts';
import type { EvolveInfo } from '../../web/src/data/types.ts';

const html = (el: unknown): string => renderToStaticMarkup(el);
const settings = (o: Partial<EvolveSettings> = {}): EvolveSettings => ({
  changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false, pauseReason: null, updatedAt: null, updatedBy: null,
  selfImproveEnabled: false, benchCyclesPerDay: 1, benchWeeklyMinutes: 240, lastRollbackAt: null, attackerEnabled: false, outcomeEnabled: false, chatCheckEnabled: false, ...o,
});
const runner = (o: Partial<EvolveRunnerStatus> = {}): EvolveRunnerStatus => ({
  at: '2026-11-27T10:00:00.000Z', paused: null, quotaUntil: null, streak: 1, changesToday: 3,
  limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: ['server', 'evolve'], lastIdeaAt: null, ...o,
});
const noop = () => undefined;

describe('LimitsForm', () => {
  it('shows each value with "max <ceiling>"', () => {
    const out = html(createElement(LimitsForm, { value: settings(), limits: EVOLVE_LIMITS, onSave: noop, busy: false }));
    for (const k of ['changesPerDay', 'wallMinutes', 'engineerMinutes', 'rollbacksToPause'] as const) expect(out).toContain(`max ${EVOLVE_LIMITS[k].max}`);
    expect(out).toContain('value="12"');
    expect(out).toContain('value="45"');
    expect(out).toContain('value="30"');
    expect(out).toContain('value="2"');
    // nothing changed: Save is disabled (an empty patch is a 400)
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*(<svg.*?<\/svg>)?\s*Save/);
  });
  it('refuses 49 changes/day: Save is disabled and an error text shows', () => {
    const out = html(createElement(LimitsForm, { value: settings({ changesPerDay: 49 }), limits: EVOLVE_LIMITS, onSave: noop, busy: false }));
    expect(out).toContain('max 48');
    expect(out).toMatch(/role="alert"[^>]*>[^<]*whole number: 0 \(no limit\) or 1 to 48/);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*(<svg.*?<\/svg>)?\s*Save/);
  });
  it('limitErrors and limitsPatch: only changed fields are sent, never an empty patch', () => {
    const v = settings();
    expect(limitErrors({ changesPerDay: '49', wallMinutes: '45', engineerMinutes: '30', rollbacksToPause: '2' }, EVOLVE_LIMITS).changesPerDay).toBe('Changes per day must be a whole number: 0 (no limit) or 1 to 48.');
    expect(limitErrors({ changesPerDay: '2.5', wallMinutes: '9', engineerMinutes: '', rollbacksToPause: '3' }, EVOLVE_LIMITS)).toMatchObject({
      changesPerDay: expect.any(String), wallMinutes: expect.any(String), engineerMinutes: expect.any(String), rollbacksToPause: expect.any(String) });
    expect(limitErrors({ changesPerDay: '12', wallMinutes: '45', engineerMinutes: '30', rollbacksToPause: '2' }, EVOLVE_LIMITS)).toEqual({});
    expect(limitsPatch(v, { changesPerDay: '12', wallMinutes: '45', engineerMinutes: '30', rollbacksToPause: '2' })).toEqual({});
    expect(limitsPatch(v, { changesPerDay: '5', wallMinutes: '45', engineerMinutes: '30', rollbacksToPause: '1' })).toEqual({ changesPerDay: 5, rollbacksToPause: 1 });
  });
});

describe('step 9: 0 = no limit in the limits form', () => {
  const draft = (o: Record<string, string> = {}) => ({ changesPerDay: '12', wallMinutes: '45', engineerMinutes: '30', rollbacksToPause: '2', ...o });
  it('0 is valid for every limit; the old lowest non-zero value stays the lowest; the old ceiling stays the ceiling', () => {
    expect(limitErrors(draft({ changesPerDay: '0', wallMinutes: '0', engineerMinutes: '0', rollbacksToPause: '0' }), EVOLVE_LIMITS)).toEqual({});
    for (const k of ['changesPerDay', 'wallMinutes', 'engineerMinutes', 'rollbacksToPause'] as const) {
      const min = EVOLVE_LIMIT_MINS[k];
      expect(limitErrors(draft({ [k]: String(min) }), EVOLVE_LIMITS)).toEqual({});
      if (min > 1) expect(limitErrors(draft({ [k]: String(min - 1) }), EVOLVE_LIMITS)[k], `${k} ${min - 1}`).toBeTruthy();
      expect(limitErrors(draft({ [k]: String(EVOLVE_LIMITS[k].max + 1) }), EVOLVE_LIMITS)[k], k).toContain(`0 (no limit) or ${min} to ${EVOLVE_LIMITS[k].max}`);
      expect(limitErrors(draft({ [k]: '-1' }), EVOLVE_LIMITS)[k]).toBeTruthy();
    }
    expect(limitErrors(draft({ wallMinutes: '9' }), EVOLVE_LIMITS).wallMinutes).toBe('Time per change must be a whole number: 0 (no limit) or 10 to 45.');
    expect(limitErrors(draft({ engineerMinutes: '4' }), EVOLVE_LIMITS).engineerMinutes).toMatch(/0 \(no limit\) or 5 to 30/);
    expect(limitErrors(draft({ rollbacksToPause: '3' }), EVOLVE_LIMITS).rollbacksToPause).toMatch(/0 \(no limit\) or 1 to 2/);
  });
  it('a stored 0 renders as 0 with a plain hint beside every label; the inputs accept 0', () => {
    const out = html(createElement(LimitsForm, { value: settings({ changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0 }), limits: EVOLVE_LIMITS, onSave: noop, busy: false }));
    expect((out.match(/value="0"/g) ?? []).length).toBe(4);
    expect((out.match(/min="0"/g) ?? []).length).toBe(4);
    expect((out.match(/0 = no limit/g) ?? []).length).toBe(4);
    expect(out).toContain('0 = no limit: never pauses');
    expect(out).not.toContain('role="alert"');
  });
  it('limitsPatch sends 0 (it differs from the stored value) and does not send an unchanged 0', () => {
    expect(limitsPatch(settings(), draft({ changesPerDay: '0' }))).toEqual({ changesPerDay: 0 });
    expect(limitsPatch(settings({ wallMinutes: 0 }), draft({ wallMinutes: '0' }))).toEqual({});
    expect(limitsPatch(settings({ wallMinutes: 0 }), draft({ wallMinutes: '45' }))).toEqual({ wallMinutes: 45 });
  });
});

describe('step 9: the bench form (cycles 0..20, minutes per week)', () => {
  const bd = (o: Record<string, string> = {}) => ({ benchCyclesPerDay: '1', benchWeeklyMinutes: '240', ...o });
  it('cycles: 0..20 is valid (0 = no limit), 21 and 2.5 are not', () => {
    expect(EVOLVE_BENCH_CYCLES.max).toBe(20);
    for (const n of ['0', '1', '2', '20']) expect(benchErrors(bd({ benchCyclesPerDay: n })), n).toEqual({});
    expect(benchErrors(bd({ benchCyclesPerDay: '21' })).benchCyclesPerDay).toBe('Benchmark cycles per day must be a whole number from 0 (no limit) to 20.');
    expect(benchErrors(bd({ benchCyclesPerDay: '2.5' })).benchCyclesPerDay).toBeTruthy();
    expect(benchErrors(bd({ benchCyclesPerDay: '' })).benchCyclesPerDay).toBeTruthy();
  });
  it('minutes per week: 0 or min..max of the contract (120..10080 since step 14); below the minimum and above the maximum are refused', () => {
    for (const n of ['0', String(EVOLVE_BENCH_WEEKLY.min), '240', '10080']) expect(benchErrors(bd({ benchWeeklyMinutes: n })), n).toEqual({});
    for (const n of ['1', '59', '60', String(EVOLVE_BENCH_WEEKLY.min - 1), '10081', '-5', '']) expect(benchErrors(bd({ benchWeeklyMinutes: n })).benchWeeklyMinutes, n).toBeTruthy();
    expect(benchErrors(bd({ benchWeeklyMinutes: '30' })).benchWeeklyMinutes).toBe(`Bench minutes per week must be a whole number: 0 (no limit) or ${EVOLVE_BENCH_WEEKLY.min} to ${EVOLVE_BENCH_WEEKLY.max}.`);
  });
  it('the form shows both numbers as number fields (not 21 buttons), the hints and a disabled Save', () => {
    const out = html(createElement(BenchForm, { value: { benchCyclesPerDay: 1, benchWeeklyMinutes: 240 }, onSave: noop, busy: false }));
    expect(out).toContain('Benchmark cycles per day');
    expect(out).toContain('Bench minutes per week');
    expect(out).toContain('value="1"');
    expect(out).toContain('value="240"');
    expect(out).toContain('max 20');
    expect(out).toContain('max 10080');
    expect((out.match(/0 = no limit/g) ?? []).length).toBe(2);
    expect(out).not.toContain('role="radio"');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*(<svg.*?<\/svg>)?\s*Save/);
  });
  it('an invalid draft shows its error (stored 30 minutes), and a stored 0 shows 0', () => {
    expect(html(createElement(BenchForm, { value: { benchCyclesPerDay: 1, benchWeeklyMinutes: 30 }, onSave: noop }))).toMatch(new RegExp(`role="alert"[^>]*>[^<]*0 \\(no limit\\) or ${EVOLVE_BENCH_WEEKLY.min} to ${EVOLVE_BENCH_WEEKLY.max}`));
    const zero = html(createElement(BenchForm, { value: { benchCyclesPerDay: 0, benchWeeklyMinutes: 0 }, onSave: noop }));
    expect((zero.match(/value="0"/g) ?? []).length).toBe(2);
    expect(zero).not.toContain('role="alert"');
  });
  it('empty or invalid draft: the error shows and Revert is NOT disabled (the form is never stuck)', () => {
    // a stored value the form cannot accept (30 minutes) opens with an error: Save disabled, Revert enabled
    const bad = html(createElement(BenchForm, { value: { benchCyclesPerDay: 1, benchWeeklyMinutes: 30 }, onSave: noop }));
    expect(bad).toMatch(/role="alert"/);
    expect(bad).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*Revert/);
    expect(bad).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*(<svg.*?<\/svg>)?\s*Save/);
    // a clean, unchanged form: both disabled
    const clean = html(createElement(BenchForm, { value: { benchCyclesPerDay: 1, benchWeeklyMinutes: 240 }, onSave: noop }));
    expect(clean).toMatch(/<button[^>]*disabled=""[^>]*>\s*Revert/);
    // the empty box is ignored by the patch (so "changed" is false) yet invalid
    expect(benchPatch({ benchCyclesPerDay: 1, benchWeeklyMinutes: 240 }, bd({ benchCyclesPerDay: '' }))).toEqual({});
    expect(benchErrors(bd({ benchCyclesPerDay: '' })).benchCyclesPerDay).toBeTruthy();
  });
  it('benchPatch sends only what changed; the toast says "no limit" for 0', () => {
    const v = { benchCyclesPerDay: 1, benchWeeklyMinutes: 240 };
    expect(benchPatch(v, bd())).toEqual({});
    expect(benchPatch(v, bd({ benchCyclesPerDay: '0' }))).toEqual({ benchCyclesPerDay: 0 });
    expect(benchPatch(v, bd({ benchWeeklyMinutes: '0', benchCyclesPerDay: '20' }))).toEqual({ benchCyclesPerDay: 20, benchWeeklyMinutes: 0 });
    expect(benchSavedText({ benchCyclesPerDay: 0 })).toBe('Benchmark cycles: no limit');
    expect(benchSavedText({ benchCyclesPerDay: 3 })).toBe('Benchmark cycles: 3 a day');
    expect(benchSavedText({ benchWeeklyMinutes: 0 })).toBe('Bench minutes per week: no limit');
    expect(benchSavedText({ benchWeeklyMinutes: 600 })).toBe('Bench minutes per week: 600');
  });
});

describe('PauseCard', () => {
  const NOTE = 'Pause stops the runner before its next step. A change already handed to the Guard finishes its deploy (it is never cut off mid-switch); nothing new starts.';
  it('paused shows the reason and Resume', () => {
    const out = html(createElement(PauseCard, { settings: settings({ paused: true, pauseReason: 'Checking the last rollback' }), runner: runner(), onPause: noop, onResume: noop }));
    expect(out).toContain('Checking the last rollback');
    expect(out).toContain('Resume');
    expect(out).not.toContain('placeholder=');
  });
  it('not paused shows the Pause note copy exactly; Pause needs a reason', () => {
    const out = html(createElement(PauseCard, { settings: settings(), runner: runner(), onPause: noop, onResume: noop }));
    expect(out).toContain(NOTE);
    expect(out).not.toContain('Resume');
    expect(out).toContain(`maxLength="${EVOLVE_PAUSE_REASON_MAX}"`);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*(<svg.*?<\/svg>)?\s*Pause/);
  });
  it('a runner paused by something else (host file, quota) is said, with its reason', () => {
    const out = html(createElement(PauseCard, { settings: settings(), runner: runner({ paused: 'quota until 12:00' }), onPause: noop, onResume: noop }));
    expect(out).toContain('quota until 12:00');
  });
});

describe('IdeasSwitch', () => {
  it('is a switch reflecting the value', () => {
    expect(html(createElement(IdeasSwitch, { value: true, onChange: noop }))).toContain('aria-checked="true"');
    expect(html(createElement(IdeasSwitch, { value: false, onChange: noop }))).toContain('aria-checked="false"');
  });
});

const day = (i: number) => new Date(Date.UTC(2026, 10, 14 + i)).toISOString().slice(0, 10);
const change = (o: Partial<EvolveChangeDto> = {}): EvolveChangeDto => ({
  commit: 'a'.repeat(40), at: '2026-11-27T09:00:00.000Z', outcome: 'live', failedStep: null, mission: 'M-140', title: 'Denser list', owner: 'Mina', origin: 'owner',
  testsPassed: 4800, rollbackSeconds: null, thumb: null, revert: null, canVote: true, attack: null, outcomeCheck: null, ...o,
});
const card = (o: Partial<EvolveScorecardDto> = {}): EvolveScorecardDto => ({
  days: 14, perDay: Array.from({ length: 14 }, (_, i) => ({ day: day(i), live: i % 3, rolledBack: i % 5 === 0 ? 1 : 0, rejected: 0, needsOwner: 0 })),
  rollback: { count: 2, medianS: 130, maxS: 200 }, tests: [{ at: '2026-11-26T10:00:00.000Z', passed: 4700 }, { at: '2026-11-27T10:00:00.000Z', passed: 4800 }],
  liveRate7d: 0.6, thumbs: { up: 3, down: 1 }, changes: [change()], runner: runner(), ...o,
});

describe('ScorecardView', () => {
  it('14 day rows; liveRate as "60 %"; median rollback "2 min 10 s"', () => {
    const out = html(createElement(ScorecardView, { data: card() }));
    expect((out.match(/data-day="/g) ?? []).length).toBe(14);
    expect(out).toContain('60 %');
    expect(out).toContain('2 min 10 s');
    expect(out).toContain('<svg');
    expect(out).toContain('server, evolve');
  });
  it('no runner → "runner has not reported yet"; no rate and no rollback → dashes', () => {
    const out = html(createElement(ScorecardView, { data: card({ runner: null, liveRate7d: null, rollback: { count: 0, medianS: null, maxS: null } }) }));
    expect(out).toContain('runner has not reported yet');
    expect(out).not.toContain(' %');
    expect(out).toContain('—');
  });
  it('formatters', () => {
    expect(fmtDuration(130)).toBe('2 min 10 s');
    expect(fmtDuration(45)).toBe('45 s');
    expect(fmtDuration(120)).toBe('2 min');
    expect(fmtDuration(3900)).toBe('1 h 5 min');
    expect(fmtDuration(null)).toBe('—');
    expect(fmtRate(0.6)).toBe('60 %');
    expect(fmtRate(null)).toBe('—');
  });
  it('the runner card: paused reason, quota, streak and changes today against the limit', () => {
    const out = html(createElement(ScorecardView, { data: card({ runner: runner({ paused: 'Settings: checking', quotaUntil: '2026-11-27T12:00:00.000Z', streak: 2, changesToday: 5 }) }) }));
    expect(out).toContain('Settings: checking');
    expect(out).toContain('5 of 12');
    expect(out).toContain('2 of 2');
  });
  it('step 9: a limit of 0 reads "N (no limit)", never "of 0" or "of no limit"', () => {
    const out = html(createElement(ScorecardView, { data: card({ runner: runner({ streak: 4, changesToday: 17, limits: { changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, ideasEnabled: false } }) }) }));
    expect(out).toContain('4 (no limit)');
    expect(out).toContain('17 (no limit)');
    expect(out).not.toMatch(/of 0\b/);
    expect(out).not.toContain('of no limit');
    expect(ofLimit(3, 12)).toBe('3 of 12');
    expect(ofLimit(0, 0)).toBe('0 (no limit)');
  });
});

describe('ThumbButtons', () => {
  it('only when canVote', () => {
    expect(html(createElement(ThumbButtons, { change: change({ canVote: false }), onVote: noop }))).toBe('');
    const out = html(createElement(ThumbButtons, { change: change(), onVote: noop }));
    expect(out).toContain('aria-label="Thumbs up"');
    expect(out).toContain('aria-label="Thumbs down"');
    expect(out).toContain('Thumbs down asks the runner to undo this change: it makes a revert change that goes through the same checks. Cancel the revert mission to stop it.');
  });
  it('pressed state from thumb', () => {
    const up = html(createElement(ThumbButtons, { change: change({ thumb: 'up' }), onVote: noop }));
    expect(up).toMatch(/aria-label="Thumbs up"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Thumbs up"/);
    expect(up).toMatch(/aria-label="Thumbs down"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*aria-label="Thumbs down"/);
    const down = html(createElement(ThumbButtons, { change: change({ thumb: 'down' }), onVote: noop }));
    expect(down).toMatch(/aria-label="Thumbs down"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Thumbs down"/);
  });
  it('a down vote with a revert shows "Revert requested as M-…"', () => {
    const out = html(createElement(ThumbButtons, { change: change({ thumb: 'down', revert: { mission: 'M-150', by: 'thumbs', state: null } }), onVote: noop }));
    expect(out).toContain('Revert requested as M-150');
  });
});

describe('ChangesList', () => {
  it('rows with origin badge, outcome chip, short commit and a mission link; thumbs only where canVote', () => {
    const out = html(createElement(ChangesList, { changes: [change(), change({ commit: 'b'.repeat(40), mission: 'M-141', outcome: 'rolled_back', canVote: false, origin: 'idea' })], onVote: noop }));
    expect(out).toContain('Owner request');
    expect(out).toContain('Idea by GM · owner Mina');
    expect(out).toContain(' aaaaaaa</code>');
    expect(out).not.toMatch(/>[^<]*a{8}/); // the short commit, not the full sha, is the text
    expect(out).toContain('href="/missions/M-141"');
    expect(out).toContain('Rolled back');
    expect((out.match(/aria-label="Thumbs up"/g) ?? []).length).toBe(1);
  });
  it('empty list says so', () => expect(html(createElement(ChangesList, { changes: [], onVote: noop }))).toContain('No changes yet'));
});

describe('OriginBadge', () => {
  it('copy for owner, idea, revert', () => {
    expect(html(createElement(OriginBadge, { origin: 'owner', owner: 'Mina' }))).toContain('Owner request');
    expect(html(createElement(OriginBadge, { origin: null, owner: 'Mina' }))).toContain('Owner request');
    expect(html(createElement(OriginBadge, { origin: 'idea', owner: 'Mina' }))).toContain('Idea by GM · owner Mina');
    expect(html(createElement(OriginBadge, { origin: 'idea', owner: null }))).toContain('Idea by GM');
    expect(html(createElement(OriginBadge, { origin: 'revert', owner: 'Mina', revertOf: 'M-140' }))).toContain('Revert of M-140');
  });
});

describe('EvolveReport', () => {
  const base: EvolveInfo = { state: 'live', attempt: 1, updatedAt: '2026-11-27T10:00:00.000Z' };
  it('noop state label "Nothing to do"', () => {
    expect(EVOLVE_STATE.noop.label).toBe('Nothing to do');
    expect(html(createElement(EvolveReport, { evolve: { ...base, state: 'noop' }, view: 'results' }))).toContain('Nothing to do');
  });
  it('an idea mission shows "Idea by GM" and its check', () => {
    const idea = { title: 'Denser list', goal: 'g', check: 'The list shows 12 rows without scrolling', area: ['web'], why: 'w' };
    const out = html(createElement(EvolveReport, { evolve: base, view: 'results', origin: 'idea', idea, owner: 'Mina' }));
    expect(out).toContain('Idea by GM');
    expect(out).toContain('The list shows 12 rows without scrolling');
  });
  it('a revert mission shows what it undoes; no origin shows no badge text for an idea', () => {
    const out = html(createElement(EvolveReport, { evolve: base, view: 'results', origin: 'revert', revertOf: { mission: 'M-140', commit: 'a'.repeat(40) } }));
    expect(out).toContain('Revert of M-140');
    expect(html(createElement(EvolveReport, { evolve: base, view: 'results' }))).not.toContain('Idea by GM');
  });
});

describe('Settings and nav', () => {
  it('ROUTE_TABS.settings contains Evolution and SETTINGS_ICONS has one icon per tab (10)', () => {
    expect(ROUTE_TABS.settings).toContain('Evolution');
    expect(ROUTE_TABS.settings.indexOf('Evolution')).toBe(ROUTE_TABS.settings.indexOf('AI Chat') + 1);
    expect(ROUTE_TABS.settings.length).toBe(10);
    expect(SETTINGS_ICONS.length).toBe(ROUTE_TABS.settings.length);
    expect(ROUTE_TABS.evolve).toEqual(['Scorecard', 'Changes', 'Chat quality', 'Steps']);
    const n = NAV.find((x) => x.key === 'evolve');
    expect(n).toMatchObject({ label: 'Evolution', path: '/evolve', shown: false, note: 'What AXION changed in itself, its scorecard and thumbs' });
  });
});

// S3-R12 (I2): the owner's only shell-free kill switch (Settings › Evolution: Pause) and the Evolution page are mounted from
// two unprotected files. These source pins (this file is modify:-protected once live and runs in the Guard's checks) make an
// auto-live change that drops either mount fail the Guard. Comments are stripped first, so a commented-out mount does not pass.
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** the identifier a module's default export or named export `name` is bound to (static import or React.lazy), or null */
function boundTo(src: string, module: string, name: string): string | null {
  const mod = `['"](?:@\\/|\\.\\.?\\/)${esc(module)}(?:\\.tsx)?['"]`;
  const named = new RegExp(`import\\s*\\{[^}]*?\\b${name}(?:\\s+as\\s+(\\w+))?\\s*[,}][^;]*?from\\s*${mod}`).exec(src);
  if (named) return named[1] ?? name;
  const def = new RegExp(`import\\s+(\\w+)\\s+from\\s*${mod}`).exec(src);
  if (def) return def[1];
  const lazy = new RegExp(`(?:const|let)\\s+(\\w+)\\s*=\\s*(?:React\\.)?lazy\\(\\s*\\(\\)\\s*=>\\s*import\\(\\s*${mod}\\s*\\)`).exec(src);
  return lazy ? lazy[1] : null;
}
function settingsMountsEvolution(raw: string): boolean {
  const src = code(raw);
  const id = boundTo(src, 'features/evolution/EvolutionSettingsTab', 'EvolutionSettingsTab');
  return id !== null && new RegExp(`tab\\s*===\\s*['"]Evolution['"]\\s*&&[^;]{0,240}?<${id}\\b`).test(src);
}
function appRoutesEvolve(raw: string): boolean {
  const src = code(raw);
  const id = boundTo(src, 'features/evolution/EvolvePage', 'EvolvePage');
  if (id === null) return false;
  const el = `element=\\{\\s*<${id}\\b[^}]*\\}`;
  return new RegExp(`<Route\\b[^<]*?path=["']/evolve["'][^<]*?${el}`).test(src) || new RegExp(`<Route\\b[^<]*?${el}[^<]*?path=["']/evolve["']`).test(src);
}

describe('the Evolution mounts (I2)', () => {
  const settings = readFileSync(new URL('../../web/src/pages/Settings.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  it('Settings.tsx renders <EvolutionSettingsTab /> on the Evolution tab', () => expect(settingsMountsEvolution(settings)).toBe(true));
  it('App.tsx routes /evolve to EvolvePage', () => expect(appRoutesEvolve(app)).toBe(true));
  it('the pins fail when a mount is dropped, renamed away or commented out; a lazy mount passes', () => {
    const tab = /<EvolutionSettingsTab \/>/;
    expect(tab.test(settings)).toBe(true);
    expect(settingsMountsEvolution(settings.replace(tab, '<Panel title="Evolution">gone</Panel>'))).toBe(false);
    expect(settingsMountsEvolution(settings.replace(/import \{ EvolutionSettingsTab \} from[^\n]*\n/, ''))).toBe(false);
    expect(settingsMountsEvolution(settings.replace(/tab === 'Evolution' &&/, "tab === 'Evolutionx' &&"))).toBe(false);
    expect(settingsMountsEvolution(settings.replace(/\n(\s*)\{tab === 'Evolution'[^\n]*/, (l) => `\n// ${l.trim()}`))).toBe(false);
    expect(settingsMountsEvolution(settings.replace(/import \{ EvolutionSettingsTab \} from ('[^']+');/,
      "const EvolutionSettingsTab = lazy(() => import($1).then((m) => ({ default: m.EvolutionSettingsTab })));"))).toBe(true);
    const route = /<Route path="\/evolve" element=\{<Evolve \/>\} \/>/;
    expect(route.test(app)).toBe(true);
    expect(appRoutesEvolve(app.replace(route, ''))).toBe(false);
    expect(appRoutesEvolve(app.replace(route, '<Route path="/evolve" element={<NotFound />} />'))).toBe(false);
    expect(appRoutesEvolve(app.replace(/const Evolve = lazy[^\n]*\n/, ''))).toBe(false);
    expect(appRoutesEvolve(app.replace(route, '{/* <Route path="/evolve" element={<Evolve />} /> */}'))).toBe(false);
    expect(appRoutesEvolve(app.replace(/const Evolve = lazy[^\n]*\n/, "import Evolve from '@/features/evolution/EvolvePage';\n"))).toBe(true);
  });
});

describe('help keys', () => {
  it('every help key used by the new files exists in the registry', () => {
    const dir = new URL('../../web/src/features/evolution/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(new URL(f, dir), 'utf8'));
    files.push(readFileSync(new URL('../../web/src/pages/Settings.tsx', import.meta.url), 'utf8'));
    const used = new Set<string>();
    for (const src of files) for (const m of src.matchAll(/\b(?:help|k)=["'{]+\s*['"]?((?:settings\.evolution|evolve)[\w.]*)/g)) used.add(m[1]);
    // the registry (and any file that imports it, even for a type) is out of reach of the server's compiler: the page file is read as text
    const HELP: Record<string, boolean> = {};
    for (const m of readFileSync(new URL('../../web/src/help/pages/evolve-loop.ts', import.meta.url), 'utf8').matchAll(/^  '([\w.]+)': h\(/gm)) HELP[m[1]] = true;
    const want = ['settings.evolution', 'settings.evolution.limits', 'settings.evolution.pause', 'settings.evolution.ideas', 'evolve.page', 'evolve.scorecard', 'evolve.changes', 'evolve.thumbs'];
    for (const k of want) { expect(used.has(k), `${k} is used`).toBe(true); expect(HELP[k], `${k} is in the registry`).toBeTruthy(); }
    for (const k of used) expect(HELP[k], k).toBeTruthy();
    for (const f of readdirSync(new URL('../../web/src/help/pages/', import.meta.url)).filter((x) => x !== 'evolve-loop.ts')) {
      const src = readFileSync(new URL(`../../web/src/help/pages/${f}`, import.meta.url), 'utf8');
      for (const k of want) expect(src.includes(`'${k}'`), `${f} redefines ${k}`).toBe(false);
    }
  });
});

describe('mergeVote: a vote changes only the row it was given on', () => {
  it('two rows for one mission: the live row takes the vote, the rejected attempt is untouched', () => {
    const rejected = change({ commit: 'c'.repeat(40), outcome: 'rejected', canVote: false, failedStep: 'tests', title: 'Attempt 1', testsPassed: null });
    const live = change({ commit: 'd'.repeat(40), outcome: 'live', canVote: true });
    const voted = { ...live, thumb: 'down' as const, revert: { mission: 'M-150' } };
    const out = mergeVote([rejected, live, change({ mission: 'M-141', commit: 'e'.repeat(40) })], voted);
    expect(out[0]).toEqual(rejected);
    expect(out[1]).toMatchObject({ commit: 'd'.repeat(40), outcome: 'live', thumb: 'down', revert: { mission: 'M-150' } });
    expect(out[2].thumb).toBeNull();
  });
  it('a row with the same mission and commit but another outcome keeps its own state', () => {
    const rolled = change({ outcome: 'rolled_back', canVote: false, rollbackSeconds: 130 });
    const live = change({ outcome: 'live', canVote: true });
    const out = mergeVote([rolled, live], { ...live, thumb: 'up' });
    expect(out[0]).toEqual(rolled);
    expect(out[1].thumb).toBe('up');
  });
  it('keeps the row\'s own fields (at, title, tests) and takes only thumb, revert and canVote', () => {
    const live = change({ at: '2026-11-27T09:00:00.000Z', title: 'Row title' });
    const out = mergeVote([live], { ...live, at: '2026-11-27T11:00:00.000Z', title: null, thumb: 'down', revert: { mission: 'M-9' }, canVote: true });
    expect(out[0]).toMatchObject({ at: '2026-11-27T09:00:00.000Z', title: 'Row title', thumb: 'down', revert: { mission: 'M-9' } });
  });
});

describe('the mission header and the Added-by tip never name the admin as author of an idea', () => {
  const el = (origin: unknown, extra: Record<string, unknown> = {}) => html(createElement(MissionOriginByline, { origin, owner: 'Luca', fallback: createElement('span', null, 'by Luca'), ...extra }));
  it('idea: the badge "Idea by GM" replaces "by <admin>"', () => {
    const out = el('idea');
    expect(out).toContain('Idea by GM · owner Luca');
    expect(out).not.toContain('by Luca');
  });
  it('revert: the badge replaces it too; owner or no origin: the plain byline stays', () => {
    expect(el('revert', { revertOf: 'M-140' })).toContain('Revert of M-140');
    expect(el('revert', { revertOf: 'M-140' })).not.toContain('by Luca');
    expect(el('owner')).toBe('<span>by Luca</span>');
    expect(el(undefined)).toBe('<span>by Luca</span>');
  });
  it('addedByLabel', () => {
    expect(addedByLabel('idea', 'Luca')).toBe('Proposed by GM');
    expect(addedByLabel('revert', 'Luca')).toBe('Requested as a revert of a live change');
    expect(addedByLabel(undefined, 'Luca')).toBe('Added by Luca');
    expect(addedByLabel('owner', 'Luca')).toBe('Added by Luca');
  });
  it('Missions.tsx uses them at both places', () => {
    const src = readFileSync(new URL('../../web/src/pages/Missions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('<MissionOriginByline');
    expect(src).toContain('addedByLabel(m.origin');
  });
});
