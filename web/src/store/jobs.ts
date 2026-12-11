import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { seeded } from '@/data/agents';

/**
 * Job Search plug-in (owner update 2026-11-20 u1) — built on the former Browser Studio.
 * The user adds job-site URLs; the site's autopilot agent (derived from Homepage-01) investigates the site in a managed
 * browser, records the jobs it finds, and bids with a copy of the user's profile tailored to each job.
 * DEMO: everything is simulated and kept in this browser.
 */
export type SiteState = 'scanning' | 'idle' | 'paused' | 'blocked';
export interface JobSite { id: string; url: string; domain: string; name: string; agentId: string; state: SiteState; addedAt: number; found: number; lastRunAt: number; page: number }
export type JobStatus = 'found' | 'drafting' | 'bid' | 'won' | 'lost' | 'skipped';
export interface Job {
  id: string; siteId: string; title: string; company: string; remote: string; rate: string; skills: string[];
  match: number; status: JobStatus; foundAt: number; bidAt?: number; decidedAt?: number; url: string; summary: string;
  /** what the agent changed in the profile for this job; `from` is the profile headline it was tailored from
   *  (older saved jobs lack it, and the detail then falls back to the current profile) */
  tailored?: { headline: string; emphasis: string[]; letter: string; from?: string };
}
export interface ProfileDoc { id: string; name: string; kind: 'pdf' | 'doc' | 'txt' | 'image' | 'file'; size: number; addedAt: number }
export interface JobProfile { headline: string; text: string; docs: ProfileDoc[]; updatedAt: number }
/** `by: 'you'` marks a step the user took (Pause, Start, Reload, Skip, Bid now); without it the site's agent took it.
 *  `outcome` tells a 'result' step's answer (won or lost); older saved steps lack it, see resultLost(). */
export interface InvestigationStep { at: number; siteId: string; text: string; kind: 'open' | 'read' | 'match' | 'draft' | 'bid' | 'result' | 'learn' | 'control'; by?: 'you'; outcome?: 'won' | 'lost' }
/** a 'result' step for a lost bid: its outcome, or for older saved steps without one, text starting with "Not selected" */
export const resultLost = (s: InvestigationStep) => s.kind === 'result' && (s.outcome ? s.outcome === 'lost' : s.text.startsWith('Not selected'));

