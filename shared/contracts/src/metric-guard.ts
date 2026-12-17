/**
 * Improvement cycle 66 (R3-4): the writability inventory. Which stored fields feed a scorecard, KPI or dimension row, and who
 * can write each one: a person through a route, an agent identity through a service function, or the system.
 *
 * Why this exists: a metric that its own subject can write is open to Goodhart effects. The row registry (metric-registry.ts)
 * declares only the INPUT fields of each row. Whether a row is agent-writable is never typed by hand: `writabilityOf` derives it
 * from the sites below. Two server tests keep this honest: every non-GET route in the route table must be classified here (a new
 * write route fails until it is), and a scan of server/src finds every insert/update/delete on an input table and fails on a
 * site that is not declared.
 *
 * What it means (and does not). It classifies what the CODE PERMITS today. No route lets a client name an agent, and agents do
 * not execute yet (execution is disabled), so no agent writes anything in a running system today. An agent-writable field is one
 * where a service function takes an agent identity (the kind appears in its signature or its events), and where real execution
 * will write once it exists. When Stage 7 adds an executor, new sites will be added here and the flags will change.
 */
export type WriterKind = 'human' | 'agent' | 'system';

export interface InputField {
  /** one plain sentence: what the stored field says */
  what: string;
  /** the tables a write to it goes through (the source scan looks for insert/update/delete on them) */
  tables: readonly string[];
  /** for event-log and audit-log fields: a literal the writer's source must contain, since the table is shared by every kind of record */
  marker?: string;
}

export const INPUT_FIELDS = {
  'missions.state': { what: 'mission status and presentation (active, waiting, finished)', tables: ['missions'] },
  'mission_runs.started': { what: 'when a mission first ran', tables: ['mission_runs'] },
  'events.mission_state_changed': { what: 'the recorded moves of a mission between states', tables: [], marker: "type: 'mission.stateChanged'" },
  'tasks.status': { what: 'the state of a task (passed, failed, retried...)', tables: ['tasks'] },
  'tasks.owner': { what: 'which agent owns a task', tables: ['tasks'] },
  // c69: written only by a database trigger on tasks.owner (migration 0039), so the source scan cannot see it: the c69 registry test asserts that no file in server/src writes it,
  // and that every site that writes tasks.owner also lists this field. Migrations are outside the scan (see LIMITS in c66-writability.test.ts).
  'task_owner_history.owner': { what: 'the append-only list of who owned each task, recorded by a database trigger whenever the owner changes', tables: [] },
  'task_attempts.times': { what: 'when each attempt of a task started and finished', tables: ['task_attempts'] },
  'approval_requests.record': { what: 'an approval request: when it was asked, its tier and state', tables: ['approval_requests'] },
  'approval_decisions.decision': { what: 'a person\'s decision on an approval request', tables: ['approval_decisions'] },
  'mission_delegations.delegated_edge': { what: 'who delegated work to whom (edges of kind delegated)', tables: ['mission_delegations'] },
  'mission_delegations.verifies_edge': { what: 'which delegation edges verify a mission (edges of kind verifies, which the verified rule reads)', tables: ['mission_delegations'] },
  'delegation_briefs.brief': { what: 'the brief that came with a delegation', tables: ['delegation_briefs'] },
  'delegation_briefs.task_class': { what: 'the kind of task a brief names (c72), set by whoever delegates', tables: ['delegation_briefs'] },
  'delegation_briefs.difficulty': { what: 'how hard the delegator says the task is, 1 to 5 (c72), set by whoever delegates', tables: ['delegation_briefs'] },
  'agent_instances.assignment': { what: 'which agent works on a mission, and its state', tables: ['agent_instances'] },
  'task_reviews.review': { what: 'an independent review of a task: verdict, evidence, reviewer', tables: ['task_reviews'] },
  'mission_ledgers.progress': { what: 'the progress ledger of a mission', tables: ['mission_ledgers'] },
  'site_grants.window': { what: 'a website grant and when it was active', tables: ['site_grants'] },
  'failure_tags.mode': { what: 'which failure mode was named for a task, and by whom', tables: ['failure_tags'] },
  'failure_tags.status': { what: 'whether a person confirmed or rejected a failure tag', tables: ['failure_tags'] },
  'lesson_candidates.status': { what: 'a proposed lesson and its decision', tables: ['lesson_candidates'] },
  'playbooks.items': { what: 'the playbook items in force for an agent', tables: ['playbooks'] },
  'agent_version_proposals.status': { what: 'a version proposal and its decision', tables: ['agent_version_proposals'] },
  'audit_events.agent_rollback': { what: 'the audit record of an agent version rollback', tables: [], marker: "action: 'agent.rollback'" },
  'org_revisions.lines': { what: 'organisation revisions and their reporting lines', tables: ['org_revisions', 'org_edges'] },
  'eval_runs.results': { what: 'stored evaluation runs behind a verdict', tables: ['eval_runs'] },
  'agent_definitions.catalog': { what: 'the agent catalogue: department, active version', tables: ['agent_definitions'] },
} as const satisfies Record<string, InputField>;
export type InputFieldId = keyof typeof INPUT_FIELDS;
export const INPUT_FIELD_IDS = Object.keys(INPUT_FIELDS) as InputFieldId[];

