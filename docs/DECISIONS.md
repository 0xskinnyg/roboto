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

## Open
License is undecided (package.json says UNLICENSED), and the name "Roboto" is not yet checked on npm.
