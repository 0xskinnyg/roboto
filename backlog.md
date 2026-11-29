# Roboto backlog

> Goal: Finish the remaining unblocked parts of the spec: a way to stop instances (`roboto down`), a README that matches what is built, and a checked doc for the MCP/Hermes setup. The tasks that need a person (M2, S11) stay on hold.
> (Roboto plans toward this. Edit it to steer.)

Roboto reads this file, in order, to decide what to build next. One task per line:
`- [ ]` open, `- [x]` done, `- [!]` needs a person. `(after: X)` waits for task X.
The executor never edits this file; Roboto marks tasks done itself. Add tasks at the bottom or the top
(the order is the priority), in your own commit.

## Next
- [!] ASK-6 Jira as its own worker, separate from Roboto's core (this replaces ASK-5's design; do it before ASK-5): a backlogWorker in its own package that syncs backlog.md and Jira in real time. On start with a full backlog and no tickets it creates a ticket for every task. When the backlog changes it creates or updates tickets and moves their status. Core only sees backlog.md. Access via Atlassian's MCP server, token in secrets.env. Fake Jira in tests.
  Roboto: it was not approved after 3 rounds. Last feedback: Nothing changed: the branch has no commits. Make the change and commit it. (branch roboto/ask-6-jira-as-its-own-worker-separate-from-rob-11291809)
  Roboto: first piece merged. Still to do: A live end-to-end check of the Atlassian MCP connection with a real token. It needs a human to supply the token, so the task stays open until the owner runs it.
  Roboto: first piece merged. Still to do: Removing the Jira mapping from packages/core/src/jira.ts and packages/shared/src/jira.ts, so core only sees backlog.md. A live end-to-end check of the Atlassian MCP connection also remains.
  Roboto: first piece merged. Still to do: The CLI wiring to start the worker and roboto jira setup. Removing the Jira mapping from core so core only sees backlog.md.
  Roboto: first piece merged. Still to do: The real fs.watch adapter and the initial sync on start at the CLI edge. The CLI wiring to start the worker, plus roboto jira setup. Removing the Jira mapping from core so core only sees backlog.md.
  Roboto: first piece merged. Still to do: The Atlassian MCP-backed JiraClient (token read from secrets.env). The CLI wiring to start the worker, plus roboto jira setup. The real file watcher (fs.watch) adapter at the CLI edge. Removing the Jira mapping from core so core only sees backlog.md.
  Roboto: first piece merged. Still to do: The Atlassian MCP-backed JiraClient (token read from secrets.env); the real-time watch of backlog.md and the initial sync on start; the CLI wiring to start the worker and roboto jira setup; and removing the Jira mapping from core so core only sees backlog.md.
  Roboto: first piece merged. Still to do: The worker's I/O side: the fake-Jira MCP client, reading the Atlassian MCP server and its token from secrets.env, the real-time watch of backlog.md and the initial sync (a ticket per task). Also the CLI wiring to start the worker, roboto jira setup, and removing the Jira mapping from core so core on
- [ ] ASK-5 Jira through MCP, so Roboto manages tickets with its founder. Add Atlassian's remote MCP server as an [[mcp.server]] (token in ~/.roboto/secrets.env, never in roboto.toml) and `roboto jira setup` like discord setup. Sync both ways: Jira tickets labelled roboto become backlog tasks; Roboto comments its progress, links the merge commit and moves the ticket (To Do, In Progress, Done, or Blocked when it marks [!]). Tests with a fake Jira.
  Roboto: first piece merged. Still to do: The hook that fires "task merged", "started" and "blocked" events from the run loop at the CLI edge, which posts the comments and moves the ticket. A live check with a real Atlassian token also remains, and it needs the owner to supply the token.
  Roboto: first piece merged. Still to do: Progress comments and the merge-commit link on tickets. Comments need a comment method on JiraClient (MCP and fake) and a hook for "task merged" events. Also the "Blocked" status when a task is marked [!], if the planner doesn't already map it. A live check with a real Atlassian token still needs th
  Roboto: first piece merged. Still to do: The Atlassian remote MCP server entry as an [[mcp.server]] preset, with the token in ~/.roboto/secrets.env and never in roboto.toml. roboto jira setup, modelled on discord setup. The CLI and I/O side of the two-way sync: fetch labelled tickets into the backlog, post progress comments, link the merge
