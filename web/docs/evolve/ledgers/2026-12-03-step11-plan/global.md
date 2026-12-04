## Global Constraints

- Anti-gaming (step 4 §6.5, binding): no task id, per-task result or repeat subset in any reason, line, page, CLI output or committed doc.
- Nothing is deployed with the owner's approval unless it is the exact approved patch: `git patch-id --stable` of `held.base..held.commit` equals that of `live..replayed`, both computed from git at approve time.
- A marker file, a tick or the runner never authorizes a deploy; only the owner's `approve` process deploys a held change, under the runner lock.
- Before `fx.missions.approved(id)` nothing changes on the mission (as today).
- golive never resumes a pause it did not make, other than a pause in golive's own reason format taken over under golive's lock; exit 7 still ends paused.
- No commits to `main`. Never touch `/srv/axion-evolve/*`. Runner and Guard tests only (no server DB tests); no subagents of your own; report to the file the controller names. Commit by path only (other implementers work in the same tree).

## Review Focus

1. A line in `web/scripts/x.mjs` with both `p.request.fetch(base + …)` and a bare `fetch(` → still flagged; `p.request.fetch('https://evil.example/x')` → the URL flag fires.
2. The approve marker with a dead pid, or older than 3 h → ignored by the tick and the bench (and removed by the tick); Ctrl-C during the wait removes it.
3. A replay whose cherry-pick applies cleanly but whose patch id differs (git merged context differently) → nothing deployed.
4. A replay that fails after its ref was written: the throw-away worktree is removed; nothing on the mission changed.
5. golive started while another golive holds the lock → exit 2 before any pause; golive's own earlier pause plus an active quota pause → left alone.

- Spec: web/docs/evolve/2026-12-03-step11-design.md (read §3 for your ruling). Server/test DB env is NOT available to you: never run server vitest.
