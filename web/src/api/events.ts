import { useEffect } from 'react';
import type { DomainEvent } from '@contracts';
import { useData, loadSnapshot, refreshMission, refreshApprovals, refreshNotices, clearServerData } from '@/store/data';
import { authApi, useAuth } from '@/store/auth';
import { isApi } from './mode';
import { api, ApiFailure } from './client';
import { loadAgents, useAgentsVersion, bumpInstances } from './agents';
import { bumpProposals } from './orgProposals';
import { bumpVersionProposals } from './versionProposals';
import { bumpMentoring } from './mentoring';
import { bumpGrants } from './siteGrants';
import { bumpFailures } from './failures';
import { bumpLedgers } from './ledgers';
import { bumpPlaybooks } from './playbooks';
import { bumpAttention } from './attention';
import { bumpScorecard, clearScorecard } from './scorecard';
import { bumpTaskReviews } from './taskReviews';
import { bumpDepartments, clearDepartments } from './departments';
import { onChannelEvent, onChannelReceipt, refreshLoadedChannels, clearChannels, setChatUser } from './chat';
import { onMissionControlEvent, refreshLoadedMissionControl, clearMissionControl, setMcUser } from './missionControl';

/**
 * Live sync (Stage 5, spec §12.2): one EventSource per tab. The browser resends Last-Event-ID on reconnect;
 * on every (re)open we also reload the snapshot, so a gap or a server restart never loses or duplicates rows.
 * Events only trigger re-reads of the affected records — the server stays the only source of truth —
 * so open dialogs, drafts, selection and scroll position are never reset.
 */
const STALE_AFTER_MS = 30_000;
/** The server sends `ping` every 15 s; silence for this long means a dead link (proxy, tunnel): reconnect. */
const SILENCE_MS = 35_000;

function debounceKeyed(fn: (k: string) => void, ms: number) {
  const t = new Map<string, number>();
  const call = (k: string) => { const x = t.get(k); if (x) window.clearTimeout(x); t.set(k, window.setTimeout(() => { t.delete(k); fn(k); }, ms)); };
  call.cancel = () => { t.forEach((x) => window.clearTimeout(x)); t.clear(); };
  return call;
}

/** Test hook (browser scripts, via window.__axion.liveEvent): hand one domain event to the running sync, as the stream would. */
let liveHandler: ((type: string, e: unknown) => void) | null = null;
export function liveEvent(type: string, e: unknown): boolean {
  if (!liveHandler) return false;
  liveHandler(type, e);
  return true;
}

