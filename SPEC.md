# Roboto: specification

> Status: draft v0.3, 2026-11-27 (v0.3: efficiency as a goal, prompt-and-go, one instance per workspace, providers and messaging; v0.2: autonomous VPS mode, Roboto owns git and GitHub). Owner: Ricardo Souza (@0xSkinnyG).
> This file is the source of truth for what Roboto is and the order it gets built in.
> Agents working on this repo read it first. Change it in its own commit, never as a side effect.

## 1. What it is

Roboto is a multi-agent orchestrator that develops software projects on its own, in small
reviewed steps. Give it a repository and a backlog. It picks the next task, plans it, implements
it in an isolated git worktree, has a separate agent review the change, and merges it, or stops
and asks a human. Every agent call, its cost, and its outcome are recorded and visible live.

It is the successor of `devloop` (a Python script driving `claude -p`). The workflow is the same;
the core and stack change:

| | devloop | Roboto |
|---|---|---|
| Agent loop | `claude -p` subprocess, JSON parsed from stdout | Agent SDKs in-process (Claude, and Codex for any role), typed messages |
| State | files in `.pipeline/` | Postgres (Prisma), files exported for humans |
| Scheduling | `while` loop + `sleep` | BullMQ queues, delayed and repeatable jobs on Redis |
| Guards | diff checked after the step | SDK hooks block the tool call before it happens |
| Control | CLI, files, Discord bot | REST API (Hono), CLI, cockpit, MCP server, Discord later |
| Visibility | log files | live event stream to a React cockpit |
| Language | Python | TypeScript end to end |

### Goals, in order
1. **Works unattended for days on a real project** (first: `autoclip`, then the Job Alerts product)
   without wasting money: hard budget caps, no runaway loops, recoverable after any crash.
