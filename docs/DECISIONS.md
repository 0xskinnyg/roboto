# Decisions

One entry per decision that is hard to undo. Newest last.

## 1. The core agent loop is the Claude Agent SDK
Each step is one `query()` call (SPEC.md section 6). It replaces devloop's `claude -p` subprocess and gives
typed results (cost, turns, stop reason) and hooks that block a tool call before it runs.

## 2. Sequential pipeline, one run per project
Code is poorly parallelizable, so Roboto runs dispatch, execute, review and merge in order, with an evaluator
loop between execute and review. Many projects may run at once; one project never runs two steps.

## 3. TypeScript monorepo, Node 22, pnpm
It is the author's own stack (Hono, BullMQ, Redis, Postgres, React). `core` has no I/O so the rules are
tested without infrastructure.

## 4. The CLI ships as one bundled file
`pnpm build` writes `apps/cli/dist/roboto.mjs` with every dependency inside, so a GitHub download needs
Node 22 and nothing else at run time. `scripts/install.sh` links it as `roboto`.

## 5. Autonomous on a VPS, with full access
Roboto is trusted to act: it owns git and GitHub (creates repositories, commits, pushes, opens pull
requests) with credentials on the box, commits as the identity configured in git, and works about one
step an hour around the clock. Safety rails stop irreversible actions and runaway spend; they do not ask
for permission (SPEC.md sections 1 and 7). `roboto doctor` checks the machine is ready.

## 6. M1 stores events and costs as JSON lines
`.roboto/events.jsonl` and `.roboto/ledger.jsonl` per project, behind a small store. A single `roboto step`
needs no database, so the CLI keeps working from a plain download. Postgres and Redis arrive with the daemon
(M3), when several steps and projects run at once. `roboto init` hides `.roboto/` through
`.git/info/exclude`, so Roboto's own files never show up in the project's `git status`.

## 7. Efficiency is a design rule, and a claim only once measured
The orchestrator is code, not a model; each task starts from a fresh context; each role gets the cheapest model
that does it; checks run as commands; every step is capped and recorded (SPEC.md, "Efficient by design"). Roboto
says it uses fewer tokens than interactive assistants only with a benchmark Roboto itself produced, published with
its method and raw ledgers (M6b). Until then the README says "designed to". A number we cannot reproduce would
undermine the project more than having no number.

## 8. One instance per workspace is the unit of scale
`roboto` in a workspace starts or attaches to that workspace's orchestrator, guarded by a lock. More workspaces or
more users mean more instances, not a more parallel instance. The core stays pure behind ports, so file stores and
processes can later become Postgres and container workers without changing it. Parallel executors inside one repo
stay a non-goal. Costs of this choice: no shared queue yet, and a machine-wide cap has to be built (M3a, M9).

## 9. Roles can use different providers
Each role names a provider (`claude`, `codex`) and a model, in the agent file or in `roboto.toml` (`roboto models`).
Codex reports tokens, not dollars, so its cost is estimated from `[pricing]` and marked `estimated`; its per-step
cap is checked after the step. Messaging (Discord, any command, Hermes) is a port too, and inbound commands work
only for listed user ids because an `!ask` becomes work for an agent that can push code.

## 10. No backlog is not a stop: Roboto plans
With nothing to do, Roboto does not idle waiting for a person. A read-only planner reads the repository, states a
goal, and writes small tasks that move toward it; code validates the plan (SPEC.md, "No backlog? Roboto writes
one"). Planning is bounded and only happens when the backlog is empty, so it does not add idle cost. The risk is
a wrong inferred goal, so the goal is written in the backlog where a person can edit it, and plans are ordinary
commits.

## Open
License is undecided (package.json says UNLICENSED), and the name "Roboto" is not yet checked on npm.