export interface WriteSite {
  /** path under server/src */
  file: string;
  /** exported function that writes, or 'handler' for SQL written inline in a route handler */
  fn: string;
  /** who can reach it: 'human' = a signed-in person (route), 'agent' = a service function that takes an agent identity, 'system' = the simulator, seed or a timer */
  kinds: readonly WriterKind[];
  /** the routes that reach this site (as a person) */
  routes: readonly string[];
  writes: readonly InputFieldId[];
  /** what stands between an agent-written value and a row reading it, if anything (shown in the help; the row is still flagged) */
  gate?: string;
  note: string;
}

const R = (...r: string[]) => r;
export const WRITE_SITES: Record<string, WriteSite> = {
  missionRoutes: { file: 'missions/routes.ts', fn: 'handler', kinds: ['human'], writes: ['missions.state', 'mission_runs.started', 'events.mission_state_changed'],
    routes: R('POST /missions', 'PATCH /missions/:id', 'POST /missions/:id/share', 'POST /missions/:id/actions/:action', 'DELETE /missions/:id'),
    note: 'a person creates, edits, shares, acts on and deletes a mission; every state move is a person\'s action' },
  staffingRetry: { file: 'missions/staffing-retry.ts', fn: 'handler', kinds: ['human'], writes: ['missions.state'], routes: R('POST /missions/:id/staffing/retry'), note: 'a person clears a stalled-staffing flag' },
  staffingSim: { file: 'missions/staffing-sim.ts', fn: 'handler', kinds: ['system'], writes: ['missions.state', 'mission_runs.started', 'events.mission_state_changed'], routes: [],
    note: 'the staffing simulator (a timer) stands in for the future executor: it starts the first run and moves the mission to running' },
  createMission: { file: 'missions/service.ts', fn: 'createMission', kinds: ['human', 'system'], writes: ['missions.state'], routes: R('POST /missions'),
    note: 'evolution step 2: the create body of POST /missions, shared with the evolve CLI\'s `file` (Claude Code files an improve mission for an administrator); the mission starts planning' },
  evolveMissions: { file: 'cli/evolve-missions.ts', fn: 'handler', kinds: ['system'], writes: ['missions.state', 'mission_runs.started', 'events.mission_state_changed'], routes: [],
    gate: 'state moves are system actions of machine.ts only, decided by the host runner (the Guard\'s outcome); agent-written text is stored as presentation, never as a status',
    note: 'evolution step 2: the host runner claims improve missions, records progress and finishes them (verify+complete, fail, requestApproval, approvalDone); it ends the open run of a finished mission' },
  ledgerRoutes: { file: 'missions/ledger-routes.ts', fn: 'handler', kinds: ['human'], writes: ['mission_ledgers.progress'], routes: R('POST /missions/:id/ledgers/:kind'),
    note: 'the route writes author_kind human only; the database allows agent as an author kind, but no code path writes it' },
  seedDemo: { file: 'seed/demo.ts', fn: 'seedDemo', kinds: ['system'], writes: ['missions.state', 'mission_ledgers.progress'], routes: [], note: 'sample missions; DEMO rows are never counted in a scorecard' },
  taskRoutes: { file: 'tasks/routes.ts', fn: 'handler', kinds: ['human'], writes: ['tasks.status', 'tasks.owner', 'task_owner_history.owner', 'task_attempts.times'], routes: R('POST /tasks/:id/:action'),
    note: 'a person starts, retries, cancels or reassigns a task' },
  taskBackfill: { file: 'instances/backfill.ts', fn: 'backfillMissionControl', kinds: ['system'], writes: ['tasks.status', 'tasks.owner', 'task_owner_history.owner'], routes: [], note: 'creates tasks for sample missions (instances and edges go through instances/service.ts)' },
  instanceService: { file: 'instances/service.ts', fn: 'joinMission', kinds: ['agent', 'system'], writes: ['agent_instances.assignment', 'mission_delegations.delegated_edge'], routes: R('POST /tasks/:id/:action'),
    gate: 'it writes only delegated edges; the verified rule reads verifies edges, which no agent-reachable code writes',
    note: 'a manager agent joins a mission and delegates; its events name the agent as the actor. Today only the staffing simulator and the reassign route call it' },
  delegationHelper: { file: 'instances/service.ts', fn: 'insertDelegation', kinds: ['human', 'system'], writes: ['mission_delegations.verifies_edge'], routes: R('POST /tasks/:id/:action'),
    note: 'the edge kind is a parameter. The reassign route passes delegated, the sample backfill copies edges of any kind (system), and no agent-reachable caller passes verifies (HELPER_CALLERS fails if a new caller appears)' },
  recordReview: { file: 'tasks/reviews.ts', fn: 'recordReview', kinds: ['human', 'agent'], writes: ['task_reviews.review'], routes: R('POST /tasks/:id/reviews'),
    gate: 'the producer and the mission owner can never be the reviewer, and an accepted review needs evidence', note: 'takes a reviewer of kind user or agent; no route lets a client name an agent' },
  createBrief: { file: 'delegation/service.ts', fn: 'createBrief', kinds: ['human', 'agent'], writes: ['delegation_briefs.brief', 'delegation_briefs.task_class', 'delegation_briefs.difficulty'], routes: R('POST /missions/:id/delegation-briefs', 'POST /tasks/:id/:action'),
    note: 'a brief from a person, or from an agent instance when the delegation names one' },
  approvalRoutes: { file: 'approvals/routes.ts', fn: 'handler', kinds: ['human'], writes: ['approval_requests.record'], routes: R('POST /approvals/:id/decision'),
    note: 'only a person decides; the policy tier says which person' },
  recordDecision: { file: 'approvals/quality.ts', fn: 'recordDecision', kinds: ['human'], writes: ['approval_decisions.decision'], routes: R('POST /approvals/:id/decision'),
    note: 'c58: appends the decision row with its stored latency and queue size; called only by the decision route, with the signed-in person as the decider' },
  requestApproval: { file: 'approvals/service.ts', fn: 'requestApproval', kinds: ['agent', 'system'], writes: ['approval_requests.record'], routes: [],
    note: 'an agent asks for approval and later consumes an approved one; the demo seed calls it too. It never writes a mission state' },
  settleMission: { file: 'approvals/service.ts', fn: 'settleMission', kinds: ['system'], writes: ['missions.state', 'events.mission_state_changed'], routes: [],
    note: 'after a decision, or an expiry sweep, the server moves a mission from waiting for approval back to running; no actor is an agent' },
  createTag: { file: 'failures/service.ts', fn: 'createTag', kinds: ['human', 'agent'], writes: ['failure_tags.mode'], routes: R('POST /failure-tags'),
    gate: 'a tag is only proposed; a person must confirm it before a dimension counts it', note: 'taggedByKind may be agent; the route always passes user' },
  decideTag: { file: 'failures/service.ts', fn: 'decideTag', kinds: ['human'], writes: ['failure_tags.status'], routes: R('POST /failure-tags/:id/decision'), note: 'a person confirms or rejects' },
  proposeLesson: { file: 'agents/playbooks.ts', fn: 'proposeLesson', kinds: ['human', 'agent'], writes: ['lesson_candidates.status'], routes: R('POST /agents/:id/lessons'),
    gate: 'a lesson is only proposed; an administrator decides', note: 'kind may be agent; agents have no session, so they can never decide' },
  playbookRoutes: { file: 'agents/playbooks.ts', fn: 'handler', kinds: ['human'], writes: ['lesson_candidates.status', 'playbooks.items'], routes: R('POST /lessons/:lid/decision', 'POST /agents/:id/playbook/rollback'), note: 'an administrator accepts, rejects or rolls back' },
  versionRoutes: { file: 'agents/versions.ts', fn: 'handler', kinds: ['human'], writes: ['agent_version_proposals.status', 'audit_events.agent_rollback'],
    routes: R('POST /agents/:id/version-proposals', 'POST /version-proposals/:pid/decision', 'POST /version-proposals/:pid/withdraw', 'POST /agents/:id/rollback'), note: 'administrators propose, decide, withdraw and roll back' },
  switchVersion: { file: 'agents/service.ts', fn: 'switchVersion', kinds: ['human'], writes: ['agent_definitions.catalog'], routes: R('POST /agents/:id/version-proposals', 'POST /version-proposals/:pid/decision', 'POST /agents/:id/rollback'), note: 'moves the active version' },
  agentRoutes: { file: 'agents/routes.ts', fn: 'handler', kinds: ['human'], writes: ['agent_definitions.catalog'], routes: R('POST /agents', 'PATCH /agents/:id'), note: 'administrators create and edit agents' },
  agentSeed: { file: 'agents/seed.ts', fn: 'seedCompany', kinds: ['system'], writes: ['agent_definitions.catalog'], routes: [], note: 'the built-in catalogue' },
  createOrgRevision: { file: 'agents/org.ts', fn: 'createOrgRevision', kinds: ['human', 'system'], writes: ['org_revisions.lines'], routes: R('POST /organization/proposals/:id/decision'), note: 'an applied org proposal (administrator) or the seed' },
  startRun: { file: 'evolution/eval-runs.ts', fn: 'startRun', kinds: ['system'], writes: ['eval_runs.results'], routes: [],
    gate: 'the judge label must resolve to a vendor and the evaluator must be named; the database refuses a second run on a holdout and an agent as its own evaluator',
    note: 'c53: the writer-side check for a new run record. Not a route and not called by any server code yet (only tests); a future evaluation worker would call it' },
  e2eCapacitySeed: { file: 'cli/e2e-capacity-seed.ts', fn: 'handler', kinds: ['system'], writes: ['approval_requests.record', 'approval_decisions.decision'], routes: [],
    note: 'c65: harness only (api-c65.mjs), refuses a database that is not an e2e one; seeds approvals and decisions for the review-capacity screens' },
  e2eExtraApprovals: { file: 'cli/e2e-extra-approvals.ts', fn: 'handler', kinds: ['system'], writes: ['delegation_briefs.brief', 'delegation_briefs.task_class', 'delegation_briefs.difficulty'], routes: [],
    note: 'c58: harness only (api-c58.mjs), refuses a database that is not an e2e one; gives one agent a real brief so the Rule-of-Two flags can derive. It asks its approvals through requestApproval (HELPER_CALLERS)' },
  e2eSkillFixture: { file: 'cli/e2e-skill-fixture.ts', fn: 'handler', kinds: ['system'], writes: ['tasks.status', 'tasks.owner', 'task_owner_history.owner', 'delegation_briefs.brief', 'delegation_briefs.task_class', 'delegation_briefs.difficulty'], routes: [],
    note: 'c72: harness only (api-c72.mjs), refuses a database that is not an e2e one; gives two agents finished tasks whose briefs name a task class and a difficulty, so the skill screens show filled, null and unrated cells' },
  e2eTaskFixture: { file: 'cli/e2e-task-fixture.ts', fn: 'handler', kinds: ['system'], writes: ['tasks.status', 'tasks.owner', 'task_owner_history.owner'], routes: [],
    note: 'G1: harness only (api-livestatus-loading.mjs, api-brief-error-alert.mjs, api-brief-retry.mjs), refuses a database that is not an e2e one; adds one task to a real mission, so the task drawer can open (real missions get no tasks, the DEMO ones are hidden)' },
  e2eStrategyFixture: { file: 'cli/e2e-strategy-fixture.ts', fn: 'handler', kinds: ['system'], writes: [], routes: [],
    note: 'evolution step 4 (C13): harness only (api-evolve-strategy.mjs), refuses a database that is not an e2e one; seeds evolve_strategies (v1 active, v2 refused, v3 retired), evolve_bench_runs and evolve_bench_results for the Strategy section and the rollback select, and (step 7) evolve_population, evolve_bench_margins and evolve_selections for the Population card. Note-only: none of these tables is an input of a scorecard, KPI or dimension row' },
  e2eAttackerFixture: { file: 'cli/e2e-attacker-fixture.ts', fn: 'handler', kinds: ['system'], writes: ['missions.state'], routes: [],
    note: 'evolution step 5 (C4): harness only (api-evolve-attacker.mjs), refuses a database that is not an e2e one; gives 1..4 improve missions the script created an evolve record with an attack (presentation.evolve, as the runner CLI\'s progress writes it), and seeds their evolve_changes rows and the runner status with the 7-day attack counts' },
  e2eOutcomeFixture: { file: 'cli/e2e-outcome-fixture.ts', fn: 'handler', kinds: ['system'], writes: ['missions.state'], routes: [],
    note: 'evolution step 6: harness only (api-evolve-outcomes.mjs), refuses a database that is not an e2e one; gives 4 improve missions the script created a live evolve record with an outcome check record (presentation.evolve, as the runner CLI\'s outcome command writes it), turns a fifth into the outcome check\'s revert waiting for the owner, and seeds their evolve_changes rows and the runner status with the 7-day outcome counts and the chat check' },
  e2eAttention: { file: 'cli/e2e-attention.ts', fn: 'handler', kinds: ['system'], writes: ['tasks.status', 'task_attempts.times', 'task_reviews.review', 'failure_tags.mode', 'agent_version_proposals.status'], routes: [],
    note: 'c68: harness only (api-c68.mjs), refuses a database that is not an e2e one; seeds one item of each attention kind (a failed task, a review, a tag, a proposal, an approval, a lesson). It also calls requestApproval and proposeLesson (HELPER_CALLERS)' },
  grantRoutes: { file: 'grants/routes.ts', fn: 'handler', kinds: ['human'], writes: ['site_grants.window'], routes: R('POST /site-grants', 'POST /site-grants/:id/revoke'), note: 'administrators issue and revoke website grants' },
};