2. **Efficient**: finishing a task should cost fewer tokens, and so less money, than doing the same
   work in an interactive coding assistant or a chat app. This is designed in (see "Efficient by
   design") and it is only claimed once it is measured (see "Measuring efficiency").
3. **Prompt and go**: in any workspace, one command with a prompt starts working on it. No project
   setup, no server to run first (see "Prompt and go").
4. **Portfolio piece**: shows production backend skills (queues, Postgres, observability, typed
   APIs, tests) plus agent engineering (SDK, hooks, MCP, evaluator loops). Public repo, clean
   README, a recorded demo.
5. **Product later**: multi-tenant, each customer brings their own API key. v1 is single-user, but
   every design choice must keep many users and many workspaces possible (see "Instances and scale").

### How it runs: autonomous, on a VPS, with full access
Roboto is meant to be dropped on a VPS under its own unix user (or in a container) and left alone.
It has real credentials and uses them without asking:

- It **owns git and GitHub**: it creates repositories, creates branches, commits, pushes, and
  opens pull requests itself. A person never has to "set up the repo" for it. `roboto doctor`
  checks the credentials; `roboto repo create <owner/name>` makes the repository when it is missing.
- It commits **as the identity configured in git on that machine** (`git config user.name` and
  `user.email`). Roboto never hardcodes or invents an author, and never writes Claude into commit
  messages. `roboto doctor` fails if no identity is set.
- It works **nonstop**: about one commit an hour per project by default (`step_delay_seconds =
  3600`), 24 hours a day, restarting itself after recoverable stops. Pace and money are set by
  config, not by a human being present.
- The agents run with `permissionMode: "bypassPermissions"` inside that dedicated user. The
  safety rails in section 7 exist to stop mistakes and runaway spend, not to ask for permission.

### Efficient by design
Roboto's thesis is that most of what an interactive assistant spends tokens on is not the work.
These rules make it spend on the work only. Each is enforced in code or in an agent file, not left to
a prompt's good intentions:

1. **The orchestrator is not a model.** Picking the order, pacing, budgets, retries, git, merging and
   notifying are ordinary code. Waiting and watching cost no tokens. An idle Roboto spends nothing.
2. **One task, one fresh context.** Each task starts from a clean session with only that task. Nothing
   accumulates across tasks, so the cost of task 50 is the cost of task 1. A session is resumed only
   inside one task's review rounds, where the cached context pays off.
3. **The cheapest model that does the job, per role.** The dispatcher and observer are read-only and
   small; only the executor needs the strongest model. Each role has its own model, provider, effort,
   turn limit and dollar limit (`roboto models`).
4. **Checks run in code.** Tests, types and lint run as plain commands. Only a failure's tail goes back
   to an agent. No model is asked "did the tests pass".
5. **Small steps.** A task is sized to fit one reviewed commit. Small diffs mean short reviews and few
   rounds.
6. **Hard limits everywhere.** A cap per step, per day and across the machine; a stall stops the loop
   instead of spending on a task that does not move.
7. **Know what it cost.** Every step records its model, provider, tokens and dollars, and whether the
   dollars are estimated.

### Measuring efficiency
A claim of "uses less" is only made with numbers Roboto produced:
- **Metrics**: tokens and dollars per merged task, review rounds per task, and the share of spend on
  each role. The ledger records them; `roboto report` prints them.
- **Benchmark**: a fixed set of small tasks on a fixed repository, done by Roboto and by an interactive
  assistant with the same model and the same acceptance checks. Compare cost to a passing, reviewed
  change. Publish the tasks, the method and the raw ledgers so anyone can rerun it.
- **Claims policy**: marketing text states the thesis and the design rules above. It states a number
  only after a benchmark run produced it, and names the run. Until then it says "designed to".

### Prompt and go
`roboto "add dark mode to the settings page"`, run inside any workspace, does the whole thing:
1. If the workspace has no `roboto.toml`, it writes one from what it can detect (git, the default
   branch, and test/typecheck/build commands from `package.json`, `pyproject.toml` or `Makefile`).
2. If there is no backlog, it plans one from the repository and the prompt (see "No backlog? Roboto
   writes one"). Otherwise it turns the prompt into a task through the inbox, like `roboto ask`.
3. It starts this workspace's orchestrator, or attaches to it if one is already running, and streams
   what happens. Ctrl-C detaches; `roboto stop` stops it.
No daemon, database or account is needed for this path. Everything it needs is in the workspace's
`.roboto/` folder and the user's own credentials.

### No backlog? Roboto writes one
A repository does not need a backlog. When `backlog.md` is missing, empty, or has no open tasks left,
Roboto plans one itself, from the repository, aiming at a working, finished project:
1. **Read the context** with a read-only **planner** agent: README and docs, the manifest and layout,
   the configured check commands, TODO/FIXME markers, open issues when GitHub is reachable,
   recent commits, and the prompt if the person gave one.
2. **State the goal** in a few lines at the top of the backlog: what "successful" means for this
   project, inferred from the context (the prompt wins over the inference). A person can edit it.
3. **Plan small tasks** in dependency order, each sized for one reviewed commit with a check that proves it
   (a test that passes, a command that succeeds). The first tasks make the project buildable and
   tested if it is not: a failing check is the first thing to fix.
4. **Keep going**: when the open tasks run out, plan again from the new state, against the same goal,
   until the goal is met or nothing useful is left. Then Roboto reports and idles at no cost.
Rules that keep this cheap and safe:
- The planner is read-only and bounded (turns and dollars like any role). Its answer is parsed and
  validated by code: a task count cap per plan (default 8), unique keys, known dependencies, titles and
  bodies of bounded length. An invalid plan is a stop, not a guess.
- It plans only when there is nothing to do, never in the middle of a task, and at most once per run.
- Tasks that need a decision only a person can make (a product choice, a credential) are written as
  `[!]` human tasks, not attempted.
- A plan is committed to the backlog like any other change, so it is reviewable in git history, and a
  person can reorder, edit or delete tasks at any time. Inbox asks still go on top.
- It never plans changes to protected paths, and the stall and budget rules apply to planned work as
  to any other.

### Instances and scale
The unit is the **instance**: one orchestrator for one workspace (one git repository, one branch of
work at a time).
- Running Roboto in a different workspace starts a different instance. Instances share nothing but the
  machine and, optionally, a machine-wide spending cap in `~/.roboto/`.
- A workspace has at most one live instance. A lock in `.roboto/` (process id and a heartbeat) makes a
  second start attach instead of competing; a stale lock from a crash is taken over.
- Several users on one machine each run their own instances under their own unix user, with their own
  keys and budgets.
- Scaling is by adding instances, not by making one instance parallel. An instance is a plain process,
  so a supervisor (`roboto serve`, systemd, a container scheduler) can run hundreds.
- The seams that keep this open: `packages/core` is pure and takes every outside thing as a port
  (agent runner, git, checks, backlog, store, notifier, clock). Moving from files to Postgres, or from
  a process to a container worker, replaces an adapter and leaves the core alone.
- Not built yet, and said so: the machine-wide cap, the registry (`roboto ps`), the supervisor, and
  per-tenant keys. Today an instance is a CLI process with a file store.

### Non-goals for v1
- Parallel executors on the same repo. Code is poorly parallelizable; one task at a time per
  workspace. Many workspaces at once is the intended way to scale.
- A general agent framework. Roboto runs one workflow (plan, build, review, merge) well.
- Hosting user code. It runs on the owner's machine or one VPS.
- Its own model API or router. Roboto does not proxy or pool models; each role names a provider
  (Claude or Codex) and a model, and the provider's SDK does the calling.

## 2. Stack

- **Runtime:** Node.js 22 LTS, TypeScript (strict), pnpm workspaces.
- **Agent loop:** `@anthropic-ai/claude-agent-sdk` (`query()`, `AgentDefinition`, hooks,
  `createSdkMcpServer`, `tool()`), and `@openai/codex-sdk` for roles set to the `codex` provider.
- **API:** Hono, with zod schemas and generated OpenAPI.
- **Queue:** BullMQ on Redis.
- **DB:** PostgreSQL with Prisma.
- **Realtime:** WebSocket (or SSE) from the API to the cockpit.
- **Cockpit:** React + Vite.
- **Tests:** Vitest. A fake SDK (`FakeAgent`) so tests never spend money.
- **Ops:** Docker Compose (api, worker, postgres, redis), structured JSON logs (pino).
- **CI:** GitHub Actions: typecheck, lint, test, build.

## 3. Repository layout

```
roboto/
  SPEC.md                 this file
  CLAUDE.md               short rules for agents working on this repo (links here)
  README.md               what it is, demo gif, quickstart
  docs/
    ARCHITECTURE.md       components, data flow, sequence diagrams
    PIPELINE.md           the state machine, step by step, with every stop reason
    GUARDS.md             each guard: what it blocks, where, and its test
    DECISIONS.md          ADR log, one entry per decision that is hard to undo
    MIGRATING_FROM_DEVLOOP.md
  agents/
    dispatcher.md         role prompts, frontmatter + body (section 6)
    executor.md
    observer.md
  apps/
    api/                  Hono: REST, WebSocket, OpenAPI
    worker/               BullMQ workers; the only process that calls the SDK
    cockpit/              React UI
    cli/                  `roboto` command
  packages/
    core/                 pipeline state machine, roles, guards, budget; no I/O
    sdk-runner/           wraps query(): options, hooks, message stream to events
    db/                   Prisma schema, migrations, repositories
    mcp/                  Roboto's own MCP server (status, ask, backlog tools)
    shared/               zod schemas and types shared by api, worker, cockpit, cli
  docker-compose.yml
```

`packages/core` holds the rules and has no I/O, so it is tested exhaustively without Redis,
Postgres or the SDK.

## 4. Concepts

- **Workspace**: a folder with a git repository. Each workspace has at most one **instance**: the
  orchestrator process working on it.
- **Project**: a git repository Roboto develops. Has its own config, backlog, budget and
  branch rules. A project and its workspace are the same thing in v1.
- **Task**: one backlog item. `id` (like `W3`), title, body, acceptance criteria, `status`
  (`open | in_progress | review | blocked | human | done`), `priority`, `deps`.
  `human` = needs the owner (devloop's `[!]`).
- **Run**: one attempt to finish one task: plan, then build/review rounds, then merge or stop.
- **Step**: one agent invocation inside a run (`dispatch | execute | review`). One SDK `query()`.
  Stores `sessionId`, model, turns, cost, result subtype, structured output.
- **Event**: one SDK message or one Roboto event (step started, guard blocked, merged, ...).
  Append-only. The cockpit and logs read these.
- **Inbox message**: an instruction from the owner (`roboto ask "..."`). Merged into the backlog
  only between steps, never during one (the devloop bug: an edit mid-step tripped the scope guard).
- **Ledger entry**: cost of one step, per project and per UTC day.

## 5. The pipeline

Sequential workflow with an evaluator loop. One run at a time per project.

```
            ┌───────────── inbox merged here ─────────────┐
            ▼                                             │
 idle ──► dispatch ──► execute ──► review ──┬─ approve ──► merge ──► idle
            │            ▲                  │
            │            └──── changes ─────┘ (max N rounds, default 3)
            │
            └─► no task ready ──► idle (poll later)
 any step ──► stop: budget | guard | stall | error | human
```

1. **Dispatch** (read-only). Reads the backlog, recent runs and repo state. Returns structured
   output (`outputFormat: json_schema`): the chosen task, a plan, the files it expects to
   touch, the acceptance checks to run. May split a task or mark it `human`.
2. **Execute** (writes code). Runs in a git worktree on branch `roboto/<task-id>-<slug>`.
   Implements the plan, runs the project's checks (typecheck, tests), commits. Returns a
   structured report: what changed, checks run and their result, open doubts.
3. **Review** (read-only). Separate agent, fresh session, never sees the executor's reasoning,
   only the diff, the plan and the report. Runs the checks itself. Returns
   `approve | changes | block` with reasons. `changes` sends feedback to a new execute step,
   which resumes the executor's session (`resume: sessionId`).
4. **Merge**. Code, not an agent: `--no-ff` into the base branch, optional push, task to
   `done`, worktree removed.

### Stop reasons
Every stop has a reason code, a human message, and whether `ensure` may restart it:

| Code | When | Auto-restart |
|---|---|---|
| `budget_step` | step hit `maxBudgetUsd` (`error_max_budget_usd`) | yes, task retried once |
| `budget_day` | project or global daily cap reached | no, waits for next UTC day |
| `max_turns` | `error_max_turns` | yes, once |
| `guard` | a hook blocked a forbidden action twice in one step | no |
| `stall` | N runs in a row with no merge, or same task failing N times | no |
| `review_block` | reviewer returned `block` | no, task to `human` |
| `sdk_error` | `error_during_execution`, network, auth | yes, with backoff |
| `crash` | worker died mid-step (stale lock) | yes |
| `paused` | owner paused | no |
| `bad_plan` | the planner's answer broke a rule of `parsePlan` (no goal, too many tasks, a reused id, an unknown `after`) | yes, at most 3 an hour; the backlog is left as it was |

## 6. Agents

Role prompts live in `agents/*.md`: frontmatter for settings, body for the prompt. Loaded at
startup and validated with zod; a bad file fails startup, not a run.

```markdown
---
name: executor
model: sonnet            # alias or full model id
effort: medium
maxTurns: 60
maxBudgetUsd: 1.50       # per step
permissionMode: acceptEdits
tools: [Read, Edit, Write, Glob, Grep, Bash]
disallowedTools: ["Bash(git push*)", "Bash(rm -rf*)", "WebFetch"]
owns: ["src/**", "test/**", "package.json"]   # write scope, enforced by a hook
output: schemas/execute-report.json
---
You implement exactly one task from the plan you are given...
```

Defaults:

| Role | Model | Writes | Budget/step | Max turns |
|---|---|---|---|---|
| dispatcher | sonnet | nothing | $0.30 | 20 |
| executor | sonnet | `owns` globs in the worktree | $1.50 | 60 |
| observer | sonnet (opus optional) | nothing | $0.50 | 30 |
| planner | sonnet (opus optional) | nothing | $0.50 | 25 |

Each step is one `query()` with `cwd` = the worktree, `settingSources: ["project"]` so the
target repo's `CLAUDE.md` and settings apply, `systemPrompt: { type: "preset", preset:
"claude_code", append: <role body> }`, and an `AbortController` the worker holds so pause and
stop cut a step short.

## 7. Safety rails (enforced before the action)

Roboto is trusted to act. These rails are about mistakes and cost, not about asking permission:
a push to the project's own remote is normal and allowed. What is blocked is what cannot be
undone or what escapes the project.

Implemented as SDK hooks plus `disallowedTools`. Each has a unit test in `packages/core` and an
integration test with `FakeAgent`. Documented in `docs/GUARDS.md`.

1. **Write scope**: `PreToolUse` on `Edit|Write|MultiEdit|NotebookEdit` denies paths outside the
   role's `owns` and outside the worktree. Read-only roles: no write tools at all.
2. **No shared state edits**: no role may write the backlog, `SPEC.md`, `agents/`, or `.roboto/`.
   Backlog changes go through Roboto's MCP tools (`backlog_split`, `task_mark_human`), which
   validate them.
3. **Irreversible shell**: `disallowedTools` scoped rules and a `PreToolUse` check on `Bash` for:
   force-push or deleting the base branch, `rm -rf` outside the worktree, publishing packages,
   changing git identity, and reading credential files (`~/.ssh`, `~/.config/gh`). Plain
   `git push` of a task branch or of the base branch after a merge is allowed.
4. **Budget**: `maxBudgetUsd` per step; daily caps checked before a step is enqueued; ledger
   written from `total_cost_usd` and `modelUsage` of each result.
5. **Stall**: counted in core after each run.
6. **Secrets**: the agents never see Roboto's own credentials. The worker does git and GitHub
   operations itself (merge, push, repo and PR creation) with its token or deploy key; the
   agent's `env` is `process.env` minus those secrets, and `.env*` files are outside `owns`.

A blocked call is returned to the agent with the reason (so it can adapt) and recorded as a
`guard.blocked` event. Two blocks of the same rule in one step stop the run.

## 8. Scheduling (BullMQ)

- Queue `steps`: one job per step. Per-project lock (Redis) so a project never runs two steps.
  Concurrency across projects is configurable (default 1, to save money).
- **Throttle**: the next step is enqueued with `delay = stepDelaySeconds` (devloop's ~1 commit/hour
  pacing becomes a config value, not a sleep).
- **Repeatable `tick`** per project (default every 10 min): if idle and allowed, enqueue dispatch.
- **Repeatable `ensure`** (every 30 min): restart stops whose code allows it, at most 3/hour.
- **Day reset**: daily caps are computed from the ledger by UTC day; no job needed.
- Workers are idempotent: a step job checks the run's state before doing anything, so a retried
  job after a crash never runs a finished step twice.

## 9. Data model (Prisma, sketch)

```
Project(id, name, repoPath, baseBranch, push, config Json, status, createdAt)
Task(id, projectId, key, title, body, acceptance Json, status, priority, deps String[], updatedAt)
Run(id, projectId, taskId, status, stopCode?, rounds, startedAt, endedAt?)
Step(id, runId, role, model, sessionId?, status, resultSubtype?, numTurns, costUsd,
     input Json, output Json?, startedAt, endedAt?)
Event(id, projectId, runId?, stepId?, seq, type, payload Json, at)     -- append-only
InboxMessage(id, projectId, text, atEnd Boolean, status, createdAt, mergedAt?)
LedgerEntry(id, projectId, stepId, day, costUsd, modelUsage Json)
```

The backlog is in Postgres, but `roboto export` writes `backlog.md` into the repo so it stays
readable and diffable. `roboto import` reads a devloop `backlog.md`.

## 10. Interfaces

- **REST (Hono)**, under `/api/v1`: projects, tasks, runs, steps, events (paged), inbox,
  `POST /projects/:id/{start,pause,resume,stop}`, budget. OpenAPI at `/api/v1/openapi.json`.
- **WebSocket** `/api/v1/stream?project=`: live events.
- **CLI** `roboto`: `roboto "<prompt>"` (prompt and go), `init`, `run`, `pause|resume|stop`, `status`, `watch`,
  `models [set|reset]`, `ask "..."`, `doctor`, `logs -f`, `report`, `ps` (instances on this machine),
  `task add|list|show`, `budget`, `import <backlog.md>`, `export`.
- **MCP server** (`packages/mcp`): two uses. (a) In-process for the agents: backlog tools that
  validate every change. (b) Standalone for the owner's own Claude/Hermes: `status`, `ask`,
  `pause`, `report`, so he can drive Roboto from any MCP client.
- **Cockpit**: projects list; project page with current step streaming, backlog board, runs
  table (cost, rounds, outcome), budget gauge, inbox box, pause/resume.
- **Discord** (later): a thin bot over the REST API, replacing devloop's.

## 11. Configuration

`roboto.toml` in each target repo (or set through the API):

```toml
base_branch = "main"
push_after_merge = true
step_delay_seconds = 3600
tick_seconds = 600
max_review_rounds = 3
stall_runs = 4

[budget]
daily_usd = 5.0          # per project
global_daily_usd = 8.0   # across projects, in the server's config

[checks]                 # run by executor and observer
commands = ["pnpm typecheck", "pnpm test"]
```

## 12. Observability

- Every SDK message becomes an `Event` (tool calls with input truncated, results truncated,
  assistant text, result).
- pino JSON logs with `projectId`, `runId`, `stepId`.
- `/healthz` and `/metrics` (Prometheus: steps by outcome, cost by day, queue depth, step duration).
- Daily report (event + optional Discord message): merged tasks, cost, stops.
- Efficiency numbers come from the ledger: per step `provider`, `model`, tokens in and out (cached
  separately), dollars, and `estimated` when the dollars are computed from `[pricing]` and not
  reported by the provider. `roboto report` aggregates them per merged task and per role.

## 13. Testing

- `packages/core`: pure unit tests for the state machine, guards, budget, stall, inbox merge.
- `FakeAgent`: implements the same interface as the SDK runner, replays scripted message
  streams (fixtures recorded from real runs). All integration tests use it.
- Integration: Postgres + Redis in Docker (testcontainers or Compose), a temp git repo, a full
  run from dispatch to merge with `FakeAgent`.
- One opt-in smoke test (`ROBOTO_LIVE=1`) that runs a real `query()` with a $0.10 cap.
- CI never calls the real API.

## 14. Milestones

Each milestone ends with something runnable and a short demo in the README.

| # | Name | Done when |
|---|---|---|
| M0 | Skeleton | pnpm monorepo, CI green, `roboto --help`, the pipeline rules in `core` (done). Compose and Prisma move to M1 |
| M0.5 | Doctor | `roboto doctor` checks node, git identity, GitHub access, push access to the remote, and Anthropic auth, with the fix for each |
| M1 | One step | `roboto step` runs one real `query()` from an `agents/*.md` file, stores events and cost (JSON lines in `.roboto/`), refuses past the daily cap; `FakeAgent` in tests (done; Postgres, Redis and Compose move to M3 with the daemon) |
| M2 | Pipeline | dispatch, execute, review, merge on a temp repo with `FakeAgent`; stop codes; worktrees |
| M3 | Rails + budget + daemon | all rails of section 7 with tests; daily caps; `ensure`; throttle via delayed jobs; `roboto daemon` and a systemd unit so it runs on a VPS and survives reboots |
| M2b | Providers and talk | per-role provider and model (Claude, Codex), `roboto models`, cost estimates for token-only providers; Discord and exec notifications, Discord commands, `roboto ask` (done) |
| M3a | Efficiency and instances | tokens in the ledger (done), one-instance-per-workspace lock (done), `roboto status` running/paused (done), `roboto report` (cost per merged task), `roboto ps`, step time limit |
| M3a2 | Prompt and go | `roboto "<prompt>"` in a bare workspace: detect config, enqueue, start or attach, stream |
| M3a3 | Self-planning | the planner role writes the goal and a validated backlog from the repo when there is none, and replans when it empties (done; only against the fake agent so far) |
| M3b | Git and GitHub | `roboto repo create`, push after every merge, optional PRs; credentials only in the worker |
| M4 | Control | REST API + OpenAPI, CLI, inbox/`ask`, import of devloop backlog |
| M5 | Cockpit | live run view, backlog, budget, pause/resume |
| M6 | Dogfood | Roboto develops `autoclip` for 7 days unattended; report of cost and merges in README |
| M6b | Benchmark | the efficiency benchmark of "Measuring efficiency": method, tasks, raw ledgers and results in `docs/BENCHMARK.md`; README numbers come only from here |
| M7 | MCP | standalone MCP server (status, ask, pause, report) usable from Claude and Hermes |
| M8 | Product prep | auth, tenants, per-tenant API key (encrypted), per-tenant budgets |
| M9 | Scale | `roboto serve` supervises many instances; machine-wide and per-tenant caps; Postgres store adapter; container workers |

Devloop keeps running `autoclip` until M6 passes, then it is retired.

## 15. Rules for agents building Roboto

(Mirrored short in `CLAUDE.md`.)
- Read this file and `docs/PIPELINE.md` before changing `packages/core` or `apps/worker`.
- `packages/core` has no I/O imports. A test proves it.
- Every guard and stop code has a test. No guard without a test.
- Never call the real SDK in tests; use `FakeAgent`.
- Commits: small, one concern, conventional messages, author is the repo's configured identity.
- Do not change `SPEC.md`, `agents/` or `docs/DECISIONS.md` unless the task says so.

## 16. Open questions

0. **Self-planning limits.** How far Roboto should go unprompted on a repository with no stated goal:
   inferring "successful" from a README can be wrong. Proposal: the first plan is committed and, on a VPS,
   announced through notifications (`!tasks`) before the second task starts, so a person can redirect.
0. **Prompt-and-go defaults.** How much Roboto may guess when there is no `roboto.toml`: which
   branch to work on, whether to push, which checks to run when none can be detected. Proposal:
   never push on an auto-created config; if no checks are detected, ask once.

1. **Auth for the SDK.** v1 uses the owner's `ANTHROPIC_API_KEY`. For the product, each customer
   brings their own key; check Anthropic's current terms on offering claude.ai sign-in in
   third-party products before planning anything else.
2. **Which VPS.** Decided: a VPS, not the Mac (it sleeps). Open: provider and size (a ~US$5–10/month
   box is enough, since the agents' work happens at Anthropic), and whether Roboto runs as a systemd
   service under its own user or in Docker.
3. **License.** Public portfolio repo now; if it becomes a product, a source-available license
   (like AgentBus's FSL) or open-core. Decide before the repo goes public.
4. **Name.** "Roboto" is a working name; check npm and GitHub availability.
5. **Job Alerts product.** Its own repo, developed by Roboto after M6, or built first by hand as
   the RAG + MCP portfolio piece?