- [x] ASK-4 Wire the prompt screen: ASK-3 added prompt-art.ts, prompt-ui.ts (renderer and parser) but bare `roboto` in a terminal still prints the banner. Make bare roboto in a TTY open the screen: animated art, live status line, input line (text goes to the ask path, /status /pause /resume /stop /tasks /help work), Esc or Ctrl-C leaves without stopping Roboto. No TTY keeps the banner. Fake stdin/stdout tests for the loop.
- [x] ASK-3 Prompt UI for bare `roboto`: in a terminal it opens an interactive screen with a NEW ASCII art mother spider and her spiderlings (draw fresh art, not the existing spider-art.ts pictures; fits 80 columns; 2-3 frame animation; static with --no-spiders or no TTY), a status line, and a prompt: typed text goes to Roboto like `roboto ask`; /status /pause /resume /stop /tasks /help work. Esc or Ctrl-C leaves without stopping Roboto. No TTY keeps today's banner. readline only; tests with fake stdin/stdo
- [x] ASK-2 Add a task description on the cli watch command
- [x] ASK-1 Please update Github readme ignore the current cap priority 1
- [x] H1 Decision requests: when a task needs a person, Roboto offers clear choices
  Today a `human` stop only prints a reason. Add a pure `decisionFor(stop)` in packages/core that turns a stop
  into a request: `{id, task, question, options: [{key, label, action}], allowOther: true}`. Options by case,
  always ending with "Other: type a message to Roboto":
  `guard` or write-scope block: show the exact blocked path and the rule, then "Show me the change to widen the
  scope" (writes `.roboto/decisions/<id>.patch` for the owner to review and apply; Roboto never edits protected
  files itself), "Skip this task", "Reword the task";
  not approved after N rounds: "Retry with the reviewer's feedback", "Skip", "Reword";
  budget: "Raise today's cap by $X" (owner edits the config), "Wait for 00:00 UTC";
  auth needed (see H5): "I have signed in, retry".
  Store each request in `.roboto/decisions/<id>.json` with status open, answered or expired. `answerDecision`
  applies an option (reopen, skip, append the owner's free text as an instruction under the task) and records
  who answered and how. Tests for every case, for answering twice, and for free text.
- [x] H2 The terminal asks the question (after: H1)
  When a run stops with an open decision, `roboto run` output, `roboto watch` and `roboto status` print it as a
  short numbered menu ("1) ... 2) ... 0) Other: type a message to Roboto") and the exact command to answer.
  `roboto decide [dir]` shows open decisions and, in a terminal, reads the choice with readline (a number, or
  any text after 0, which is sent to Roboto as an instruction); outside a terminal it prints the menu and
  accepts `roboto decide <id> <number|"text">`. Test with a fake stdin and stdout.
- [x] H3 Discord asks the owner (after: H1)
  Extend the Discord channel (docs/NOTIFY.md, poll based, no gateway): an open decision is posted with its numbered
  options and "reply with a number, or with any text for Other". A reply from an `allowed_user_ids` member to that
  message (by message reference) answers it through `answerDecision`; Roboto confirms in the channel. Unanswered
  decisions are re-posted once after `notify.remind_minutes` (default 120) and then left open. Test with the
  existing fake Discord fetch: numbers, free text, replies from strangers ignored, double replies.
- [x] H4 Agents can ask the owner: an in-process `ask_owner` MCP tool (after: H1, M1)
  Give the executor and planner roles an SDK in-process MCP server (use createSdkMcpServer from the Agent SDK;
  read the types in node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts first) with one tool,
  `ask_owner({question, options?})`. It creates a decision (H1), notifies through every channel (terminal and
  Discord), and returns the owner's answer to the agent, waiting at most `ask_timeout_minutes` (default 60, then
  it returns "no answer yet, continue with the safest option or stop"). Tests with a fake runner and fake clock.
- [x] H5 Sign-in and secrets requests (after: H1)
  When a step fails with an authentication error (Vercel, AWS, GitHub, Anthropic, or any "401/403/not logged in"
  from a command), stop with a `human` decision that names the service and the exact command or variable the owner
  must provide (for example `vercel login` or `export VERCEL_TOKEN=...`), never asking for the secret in
  chat. Detect by patterns in a pure function with tests; secrets stay in the environment and out of the ledger.
