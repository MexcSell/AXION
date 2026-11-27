import type { HelpEntry } from '../registry';

const h = (title: string, what: string, why?: string, how?: string, example?: string, permission?: string): HelpEntry => ({ title, what, why, how, example, permission });

/** Evolution step 3: the autonomous loop. Settings › Evolution and the Evolution page. Alias-free (the server tests import this file). */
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
