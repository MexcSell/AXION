// Step 6 (outcome metrics and simulated users): the shapes every measure part shares. Pure; no I/O. Imported by the Guard
// (`axion-guard measure`), the journeys and personas scripts' result parsers, and the runner's verdict rule.

export type Side = 'base' | 'cand';
export type JourneyRun = { round: number; side: Side; journey: string; ok: boolean; readyMs: number | null; failedRequests: number; consoleErrors: string[] };
export type ChatAnswer = { turn: 1 | 2 | 3; question: string; answer: string; ms: number | null; failed: boolean; score: number | null; why: string };
export type PersonaTranscript = { persona: string; answers: ChatAnswer[]; judgeError: string | null };
export type ChatSide = { personas: PersonaTranscript[]; answersAsked: number; answersCaused: number };
/** S6-R21: `agentsByDepartment` (department -> agent names) lets the judge check the roster every role sees through the GM */
export type Facts = { missionsByStatus: Record<string, number>; agents: number; agentsByDepartment: Record<string, string[]>; openMissions: { title: string; shared: boolean }[];
  pendingApprovals: number };
export type MeasureMetrics = { v: 1; kind: 'ab' | 'chat'; cand: string; base: string | null; order: Side[][]; journeys: JourneyRun[];
  chat: { base: ChatSide | null; cand: ChatSide } | null; facts: Facts | null; seconds: number };

/** Caps on what one measure run may write into the history end line (strings are cut, lists truncated, by the writer). */
export const MEASURE_BOUNDS = { signature: 200, signaturesPerRun: 10, question: 300, answer: 600, why: 200, openMissions: 20, title: 100, departments: 20, agentsPerDepartment: 40, agentName: 60, endLineBytes: 131_072 } as const;
/** the last stdout line of a script is `<MARK>{json}` */
export const JOURNEYS_RESULT_MARK = 'AXION-JOURNEYS-RESULT ';
export const PERSONAS_RESULT_MARK = 'AXION-PERSONAS-RESULT ';

/**
 * The journey contract (evolve/outcomes/journey-contract.json): what the journeys script visits. Each journey opens `route`
 * and waits for the element marked `data-journey="<ready>"`. `open` (an element to click, e.g. the first row of a list) then
 * `then` (the marker that shows after the click) make a second step; `post` (type one message into the chat and send it) then
 * `sent` (the marker that shows once the reply arrived) make a chat step. `inputs` (1..5 markers, no duplicates) name the elements
 * the journey fills or clicks, in order, so no journey depends on visible labels (the sign-in journey: name input, password input,
 * submit button). Markers use the same character rule as names.
 */
export type JourneyContract = { version: 1; journeys: { name: string; route: string; ready: string; open?: string; then?: string; post?: boolean; sent?: string; inputs?: string[] }[] };

const NAME_RE = /^[a-z][a-z0-9-]{1,40}$/;
const MARKER_RE = NAME_RE;
const MAX_JOURNEYS = 10;
const TOP_KEYS = ['version', 'journeys'];
const JOURNEY_KEYS = ['name', 'route', 'ready', 'open', 'then', 'post', 'sent', 'inputs'];
const MAX_INPUTS = 5;
const MARKER_FIELDS = ['ready', 'open', 'then', 'sent'] as const;

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Strict parse of the contract file; throws an Error naming the first problem. */
export function parseContract(text: string): JourneyContract {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`journey contract is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(raw)) throw new Error('journey contract must be a JSON object');
  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) throw new Error(`journey contract: unknown key ${JSON.stringify(k)}`);
  if (raw.version !== 1) throw new Error(`journey contract: version must be 1, got ${JSON.stringify(raw.version)}`);
  if (!Array.isArray(raw.journeys)) throw new Error('journey contract: journeys must be an array');
  const n = raw.journeys.length;
  if (n < 1 || n > MAX_JOURNEYS) throw new Error(`journey contract: journeys must hold 1..${MAX_JOURNEYS} entries, got ${n}`);
  const seen = new Set<string>();
  const journeys: JourneyContract['journeys'] = raw.journeys.map((j: unknown, i: number) => {
    const at = `journey ${i + 1}`;
    if (!isObject(j)) throw new Error(`journey contract: ${at} must be an object`);
    for (const k of Object.keys(j)) if (!JOURNEY_KEYS.includes(k)) throw new Error(`journey contract: ${at}: unknown key ${JSON.stringify(k)}`);
    if (typeof j.name !== 'string' || !NAME_RE.test(j.name)) throw new Error(`journey contract: ${at}: name ${JSON.stringify(j.name)} must match ${NAME_RE.source}`);
    if (seen.has(j.name)) throw new Error(`journey contract: duplicate journey name ${JSON.stringify(j.name)}`);
    seen.add(j.name);
    if (typeof j.route !== 'string' || !j.route.startsWith('/') || j.route.includes('//') || /[\s\u0000-\u001f\u007f]/u.test(j.route)) {
      throw new Error(`journey contract: ${at} (${j.name}): route must be a string starting with '/', without '//', whitespace or control characters`);
    }
    const out: JourneyContract['journeys'][number] = { name: j.name, route: j.route, ready: '' };
    for (const f of MARKER_FIELDS) {
      const v = j[f];
      if (v === undefined) {
        if (f === 'ready') throw new Error(`journey contract: ${at} (${j.name}): ready marker is required`);
        continue;
      }
      if (typeof v !== 'string' || !MARKER_RE.test(v)) throw new Error(`journey contract: ${at} (${j.name}): ${f} must be a marker matching ${MARKER_RE.source}`);
      out[f] = v;
    }
    if (j.inputs !== undefined) {
      if (!Array.isArray(j.inputs) || j.inputs.length < 1 || j.inputs.length > MAX_INPUTS) throw new Error(`journey contract: ${at} (${j.name}): inputs must be a list of 1..${MAX_INPUTS} markers`);
      for (const m of j.inputs) if (typeof m !== 'string' || !MARKER_RE.test(m)) throw new Error(`journey contract: ${at} (${j.name}): inputs must be markers matching ${MARKER_RE.source}`);
      if (new Set(j.inputs).size !== j.inputs.length) throw new Error(`journey contract: ${at} (${j.name}): inputs hold a marker twice`);
      out.inputs = [...(j.inputs as string[])];
    }
    if (j.post !== undefined) {
      if (typeof j.post !== 'boolean') throw new Error(`journey contract: ${at} (${j.name}): post must be a boolean`);
      out.post = j.post;
    }
    return out;
  });
  return { version: 1, journeys };
}

/** Every ready/open/then/sent/inputs marker of the contract, sorted, without duplicates (the web app must carry each as data-journey). */
export function contractMarkers(c: JourneyContract): string[] {
  const all = new Set<string>();
  for (const j of c.journeys) {
    for (const f of MARKER_FIELDS) if (j[f] !== undefined) all.add(j[f]);
    for (const m of j.inputs ?? []) all.add(m);
  }
  return [...all].sort();
}

/** S6-R13: which side measures first in each round; alternates, base first in round 1. */
export function roundOrder(rounds = 3): Side[][] {
  return Array.from({ length: Math.max(0, rounds) }, (_, i): Side[] => (i % 2 === 0 ? ['base', 'cand'] : ['cand', 'base']));
}