- [x] M1 External MCP servers for agents
  Config: `[[mcp.server]]` with `name`, `type = "http" | "stdio"`, `url` or `command` and `args`, `headers_env`
  (names of environment variables only, never values), `roles = [...]`, and `tools = [...]` (an allow-list, empty
  means read-only tools only). `buildOptions` in packages/sdk-runner passes the matching servers as `mcpServers`
  and adds `mcp__<name>__<tool>` entries to `allowedTools` for the role. Servers that fail to start are reported
  in `roboto doctor` and never stop a run. Unit-test the options for http and stdio, allow-lists, role filtering,
  and a missing environment variable.
- [!] M2 Vercel: knowledge and deploys (after: M1, H1)
  Roboto: it was not approved after 3 rounds. Last feedback: 1. Add the "Vercel knowledge" paragraph to `agents/executor.md`, before "End with a report". Use the executor's proposed wording: run `npx vercel@latest docs search|inspect` and `kb search|inspect` before changing CI/CD or deploy config, and run no other Vercel command because Roboto does the deploys. This needs someone with write scope on `agents/`, such as the orchestrator or the owner. 2. Add a short note to `README.md` or `docs/` listing the allowed commands and saying the guard denies every other Vercel command. Do not touch `SPEC.md` or `docs/DECISIONS.md`. 3. Check whether `agents/observer.md` needs a matching line. The allow-list patterns are role-based in code, so it probably doesn't. 4. Pass the M2b and M2c split to the owner. Part 1 is complete only once items 1 and 2 are in. (branch roboto/m2-vercel-knowledge-and-deploys-11290342)
  1. Knowledge: let the executor and observer run `npx vercel@latest docs search *`, `docs inspect *`, `kb search *`
  and `kb inspect *` (no login needed) and add a short section to the executor prompt telling it to use them before
  changing CI/CD or deploy configuration. Nothing else from the Vercel CLI is allowed to agents.
  2. Optional MCP: a documented preset for `https://mcp.vercel.com` (official, OAuth, Streamable HTTP) for read
  access to projects, deployments and logs. It needs one interactive sign-in by the owner, so `roboto doctor`
  reports it as "needs sign-in" instead of failing.
  3. Deploys are done by Roboto, not by the agent: `roboto deploy [dir] [--prod]` runs
  `npx vercel@latest deploy [--prod] --yes` with `VERCEL_TOKEN` from the environment, prints the URL, and for
  `--prod` first opens a decision (H1) asking the owner to approve, unless `deploy.vercel.auto_prod = true`.
  Test with a fake exec: token missing gives an H5 request, approval gate, URL parsing.
- [x] M3 Discord as an MCP tool for chat-driven work (after: M1, H3)
  Document and test `roboto mcp serve` (stdio): exposes `status`, `tasks`, `ask` and `answer_decision` so any MCP
  client (Claude Code, the owner's other agents) can talk to a running Roboto the way the Discord commands do.
  Same permissions as the Discord `allowed_user_ids` model: off unless enabled in the config.
- [x] S14 `roboto ps` (after: S13)
  Roboto: it was not approved after 3 rounds. Last feedback: 1. Once the scope is fixed, wire `run.ts` and `instance.ts`. Register on start. Refresh on the existing 30-second heartbeat with the current task and today's spend. Unregister on exit and on signals, passing the pid. Every call must stay best-effort. 2. Add the `ps` command in `commands.ts` and `main.ts`. It prints one line per live instance with workspace, task and today's spend, or a "no instances" line. It takes `home` as a parameter and uses a real `pidAlive` only at the CLI edge. 3. Add `apps/cli/test/ps.test.ts` with a temp home and a fake `pidAlive`. Cover register, list, stale entries dropped and their files removed, damaged files removed, unregister (including the pid-mismatch no-op), a failed write returning false without throwing, and the `ps` output. Nothing may touch the real `~/.roboto`. 4. Run `pnpm typecheck && pnpm test && pnpm build && node apps/cli/dist/roboto.mjs --version`, then commit with `feat(cli): roboto ps`. (branch roboto/s14-roboto-ps-11281957)
  Each instance adds itself to `~/.roboto/instances/<hash of path>.json` (path, pid, started, heartbeat) and
  removes itself on exit. `roboto ps` lists the live ones, dropping stale entries, with the workspace, the
  task being worked on and today's spend. Take the home folder as a parameter so tests never touch the real one.
- [x] S16 A machine-wide spending cap (after: S14)
  `[budget] global_daily_usd` already exists in the config but is not enforced across instances. Sum today's
  spend of every live and recent instance from `~/.roboto/instances`, and stop a run with `budget_day` when the
  machine total reaches the cap. Test with two temp workspaces sharing one fake home.
- [x] P3 `roboto up` starts several projects at once (after: S14)
  `roboto up <dir> [<dir>...]` starts each folder as its own detached instance (the same path `roboto run` uses),
  skips folders that already run, and prints one line per project. `roboto down [<dir>...]` stops them (all
  live instances when no dir is given). `roboto watch` with no folder shows the one most recently active.
  Test with the fake detach and fake `pidAlive`.
- [x] S1 `roboto status` shows the backlog and the pause state
  Add to `roboto status` (apps/cli/src/commands.ts): a `backlog` line with the counts of open, done and
  human tasks read from the project's backlog file (use `parseBacklog` from @roboto/core; no line when the
  file is missing), and a line saying `PAUSED` when `.roboto/PAUSE` exists. Test both with the existing
  status tests in apps/cli/test.