/**
 * Exported write helpers, and the files in server/src that import each (a test compares this with the real imports). A new importer fails the test until it is
 * listed here, which is the moment to ask what identity it passes and whether it needs a site above.
 */
export const HELPER_CALLERS: Record<string, readonly string[]> = {
  insertDelegation: ['instances/backfill.ts', 'tasks/routes.ts'],
  insertInstance: ['instances/backfill.ts', 'missions/staffing-sim.ts'],
  joinMission: ['missions/staffing-sim.ts'],
  setInstanceState: [],
  attachSimBrief: ['instances/service.ts'],
  // c63: the failure-pattern rule opens a lesson candidate with channel 'tool_output', proposed by the system from a person's confirmation; only an administrator can accept it
  proposeLesson: ['cli/e2e-attention.ts', 'failures/patterns.ts'],
  createTag: ['failures/routes.ts'],
  decideTag: ['failures/routes.ts'],
  recordReview: ['tasks/routes.ts'],
  createBrief: ['delegation/routes.ts', 'tasks/routes.ts'],
  requestApproval: ['cli/e2e-attention.ts', 'cli/e2e-extra-approvals.ts', 'seed/demo.ts'],
  // c76 (parked): a release record that touches a guardrail path spends the bound R4 approval in the same transaction as the record (nothing executes)
  consumeApproval: ['releases/routes.ts'],
  settleMission: ['approvals/routes.ts'],
  createOrgRevision: ['agents/routes.ts', 'agents/seed.ts', 'organization/proposals.ts'],
  switchVersion: ['agents/versions.ts'],
  addVersion: ['agents/routes.ts', 'agents/seed.ts'],
};

