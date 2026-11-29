import type { HelpEntry } from '../registry';

const h = (title: string, what: string, why?: string, how?: string, example?: string, permission?: string): HelpEntry => ({ title, what, why, how, example, permission });

/** Evolution step 3: the autonomous loop; step 4: self-improvement, the strategy and its rollback. Settings › Evolution and the Evolution page. Alias-free (the server tests import this file). */
const entries: Record<string, HelpEntry> = {
  'settings.evolution': h('Evolution settings', 'How fast and how freely AXION may change itself: the limits, the Pause switch and whether the General Manager may propose changes of its own.',
    'The runner works by itself. These are the controls you keep in your hand. They can only make it stricter: a number you set here is always checked against a fixed ceiling on the server, so no setting can let it do more than that ceiling.',
    'Change the numbers and press Save, or use Pause to stop everything at once. Each change here is written to the audit log.', undefined, 'Administrators only.'),
  'settings.evolution.limits': h('Evolution limits', 'Four numbers that bound the runner: changes per day (UTC), time per change until the Guard has it, engineer time per attempt, and rollbacks in a row before the runner pauses itself.',
    'A small limit keeps a bad day small. Each field shows its ceiling as "max N"; you can go lower, never higher.',
    'Edit the fields you want and press Save. Only the fields you changed are sent.', 'Rollbacks in a row = 1 pauses the runner after a single rollback.', 'Administrators only.'),
  'settings.evolution.pause': h('Pause', 'The kill switch of the loop. Pause stops the runner before its next step. A change already handed to the Guard finishes its deploy (it is never cut off mid-switch); nothing new starts.',
    'A half-switched deploy is worse than either outcome, so the Guard is never interrupted. Everything before the handoff stops.',
    'Type why (up to 200 characters) and press Pause. The reason is kept and shown here and on the Evolution page. Resume clears it. The runner can also be paused from the host or by a quota; the card says so.', 'Pause: "Checking last night\'s rollback".', 'Administrators only.'),
  'settings.evolution.ideas': h('Ideas', 'When on, the General Manager may propose one improvement to AXION at a time. An idea becomes a normal change mission marked "Idea by GM", checked by a second agent and then by the same tests and Guard as any change.',
    'Ideas are off by default: the loop then only works on missions you add. Turning them on never skips a check.', 'Flip the switch. It takes effect at the runner\'s next tick.', undefined, 'Administrators only.'),
  'settings.evolution.selfimprove': h('Self-improvement', 'When on, AXION may improve its own strategy: the guidance text its engineer agent works with. When the loop is idle, the GM proposes a candidate guidance, a screen checks it, and a replay benchmark scores it against the active one on past changes. It is kept only if it solves more and is not worse anywhere else; otherwise it is recorded as refused.',
    'Only the guidance text can change, never the fixed rules, the checks or the Guard. Off is the default: turn it on once you trust the benchmark. Benchmark cycles per day caps how often a cycle runs (UTC day, at most 2); 0 stops them while leaving the switch on.',
    'Flip the switch, and pick 0, 1 or 2 cycles. Both take effect at the runner\'s next tick and are written to the audit log.', 'Promotion needs: at least 1 more train task solved, at most 1 regressed, holdout not lower, and no more than 1.5 × the engineer time.', 'Administrators only.'),
  'settings.evolution.strategy': h('Active strategy', 'The strategy version the engineer agent uses now, and a rollback to a version that was active before: the seed (v1) or a retired one. A refused candidate is never listed.',
    'A promoted strategy may turn out worse in real work than on the benchmark. A rollback is the quick way back; it is audited, and for 24 hours afterwards no candidate is promoted, so the loop does not undo it at once.',
    'Choose a version and press Activate, then confirm. The runner uses it from its next claim; the version it replaces is kept as retired. The server refuses while a self-improvement cycle is benchmarking.', 'v3 made changes slower: activate v1 again.', 'Administrators only.'),
  'evolve.strategy': h('Strategy', 'The guidance AXION\'s engineer agent works with, as numbered versions. The left card is the version in use with its guidance text (press Show guidance); the middle is every version with its state, who proposed it, its benchmark scores and the reason for the decision; the right is the last 5 benchmark runs.',
    'Self-improvement changes only this text, and only when a replay benchmark says the new version is better. This section is the record: no version becomes active without a row here.',
    'Turn self-improvement on, or roll back, in Settings › Evolution.', 'v2 refused: "train +0: not better than v1".', 'Administrators only.'),
  'evolve.strategy.history': h('Strategy history', 'Every strategy version, newest first. State: active (in use), candidate (being judged), refused (did not win, never used) or retired (was active before). By: Seed (v1), GM (a self-improvement cycle) or Admin. Train · holdout: tasks solved out of the tasks run on each split.',
    'The train split decides; the holdout split is a second, separate set that checks a winner did not just fit the train tasks. Only totals are shown for the holdout.',
    'Hover a reason to read it in full.', '7/12 · 3/5: 7 of 12 train tasks and 3 of 5 holdout tasks solved.'),
  'evolve.strategy.bench': h('Bench runs', 'The last 5 benchmark runs: which version and split, its state (running, done, stopped, error), the tasks solved out of the total, and the engineer time it used.',
    'A run replays past changes with one strategy. A run stops between tasks when a real mission is waiting or the loop is paused, and a stopped run is never used for a decision.',
    'Hover a run for when it started and whether a self-improvement cycle or an administrator started it.'),
  'evolve.page': h('Evolution', 'What AXION changed in itself: how many changes went live, were rolled back or were rejected, the runner\'s state, and the latest changes with a thumb for each live one.',
    'It is the one place to see whether self-improvement is helping, and to say so.', 'The Scorecard tab shows the last 14 days; the Changes tab lists the newest 20.', undefined, 'Administrators only.'),
  'evolve.scorecard': h('Scorecard', 'Per day: changes that went live, changes that were rolled back after going live, and changes that were rejected by the checks. Also the live rate over 7 days, the median time to roll back, the tests passed per change and the runner\'s latest report.',
    'Live rate = live ÷ (live + rolled back + rejected) over the last 7 days. A rising rollback count is the signal to Pause.', 'Bars are scaled to the busiest day of the window.', 'Live rate 60 %: 3 of 5 finished changes stayed live.'),
  'evolve.changes': h('Changes', 'The 20 newest changes with who asked for each (you, a GM idea, or a revert), what happened, its short commit and the mission that made it.',
    'A change that is live may still be wrong. This list is where you tell the runner.', 'Open the mission for the full report. Live changes carry thumbs.'),
  'evolve.thumbs': h('Thumbs', 'Thumbs up marks a live change as good. Thumbs down asks the runner to undo this change: it makes a revert change that goes through the same checks. Cancel the revert mission to stop it.',
    'A revert is a change like any other: it is tested, it can be rolled back and it shows in the list. Pressing a pressed thumb takes your vote back. A revert itself cannot be voted on.',
    'Press a thumb on a change that is live. After a thumbs down the row names the revert mission.', undefined, 'Administrators only.'),
};
export default entries;