export function startSync(): () => void {
  let es: EventSource | null = null;
  let closed = false;
  let downSince = 0;
  let staleTimer = 0;
  const seen = new Set<string>();
  const set = (connection: 'live' | 'reconnecting' | 'stale' | 'off') => { if (useData.getState().connection !== connection) useData.setState({ connection }); };

  const mission = debounceKeyed((id) => { void refreshMission(id).then((r) => { if (r === 'gone') window.dispatchEvent(new CustomEvent('axion:mission-gone', { detail: id })); }).catch(() => undefined); }, 120);
  const approvals = debounceKeyed(() => { void refreshApprovals().catch(() => undefined); }, 150);
  // a failed re-read keeps the notices shown; refreshNotices records noticesError so the Inbox says they may be out of date
  const notices = debounceKeyed(() => { void refreshNotices().catch(() => undefined); }, 150);
  const people = debounceKeyed(() => { void authApi.refresh(); }, 200);
  const instances = debounceKeyed(() => bumpInstances(), 250);
  const agents = debounceKeyed(() => { void loadAgents().catch(() => undefined); }, 200);
  const proposals = debounceKeyed(() => bumpProposals(), 150);
  const versions = debounceKeyed(() => bumpVersionProposals(), 150);
  const mentoring = debounceKeyed(() => bumpMentoring(), 150);
  const grants = debounceKeyed(() => bumpGrants(), 150);
  const failures = debounceKeyed(() => bumpFailures(), 150); // improvement cycle 33: failure tags and decisions
  const ledgers = debounceKeyed(() => bumpLedgers(), 150);
  const taskReviews = debounceKeyed(() => bumpTaskReviews(), 150);
  const playbooks = debounceKeyed(() => bumpPlaybooks(), 150); // c41
  const attention = debounceKeyed(() => bumpAttention(), 300); // c68: the "Needs you" queue
  const scorecard = debounceKeyed(() => bumpScorecard(), 400);
  // improvement cycle 3: each agent's measured reliability follows task outcomes and reassignments (the catalog carries it)
  const reliability = debounceKeyed(() => { void loadAgents().catch(() => undefined); }, 400);
  // improvement cycle 6: department facts follow staffing, tasks, the org chart, the catalog and missions
  const departments = debounceKeyed(() => bumpDepartments(), 400);

  let retries = 0;
  let opened = 0;
  /** The stream closed for good (non-200): find out whether the session is still valid before reopening. */
  const recover = async () => {
    try { await api('GET', '/me', undefined, { quietAuth: true }); }
    catch (e) {
      if (e instanceof ApiFailure && e.status === 401) { await authApi.boot(); return; } // review I5: back to Connect with the reason
    }
    if (closed) return;
    const delay = Math.min(30_000, 2000 * 2 ** retries++);
    window.setTimeout(open, delay);
  };

  const onEvent = (type: string, raw: MessageEvent) => {
    if (raw.lastEventId) { if (seen.has(raw.lastEventId)) return; seen.add(raw.lastEventId); if (seen.size > 5000) seen.clear(); }
    let e: DomainEvent;
    try { e = JSON.parse(raw.data); } catch { return; }
    useData.setState({ lastEventAt: Date.now() });
    if (e.subject.kind === 'mission') mission(e.subject.id);
    if (type.startsWith('approval.')) approvals('a');
    // c68: everything that adds to or clears the "Needs you" queue
    if (/^(approval|task|failure|org|playbook|mission|agent)\./.test(type)) attention('q');
    if (type === 'notification.created') notices('n');
    if (type.startsWith('user.') || type.startsWith('auth.')) people('p');
    // Stage 6: the agent catalog, and each mission's hierarchy, tasks and conversations
    if (type.startsWith('agent.')) agents('a');
    // improvement cycle 1: organisation proposals; an applied one changes the reporting lines (catalog managers + org graph)
    // every new org revision (an approved proposal, or a new agent's reporting line) changes which proposals are stale
    if (type.startsWith('org.') || type === 'agent.created') proposals('o');
    // improvement cycle 5: version proposals, promotions and rollbacks (and any new active version: it makes proposals stale)
    if (type.startsWith('agent.')) versions('v');
    // improvement cycle 19: mentoring plans, milestones and closures
    if (type.startsWith('mentoring.')) mentoring('m');
    if (type.startsWith('grant.')) grants('g'); // c36: site grants
    if (type.startsWith('failure.')) failures('f');
    if (type === 'ledger.updated') ledgers('l'); // cycle 39: mission ledgers
    // improvement cycle 38: a recorded task review changes the task's review list and the scorecard's review rows
    if (type === 'task.reviewed') { taskReviews('t'); scorecard('s'); }
    if (type.startsWith('playbook.') || type.startsWith('skill.')) playbooks('p'); // c41: lessons, playbook versions, skills
    if (type === 'org.revisionApplied') agents('a');
    // improvement cycle 2: the company scorecard follows state changes (and what the viewer can see)
    if (type === 'mission.stateChanged' || type === 'task.stateChanged' || type === 'mission.shared' || type === 'mission.deleted') scorecard('s');
    if (type === 'task.stateChanged' || type === 'task.delegated' || type === 'mission.shared' || type === 'mission.deleted') reliability('r');
    if (/^(instance|task|org|agent|mission)\./.test(type)) departments('d');
    if (/^(instance|task|mission)\./.test(type)) instances('i'); // Agents pages: Live Instances and each profile's missions
    if (type === 'conversation.messageCreated' && onChannelEvent(e)) return; // a direct channel (GM, administrators, one agent), not a mission thread
    if (type === 'conversation.receipt' && onChannelReceipt(e)) return; // owner 2026-11-25: the chat model took (delivered) or answered (acknowledged) my message
    if (type.startsWith('conversation.') || type.startsWith('instance.') || type.startsWith('task.')) onMissionControlEvent(type, e);
  };

  const hook = (type: string, e: unknown) => onEvent(type, { data: JSON.stringify(e), lastEventId: '' } as MessageEvent);
  liveHandler = hook;

  let lastHeard = Date.now();
  const heard = () => { lastHeard = Date.now(); };
  const watchdog = window.setInterval(() => {
    if (closed || !es || Date.now() - lastHeard < SILENCE_MS) return;
    es.close(); es = null;
    if (!downSince) { downSince = Date.now(); set('reconnecting'); staleTimer = window.setTimeout(() => set('stale'), STALE_AFTER_MS); }
    heard(); open();
  }, 5000);

  const open = () => {
    if (closed) return;
    es = new EventSource('/api/v1/events/stream');
    es.onmessage = heard;
    es.addEventListener('ping', heard);
    es.addEventListener('hello', () => {
      heard();
      downSince = 0; retries = 0; window.clearTimeout(staleTimer);
      set('live');
      // the snapshot is read after the stream's cursor exists, so nothing committed in between is missed
      void loadSnapshot().catch(() => undefined);
      if (opened) { playbooks('p'); attention('q'); } // c41: a reconnect re-reads the playbook panel too; c68: and the queue
      if (opened++) { agents('a'); instances('i'); proposals('o'); versions('v'); mentoring('m'); grants('g'); failures('f'); ledgers('l'); taskReviews('t'); scorecard('s'); refreshLoadedMissionControl(); void refreshLoadedChannels(); departments('d'); } // a reconnect: re-read what this tab already shows
      else if (useAgentsVersion.getState().failed) agents('a'); // the first catalog load failed: try again now the server answers
    });
    for (const t of ['mission.created', 'mission.revised', 'mission.stateChanged', 'mission.shared', 'mission.deleted', 'staffing.progressed', 'staffing.stalled', 'staffing.resumed', 'approval.requested', 'approval.decided', 'notification.created', 'user.requested', 'user.changed', 'auth.approved',
      'agent.created', 'agent.updated', 'agent.versionCreated', 'agent.versionProposed', 'agent.versionPromoted', 'agent.rolledBack', 'agent.versionProposalDecided', 'mentoring.planned', 'mentoring.milestoneDone', 'mentoring.closed', 'grant.issued', 'grant.revoked', 'failure.tagged', 'failure.decided', 'ledger.updated', 'org.proposalCreated', 'org.proposalDecided', 'org.revisionApplied', 'conversation.messageCreated', 'conversation.receipt', 'instance.created', 'instance.stateChanged', 'task.delegated', 'task.stateChanged', 'task.reviewed'])
      es.addEventListener(t, (ev) => { heard(); onEvent(t, ev as MessageEvent); });
    for (const t of ['playbook.lessonProposed', 'playbook.lessonDecided', 'playbook.versionCreated', 'skill.proposed', 'skill.decided']) es.addEventListener(t, (ev) => { heard(); onEvent(t, ev as MessageEvent); }); // c41
    // the server ends the stream when this session was revoked: re-check, which returns to Connect with the reason
    es.addEventListener('auth', () => {
      es?.close(); es = null;
      // review I6: re-check; if this browser is (again) signed in as the same user, follow it with a fresh stream
      // (another user means a new meId, and useServerSync restarts sync from scratch)
      void authApi.boot().then(() => { if (!closed && useAuth.getState().server.phase === 'connected') { downSince = Date.now(); open(); } });
    });
    es.onerror = () => {
      if (closed) return;
      if (!downSince) { downSince = Date.now(); set('reconnecting'); staleTimer = window.setTimeout(() => set('stale'), STALE_AFTER_MS); }
      if (es && es.readyState === EventSource.CLOSED) { es = null; void recover(); } // e.g. 401, or a proxy 502 while the API restarts
    };
  };

  open();
  // if the stream can't open at all, still show the data
  const fallback = window.setTimeout(() => { if (!useData.getState().loaded) void loadSnapshot().catch(() => undefined); }, 3000);
  return () => {
    if (liveHandler === hook) liveHandler = null;
    closed = true; es?.close(); window.clearTimeout(staleTimer); window.clearTimeout(fallback); window.clearInterval(watchdog);
    mission.cancel(); approvals.cancel(); notices.cancel(); people.cancel(); agents.cancel(); instances.cancel(); proposals.cancel(); versions.cancel(); mentoring.cancel(); grants.cancel(); failures.cancel(); ledgers.cancel(); scorecard.cancel(); reliability.cancel(); departments.cancel(); // no refresh fires after sign-out
    playbooks.cancel(); taskReviews.cancel(); attention.cancel(); // c41, c52, c68
    set('off');
  };
}

/** Mounted once in the signed-in shell (api mode only). */
export function useServerSync() {
  const meId = useAuth((s) => (s.server.phase === 'connected' ? s.server.meId : ''));
  useEffect(() => {
    if (!isApi() || !meId) return;
    setMcUser(meId); setChatUser(meId);
    const stop = startSync();
    return () => { stop(); clearServerData(); clearMissionControl(); clearChannels(); clearScorecard(); clearDepartments(); };
  }, [meId]);
}