- [x] S2 `roboto logs`
  Add `roboto logs [dir] [-n <count>] [-f]`: print the last `count` (default 30) events from
  `.roboto/events.jsonl`, one line each, in the same format `roboto step` prints (reuse `show` from
  apps/cli/src/step.ts). `-f` keeps printing new events until Ctrl-C. Test it with a temp directory.
- [x] S3 A step has a time limit
  Add `step_timeout_minutes` (default 30) to the config in packages/shared, and pass it to the pipeline
  through `PipelineConfig`. In packages/core/src/pipeline.ts abort every step that runs longer: combine the
  run's signal with a timeout, and when the timeout fires, stop the run with a new restartable stop code
  `timeout` (add it to packages/shared and packages/core/src/stop.ts, with its message). Test it with a
  runner that never finishes and a very short timeout (tens of milliseconds, never real minutes).
- [x] S5 `roboto report`
  `roboto report [dir] [--day YYYY-MM-DD]` (default: today, UTC) prints what Roboto did that day: tasks
  merged, runs that stopped and why, steps and cost by role, and the total against the daily budget. Put the
  formatting in a pure function in packages/core taking the ledger and run entries; test it.
- [x] S6 Write scope as an SDK hook (after: S1)
  In packages/sdk-runner add `writeScopeHook(owns, cwd)`, a PreToolUse hook that denies Edit, Write,
  MultiEdit and NotebookEdit calls whose path is outside `cwd` (watch for `..` and absolute paths) or, when
  the agent file lists `owns` globs, outside them (use `matchesAny` from @roboto/core). Wire it into
  `buildOptions` through the SDK's `hooks` option; read the types in
  node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts first. Unit-test the hook function with sample
  tool inputs; do not call the real API.
- [x] S7 Irreversible shell commands are denied by a hook (after: S6)
  In packages/sdk-runner add `bashGuardHook()`, a PreToolUse hook for Bash that denies: force pushes,
  deleting the base branch, `rm -rf` outside the working directory, package publishing, `git config`, and
  reading `~/.ssh` or `~/.config/gh`. Plain `git push` is allowed. Wire it in `buildOptions`. Unit-test each
  rule with commands that should and should not match.
- [x] S8 The agent's environment has no git or GitHub credentials
  In packages/sdk-runner add `agentEnv(env)`, returning `env` without GH_TOKEN, GITHUB_TOKEN, NPM_TOKEN,
  SSH_AUTH_SOCK and any variable ending in `_SECRET` or `_PASSWORD`. Keep ANTHROPIC_API_KEY: the SDK needs it.
  Use it in `buildOptions`. Test it.
- [x] S9 `roboto repo create`
  `roboto repo create <owner/name> [--public]` creates a GitHub repository with the `gh` CLI, adds it as
  `origin` and pushes the current branch. Build the `gh` command line in a pure function and test it; run
  it through the `Exec` type from apps/cli/src/doctor.ts so tests can fake `gh`.
- [x] S10 Deploying to a VPS
  Add `scripts/roboto.service` (a systemd unit that runs `roboto run` for a dedicated clone, restarts on
  failure, and reads its environment from a file) and `docs/DEPLOY.md` explaining, step by step: creating a
  `roboto` user, installing Node 22 and pnpm, setting the git identity and an SSH deploy key with write
  access, putting ANTHROPIC_API_KEY in the environment file, running `roboto doctor`, and starting the
  service. Add a test that the unit file has the expected keys.