/** Non-GET routes that write no scorecard, KPI or dimension input, each with the reason. A route listed here and also reaching a site above is reported. */
const ID = 'writes sign-in, device or profile records; no scorecard, KPI or dimension row reads them';
const CHAT = 'writes conversation messages; no scorecard, KPI or dimension row reads them';
const ORG = 'writes an organisation proposal record; a row reads org revisions, which only the approved decision route writes';
export const ROUTE_NO_INPUT: Record<string, string> = {
  'DELETE /me/devices/:did': ID, 'DELETE /users/:id/devices/:did': ID, 'PATCH /me': ID, 'PATCH /users/:id': ID, 'POST /auth/cancel': ID, 'POST /auth/connect': ID, 'POST /auth/logout': ID,
  'POST /me/password': ID, 'POST /users/:id/approve': ID, 'POST /users/:id/devices/:did/:action': ID, 'POST /users/:id/reject': ID,
  'POST /channels/:key/messages': CHAT, 'POST /channels/admin/:userId/messages': CHAT, 'POST /threads/:id/messages': CHAT, 'POST /missions/:id/threads': CHAT,
  'POST /uploads': 'stores an uploaded file; a review may cite it as evidence, but no row reads the upload itself',
  'POST /notifications/:id/ack': 'marks a notice read; notices are not an input of any row', 'POST /notifications/ack-all': 'marks notices read; notices are not an input of any row',
  'POST /agents/:id/mentoring': 'writes a mentoring plan; no row reads plans', 'POST /mentoring/:pid/close': 'closes a mentoring plan; no row reads plans', 'POST /mentoring/:pid/milestones/:mid/done': 'ticks a mentoring milestone; no row reads plans',
  'POST /company/metric-audits': 'appends a human audit label (administrators only) to its own table; a row\'s flag reads the labels, but no row\'s value or input does',
  'POST /skills/:sid/retirement-dismiss': 'c59: dismisses a retirement proposal on a skill record; no row reads skills',
  'POST /failure-tags/:id/attributions': 'c60: appends an attribution (which step or mechanism a tag points at) to its own append-only table; no scorecard, KPI or dimension row reads attributions, only the OTel export does',
  'POST /cloud-models/:id/manage': 'Updates provider settings and audits the action. Neither feeds a scorecard.',
  'PUT /chat-model': 'owner 2026-11-25: stores the tenant\'s chat model order (chat_model_routes) and one audit row; no scorecard input table is written',
  'POST /cloud-models/:id/complete': 'owner 2026-11-24: sends one prompt to a live cloud model and appends one audit row (sizes and timing only); no scorecard input table is written',
  'POST /releases': 'c76 (parked): appends a release record (a claim about what was released, with the guardrail-path denial); nothing executes and no row reads releases', 'POST /releases/:id/marks': 'c76 (parked): appends a last-good or rollback-target mark; nothing executes and no row reads releases',
  'POST /artifacts': 'c76 (parked): appends artifact metadata (a hash, size, media type and producer claim); no file is stored and no row reads artifacts', 'POST /artifacts/:id/versions': 'c76 (parked): appends one more immutable version of artifact metadata; no file is stored and no row reads artifacts',
  'POST /skills': 'writes a skill record; no row reads skills', 'POST /skills/:sid/approve': 'writes a skill record; no row reads skills', 'POST /skills/:sid/retire': 'writes a skill record; no row reads skills',
  'POST /tasks/:id/forecasts': 'c86: appends a person\'s forecast (a probability, before the first review) to its own append-only table; no scorecard, KPI or dimension row reads forecasts, and the outcome is read from reviews, never written',
  'PUT /evolve/settings': 'evolution step 3: stores the tenant\'s loop limits and the ideas switch (evolve_settings) and one audit row (administrators only); no scorecard, KPI or dimension row reads them',
  'POST /evolve/pause': 'evolution step 3: the kill switch, pauses or resumes the host runner (evolve_settings) and one audit row (administrators only); no scorecard, KPI or dimension row reads it',
  'PUT /evolve/changes/:id/thumb': 'evolution step 3: stores an administrator\'s thumb on a live change (evolve_thumbs) and one audit row; only the Evolution page and the host runner read thumbs, no scorecard input',
  'POST /evolve/strategies/:version/activate': 'evolution step 4: the strategy rollback, moves the active strategy back to a version that was active before (evolve_strategies), stamps the last rollback time (evolve_settings) and one audit row (administrators only); no scorecard, KPI or dimension row reads strategies',
  'PUT /evolve/steps/:n': 'evolution step 15: stores a step draft (evolve_steps) and one audit row (administrators only); no scorecard, KPI or dimension row reads steps',
  'POST /evolve/steps/:n/freeze': 'evolution step 15 (ruling R6 of S15): files the owner\'s freeze as an F1 request for the host runner (evolve_step_requests) and one audit row (the owner only); the runner then freezes the rules version; no scorecard, KPI or dimension row reads requests',
  'POST /evolve/steps/:n/retry': 'evolution step 16: files the next attempt of a failed phase as a request for the host runner (evolve_step_requests) and one audit row (the owner only); no scorecard, KPI or dimension row reads requests',
  'POST /evolve/steps/:n/stop': 'evolution step 16: files the owner\'s stop of a running build as a request for the host runner (evolve_step_requests) and one audit row (the owner only); no scorecard, KPI or dimension row reads requests',
  'POST /evolve/steps/:n/close': 'evolution step 16: closes or abandons a step (evolve_steps), refuses its open requests (evolve_step_requests), appends a note event (evolve_step_events) and one audit row (the owner only); no scorecard, KPI or dimension row reads them',
  'POST /evolve/steps/:n/requests': 'evolution step 15: stores a request for the host runner (evolve_step_requests) and one audit row (administrators only); no scorecard, KPI or dimension row reads requests',
  'POST /operations/halts': 'Phase A (A2): appends a halt or lift row to its own append-only table and one audit row (administrators only); nothing runs, and no scorecard, KPI or dimension row reads halts',
  'POST /organization/proposals': ORG, 'POST /organization/proposals/:id/withdraw': ORG, 'POST /organization/revisions/:seq/rollback-proposal': ORG,
  'PUT /organization/proposals/:id/plan': 'c85: writes the plan record of a pending organisation proposal (a plan names registry metrics but is not an input of any row); no row reads plans',
  'POST /organization/proposals/:id/plan/amendments': 'c85: appends an amendment to the plan of an applied organisation proposal, in its own append-only table; no scorecard, KPI or dimension row reads plans',
};

export const ALL_WRITE_ROUTES: readonly string[] = [...new Set([...Object.values(WRITE_SITES).flatMap((s) => s.routes), ...Object.keys(ROUTE_NO_INPUT)])].sort();

export interface Writability {
  /** true when any input can be written by an agent identity through a declared site */
  agentWritable: boolean;
  /** every writer kind that reaches any input */
  kinds: WriterKind[];
  /** the agent-reachable sites, by id, with what gates them */
  agentSites: { site: string; fn: string; gate: string | null }[];
}

/** Pure. Derived from the sites, never typed per row. */
export function writabilityOf(inputs: readonly string[], sites: Record<string, WriteSite> = WRITE_SITES): Writability {
  const kinds = new Set<WriterKind>();
  const agentSites: Writability['agentSites'] = [];
  for (const [id, s] of Object.entries(sites)) {
    if (!s.writes.some((w) => inputs.includes(w))) continue;
    for (const k of s.kinds) kinds.add(k);
    if (s.kinds.includes('agent')) agentSites.push({ site: id, fn: s.fn, gate: s.gate ?? null });
  }
  return { agentWritable: agentSites.length > 0, kinds: [...kinds].sort(), agentSites };
}