const SITE_AGENT: Record<string, string> = { 'upwork.com': 'site-upwork', 'freelancer.com': 'site-freelancer', 'wanted.co.kr': 'site-wanted' };
export const agentForDomain = (d: string) => SITE_AGENT[d] ?? 'homepage-01';
export const domainFrom = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url.replace(/^https?:\/\//, '').split('/')[0]; } };

const TITLES = [
  ['Senior React developer for SaaS dashboard', 'React, TypeScript, Charts'], ['Next.js marketing site rebuild', 'Next.js, SEO, Tailwind'],
  ['Playwright test suite for checkout', 'Playwright, QA, CI'], ['Mobile app MVP (React Native)', 'React Native, Firebase'],
  ['AI agent integration with Claude API', 'Node.js, LLM, Tool use'], ['Data dashboard with real-time charts', 'React, WebSocket, D3'],
  ['Accessibility audit and fixes', 'WCAG, ARIA, CSS'], ['Chrome extension for job tracking', 'TypeScript, Extensions'],
  ['Design system in Figma + React', 'Design tokens, Storybook'], ['Scraper for public price lists', 'Python, Playwright'],
  ['Korean/English landing page', 'i18n, Next.js'], ['Backend API hardening', 'Node.js, Security, OAuth'],
] as const;
const COMPANIES = ['Northwind Labs', 'Blue Harbor', 'Kite & Co', 'Moonbase Studio', 'Pixelfield', 'Arcadia Health', 'Seoul Mobility', 'Lumen Retail', 'Tidewater', 'Oakline'];
const RATES = ['$40–60/h', '$55–80/h', '$30–45/h', 'Fixed · listed', '₩ per project', '$70–95/h'];

function makeJob(site: JobSite, n: number, at: number): Job {
  const r = seeded(site.id + ':' + n);
  const [title, skills] = TITLES[Math.floor(r() * TITLES.length)];
  return {
    id: `${site.id}-j${n}`, siteId: site.id, title, company: COMPANIES[Math.floor(r() * COMPANIES.length)], remote: r() > .3 ? 'Remote' : 'Hybrid · Seoul',
    rate: RATES[Math.floor(r() * RATES.length)], skills: skills.split(', '), match: Math.round(58 + r() * 40), status: 'found', foundAt: at,
    url: `https://${site.domain}/jobs/${(n * 7919 + 1000).toString(36)}`, summary: `${title}. The client needs ${skills.toLowerCase()} and wants a first milestone within two weeks.`,
  };
}
function tailor(job: Job, profile: JobProfile): Job['tailored'] {
  const top = job.skills.slice(0, 2).join(' and ');
  return {
    headline: `${profile.headline.split('·')[0].trim()} · ${top} specialist`,
    // only claim an attachment when the profile has a real document to attach
    emphasis: [`Moved ${job.skills[0]} projects to the top`, `Quoted the client’s goal in the opening line`, ...(profile.docs[0] ? [`Attached the most relevant document (${profile.docs[0].name})`] : [])],
    letter: `Hello ${job.company} team — you need ${top}. I have shipped similar work and can deliver the first milestone in two weeks. Here is how I would start: …`,
    from: profile.headline,
  };
}

const T = Date.now();
const SEED_SITES: JobSite[] = [
  { id: 's-upwork', url: 'https://www.upwork.com/nx/search/jobs?q=react', domain: 'upwork.com', name: 'Upwork', agentId: 'site-upwork', state: 'scanning', addedAt: T - 3 * 86_400_000, found: 0, lastRunAt: T - 60_000, page: 2 },
  { id: 's-freelancer', url: 'https://www.freelancer.com/jobs/react-js', domain: 'freelancer.com', name: 'Freelancer', agentId: 'site-freelancer', state: 'idle', addedAt: T - 2 * 86_400_000, found: 0, lastRunAt: T - 40 * 60_000, page: 1 },
  { id: 's-wanted', url: 'https://www.wanted.co.kr/wdlist/518', domain: 'wanted.co.kr', name: 'Wanted', agentId: 'site-wanted', state: 'idle', addedAt: T - 86_400_000, found: 0, lastRunAt: T - 3 * 3_600_000, page: 1 },
];
const SEED_PROFILE: JobProfile = {
  headline: 'Full-stack developer · React, TypeScript, AI agents',
  text: '8 years building web apps. Strong in React/Next.js, TypeScript and Node.js. Recent work: agent dashboards, Playwright test automation, accessibility fixes. Available 30 h/week, Seoul timezone (KST), English and Korean.',
  docs: [{ id: 'd1', name: 'resume-2026.pdf', kind: 'pdf', size: 182_000, addedAt: T - 5 * 86_400_000 }, { id: 'd2', name: 'portfolio.pdf', kind: 'pdf', size: 2_400_000, addedAt: T - 5 * 86_400_000 }],
  updatedAt: T - 5 * 86_400_000,
};
function seedJobs(): Job[] {
  const out: Job[] = [];
  const statuses: JobStatus[] = ['won', 'bid', 'lost', 'bid', 'drafting', 'found', 'skipped', 'found', 'bid', 'found'];
  SEED_SITES.forEach((s, si) => {
    for (let n = 0; n < (si === 0 ? 7 : 4); n++) {
      const j = makeJob(s, n, T - (n + 1) * 3_600_000 * (si + 1));
      j.status = statuses[(n + si * 3) % statuses.length];
      if (['bid', 'won', 'lost'].includes(j.status)) { j.bidAt = j.foundAt + 20 * 60_000; j.tailored = tailor(j, SEED_PROFILE); }
      // decided 30 min after the bid: always after it and before now (foundAt + 26 h was in the future, shown as "just now")
      if ((j.status === 'won' || j.status === 'lost') && j.bidAt) j.decidedAt = j.bidAt + 30 * 60_000;
      // a skipped job records when it was skipped, so its detail's "Skipped" step shows as done with that time
      if (j.status === 'skipped') j.decidedAt = j.foundAt + 15 * 60_000;
      out.push(j);
    }
  });
  return out;
}

/** the jobs that are saved: the newest `max` by foundAt, in their list order. Undo of a removed site (restoreSite) puts
 *  its jobs at the end, so a plain slice(0, max) could drop them after a reload even when they are newer than the ones kept. */
export function newestJobs(jobs: Job[], max = 200): Job[] {
  if (jobs.length <= max) return jobs;
  // stable: jobs found at the same time keep their list order
  const keep = new Set(jobs.map((j, i) => ({ j, i })).sort((a, b) => b.j.foundAt - a.j.foundAt || a.i - b.i).slice(0, max).map((e) => e.j));
  return jobs.filter((j) => keep.has(j));
}

/** how many investigation steps are kept per site in memory, and saved per site; both at least the 14 Preview shows */
export const STEPS_PER_SITE = 30;
export const SAVED_STEPS_PER_SITE = 20;
/** each site's newest `perSite` steps, in their list (time) order. A global slice(-n) let a scanning site push the
 *  steps of idle or paused sites out, so their Preview went empty after a few minutes or a reload. */
export function newestSteps(steps: InvestigationStep[], perSite = STEPS_PER_SITE): InvestigationStep[] {
  const n = Math.max(14, perSite);
  const count = new Map<string, number>();
  const keep: boolean[] = new Array(steps.length).fill(false);
  for (let i = steps.length - 1; i >= 0; i--) {
    const c = count.get(steps[i].siteId) ?? 0;
    if (c < n) { keep[i] = true; count.set(steps[i].siteId, c + 1); }
  }
  return keep.every(Boolean) ? steps : steps.filter((_, i) => keep[i]);
}

/** what a site's agent can learn on a page-turning tick (rolls r >= .8) */
export const LEARN_LESSONS = ['this site lazy-loads more jobs on scroll', 'filters reset after login', 'remote filter is in the second menu'] as const;
/** the lesson for a roll r in [.8, 1): that range is split into three equal parts, one per lesson. Math.floor(r * 10) % 3
 *  only gave 2 (r in [.8, .9)) or 0 (r in [.9, 1)), so 'filters reset after login' never appeared. Out-of-range rolls are clamped. */
export function learnLesson(r: number): string {
  const i = Math.floor(((r - .8) / .2) * LEARN_LESSONS.length);
  return LEARN_LESSONS[Math.min(LEARN_LESSONS.length - 1, Math.max(0, Number.isFinite(i) ? i : 0))];
}

interface JobsState {
  sites: JobSite[];
  jobs: Job[];
  profile: JobProfile;
  steps: InvestigationStep[];
  addSite: (url: string) => { ok: true; site: JobSite } | { ok: false; error: string };
  /** removes a site, its jobs and its investigation steps; returns them and the site's old index so they can be restored (Undo), or null if it was not there */
  removeSite: (id: string) => { site: JobSite; index: number; jobs: Job[]; steps: InvestigationStep[] } | null;
  /** puts a removed site back at its old index with its jobs and steps (steps merged in time order); no-op (returns false) if that site or domain is already listed */
  restoreSite: (site: JobSite, index: number, jobs: Job[], steps?: InvestigationStep[]) => boolean;
  setSiteState: (id: string, state: SiteState) => void;
  /** the user reloaded the site's preview: logs a 'control' step "You reloaded results page N" for that site */
  reloadSite: (id: string) => void;
  setProfile: (p: Partial<JobProfile>) => void;
  addDocs: (docs: ProfileDoc[]) => void;
  /** removes a document; returns it and its old index so it can be restored (Undo), or null if it was not there */
  removeDoc: (id: string) => { doc: ProfileDoc; index: number } | null;
  /** puts a removed document back at its old index; no-op (returns false) if a doc with that id, or the same name and size, is already listed */
  restoreDoc: (doc: ProfileDoc, index: number) => boolean;
  setJobStatus: (id: string, status: JobStatus) => void;
  /** one simulation tick for a scanning site: read a page, find a job, draft or bid */
  tick: (siteId: string) => void;
}

export const useJobs = create<JobsState>()(persist((set, get) => ({
  sites: SEED_SITES.map((s) => ({ ...s, found: seedJobs().filter((j) => j.siteId === s.id).length })),
  jobs: seedJobs(),
  profile: SEED_PROFILE,
  steps: [
    { at: T - 9 * 60_000, siteId: 's-upwork', kind: 'open', text: 'Opened upwork.com job search for “react” (read-only grant)' },
    { at: T - 8 * 60_000, siteId: 's-upwork', kind: 'read', text: 'Read 12 listings on page 1' },
    { at: T - 7 * 60_000, siteId: 's-upwork', kind: 'match', text: 'Match 87% — “Mobile app MVP (React Native)”: drafting a tailored bid' },
    { at: T - 6 * 60_000, siteId: 's-upwork', kind: 'learn', text: 'Learned: links in the first message get proposals rejected — shared with Homepage-01' },
    { at: T - 5 * 60_000, siteId: 's-upwork', kind: 'open', text: 'Opened results page 2' },
    { at: T - 50 * 60_000, siteId: 's-freelancer', kind: 'read', text: 'Read 8 listings; 1 above the bid threshold' },
    { at: T - 3 * 3_600_000, siteId: 's-wanted', kind: 'learn', text: 'Learned the Korean resume fields for wanted.co.kr' },
  ],
  addSite: (raw) => {
    const url = raw.trim().match(/^https?:\/\//i) ? raw.trim() : `https://${raw.trim()}`;
    let domain = '';
    try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch { return { ok: false, error: 'Enter a valid site address, e.g. https://remoteok.com' }; }
    if (!/\.[a-z]{2,}$/i.test(domain)) return { ok: false, error: 'Enter a valid site address, e.g. https://remoteok.com' };
    if (get().sites.some((s) => s.domain === domain)) return { ok: false, error: `${domain} is already being searched` };
    // domains that differ only in punctuation (my-jobs.com, my.jobs.com) map to the same base: suffix it until no listed site has it
    const base = 's-' + domain.replace(/[^a-z0-9]+/gi, '-');
    const taken = new Set(get().sites.map((s) => s.id));
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    const site: JobSite = { id, url, domain, name: domain.split('.')[0].replace(/^\w/, (c) => c.toUpperCase()), agentId: agentForDomain(domain), state: 'scanning', addedAt: Date.now(), found: 0, lastRunAt: Date.now(), page: 1 };
    set((s) => ({ sites: [...s.sites, site], steps: newestSteps([...s.steps, { at: Date.now(), siteId: site.id, kind: 'open' as const, text: `Opened ${domain} in a managed browser (read-only grant)` }]) }));
    return { ok: true, site };
  },
  removeSite: (id) => {
    const index = get().sites.findIndex((x) => x.id === id);
    if (index < 0) return null;
    const site = get().sites[index];
    const jobs = get().jobs.filter((j) => j.siteId === id);
    // a re-added domain gets the same id: drop the steps too, so they don't show up under the new site
    const steps = get().steps.filter((x) => x.siteId === id);
    set((s) => ({ sites: s.sites.filter((x) => x.id !== id), jobs: s.jobs.filter((j) => j.siteId !== id), steps: s.steps.filter((x) => x.siteId !== id) }));
    return { site, index, jobs, steps };
  },
  restoreSite: (site, index, jobs, steps = []) => {
    let restored = false;
    set((s) => {
      // the same site may have been added again since it was removed: don't list it twice
      if (s.sites.some((x) => x.id === site.id || x.domain === site.domain)) return {};
      const sites = [...s.sites];
      sites.splice(Math.max(0, Math.min(index, sites.length)), 0, site);
      const have = new Set(s.jobs.map((j) => j.id));
      restored = true;
      const key = (x: InvestigationStep) => `${x.siteId}|${x.at}|${x.kind}|${x.text}`;
      const haveSteps = new Set(s.steps.map(key));
      const back = steps.filter((x) => x.siteId === site.id && !haveSteps.has(key(x)));
      // stable sort: steps with the same time keep their order
      const merged = back.length ? newestSteps([...s.steps, ...back].map((x, i) => ({ x, i })).sort((a, b) => a.x.at - b.x.at || a.i - b.i).map((e) => e.x)) : s.steps;
      return { sites, jobs: [...s.jobs, ...jobs.filter((j) => j.siteId === site.id && !have.has(j.id))], steps: merged };
    });
    return restored;
  },
  setSiteState: (id, state) => set((s) => {
    const sites = s.sites.map((x) => (x.id === id ? { ...x, state, lastRunAt: Date.now() } : x));
    // pausing or starting a site is logged in its investigation process, so the preview no longer shows the agent's
    // last action as current; a click that does not change the state (Start on a scanning site) adds no step
    const was = s.sites.find((x) => x.id === id);
    const text = state === 'paused' ? 'Paused by you' : state === 'scanning' ? 'Started by you, investigating again' : null;
    if (!was || was.state === state || !text) return { sites };
    const step: InvestigationStep = { at: Date.now(), siteId: id, kind: 'control', text, by: 'you' };
    return { sites, steps: newestSteps([...s.steps, step]) };
  }),
  reloadSite: (id) => set((s) => {
    // Reload is logged like Pause, Start and Skip, so the preview's process list and banner match the toast
    const site = s.sites.find((x) => x.id === id);
    if (!site) return {};
    const step: InvestigationStep = { at: Date.now(), siteId: id, kind: 'control', text: `You reloaded results page ${site.page}`, by: 'you' };
    return { steps: newestSteps([...s.steps, step]) };
  }),
  setProfile: (p) => set((s) => ({ profile: { ...s.profile, ...p, updatedAt: Date.now() } })),
  addDocs: (docs) => set((s) => ({ profile: { ...s.profile, docs: [...s.profile.docs, ...docs], updatedAt: Date.now() } })),
  removeDoc: (id) => {
    const index = get().profile.docs.findIndex((d) => d.id === id);
    if (index < 0) return null;
    const doc = get().profile.docs[index];
    set((s) => ({ profile: { ...s.profile, docs: s.profile.docs.filter((d) => d.id !== id), updatedAt: Date.now() } }));
    return { doc, index };
  },
  restoreDoc: (doc, index) => {
    let restored = false;
    set((s) => {
      // the same file may have been added again since it was removed (new id): don't list it twice (M-342)
      if (s.profile.docs.some((d) => d.id === doc.id || (d.name === doc.name && d.size === doc.size))) return {};
      const docs = [...s.profile.docs];
      docs.splice(Math.max(0, Math.min(index, docs.length)), 0, doc);
      restored = true;
      return { profile: { ...s.profile, docs, updatedAt: Date.now() } };
    });
    return restored;
  },
  setJobStatus: (id, status) => set((s) => {
    // won, lost and skipped record when they were decided; going back to found, drafting or bid (Skip Undo, Bid now)
    // clears it, so a stale skip time never marks a later step (e.g. "Waiting for the client") done
    const decided = status === 'won' || status === 'lost' || status === 'skipped' ? { decidedAt: Date.now() } : { decidedAt: undefined };
    const jobs = s.jobs.map((j) => (j.id === id ? { ...j, status, ...(status === 'bid' ? { bidAt: Date.now(), tailored: j.tailored ?? tailor(j, s.profile) } : {}), ...decided } : j));
    // manual actions are logged in the site's investigation process: Bid now (like an agent's own bid), Skip, and
    // Skip's Undo (skipped back to found); a call that does not change the status adds no step
    const was = s.jobs.find((j) => j.id === id);
    if (!was || was.status === status) return { jobs };
    const step: InvestigationStep | null =
      status === 'bid' ? { at: Date.now(), siteId: was.siteId, kind: 'bid', text: `You sent a bid for “${was.title}” with the profile tailored to it`, by: 'you' }
      : status === 'skipped' ? { at: Date.now(), siteId: was.siteId, kind: 'control', text: `You skipped “${was.title}”`, by: 'you' }
      : status === 'found' && was.status === 'skipped' ? { at: Date.now(), siteId: was.siteId, kind: 'control', text: `You restored “${was.title}”`, by: 'you' }
      : null;
    if (!step) return { jobs };
    return { jobs, steps: newestSteps([...s.steps, step]) };
  }),
  tick: (siteId) => {
    const st = get();
    const site = st.sites.find((x) => x.id === siteId);
    if (!site || site.state !== 'scanning') return;
    const now = Date.now();
    const mine = st.jobs.filter((j) => j.siteId === siteId);
    const drafting = mine.find((j) => j.status === 'drafting');
    const step = (kind: InvestigationStep['kind'], text: string): InvestigationStep => ({ at: now, siteId, kind, text });
    if (drafting) {
      // submit the tailored bid
      set((s) => ({
        jobs: s.jobs.map((j) => (j.id === drafting.id ? { ...j, status: 'bid', bidAt: now, tailored: tailor(j, s.profile) } : j)),
        steps: newestSteps([...s.steps, step('bid', `Submitted a bid for “${drafting.title}” with the profile tailored to it`)]),
      }));
      return;
    }
    // ticks run every 2.6 s but the roll's time bucket is 4 s: when this site already ran in the same bucket (e.g. the
    // last tick only opened a page, so the job count is unchanged), the site's page is added to the seed, so the tick
    // gets a fresh roll instead of repeating the same 'Learned: …' step or won/lost roll
    const bucket = Math.floor(now / 4000);
    const again = Math.floor(site.lastRunAt / 4000) === bucket;
    const r = seeded(siteId + mine.length + ':' + bucket + (again ? ':p' + site.page : ''))();
    if (r < .55) {
      // only the newest 200 jobs are saved, so a site's job count can drop after a reload: add 1 until no listed job has the id (M-345)
      const taken = new Set(st.jobs.map((j) => j.id));
      let n = mine.length + 100;
      while (taken.has(`${siteId}-j${n}`)) n++;
      const job = makeJob(site, n, now);
      const good = job.match >= 75;
      set((s) => ({
        jobs: [{ ...job, status: good ? 'drafting' : 'found' }, ...s.jobs],
        sites: s.sites.map((x) => (x.id === siteId ? { ...x, found: x.found + 1, lastRunAt: now } : x)),
        steps: newestSteps([...s.steps, step('read', `Read “${job.title}” (${job.company})`), step('match', `Match ${job.match}% — ${good ? 'drafting a tailored bid' : 'saved, below the bid threshold (75%)'}`), ...(good ? [step('draft', `Tailoring the profile: ${job.skills.slice(0, 2).join(', ')} first`)] : [])]),
      }));
    } else {
      set((s) => ({
        sites: s.sites.map((x) => (x.id === siteId ? { ...x, page: x.page + 1, lastRunAt: now } : x)),
        steps: newestSteps([...s.steps, step(r < .8 ? 'open' : 'learn', r < .8 ? `Opened results page ${site.page + 1}` : `Learned: ${learnLesson(r)} — shared with Homepage-01`)]),
      }));
    }
    // older bids get an answer now and then, the earliest sent first (jobs are added to the front of the list, so a
    // plain find() answered the newest bid and an early one could wait forever)
    const open = get().jobs
      .filter((j) => j.siteId === siteId && j.status === 'bid' && j.bidAt && now - j.bidAt > 20_000)
      .reduce<Job | undefined>((a, j) => (!a || (j.bidAt ?? 0) < (a.bidAt ?? 0) ? j : a), undefined);
    if (open && r > .7) set((s) => ({ jobs: s.jobs.map((j) => (j.id === open.id ? { ...j, status: r > .85 ? 'won' : 'lost', decidedAt: now } : j)), steps: newestSteps([...s.steps, { ...step('result', `${r > .85 ? 'Won' : 'Not selected for'} “${open.title}”`), outcome: r > .85 ? 'won' : 'lost' }]) }));
  },
}), { name: 'axion.jobs.v1', version: 1, storage: createJSONStorage(() => localStorage), partialize: (s) => ({ sites: s.sites, jobs: newestJobs(s.jobs), profile: s.profile, steps: newestSteps(s.steps, SAVED_STEPS_PER_SITE) }) as unknown as JobsState }));

if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === 'axion.jobs.v1') void useJobs.persist.rehydrate(); });