- [!] S11 A read-only HTTP API
  Waiting for the wide write scope: a new `apps/api` needs its own package.json and tsconfig, which the executor may not write yet. Do not edit backlog.md; Roboto marks tasks itself.
  Create `apps/api` with Hono: `GET /api/v1/status`, `GET /api/v1/events?limit=`, `GET /api/v1/runs`,
  reading the project's `.roboto/` files through the same store code the CLI uses (move `FileStore` to a
  shared package if needed). Test with `app.request`. No auth yet; bind to 127.0.0.1 by default.
- [x] S12 Tokens in the ledger
- [x] S13 One instance per workspace (after: S1)
  `roboto run` takes a lock in `.roboto/instance.lock` (process id and a heartbeat time rewritten every
  30 seconds). A second `roboto run` in the same workspace exits with "already running (pid N)"; a lock whose
  heartbeat is older than 2 minutes, or whose process is gone, is taken over. Pure lock rules in
  packages/core (taking `now` in), file handling in apps/cli. Test the rules, and a real second run.
- [x] S15 Prompt and go (after: S13)
  `roboto "<prompt>"` with no subcommand: if `roboto.toml` is missing, write one from detected settings
  (default branch; checks from package.json scripts `typecheck`, `test`, `build` with the package manager that
  has a lockfile, else pyproject or Makefile targets); never enable push on a detected config. With no backlog, the planner of S18 plans from the repository and the prompt; otherwise `ask` the
  prompt, and start or attach to this workspace's instance, streaming events until Ctrl-C (which detaches).
  SPEC.md section 16 question 0 has the defaults to follow. Test detection on temp folders.
- [x] S17 Efficiency benchmark harness (after: S5, S12)
  `docs/BENCHMARK.md` and `scripts/benchmark.sh`: a fixed list of small tasks on a fixed repository, run with a
  stated model, and the report of tokens and dollars per passing task. Do not write any result into the README
  until a real run produced it.
- [x] S18 The planner: no backlog, Roboto writes one
- [x] D1 `roboto down` stops running instances
  Add `roboto down [dir]` in `apps/cli`. It reads instances with `readInstances(home)` (no pruning). With a folder it stops that workspace's instance. With `--all` it stops every instance on the machine. It sends SIGTERM to the pid after `alive` confirms the process exists, and it prints what it stopped. `home`, `alive` and `kill` are injected as in `up`. Add `apps/cli/test/down.test.ts` with a temp `ROBOTO_HOME`, a fake `kill` and a fake `alive`. Cover three cases: one folder, `--all`, and no instance running. Done when `pnpm typecheck && pnpm test` passes.
- [!] D2 Register `down` in the help and the command table (after: D1)
  Roboto: it was not approved after 3 rounds. Last feedback: 1. Someone with write access to `README.md` must add the two rows to the command table, matching the one-line wording of the other rows and the `--help` text. Then they must fix the line 87 prose so it no longer calls `roboto up`/`down` unbuilt. Keep the edit to those lines, because D3 owns the wider status refresh. 2. Commit the README edit separately as `docs: list up and down in the command table`. 3. Rerun `pnpm typecheck && pnpm test && pnpm build`. 4. Operator: widen the hook scope to include `README.md` for this task, or have a role that already has that access make the edits. The test commit 3bf95ea can stay as it is. (branch roboto/d2-register-down-in-the-help-and-the-comman-11290417)
  List `down` in the `--help` output and in the README command table. Add a test in `cli.test.ts` that the help text contains `down`. Done when `pnpm typecheck && pnpm test && pnpm build` passes.
- [x] D3 Bring the README status up to date
  The Status paragraph still says `roboto up`, the machine cap and the MCP server are not built. Rewrite it to match the milestones that are done (M3 rails, `up`, the machine cap, decisions, `ask_owner`, `mcp serve`). The only items left under "Not built yet" are the REST API, the benchmark results and the daemon, if the daemon is still unbuilt. Change no other section. Done when the README has no claim that contradicts the code. Check this against `apps/cli/src/main.ts` commands, and run `pnpm build`.
- [x] D4 Test that docs/MCP.md matches the real tool list (after: D1)
  Add a test in `apps/cli/test/mcp-serve.test.ts`. It reads the tool names from the MCP server and checks that each one appears in `docs/MCP.md`. It also checks the reverse: every tool named in the doc exists. If the doc is out of date, the only file to change is `docs/MCP.md`. Done when the test passes with `pnpm test`.
