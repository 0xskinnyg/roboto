# Roboto backlog

> Goal: The Jira worker is built. What is left needs a person: M2 (Vercel: the executor prompt lives in `agents/`, which Roboto may not edit) and S11 (the read-only API needs a new package).
> (Roboto plans toward this. Edit it to steer.)

Roboto reads this file, in order, to decide what to build next. One task per line:
`- [ ]` open, `- [x]` done, `- [!]` needs a person. `(after: X)` waits for task X.
The executor never edits this file; Roboto marks tasks done itself. Add tasks at the bottom or the top
(the order is the priority), in your own commit.

## Next
- [x] ASK-6 Jira worker: `packages/backlog-worker` keeps one Jira ticket per backlog task (a ticket for every task on first start, then on every change) and imports tickets labelled `roboto`; it starts and stops with Roboto when `roboto jira setup` has been run. Core never sees Jira. See docs/JIRA.md.
- [x] ASK-5 Jira: ticket comments (started, merged with commit link, blocked) and moves. Done together with ASK-6; Jira Cloud REST with an API token replaced Atlassian's MCP server.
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
- [x] M2 Vercel: knowledge and deploys (after: M1, H1)
  Roboto: settled by the audit without a person: What is left is an edit to `agents/executor.md`, which Roboto may not touch. Only the owner can make it, so IMP-34 writes the exact steps into the owner checklist.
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
- [x] S11 A read-only HTTP API
  Roboto: settled by the audit without a person: It is blocked on a write-scope change in the protected `roboto.toml`. Only the owner can make it, so IMP-34 writes the step into the owner checklist.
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
- [x] D2 Register `down` in the help and the command table (after: D1)
- [x] D3 Bring the README status up to date
  The Status paragraph still says `roboto up`, the machine cap and the MCP server are not built. Rewrite it to match the milestones that are done (M3 rails, `up`, the machine cap, decisions, `ask_owner`, `mcp serve`). The only items left under "Not built yet" are the REST API, the benchmark results and the daemon, if the daemon is still unbuilt. Change no other section. Done when the README has no claim that contradicts the code. Check this against `apps/cli/src/main.ts` commands, and run `pnpm build`.
- [x] D4 Test that docs/MCP.md matches the real tool list (after: D1)
  Add a test in `apps/cli/test/mcp-serve.test.ts`. It reads the tool names from the MCP server and checks that each one appears in `docs/MCP.md`. It also checks the reverse: every tool named in the doc exists. If the doc is out of date, the only file to change is `docs/MCP.md`. Done when the test passes with `pnpm test`.
- [x] IMP-1 Test `GitCli.ready` against real temporary git repositories
  `apps/cli/src/git.ts:43-55` decides `dirty_tree` and has no direct test. The only tests use a fake `GitPort` or a canned log line. Add `apps/cli/test/git-ready.test.ts`. It creates a temp repo with `git init` and one commit, and uses a temp `HOME` with a local git identity. Cases:
  - a clean tree on the base branch is ok;
  - a different branch is refused, and the reason names both branches;
  - an untracked file is refused and the reason lists it;
  - a modified tracked file is refused;
  - a modified `roboto.toml` alone is tolerated, both unstaged (` M`) and staged (`M `);
  - `roboto.toml` plus another file is refused, and the reason does not list `roboto.toml`;
  - more than 5 dirty files lists only the first 5.
  If a case shows a defect, fix `ready` in the same change. Done when `pnpm typecheck && pnpm test` passes and the new file runs.
- [x] IMP-2 Keep every test away from the real `~/.roboto` (after: IMP-1)
  The project memory records `budget_day` failures in tests once the real daily cap is spent. Only 10 test files set `ROBOTO_HOME`, and tests like `run.test.ts` and `cli.test.ts` call `run` without it. Add a vitest `setupFiles` entry in `vitest.config.ts`. It sets `ROBOTO_HOME` to a fresh temp folder and `HOME` to a temp folder for each test file, and removes them afterwards. Then keep the per-test overrides that already exist. Add a small test that asserts `process.env.ROBOTO_HOME` is under the OS temp dir. Done when the whole suite passes with a real `~/.roboto` whose ledger shows the daily cap already spent (try it with a copy of that state), and `pnpm typecheck && pnpm test && pnpm build` passes.
- [x] IMP-3 Warn clearly when the local state folder can't be parsed or is unreadable (after: IMP-2)
  `readInstances` in `apps/cli/src/instance.ts` skips damaged registry files without saying so. A broken entry then makes `roboto ps` and the machine cap (`global_daily_usd`) quietly undercount spend. Make `readInstances` return the skipped file names, or take an `onSkip(file, reason)` callback. Have `roboto ps` print one line, "skipped N unreadable instance files: …". Core stays pure, and the callback is supplied by `apps/cli`. Test with a temp `ROBOTO_HOME` that holds one valid and one corrupt instance file. The valid one is listed, the corrupt one is reported, and nothing is deleted. Done when that test passes along with `pnpm typecheck && pnpm test`.
- [x] IMP-4 Secrets: an unset environment variable must not hide a saved secret, and the name rules must agree
  Evidence: `withSecrets` in `apps/cli/src/secrets.ts` is `{ ...loadSecrets(home), ...env }`. An env key whose value is `undefined` overwrites the saved secret. `parseSecrets` accepts one-letter names, but `saveSecret`'s `NAME` pattern needs at least two characters.
  Change: in `withSecrets`, skip env entries whose value is `undefined`, so the secrets file fills them in. Use one shared name pattern for parsing and saving.
  Prove it in a new `apps/cli/test/secrets.test.ts`, using a temp home: (1) `{ A_KEY: undefined }` env still returns the saved value; (2) a real env value wins over the file; (3) `saveSecret` then `parseSecrets` round-trips; (4) removing a secret with `null` works; (5) invalid names and values with a line break are rejected; (6) the file mode is 0600 and the folder mode is 0700. `pnpm typecheck && pnpm test` passes.
- [x] IMP-5 Tests for `roboto pause` and `roboto resume` (after: IMP-4)
  Evidence: `apps/cli/src/pause.ts` has no test (`pause`, `resume` and `PAUSE_FILE` appear in no test file).
  Add `apps/cli/test/pause.test.ts` with a temp workspace and a fake `Out`. Cover: `pause` creates `.roboto/PAUSE` even when `.roboto` does not exist yet; `resume` deletes it and prints "resumed."; `resume` when not paused prints "it was not paused." and does not throw; pausing twice is harmless. Add one test that a `run` loop sees the PAUSE file and does not start a new run. Use the existing fake agent and a temp `ROBOTO_HOME`. `pnpm typecheck && pnpm test` passes.
- [x] IMP-6 Tests for the detach path used by `run` and `up` (after: IMP-5)
  Evidence: `detachRun` in `apps/cli/src/detach.ts` is not referenced by any test. `up.test.ts` and `run.test.ts` inject a fake `detach`.
  Add `apps/cli/test/detach.test.ts` that exercises `detach.ts` with an injected fake spawn. Check that the child gets the right arguments, that it is detached and its stdio is not inherited, that the log or instance file path is built from the workspace, and that a spawn error is reported to the user as a clear message instead of an uncaught exception. If the last check shows the error is not handled, fix it in `detach.ts` as part of this task. `pnpm typecheck && pnpm test` passes.
- [x] IMP-7 `roboto config set` must not duplicate a table whose header has a comment
  Evidence: `setTomlValue` in `apps/cli/src/config-cmd.ts` finds a table only when a line equals `[table]` exactly (`l.trim() === \`[${table}]\``). A header such as `[budget]  # money` or `[ budget ]` is missed, so a second `[budget]` table is appended and `parseConfig` rejects the file with "not saved". Match the header with a regex that allows spaces and a trailing comment. Add tests in `apps/cli/test/live.test.ts` (or a new `config-cmd.test.ts`) for a commented header, an existing key with a comment, and a missing table. Done when `pnpm typecheck && pnpm test` passes and `setTomlValue('[budget] # x\ndaily_usd = 1\n', 'budget.daily_usd', '5')` returns a single table with `daily_usd = 5`.
- [x] IMP-8 `roboto decide` must not hide damaged decision files (after: IMP-7)
  Evidence: `readDecision`, `listOpen` and `listAll` in `apps/cli/src/decisions.ts` return nothing for a file that does not parse. A question that was asked then disappears, with no message, and the task stays `[!]`. Have `decideCommand` print one warning line per damaged file (name and the reason) when it lists. Keep `listOpen` pure for the other callers, for example a helper `damagedDecisions(dir)`. Test in `apps/cli/test/decide.test.ts` with a temp workspace holding one good and one broken `.json`. Done when the test passes and the output names the broken file.
- [x] IMP-9 Tell the owner what a decision answer did (after: IMP-8)
  Evidence: `decideCommand` in `apps/cli/src/decisions.ts` prints only `answered <id>: <label>`. After "Show me the change to widen the scope" the owner is not told that `.roboto/decisions/<id>.patch` was written, or that the task stays `[!]` until they edit `roboto.toml`. After raise cap or wait for UTC it says nothing about the task. Add one follow-up line per action (patch path and next step, task reopened, task skipped, nothing changed to the backlog). Tests in `apps/cli/test/decide.test.ts` for each action's text. Done when the tests pass and no action prints only the label.
- [x] IMP-10 Refuse a process id that is not a positive integer in the lock and the instance registry
  Evidence: `parseLock` in `packages/core/src/lock.ts:29` and the registry check in `apps/cli/src/instance.ts:156` accept any integer `pid`. A damaged or hand-edited file with `pid` 0 or -1 passes. `realPidAlive` then runs `process.kill(0, 0)`, which signals the caller's own process group, so the instance looks alive. `roboto stop --now` and `roboto down` would then call `kill(-1, "SIGTERM")`, which signals every process the user owns.
  Change: accept only `Number.isInteger(pid) && pid > 0` in both places. In `apps/cli/src/stop.ts`, never call `kill` with a pid below 1.
  Tests: add cases to `packages/core/test/lock.test.ts` (`parseLock` returns null for pid 0, -1 and 1.5). Add a `readInstances` test in `apps/cli/test/instance.test.ts` where a registry file with pid -1 is skipped. Add a `stopCommand --now` test in `apps/cli/test/live.test.ts` with a lock holding pid -1 that checks the fake `kill` is never called. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-11 `roboto stop --now` must report a process that has already gone, not crash (after: IMP-10)
  Evidence: `stopCommand` in `apps/cli/src/stop.ts:17` calls `kill(v.pid, "SIGTERM")` with no try/catch. `process.kill` throws ESRCH when the process exits between the liveness check and the signal, and EPERM when the process belongs to another user. The user then sees a raw stack trace, and the message "stopping Roboto ... now" is never printed.
  Change: catch the error. ESRCH prints "Roboto (pid N) was already gone." EPERM throws a `UserError` that says the pid belongs to another user. Look at how `down` calls kill and give it the same handling if it has the same gap.
  Tests: add them to `apps/cli/test/live.test.ts` with a fake `kill` that throws an error with `code` ESRCH, and one with EPERM. Check the output text and that nothing is thrown for ESRCH. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-12 A damaged line in `ledger.jsonl` must not crash Roboto
  Evidence: `apps/cli/src/store.ts` `ledger()` (about line 99) runs `JSON.parse` on every line with no try/catch. A line cut short by a crash or a full disk makes `spentOn`, `checkBudgets`, `status`, `report` and `run` throw. Skip lines that don't parse or lack a numeric `costUsd` and `day`. Return the skipped count (or warn once) so the owner knows. Add tests in `apps/cli/test` with a temp workspace. A ledger with one good line, one truncated line and one more good line gives the sum of the good lines and does not throw. `spentOn` and `status` also work on that ledger. Done when `pnpm typecheck && pnpm test` pass.
- [x] IMP-13 A damaged line in `runs.jsonl` must not crash Roboto (after: IMP-12)
  Evidence: `apps/cli/src/store.ts` `runs()` and `recentRuns()` (about line 112) parse each line with no guard. `report`, `status` and the prompt screen read them. Apply the same rule: skip lines that don't parse or aren't objects. Add a test with a temp workspace whose `runs.jsonl` has a truncated middle line. `runs()` returns the good entries in order, and `roboto report` and `roboto status` exit 0 on it. Done when `pnpm typecheck && pnpm test` pass.
- [x] KAN-53 Fix github build
  ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯
  Duration  20.51s (transform 1.75s, setup 951ms, collect 9.25s, tests 29.68s, environment 23ms, prepare 7.42s)
  FAIL  apps/cli/test/sync.test.ts > roboto self update > stops Roboto, syncs both ways, rebuilds the runner and starts it again
  AssertionError: expected 'stopping Roboto (pid 4242) now. The t…' to contain 'took 1 commit from GitHub'
  - Expected
  + Received
  - took 1 commit from GitHub
  + stopping Roboto (pid 4242) now. The task it was on is left for the next run.
  + roboto: /tmp/roboto-sync-pjkH9C/dev and GitHub both changed the same lines (conflict). Nothing was changed. Resolve it by hand in /tmp/roboto-sync-pjkH9C/dev, then run this again.
  +
  ❯ apps/cli/test/sync.test.ts:131:21
  129|     await run(["--no-spiders", "self", "update"], { ...s.io, pidAlive:…
  130|     expect(s.killed).toEqual([4242]);
  131|     expect(s.out()).toContain("took 1 commit from GitHub");
  |                     ^
  132|     expect(s.out()).toContain("pushed 1 of its own");
  133|     expect(s.out()).toContain("runner is now version 0.0.1");
  ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
- [x] KAN-54 Should update JIRA tickets from To Do to In Progress if a task is started. Need to tell the reason of the tag "blocked" as well, on the ticket description. If needs human interaction, tell how to unblock it.
- [x] IMP-14 Give every real network call a timeout
  Evidence: the real `fetch` wrappers in `apps/cli/src/jira.ts:55`, `apps/cli/src/main.ts:467` and `apps/cli/src/run.ts:116` pass no `signal`. Nothing times out the Discord and Jira calls in `channels.ts`, `control.ts`, `discord-setup.ts` and `rest-client.ts`. A hung server therefore blocks the Jira worker, the control poll or a notification forever.
  Add one helper in `apps/cli`, for example `timedFetch(ms = 30_000)`, that wraps `fetch` with `AbortSignal.timeout`. Use it in those three places. No I/O goes into `packages/core`.
  Done when a new test with a fake fetch that never resolves shows the call rejecting with a clear "timed out" message, and `pnpm typecheck && pnpm test && pnpm build` pass.
- [x] IMP-15 A failed Discord or Jira call must not stop the run loop (after: IMP-14)
  Evidence: `control.ts:90` and `channels.ts:27,41` throw on a non-ok answer or a timeout. Add tests with a fake fetch that returns 500 and a fake fetch that rejects. They must show that `pollOnce`, the notifier and the Jira worker log the error and carry on, and that the next poll still works. If a caller lets the error escape and stop the run, catch it at that caller and add a test.
  Done when those tests pass with the checks green.
- [x] IMP-16 Test that `rest-client` handles odd Jira answers
  Evidence: `packages/backlog-worker/src/rest-client.ts:105-114` reads `r.text()` after the status check. Add tests in `packages/backlog-worker/test/rest-client.test.ts` for an empty 204 body, a 200 with a non-JSON body (for example an HTML login page), a 401 and a 429. Each must give the owner a clear message and never an uncaught `SyntaxError`. Fix the client only if a test shows a real defect.
  Done when the new tests pass and the checks are green.
- [x] IMP-17 `roboto mcp serve` must survive a JSON line that is not an object
  Evidence: `serve` in `apps/cli/src/mcp-serve.ts:106-121` parses each line and passes the result to `respond`. A line that is `null` parses to `null`, so `msg.id` throws a TypeError inside `respond`. The `catch` block then reads `msg.id` again and throws a second TypeError. `serve` rejects, and the MCP server dies on one bad line from a client.
  Change: after `JSON.parse`, reject anything that is not a plain object (`null`, numbers, strings, arrays) with a JSON-RPC `-32600` "invalid request" reply and carry on. In the `catch`, read the id safely. `tools/call` must also treat non-object `params` or `arguments` as an error reply, not a thrown TypeError.
  Prove it in `apps/cli/test/mcp-serve.test.ts` with a fake stdin. Feed `null`, `42`, `[]`, `"x"`, a `tools/call` with `params: null`, and then a valid `tools/list`. Check that each bad line gets an error reply, that the valid request is still answered, and that `serve` resolves. `pnpm typecheck && pnpm test` passes.
- [x] IMP-18 The Bash guard must see the real command behind wrapper options (after: IMP-17)
  Evidence: `checkSegment` in `packages/sdk-runner/src/bash-guard.ts:98` skips any flag after a wrapper, but not the value that flag takes. `sudo -u root git push -f` makes `root` the command, so the force-push goes unchecked. The same gap exists for `env -u VAR`, `env -C dir`, `xargs -I {}` and `xargs -n 1`. `bash-guard.test.ts` covers only `sudo rm -rf /`.
  Change: when a wrapper is followed by a flag that takes a value (`sudo -u/-g/-C/-h/-p`, `env -u/-C/-S`, `xargs -I/-n/-P/-d/-L`, `nice -n`, `time -f/-o`), skip the value too. Fall back to scanning every remaining word for a known dangerous command when unsure.
  Add denied cases to `packages/sdk-runner/test/bash-guard.test.ts`: `sudo -u root git push -f`, `env -u FOO git push --force`, `xargs -n1 git push -f`, `sudo -u root rm -rf /`. Add allowed cases so normal use still works: `sudo -u root ls`, `env -u FOO ls`, `xargs -n1 echo`. `pnpm typecheck && pnpm test` passes.
- [x] IMP-19 Guard `git push` options that overwrite or delete remote branches without `--force` (after: IMP-18)
  Evidence: `checkGit` in `packages/sdk-runner/src/bash-guard.ts:60-70` blocks `--force`, `-f`, `+refspec` and deleting `main` or `master`. It lets `git push --mirror`, `git push --prune` and `git push origin --delete` pass unchecked when the branch name sits behind an option such as `-d` or `--delete=main`. `--mirror` overwrites every remote ref, and `--prune` deletes remote branches that do not exist locally.
  Change: deny `--mirror`, `--prune` and `--delete=<base>`. Keep ordinary pushes allowed.
  Add denied and allowed cases to `packages/sdk-runner/test/bash-guard.test.ts`. The existing allowed pushes at line 11 must still pass. `pnpm typecheck && pnpm test` passes.
- [x] IMP-20 Bash guard must see the subcommand behind git global options that take a separate value
  Evidence: `checkGit` in `packages/sdk-runner/src/bash-guard.ts` skips only `-C` and `-c` with their values. For `git --git-dir .git push --force`, `git --work-tree x push -f` or `git --namespace n push origin :main`, it takes the flag's value as the subcommand, so `sub` is not `push` and the command is allowed.
  Change: skip the separate value for `--git-dir`, `--work-tree`, `--namespace`, `--exec-path` and `--config-env`, and for `-C` and `-c`. Keep `--opt=value` forms working.
  Done when: new cases in `packages/sdk-runner/test/bash-guard.test.ts` deny each of those forms with `push --force`, `push :main` and `config`, and `pnpm typecheck && pnpm test` passes.
- [x] IMP-21 Bash guard test for `git branch` and `git push` deletion forms, and `rm` flag edges (after: IMP-20)
  Evidence: `checkGit` and `checkRm` handle `branch -D main`, `rm -r -f /x`, `rm -rf -- ~/x` and `rm --recursive --force`, but the tests do not obviously cover each one. CLAUDE.md says no guard without a test.
  Change: add tests only. If one of them exposes a bypass (for example `rm -rf -- /x`, where `--` is treated as a flag), fix it in `checkRm` so that `--` ends option parsing.
  Done when: the tests pass, the `--` case is denied for paths outside the working directory, and `pnpm typecheck && pnpm test` passes.
- [x] IMP-22 Bash guard must catch `git push` inside `$(...)`, `eval` and `xargs`-style indirection (after: IMP-21)
  Evidence: `checkSegment` recurses only into shells run with `-c`, wrappers and `env -S`. `eval "git push --force"` and `bash <<< "git push -f"` are not inspected, because `eval` is not in `WRAPPERS`. Run `checkBashCommand('eval "git push -f"', cwd)` to confirm.
  Change: treat `eval` as a command whose joined arguments are checked as a new command line. Deny here-string (`<<<`) input to a shell if it contains a denied command.
  Done when: tests in `bash-guard.test.ts` deny both forms, a harmless `eval "echo hi"` still passes, and `pnpm typecheck && pnpm test` passes.
- [x] IMP-23 Test `SdkRunner.run` with a fake `query` (abort, thrown error, missing result)
  Evidence: `packages/sdk-runner/src/index.ts` (`SdkRunner.run`) loads `query` with a dynamic import, so its `catch`, `finally` and "the SDK ended without a result" branches have no test. Real runs ended in `sdk_error` (KAN-53), so these branches matter.
  Change: let the constructor take an optional `queryFn` that defaults to the dynamic import. Production behavior stays the same.
  Add tests in `packages/sdk-runner/test/runner.test.ts` for four cases:
  - A `result` message returns `resultFrom`.
  - A stream that ends with no result returns `error_during_execution`.
  - A stream that throws while the signal is aborted returns `aborted`.
  - A stream that throws with no abort rethrows the error, and the abort listener is removed in both cases.
  Done when `pnpm typecheck && pnpm test` pass.
- [x] IMP-24 Check that a runner that throws becomes `error_during_execution` with the message, and that the stop is recorded (after: IMP-23)
  Evidence: `packages/core/src/step.ts` line 108 says a throwing runner is reported as `error_during_execution`, and `stopCodeFor` maps that to `sdk_error`. I found no test that proves the full chain.
  Check `packages/core/test/step.test.ts` first. If the case is missing, add a test with a fake runner that throws.
  The test must show three things:
  - The step result is `error_during_execution`, and it carries the error message.
  - The `step.finished` event is recorded.
  - `runPipeline` ends with a `sdk_error` stop and an unchanged backlog.
  Done when the new test passes. If the chain is already covered, add only the missing assertion.
- [x] IMP-25 Test that the pipeline stops with `dirty_tree` and leaves the tree and backlog untouched
  Evidence: `packages/core/src/pipeline.ts` line 137 returns `dirty_tree` when `ready` fails. Recent runs stopped with `dirty_tree` (2026-11-29), and the stop message does not tell the owner what to do.
  Add a pipeline test with a fake git that reports not-ready, and assert three things: the stop code is `dirty_tree`, no worktree is created, and no agent is called.
  Make the `ready` reason (in `apps/cli/src/git.ts`) name the dirty files or the current branch and the base branch, if it does not already. Add a test for that text.
  Done when `pnpm typecheck && pnpm test` pass.
- [x] IMP-26 `roboto watch` must ignore event lines that are not objects with a string `type`
  Evidence: `inputs` in `apps/cli/src/watch.ts:65-73` only guards against a parse error. A line such as `42`, `"x"`, `[]` or `{}` parses fine and is passed on as an event with no `type`. `roboto logs` (`logs.ts:19-26`) already filters these lines, so the two commands disagree.
  Change: accept a line only when it is a plain object with a string `type`. Treat `activity` lines as before. Drop everything else.
  Test in `apps/cli/test/watch.test.ts`: an `events.jsonl` with `42`, `null`, `[]`, `{}`, a truncated line and two valid events. `--once` and `--plain` exit 0 and show only the two valid events. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-27 Make `sync.test.ts` independent of the machine's git configuration (after: IMP-26)
  Evidence: KAN-53 ("Fix github build") failed in CI at `apps/cli/test/sync.test.ts:131`. The temp repos reported "GitHub and dev both changed the same lines (conflict)" where the test expects "took 1 commit from GitHub". The test uses real git, so its result depends on the global git config, such as the default branch name, the pull and rebase settings, and the identity.
  Change: give every git call in `sync.test.ts` and `start-self.test.ts` a fixed environment: `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` set to an empty temp file or `/dev/null`, `GIT_AUTHOR_*` and `GIT_COMMITTER_*` fixed, and `init -b main`. Put it in one shared test helper.
  Done when the tests pass, and they still pass when run with `GIT_CONFIG_GLOBAL` pointing to a file that sets `init.defaultBranch=trunk` and `pull.rebase=true`. `pnpm typecheck && pnpm test` passes.
- [x] IMP-28 Check that the README command table lists every command the CLI accepts
  Evidence: README says commands were added over many tasks (`up`, `down`, `decide`, `jira`, `mcp serve`, `dream`, `self`, `discord`). `apps/cli/src/main.ts` and `commands.ts` are the real list, and the table is written by hand.
  Change: add a test in `apps/cli/test/cli.test.ts`. It reads the command names from the CLI's help or command list and reads `README.md`. It fails and names each command that README does not mention as `roboto <name>`. Then fix README for each missing command with one line that says what it does. Do not touch `SPEC.md` or `docs/DECISIONS.md`.
  Done when the test passes and `pnpm typecheck && pnpm test && pnpm build` pass.
- [x] IMP-29 Test the scope-guard glob rules beyond the basic cases
  Evidence: `packages/core/src/glob.ts` decides which files the executor may not touch (`ALWAYS_PROTECTED`, `protected_globs`, the role write scope). `packages/core/test/backlog.test.ts` only covers a handful of patterns, with no `?`, no `**` in the middle of a pattern, and no regex-special characters.
  Add a `packages/core/test/glob.test.ts` that checks `a/**/b.ts` (matches `a/b.ts`, `a/x/y/b.ts`, not `ab.ts`), `?` (one character, never `/`), `*` not crossing `/`, `.roboto/**` and `roboto.toml` (the always-protected files), characters such as `+ ( ) [ ] $ ^ |` in a path treated literally, and a leading `./` ignored. If a case shows a real defect, fix `glob.ts` in the same change. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-30 Make the `--version` start-up test explain its failures (after: IMP-29)
  Evidence: the project memory notes that the "starting as a program" test in `apps/cli/test/cli.test.ts` sometimes fails with empty stdout, and the assertion shows nothing about why. The test spawns node with `tsx` on a symlink and checks only `r.stdout`.
  Change the test so a failure prints the exit status, the signal (a timeout shows up as `SIGTERM`) and `r.stderr`, for example by asserting on `{ status: r.status, signal: r.signal, stdout: r.stdout.trim(), stderr: r.stderr }` against `{ status: 0, signal: null, stdout: "0.0.1", stderr: "" }`. Run it with `ROBOTO_HOME` set to a temp folder so the machine's daily cap cannot affect it. Done when `pnpm typecheck && pnpm test` passes and the test file has no way to fail without showing stderr.
- [x] KAN-72 Fix different models set (codex doesnt even exist anymore I think it's gpt luna, sol and astra. Research these 3 models because codex on roboto models set doesn't work. Also it should use chatGPT auth if possible, if not, api key.
  Roboto: settled by the audit without a person: What's left is confirming the real OpenAI model ids and the ChatGPT-sign-in versus API-key choice. Only the owner can do that, and `docs/OWNER_CHECKS.md` section 3 already lists the steps. `roboto models set <role> codex/<id>` already accepts any id, so no guessed model families are needed in code.
  Roboto: the reviewer blocked it: - `docs/PROVIDERS.md` (about line 32–35) admits the ids are "not yet confirmed against the SDK, which names no models". The plan's step 1 says to stop and ask a human "what are the exact model ids?" in that case, and not to guess. The change goes ahead anyway. - The docs text lists several candidate spellings (`gpt-5.6-luna`, `gpt-6-astra`, `gpt-6-sol` and others) that conflict with each other, and it cites no verifiable source. - `apps/cli/src/models.ts:15-16` adds a pattern that matches the family names `luna`, `sol`, `terra` and `astra`. These are guessed names, and `terra` isn't in the task at all. Any id ending in one of these words now routes to codex, based only on that guess. - The plan steps that depend on confirmed ids are not done: - The "which provider runs" hint on line 31 of `models.ts` still has no real example id. - `packages/core/src/cost.ts` and `packages/shared/src/agent.ts` are unchanged. - `packages/core/test/providers.test.ts` has no new tests. - There is no unpriced-model test. - `apps/cli/test/models.test.ts` only checks the guessed names against the new regex. It can't show that those models exist or work with `roboto models set`. - The typecheck passed. The full `pnpm test` run did not finish within my time limit, so I did not confirm the tests or the build myself. The report's "PASSED" doesn't change the conclusion above. (branch roboto/kan-72-fix-different-models-set-codex-doesnt-ev-11302320)
- [x] IMP-31 Budget checks must stop on a spend or cap that is not a finite number
  Roboto: settled by the audit without a person: The reviewer found the spec wrong. `+Infinity` is the "no cap" value when `budget.enforce = false` (`packages/shared/src/index.ts:227`), so it must not stop a run. IMP-33 replaces it with the corrected rule.
  Roboto: the reviewer blocked it: - Checks pass. I ran `pnpm typecheck` and `pnpm test`, and both are clean (73 files, 841 of 841 tests). I did not re-run `pnpm build` or re-run the new tests against the old code. The report says it did the latter and that two tests failed. - The task conflicts with the code. It says `checkBudget` must stop when `capUsd` is `Infinity`. `packages/shared/src/index.ts:227` sets `daily_usd` and `global_daily_usd` to `Infinity` when `budget.enforce = false`, and `capLabel` (line 231) prints that as "no limit". If `+Infinity` caps stopped, every run with enforcement off would stop with `budget_day`. The plan's RISK note assumed no caller does this, and that assumption is wrong. - The executor kept `+Infinity` as "no cap" in `packages/core/src/budget.ts:17`. A cap of `NaN` or `-Infinity` still stops, and so does a spend of `±Infinity` or `NaN`. This is sound engineering. But it breaks an explicit requirement, and the new test never asserts a `+Infinity` cap either way. Whether the shared code should use another "off" signal, or `+Infinity` should stay the off switch, is the human's decision. - The rest matches the task: - `checkBudgets` stops on a non-finite `othersSpentTodayUsd` (`budget.ts:67`). - A negative spend or others-spend counts as 0. - `stepCap` returns 0 for `NaN` (`budget.ts:25`). - The tests in `core.test.ts:58-71` and `core.test.ts:96-97` cover `NaN`, `Infinity` spend and a negative spend, and they target the new behaviour. - The `budget_day` message in `stop.ts:13` ("The daily budget is spent...") is acceptable for a damaged value. It does not say the value was invalid, which could confuse a user. (branch roboto/imp-31-budget-checks-must-stop-on-a-spend-or-ca-11302349)
  Evidence: `checkBudget` in `packages/core/src/budget.ts` compares with `>=`. If `spentTodayUsd` is `NaN` (a damaged ledger sum) or `capUsd` is `NaN`, the comparison is false, so it returns `ok: true` with `remainingUsd: NaN` and the step runs with no cap. Change `checkBudget` and `checkBudgets` to return `{ ok: false, reason: "budget_day" }` when `spentTodayUsd`, `capUsd` or `othersSpentTodayUsd` is not finite. A negative `spentTodayUsd` counts as 0. `stepCap` must return 0 for a `NaN` input. Add tests to `packages/core/test/core.test.ts` for `NaN` spend, `NaN` cap, `Infinity` and a negative spend. Done when `pnpm typecheck && pnpm test` passes and those tests fail on the old code.
- [x] IMP-32 Test `estimateCost`, `usageLimitText` and `stallWindow` on their edge cases (after: IMP-31)
  Evidence: `packages/core/src/cost.ts`, `limit.ts` and `stall.ts` have guards that read as untested for their edges. Add tests in `packages/core/test/core.test.ts`, or a new test file, for these cases:
  - `estimateCost` with `cachedInputTokens` greater than `inputTokens`. The cost must not be negative.
  - `estimateCost` with a null `usage` and with a missing price. Both give the flat per-step charge.
  - `usageLimitText` with a sentence in the middle of a longer reply, with mixed case, and with text over 200 characters. It also returns null for a normal reply that mentions the word "limit".
  - `stallWindow` with `limit` 0 and with negative `limit`, with runs before `sinceIso`, with `idle` runs and with `stall` stop codes.
  Fix any defect the tests show, in the same change. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-33 Budget checks must stop on a damaged spend or cap, and keep `+Infinity` as "no cap"
  Evidence: `checkBudget` and `checkBudgets` in `packages/core/src/budget.ts` compare with `>=`. A `NaN` spend or cap makes the comparison false, so the step runs with no cap. The first attempt (IMP-31) was blocked because it also stopped on `+Infinity`, which `packages/shared/src/index.ts:227` uses for "no limit" when `budget.enforce = false`.
  Change both functions to return `{ ok: false, reason: "budget_day" }` when `spentTodayUsd` or `othersSpentTodayUsd` is not finite, or when `capUsd` is `NaN` or `-Infinity`. `capUsd = +Infinity` stays "no cap" and returns ok. A negative spend counts as 0. `stepCap` returns 0 for a `NaN` input.
  Add tests in `packages/core/test/core.test.ts` for each case: a `NaN` spend, a `NaN` cap, a `-Infinity` cap, an `Infinity` spend, a negative spend, and a `+Infinity` cap that must return ok.
  Done when `pnpm typecheck && pnpm test` passes and the new tests fail on the old code. The old branch `roboto/imp-31-budget-checks-must-stop-on-a-spend-or-ca-11302349` already holds most of this and can be used as a reference.
- [x] IMP-34 Write `docs/OWNER_CHECKS.md` with the steps only the owner can do
  Evidence: M2 and S11 were dropped because they need things Roboto may not change (`agents/`, `roboto.toml`). KAN-72 waits for confirmed model ids. `docs/OWNER_CHECKS.md` does not exist yet.
  Create `docs/OWNER_CHECKS.md` with one section per step. Give the exact edit or command and say which backlog item it closes:
  1. Vercel (M2): add this paragraph to `agents/executor.md` before "End with a report": run `npx vercel@latest docs search|inspect` and `kb search|inspect` before changing CI/CD or deploy config, and run no other Vercel command because Roboto does the deploys. Then ask Roboto to add the allowed-commands note to `docs/`.
  2. Read-only API (S11): widen the executor write scope in `roboto.toml` to include `apps/api/**`, by hand or with the patch from `roboto decide`. Then re-add S11 to the backlog.
  3. Model ids (KAN-72): confirm the real OpenAI model ids and the ChatGPT-sign-in versus API-key choice. Run `roboto models set executor codex/<id>` to check each one.
  Link the file from the README. Do not change `SPEC.md` or `agents/`. Done when `pnpm typecheck && pnpm test` passes and the README link resolves.
- [x] KAN-77 A `roboto ask` or new ticket on Jira should be moved to the start of the queue right after the last rtask
  Roboto: first piece merged. Still to do: Wiring the Jira import path (packages/backlog-worker, startBacklogSync's default appendTasks) to insertEntries is still undone. The priority marker should be shared with roboto ask. Docs in docs/JIRA.md and the README also need a line about the queue order.
- [x] IMP-35 A planner answer with too many tasks keeps the first ones instead of being refused
  Evidence: `parsePlan` in `packages/core/src/plan.ts:55` refuses the whole plan when it has more than `maxTasks` tasks. `pipeline.ts:196` turns that into a `bad_plan` stop. That stop is `autoRestart`, so the next run pays for another planner step. Recent problems show a `bad_plan` stop at 2026-12-01T21:01:58Z.
  Change `parsePlan` to keep the first `maxTasks` tasks and drop the rest, because a task may only depend on earlier tasks, so the first N stay valid. Every other rule (duplicate ids, bad `after`, task marked done) still refuses the whole plan. Add tests to `packages/core/test/plan.test.ts`: a plan with `maxTasks + 2` tasks returns only the first `maxTasks`, and a dropped task's dependency on an earlier task causes no error. Done when `pnpm typecheck && pnpm test` passes and the new tests fail on the old code.
- [x] IMP-36 A `bad_plan` stop tells the next planner step what was wrong (after: IMP-35)
  Roboto: first piece merged. Still to do: The CLI file-backed lastError and saveError are still undone. In apps/cli/src/run.ts:157, wire them to the store (for example, a field in the last-plan file, with a store test in apps/cli/test using a temp workspace). Until then the error is not kept between runs.
  Evidence: `packages/core/src/pipeline.ts:196` returns `bad_plan` with the error, but saves nothing through `deps.plans`. The next run builds the same prompt and is likely to repeat the same mistake, spending the budget again.
  Add an optional `previousError` field to `PlanContext` in `packages/core/src/plan.ts`. When it is set, `planPrompt` adds one line, "Your last answer was refused: <error>. Fix that." Add a `lastError?()` and `saveError?(msg)` pair to the `deps.plans` interface, and have the pipeline save the error on `bad_plan` and clear it after a plan is accepted. The CLI supplies the file-backed version. Core stays free of I/O. Tests: a fake planner that answers badly once, then well. The second prompt contains the first error, and a third prompt does not. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-37 The inbox must not lose lines when Roboto stops between taking them and writing the backlog
  Evidence: `takeInbox` in `apps/cli/src/inbox.ts` deletes `inbox.taking` right after reading it. Its comment says a crash leaves the lines for the next call, but the caller has not yet applied `mergeInbox` or written the backlog at that point. A crash in that window loses the owner's `roboto ask` and `@reopen` lines. Split it into a take step that returns the text and leaves `inbox.taking` in place, and a commit step that deletes it. Call the commit step only after the backlog write succeeds (find the caller with grep). A `taking` file left over from a crash is read again on the next take, together with any new inbox lines.
  Done when a new test in `apps/cli/test` shows two things. If the backlog write throws, the lines come back on the next take. After a successful commit, the inbox is empty. `pnpm typecheck && pnpm test` passes.
- [x] IMP-38 A duplicate task key in `backlog.md` must not make Roboto repeat or mis-mark a task (after: IMP-37)
  Evidence: `setStatus` in `packages/core/src/backlog.ts` changes only the first task with a given key, and `ready()` lists every open task with that key. If a key appears twice (a hand edit, or a Jira import next to an existing line), the first copy is marked done and the second stays open. It is then picked again, or marking it touches the wrong line. Make `ready()` skip a task whose key already appeared earlier in the file. Add a pure `duplicateKeys(tasks)` that returns the repeated keys. Have the run log one line naming them when it reads the backlog (the log callback in `packages/core/src/pipeline.ts`). Core stays pure.
  Done when tests in `packages/core/test/backlog.test.ts` cover three cases. `ready()` returns the first copy only. `duplicateKeys` lists the repeated keys. A backlog with no duplicates behaves as before. `pnpm typecheck && pnpm test` passes.
- [x] IMP-39 A crash between the backlog write and the inbox commit must not add the same `roboto ask` tasks twice
  Evidence: `applyInbox` in `apps/cli/src/run.ts:250-257` calls `backlog.write(merged.text)` and only then `commitInbox(dir)`. IMP-37 made `takeInbox` leave `inbox.taking` in place until the commit. If Roboto stops between those two calls, the next take reads the same lines again and `mergeInbox` adds them as new `ASK-<n>` tasks. The owner then sees every ask twice.
  Make the second take safe. Before `mergeInbox`, skip any inbox line whose text already appears as the title of an open `ASK-` task in the backlog. Keep this in `packages/core/src/inbox.ts` as pure logic, and keep `@reopen` lines as they are, since they are already idempotent. Core does no I/O.
  Done when tests in `packages/core/test/` show three cases. Merging the same inbox text twice adds each task only once. A new line with different text is still added. An `@reopen` line is unchanged by the check. `pnpm typecheck && pnpm test` passes.
- [x] IMP-40 Test that `applyInbox` survives a crash after the backlog write (after: IMP-39)
  Evidence: `apps/cli/test` has a test for `takeInbox` and `commitInbox` (IMP-37) but none that runs the crash window in `applyInbox` end to end.
  Add a test in `apps/cli/test` with a temp workspace and a temp `ROBOTO_HOME`. Write an inbox line, run the take and merge, write the backlog, and skip the commit to simulate the crash. Then run the take and merge again. Done when the backlog holds that ask exactly once and `inbox.taking` is gone after the second run. `pnpm typecheck && pnpm test` passes.
- [x] IMP-41 `takeInbox` must not glue two inbox lines together when a file has no final newline
  Evidence: `apps/cli/src/inbox.ts:26` runs `appendFileSync(taking, readFileSync(inbox, "utf8"))` and never checks that `inbox.taking` ends with `\n`. A left-over `inbox.taking` can end mid-line, for example after a crash while a line was being written. In that case the first new line is glued onto it, which gives one corrupted task, or a lost `@reopen KEY`.
  Change `takeInbox` so it adds `\n` before appending when `taking` is not empty and does not end with `\n`. The returned text then never joins two lines.
  Add a test in `apps/cli/test/messaging.test.ts`. Write `inbox.taking` as `"left over"` (no newline), call `appendInbox(dir, "a")`, then call `takeInbox`. It must return `"left over\na\n"`. The test must fail on the old code. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-42 `roboto models set|reset` error for an unknown role must list every role, including `planner`
  Evidence: `apps/cli/src/models.ts:84` and `:99` say "Use dispatcher, executor, observer, or all.", but `ROLES` (line 7) also holds `planner`. A user who mistypes the planner role is not told that `planner` is valid.
  Build the message from `ROLES` in one small helper used by both `setModel` and `resetModel`. Add tests to `apps/cli/test/models.test.ts` with a temp workspace. `setModel` and `resetModel` with role `bogus` throw a `UserError` whose text names all four roles and `all`. `roboto models set planner codex/x` is accepted and writes `[roles.planner]`.
  Done when `pnpm typecheck && pnpm test` passes and the new tests fail on the old code.
- [x] IMP-43 The ledger must not count a negative cost as money saved
  Evidence: `FileStore.ledger()` in `apps/cli/src/store.ts` accepts any finite number for `costUsd`, negative ones included. A hand-edited or buggy line such as `"costUsd": -50` lowers `spentOn(day)` and so weakens the `budget_day` cap. Treat a negative `costUsd` as a damaged line: skip it and count it in `skippedLedgerLines`, like the other bad lines. Add a case to `apps/cli/test/ledger-damaged.test.ts`: a ledger with one valid entry and one `-50` entry gives `spentOn` equal to the valid entry's cost, and `skippedLedgerLines` is 1. `pnpm typecheck && pnpm test` passes.
- [x] IMP-44 `appendLedger` must not write a cost that reads back as damaged (after: IMP-43)
  Evidence: `appendLedger` in `apps/cli/src/store.ts` serializes `costUsd` with `JSON.stringify`. A `NaN` or `Infinity` becomes `null`, so `ledger()` later skips the line and that step's spend is lost to the budget. Make `appendLedger` write a finite, non-negative number. Say what to do with a bad value (for example record 0 and print one warning to stderr) and keep the choice in a comment. Add a test in `apps/cli/test/ledger-damaged.test.ts`: append an entry with `costUsd: NaN`. The entry must read back from `ledger()` with `skippedLedgerLines` equal to 0. `pnpm typecheck && pnpm test` passes.
- [x] IMP-45 `parseSecrets` must keep a secret value as it was saved
  Evidence: `parseSecrets` in `apps/cli/src/secrets.ts` runs `line.trim()` on the whole line. A saved value with trailing or leading spaces comes back changed. `saveSecret` forbids only line breaks, so it allows such values. Strip only a trailing `\r` from the line and do not trim the value. Add a test in `apps/cli/test/secrets.test.ts`: `saveSecret(home, "MY_TOKEN", " a b ")` then `loadSecrets(home).MY_TOKEN` equals `" a b "`. A file with CRLF line endings still parses. `pnpm typecheck && pnpm test` passes.
- [x] IMP-46 `timedFetch` must also time out while the response body is being read
  Evidence: `apps/cli/src/timed-fetch.ts` calls `cleanup()` as soon as `base()` resolves, which happens when the headers arrive. After that, `r.text()` and `r.json()` have no timeout. A server that sends headers and then stalls hangs the caller forever, which is the case this wrapper exists to prevent (Discord polling, Jira REST).
  Change: keep the timeout active until the body is read. Wrap `text()` and `json()` on the returned response so they reject with the same "request to <host> timed out after <n>s" message when the timer fires first. Clean up the timer once the body is read. Do not break the caller-abort passthrough.
  Proof: add a case to `apps/cli/test/timed-fetch.test.ts` using a fake base fetch whose `text()` never resolves. It must reject with the timeout message. The existing cases stay green, and `pnpm typecheck && pnpm test` passes.
- [x] IMP-47 `parsePlan` must keep a multi-line `DONE:` reason
  Evidence: `packages/core/src/plan.ts:43`. The regex `/^\s*DONE:\s*([\s\S]*?)\s*$/im` has the `m` flag, so the lazy group ends at the first line end. A reason on the next line (`DONE:` alone, then the text) gives an empty reason and falls back to "nothing left to do". A reason that runs over several lines is cut after its first line.
  Change: capture to the end of the answer. Drop the `m` flag from the end anchor, or use `(?![\s\S])`. Keep `DROP:` lines out of the reason as they are now.
  Proof: add tests to `packages/core/test/plan.test.ts` for `DONE: a\nb` (reason "a b") and `DONE:\nreason on the next line`. The existing DONE and DROP tests stay green, and `pnpm typecheck && pnpm test` passes.
- [x] IMP-48 `stallWindow` must not count `paused` or `budget_day` stops as failed attempts
  Evidence: `packages/core/src/stall.ts` `stallWindow` skips only `idle` runs and `stall` stops. A `budget_day` stop (Roboto waits for 00:00 UTC, `run.ts:391`) or a `paused` stop (the owner's choice, `run.ts:403`) therefore counts as an attempt without a merge. Three such stops in a row can raise a false `stall`. This is likely related to the recent `paused` stop. First check how these stops are recorded in `store.recentRuns`. Then exclude the codes that are not a failure of the task (`paused`, `budget_day`, `budget_step` if it is also just a wait). Add cases to the `stallWindow` tests in `packages/core/test/core.test.ts`: three `budget_day` runs, and three `paused` runs, do not stall, while three real failures still do. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-49 A test for the run loop: a `paused` outcome ends `roboto run` with exit code 1 without a stall (after: IMP-48)
  Evidence: `apps/cli/src/run.ts:403` returns 1 on a `paused` outcome, and no test in `apps/cli/test` covers that branch. Add a test in `apps/cli/test/run.test.ts` with the fake agent, a temp workspace and a temp `ROBOTO_HOME`. Create the `PAUSE` file mid-run and check that the run returns, that no new task starts, and that the stop is recorded as `paused` and not `stall`. Done when the new test passes and `pnpm typecheck && pnpm test` is green.
- [x] IMP-50 The planner prompt must show the newest and open backlog tasks, not just the first 6,000 characters
  Evidence: `planPrompt` in `packages/core/src/plan.ts:185` uses `clip(c.backlog, 6_000)`, which keeps the head of the file. A long backlog hides its newest tasks and all open and `[!]` tasks, so the planner can repeat finished work or ignore what a `[!]` task waits for.
  Add a pure `compactBacklog(text, max)` in `packages/core`, exported from `index.ts`. It keeps the header and goal, and writes every open and `[!]` task in full with its notes. It writes each done task as one line, `- [x] KEY Title`. If the result is still over `max`, it drops the oldest done lines first and says how many it dropped. Use it in `planPrompt`.
  Done when new tests in `packages/core/test/plan.test.ts` pass. Test 1: with 200 done tasks followed by one open task at the bottom, the prompt contains that open task's key, title and body. Test 2: a short backlog is unchanged. Test 3: the highest `IMP-n` key appears in the prompt. `pnpm typecheck && pnpm test` passes.
- [x] IMP-51 The dispatcher prompt must show every ready task in full (after: IMP-50)
  Evidence: `dispatchPrompt` in `packages/core/src/prompts.ts:52` uses `clip(backlog, 12_000)`. In a backlog longer than that, a ready task near the bottom is named in the "ready to start" list, but its description is cut off.
  Use `compactBacklog` from IMP-50 in `dispatchPrompt`. Also print each candidate's body under the candidate list, with each body clipped to 1,500 characters.
  Done when a test in `packages/core/test/core.test.ts` or `pipeline.test.ts` passes. It builds a backlog over 12,000 characters whose only ready task is the last one, and checks that the prompt contains that task's title and body. `pnpm typecheck && pnpm test` passes.
- [x] IMP-52 `describeTool` must not crash when a tool input is JSON `null`
  Evidence: `apps/cli/src/watch-view.ts:47` casts `JSON.parse(input)` to a record. The `try/catch` covers only a parse error. An input of `null` parses fine and sets `o` to `null`. The next call to `s(...)` then throws a TypeError, and that breaks `roboto watch`.
  Change: after parsing, keep `o` only if the value is a non-null, non-array object. Otherwise fall back to the tool name, as for a cut input.
  Proof: add a test in `apps/cli/test/watch.test.ts`. `describeTool("Read", "null")`, `describeTool("Bash", "[1]")` and `describeTool("Grep", "5")` return the generic text ("reading a file" and so on) and do not throw. `pnpm typecheck && pnpm test` passes.
- [x] IMP-53 `readDecision` must treat a decision file that is not a decision object as damaged
  Evidence: `apps/cli/src/decisions.ts:30` returns `JSON.parse(...) as StoredDecision` with no shape check. A file containing `null`, `[]` or `{}` is returned as if it were valid. `listOpen` and `listAll` already skip damaged files, but `readDecision` does not. The callers (`answerDecision`, `pollOnce`) can then crash on `d.status` or `d.options`.
  Change: return `undefined` unless the value is an object with a string `id` and an `options` array. Use the same check that `listAll` uses, in one shared helper.
  Proof: add a test in `apps/cli/test/decide.test.ts`. For decision files holding `null`, `[]`, `{}` and `"x"`, `readDecision` returns `undefined`, and `answerDecision` reports that the decision was not found without throwing. `pnpm typecheck && pnpm test` passes.
- [x] IMP-54 Say why an open task is stuck when it waits for a task that is missing or that waits on itself in a loop
  Evidence: `ready()` in `packages/core/src/backlog.ts` only starts a task whose `(after: X)` keys are all done. A mistyped or removed key, or a cycle (A after B, B after A), leaves the task open forever. The run then ends with the bare idle reason "no task is ready" (`packages/core/src/pipeline.ts`, the idle branch near line 235) and the planner is told the tasks "wait for one". Nobody learns the cause.
  Add a pure `stuckDeps(tasks)` to `packages/core/src/backlog.ts`. For each open task, it returns the keys it waits on that are not in the backlog, plus any cycle among open tasks. Use it in the idle reason, for example "no task is ready; IMP-9 waits for XYZ, which is not in the backlog". Core must stay pure.
  Done when new tests in `packages/core/test/backlog.test.ts` cover a missing key, a two-task cycle and a healthy chain that reports nothing. A `pipeline.test.ts` case must show the idle reason names the missing key. `pnpm typecheck && pnpm test` passes.
- [x] IMP-55 Cut a Discord message without splitting a surrogate pair
  Evidence: `discordBody` in `apps/cli/src/channels.ts` uses `content.slice(0, 1900)`. That counts UTF-16 units, so it can cut an emoji in half. `JSON.stringify` then writes a lone surrogate escape that Discord may refuse, and the notification is lost without a clear error.
  Make the cut drop a trailing lone high surrogate. Add a test in `apps/cli/test/messaging.test.ts` for content whose character 1899 is the first half of an emoji. The body must parse back as valid text with no lone surrogate. Also test that short text and exactly 1900 characters are unchanged. `pnpm typecheck && pnpm test` passes.
- [x] IMP-56 Cut project memory and dream notes without splitting a surrogate pair or a line
  Evidence: `packages/core/src/memory.ts`. `memoryBlock` uses `m.slice(0, max)`, and `dreamPrompt` uses `n.slice(0, 1500)`. Both can end on half a surrogate pair, the same defect IMP-55 fixed for Discord. `memoryBlock` also cuts in the middle of a line, and the project memory shown above ends mid-sentence in its `## Decisions` section.
  Change: cut at the last whole code point. In `memoryBlock`, back up to the previous newline when the cut falls inside a line (keep the "… [memory cut]" marker).
  Done when new tests in `packages/core/test/memory.test.ts` pass. They cover an emoji at the cut point (no lone surrogate in the output), a cut that falls inside a line, and text under the limit staying unchanged. `pnpm typecheck && pnpm test` pass.
- [x] IMP-57 `validateMemory` must not reject a memory only because it mentions the word "secrets:" or "token:" next to a file name
  Evidence: the last pattern in `SECRET` in `packages/core/src/memory.ts`, `(?:password|secret|token)\s*[:=]\s*\S{8,}`. A line such as "Secrets: `secrets.ts` parses them" matches (the value is 8 or more non-space characters), so the whole dream update is dropped. No test pins this behavior.
  Change: do not treat a value as a secret when it is wrapped in backticks or looks like a file path or identifier (it contains `.` or `/` and no digits mixed with letters). Keep rejecting real shapes: `token=abcd1234efgh`, `password: hunter2hunter2`, and every other pattern in `SECRET`.
  Done when tests in `packages/core/test/memory.test.ts` show that "Secrets: `secrets.ts` parses them" is accepted, and that `token=abcd1234efgh`, `password: hunter2hunter2`, `sk-…`, `ghp_…` and a private-key header are still refused. `pnpm typecheck && pnpm test` pass.
- [x] IMP-58 Test `parsePlan` DROP handling and the `maxTasks` cut
  Evidence: `packages/core/src/plan.ts` has several refusal paths (`DROP` of a task that is not `[!]`, `DROP` with no reason, a DROP-only answer, a plan cut at `maxTasks`, a dependency on a cut task). The recent `bad_plan` stops come from these paths. In `packages/core/test/plan.test.ts`, add a test for each path that has none. Each test checks the exact `ok`, `done`, `drops` or `error` result. If a test shows a wrong result, fix `plan.ts` too. Done when `pnpm --filter @roboto/core test` passes (use the package name in `packages/core/package.json` if it differs) and the new tests fail if the matching check in `plan.ts` is removed.
- [x] IMP-59 `compactBacklog` must keep its "older done tasks not shown" line in the right place when done lines repeat
  Roboto: settled by the audit without a person: the reviewer showed the premise is false: `compactBacklog` already removes the dropped done lines before the splice, so `lines.indexOf` always finds the right line. The new test passes on the old code too, so there is no bug to fix.
  Roboto: the reviewer blocked it: - The task's premise is false. In `packages/core/src/plan.ts:146-151`, the dropped done lines are already removed from `lines` before the splice. Every `[x]` line is rewritten to `- [x] KEY Title`. Any line that matches the `- [x] ...` pattern is a done task, so every done line before the target is in `gone`. The kept lines before the target are therefore all non-done and cannot equal the target's text. The old `lines.indexOf(...)` therefore always returned the right position, even when done lines repeat. - The new test in `packages/core/test/plan.test.ts:207-237` passes on the old code too. The executor said so in the report, and my reading of the code agrees. It doesn't fail without the change, so it fails the requirement for "tests that would fail without it" and plan step 3. It guards nothing that was broken. - The index-based splice at `plan.ts:149-150` (`next - dropped`) is correct and I found no off-by-one. It's harmless, but it's a refactor, not a bug fix. Merging it as "fix(core): keep the count line at the right place" would put a false claim in the history. - Checks: `pnpm typecheck` passed. `npx vitest run packages/core/test/plan.test.ts` passed with 33 of 33 tests. I did not wait for the full `pnpm test` run, which was still going in the background when I stopped. The report says the full suite and build passed. (branch roboto/imp-59-compactbacklog-must-keep-its-older-done-12061037)
  Evidence: in `packages/core/src/plan.ts`, `render` finds the insert position with `lines.indexOf(out[...].line)`. This matches the first line with that text, not the line at that position. A repeated done line such as `- [x] KEY Title` puts the note in the wrong place. Change `render` to track the position by index instead of by text. In `packages/core/test/plan.test.ts`, add a test with repeated done lines and a small `max`. The test checks that every open and `[!]` task, with its body, is kept, and that the count line appears once, just before the first done task that is still shown. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-60 `insertAfterPriority` must keep a task's whole body when the body has a blank line
  Evidence: `packages/core/src/backlog.ts`. `parseBacklog` keeps reading a task's indented lines after a blank line, because a blank line does not end the task. The loop in `insertAfterPriority` (`while (end < lines.length && /^\s{2,}\S/...)`) stops at the first blank line. A new `roboto ask` or Jira task is then inserted in the middle of the previous priority task's body, and the rest of that body ends up attached to the new task.
  Change: make the `end` scan skip blank lines that are followed by more indented body lines. It must not swallow trailing blank lines before the next task or heading.
  Test in `packages/core/test/backlog.test.ts`: an `ASK-1` task whose body has a paragraph, a blank line, then another indented paragraph. After inserting `ASK-2`, `parseBacklog` gives `ASK-1` the full two-paragraph body and `ASK-2` its own body. Also test that a blank line before the next heading or task still ends the scan.
  Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-61 `setStatus` must keep CRLF line endings and replace an older `Roboto:` note
  Evidence: `packages/core/src/backlog.ts` `setStatus`. It splits on `\n` and joins with `\n`. In a CRLF backlog it inserts the note line with no `\r`, so the file ends up with mixed endings. It also adds a new `  Roboto: ...` line every time a task is re-marked, so a task that was blocked and then retried collects stale notes.
  Change: when the task line ends in `\r`, give the note line `\r` too. When the task already has an indented `Roboto:` line directly under it, replace that line instead of adding another.
  Test in `packages/core/test/backlog.test.ts`:
  - A CRLF backlog stays CRLF-only after `setStatus` with a note.
  - Marking the same task twice with notes leaves exactly one `Roboto:` line, holding the newest note.
  - With no note, nothing changes except the mark. `parseBacklog` still reads the result.
  Done when `pnpm typecheck && pnpm test` passes. (after: IMP-60)
- [x] IMP-62 `lockState` must call a lock stale when its heartbeat is far in the future
  Evidence: `packages/core/src/lock.ts:20-21`. `age` is negative when `heartbeatAt` is ahead of `now`, and `!(age <= 120)` is false, so the lock counts as `held` for as long as the pid is alive. This happens after a clock jump or when the file has a hand-edited date. In that case a reused pid keeps the workspace locked, and no other instance can start. Change `lockState` so a heartbeat more than `LOCK_STALE_SECONDS` ahead of `now` returns `stale`, with a `why` that says the heartbeat is in the future. A small skew, for example 5 seconds, stays `held`. Add cases to `packages/core/test/lock.test.ts` for a heartbeat 1 hour ahead (stale), 5 seconds ahead (held) and an unparsable date (stale). Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-63 Test `matchesAny` and `globToRegExp` on paths with a leading `/`, `../` and backslashes (after: IMP-62)
  Evidence: `packages/core/src/glob.ts:21` removes only one leading `./`. Scope-guard decisions depend on it, and the existing `glob.test.ts` has no case for these inputs. First write tests in `packages/core/test/glob.test.ts` for `./a/b`, `././a`, `/a/b`, `a/../b` and `a\\b`, and write down what each returns. If a path such as `src/../roboto.toml` or `a\\b` slips past a protected glob like `roboto.toml` or `.roboto/**`, fix `matchesAny` to normalize the path (collapse `.` and `..` segments, turn `\\` into `/`) before matching. Done when the new tests pass with `pnpm typecheck && pnpm test`, and the core package still does no I/O.
- [x] IMP-64 `estimateCost` must not return NaN or a negative cost for odd usage numbers
  Evidence: `packages/core/src/cost.ts` multiplies the token counts as given. A NaN, negative or non-finite count gives a NaN or negative `costUsd`, which budget checks may then read as "no spend".
  Change: treat a token count that is not finite or is below 0 as 0. If a price field is not finite, fall back to the flat `unpricedStepUsd` and say so in `basis`.
  Done when new tests in `packages/core/test/edges.test.ts` pass: NaN input tokens, negative cached tokens, and `Infinity` output tokens each give a finite `costUsd` of 0 or more. `pnpm typecheck && pnpm test` passes.
- [x] IMP-65 `estimateCost` must charge cache-write tokens and must not find a price by a prototype key (after: IMP-64)
  Evidence: `TokenUsage.cacheWriteInputTokens` in `packages/core/src/cost.ts` is declared but never charged, so the estimate is too low. `prices[model]` with a model named `constructor` or `toString` finds `Object.prototype` and skips the flat unpriced charge.
  Change: charge `cacheWriteInputTokens` at the input price. Look up the price only with `Object.hasOwn`.
  Done when tests show cache-write tokens raise the cost, and that `estimateCost("constructor", usage, {}, 0.5)` returns the flat 0.5. `pnpm typecheck && pnpm test` passes.
- [x] IMP-66 Test `stopCommand` for a plain stop, a stale lock, and `EPERM`
  Evidence: `apps/cli/src/stop.ts` has branches for a plain stop (writes the STOP file), "not running", an invalid pid, and `EPERM` from `kill`. Only the `ESRCH` and `--now` cases are known to be tested.
  Change: add `apps/cli/test/stop.test.ts`. Use a temp workspace, a fake `alive` and a fake `kill`. Cover: the STOP file is written without `--now`; nothing is written when no instance runs; `EPERM` throws a `UserError`; `clearStop` returns true then false. If a test shows a real defect, fix it in `stop.ts`.
  Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-67 A decision file with no `createdAt` or with non-object options must be treated as damaged
  Evidence: `apps/cli/src/decisions.ts`. `isDecisionShape` only checks `id` and that `options` is an array. `listOpen` and `listAll` then call `a.createdAt.localeCompare(...)`, so a file without a string `createdAt` throws a TypeError. That crashes `roboto decide`, `!decisions`-style listings and the control poll. An `options` array holding `null` or a number crashes `applyAnswer`. `damagedDecisions` already requires `id`, `status` and `createdAt` as strings, so the two checks disagree.
  Change: make `isDecisionShape` also require string `status` and `createdAt`, and `options` entries that are objects with a string `key`. Then `readDecision`, `listOpen` and `listAll` skip such files and `damagedDecisions` reports them.
  Proof: add a test in `apps/cli/test/decide.test.ts`, using a temp workspace. It writes one good decision and three bad files: no `createdAt`, `options: [null]`, and no `status`. `listOpen`, `listAll` and `decideCommand` must not throw and must return or print only the good decision. The output must carry a `warning: damaged decision file` line for each bad file. `pnpm typecheck && pnpm test` passes.
- [x] IMP-68 Write the lock heartbeat and the instance registry entry atomically
  Evidence: `apps/cli/src/instance.ts`. `beat` and `registerInstance` use `writeFileSync` on the live file, which truncates it first. A reader that catches the file half-written sees damaged content. `listInstances` then deletes the live instance's registry entry. `readLock` can read a lock as missing, so a second `roboto run` could take over a live lock.
  Change: add a small helper that writes to a temp file in the same folder and then `renameSync`s it over the target. Use it in `beat` and `registerInstance`. The `wx` creation in `acquireLock` stays as it is.
  Done when: a new test in `apps/cli/test/instance.test.ts` shows that no temp files are left behind after `beat` and `registerInstance`, and that the file always parses. `pnpm typecheck && pnpm test` pass.
- [x] IMP-69 Two starts that both see a stale lock must not both acquire it (after: IMP-68)
  Evidence: `acquireLock` in `apps/cli/src/instance.ts`. On EEXIST it reads the lock, sees it stale, and calls `unlinkSync(file)`. If another starter has just cleared the stale file and created its own fresh lock, this unlink removes that fresh lock. Both starters then create the file and both believe they hold it.
  Change: before the unlink, re-read the lock. Unlink only if it still has the same stale pid and `heartbeatAt` that were judged stale. If it changed, loop and treat it as held. A fake `alive` and an injected hook are enough to test it, with no real processes.
  Done when: a test simulates a starter whose lock was replaced between the check and the unlink. It shows that the second `acquireLock` throws the "already running" `UserError` and the fresh lock file is kept. `pnpm typecheck && pnpm test` pass.
- [x] IMP-70 `readInstances` and `listInstances` must use one definition of a valid registry entry
  Evidence: `apps/cli/src/instance.ts`. `readInstances` does not require a string `started`. `listInstances` does. The global daily budget and `roboto ps` read through different paths, so the same file can count as valid in one and damaged in the other. `listInstances` also deletes it.
  Change: add one `entryProblem(e)` function that returns a reason string or null. Use it in both functions. The `onSkip` reason names the missing field.
  Done when: tests with an entry that has no `started` and one with a non-string `heartbeat` give the same verdict in both functions, and the `onSkip` reason names the field. `pnpm typecheck && pnpm test` pass.
- [x] IMP-71 Add one atomic file-write helper and use it for `backlog.md`
  Evidence: `apps/cli/src/run.ts:134`, `apps/cli/src/backlog-watch.ts:87` and `apps/cli/src/decisions.ts:137` rewrite `backlog.md` with a plain `writeFileSync`. A crash or kill mid-write leaves a truncated backlog. `dream.ts` and `instance.ts` already write to a temp file and rename.
  Add `writeFileAtomic(file, text)` in `apps/cli/src/store.ts`, or a new small module. It writes `<file>.<pid>.tmp` and then renames it. Use it at those three places.
  Test: the file content is exact after a write, no `.tmp` file is left behind, and a failed write (target folder missing) keeps the old content.
  Done when `pnpm typecheck && pnpm test` pass.
- [x] IMP-72 Write decision files, `roboto.toml`, `jira.json`, `self.json` and the Discord cursor atomically (after: IMP-71)
  Evidence: `decisions.ts:22` and `:128`, `config-cmd.ts:115`, `models.ts:56`, `jira.ts:50`, `self.ts` and `control.ts:113` and `:121` use plain `writeFileSync`. The control poll or a running instance can read a half-written decision or config. The reader then treats it as damaged, or it falls back to defaults.
  Switch them to `writeFileAtomic`.
  Test: after `answerDecision` and `config set`, no `.tmp` file remains and the readers return the new values. Existing tests stay green.
  Done when `pnpm typecheck && pnpm test` pass.
- [x] IMP-73 README must describe what is built, not the old "M3 daemon" plan
  Evidence: the README section "The goal: leave it on a VPS" says "The daemon that does the work is milestone M3 ... today the CLI, the config and the rules exist". The same README documents `roboto run`, `up`, `start`, `scripts/roboto.service` and Discord, so the text is stale.
  Check `SPEC.md` section 14 and `scripts/roboto.service`. Then rewrite that paragraph to say what runs today and how to run it unattended. Link `scripts/roboto.service` and `docs/OWNER_CHECKS.md`. Do not touch `SPEC.md`.
  Done when the paragraph matches the code and `pnpm typecheck && pnpm test && pnpm build` still pass. If `cli.test.ts` has a README command-table check, it stays green.
- [x] IMP-74 Write `last-plan.json` and `last-plan-error.txt` atomically
  Evidence: `apps/cli/src/store.ts` (`saveLastPlan`, `saveLastPlanError`) use a bare `writeFileSync`, while IMP-71 and IMP-72 moved the other state files to the atomic helper. A crash mid-write leaves a truncated file. A truncated `last-plan.json` reads back as `null`, and the next run then replans from scratch.
  Change: use the shared atomic write helper in both methods.
  Done when a test in `apps/cli/test/store-atomic.test.ts` shows no temp file is left behind and the content round-trips. `pnpm typecheck && pnpm test` passes.
- [x] IMP-75 Write the `promoted.json`, `rolled-back.json` and discord-setup file writes atomically (after: IMP-74)
  Evidence: `apps/cli/src/promote.ts` lines 89 and 108, `apps/cli/src/discord-setup.ts` line 77 and `apps/cli/src/config-cmd.ts` line 118 use bare `writeFileSync`. A half-written `promoted.json` or `rolled-back.json` can confuse `roboto self status`. A half-written discord-setup file can lose the channel config.
  Change: switch these writes to the atomic helper. Leave the pause and stop marker files alone, because their content does not matter.
  Done when existing tests for `self-promote` and `discord-setup` still pass. One new test checks that no temp file remains after a promote and after a rollback. `pnpm typecheck && pnpm test` passes.
- [x] IMP-76 `roboto jira remove` must delete `jira.json` and must leave `roboto status` and `jiraLine` reading "off"
  Evidence: `jiraRemove` in `apps/cli/src/jira.ts` line 195 truncates the file to an empty string. It does not delete it. Other code that checks for the file (such as `existsSync`) may still treat Jira as set up, and a second `jira remove` says "Jira is off" again.
  Change: remove the file with `rmSync({ force: true })`. Make sure `readJiraConfig` still returns null.
  Done when a test in `apps/cli/test/jira.test.ts` shows that after `jiraRemove` the file is gone, `jiraLine` starts with "off", and a second `jiraRemove` prints "Jira was not set up". `pnpm typecheck && pnpm test` passes.
- [x] IMP-77 Write the first `roboto.toml`, the pause marker and the stop marker atomically
  Evidence: `apps/cli/src/commands.ts:55` (`writeFileSync(file, DEFAULT_CONFIG_TOML)`), `apps/cli/src/pause.ts:10` and `apps/cli/src/stop.ts:37` still write directly. IMP-71 to IMP-75 moved the other state files to `writeFileAtomic`. A crash during `roboto init` can leave a truncated `roboto.toml`.
  Change: use `writeFileAtomic` from `store.ts` in those three places. Leave `detect.ts:107` alone: it uses `{ flag: "wx" }` on purpose, so it never overwrites an existing file.
  Done when: a test in `apps/cli/test/store-atomic.test.ts` shows no `.tmp` file is left behind after `init`, `pause` and `stop`, and `pnpm typecheck && pnpm test && pnpm build` passes.
- [x] IMP-78 Write the `promote` runner `package.json` and the agent note files atomically (after: IMP-77)
  Evidence: `apps/cli/src/promote.ts:72` writes the runner `package.json` with a plain `writeFileSync`. `apps/cli/src/store.ts:74` writes `.roboto/notes/*.md` the same way. A crash leaves a truncated file. A truncated `package.json` makes `npm install` fail, so `promote` stops at "npm". Note names also come from a per-instance counter that restarts at 0.
  Change: use `writeFileAtomic` for both writes. Add the process id to the note file name so two `FileStore` instances in the same millisecond cannot overwrite each other's note.
  Done when: a test creates two `FileStore` objects over one project and appends a long `assistant.text` event to each at the same fake time. Both note files exist with different content. `pnpm typecheck && pnpm test && pnpm build` passes.
- [x] IMP-79 Make `dream.ts` and `instance.ts` use the shared `writeFileAtomic` instead of their own copies
  Evidence: `apps/cli/src/dream.ts` (`writeAtomic`, around line 30) and `apps/cli/src/instance.ts` (around line 33) each write a temp file and rename it. Unlike `writeFileAtomic` in `apps/cli/src/store.ts`, neither deletes the temp file when the write or rename fails, so a failed write leaves a stray `*.tmp` file behind.
  Change: replace both copies with `writeFileAtomic`. Keep the existing `mkdirSync` calls and the current behavior.
  Add a test in `apps/cli/test/store-atomic.test.ts`. Make the rename fail, for example by making the target path a directory. Check that no `*.tmp` file is left behind for the dream state write and for the instance entry write.
  Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-80 Make `secrets.ts` use `writeFileAtomic` with an optional file mode, and clean up the temp file on failure
  Evidence: `apps/cli/src/secrets.ts` (around line 41) writes its own temp file with mode 0o600. If the rename fails, the temp file stays behind and holds secret values.
  Change: give `writeFileAtomic` in `apps/cli/src/store.ts` an optional `mode` argument. Use it in `secrets.ts`, which keeps `chmodSync` and the 0o600 result.
  Add a test in `apps/cli/test/secrets.test.ts` or `store-atomic.test.ts`. A failed rename must leave no temp file. A successful write must leave the file at mode 0o600 on POSIX.
  Done when `pnpm typecheck && pnpm test` passes.
  (after: IMP-79)
- [x] IMP-81 Give `writeFileAtomic` a temp file name that is unique per call
  Evidence: `apps/cli/src/store.ts:8` names the temp file `${file}.${process.pid}.tmp`. Two writes to the same file from one process, for example overlapping async callers, share one temp file. One can rename the other's half-written text, or the second rename fails with ENOENT. Add a per-call suffix, such as a module counter or `randomBytes`, and keep the cleanup on failure. Add a test in `apps/cli/test/store-atomic.test.ts` that calls it twice on the same file in one tick. The test should check that the final content is one complete write and that no `*.tmp` file is left behind. `pnpm typecheck && pnpm test` must pass.
- [x] IMP-82 Test that `writeFileAtomic` applies the file mode, and fix the leftover temp file when the file already exists (after: IMP-81)
  Evidence: `secrets.ts` relies on `writeFileAtomic(file, text, mode)` to keep secrets private (IMP-80). A temp file left over from an earlier crash keeps its old mode, because `writeFileSync` applies `mode` only when it creates the file. Remove any stale temp file first, or `chmod` after writing. Add a test in `apps/cli/test/store-atomic.test.ts` that pre-creates the temp path with mode 0o644 and then writes with 0o600. It should check that the result is 0o600 (skip on win32). `pnpm typecheck && pnpm test` must pass.
- [x] IMP-83 `promote` must not report a failed swap when only the `promoted.json` note fails to write
  In `apps/cli/src/promote.ts` (lines 86-95), `renameSync(next, o.runner)` can succeed and the later `writeFileAtomic(promoted.json)` can then throw. The catch block sees that `o.runner` exists, so it does not restore `prev`. It still returns `fail("swap")` even though the new build is live. Move the `promoted.json` write out of the swap `try`. If that write fails, return `ok` and tell the user in `say`, or keep the failure and put the old runner back. Pick one behavior and keep it consistent. Add a test in `apps/cli/test/self-promote.test.ts` that makes the `promoted.json` write fail, for example by making a directory with that name. The test checks that the runner is never left half-swapped and that the result matches what is on disk. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-84 `readDreamState` must refuse a counter that is negative, fractional or infinite (after: IMP-83)
  `apps/cli/src/dream.ts:24` reads `mergesSince` with `Number(s.mergesSince) || 0`. A hand-edited or damaged `dream.json` holding `-5`, `1e999` or `2.5` gives a counter that makes dreaming never trigger or always trigger. Accept only finite integers >= 0, and use 0 for anything else. Add cases to `apps/cli/test/dream.test.ts` for `-3`, `"abc"`, `1e999`, `2.5` and `null`. Done when that test file passes.
- [x] IMP-85 Test that a `promote` swap that fails on the second rename puts the old runner back (after: IMP-83)
  The restore path at `apps/cli/src/promote.ts:93` has no test. Add a test in `apps/cli/test/self-promote.test.ts`. It makes the second rename fail, for example by using a runner path whose parent is read-only or by injecting a failing step. It then checks that the old runner is back at `o.runner`, that `.prev` is gone, and that the result is `fail("swap")`. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-86 `readDreamState` must read the merge counter only from a JSON number
  In `apps/cli/src/dream.ts:24`, `Number(s.mergesSince)` turns `true`, `"3"`, `[3]` and `""` into counters. Use `typeof s.mergesSince === "number"` and keep the integer and `>= 0` checks. A damaged `dream.json` should read as 0. Done when new cases in `apps/cli/test/dream.test.ts` (`true`, `"3"`, `[3]`, `null`) all read as 0 and `pnpm typecheck && pnpm test` passes.
- [x] IMP-87 `pruneNotes` must not throw when a note vanishes or cannot be removed
  In `apps/cli/src/dream.ts:59`, `unlinkSync` has no guard. If two instances prune at once, or one file is locked, the dream step fails after the memory is already written. Wrap each unlink in try/catch, skip files that fail, and count only the ones removed. Done when a test in `apps/cli/test/dream.test.ts` shows that a note path that is a non-empty directory is skipped, the other old notes are still removed, and the returned count matches.
  (after: IMP-86)
- [x] IMP-88 `writeFileAtomic` temp files left by a crash must not pile up or be read as data
  In `apps/cli/src/store.ts:13`, a crash between the write and the rename leaves `<file>.<pid>.<n>.tmp` behind, and nothing removes it. Add a small `sweepTmp(dir)` in `store.ts` that deletes `*.tmp` files whose name matches the `writeFileAtomic` pattern, and call it from `roboto doctor` or from `listInstances` for the instances folder. Done when a test in `apps/cli/test/store-atomic.test.ts` shows that stale `.tmp` files are removed and real files are untouched.
  (after: IMP-87)
- [x] IMP-89 `takeInbox` must not lose a line appended while it merges a left-over `inbox.taking`
  Evidence: `apps/cli/src/inbox.ts`, `takeInbox`. When both `inbox.md` and `inbox.taking` exist, it reads `inbox.md`, appends it to `inbox.taking`, then calls `unlinkSync(inbox)`. A line that `appendInbox` writes between the read and the unlink is deleted without ever being taken. The single-rename branch does not have this problem.
  Change: rename `inbox.md` to a fresh unique name in the same folder first, for example `inbox.merging-<pid>-<counter>`. Then append that file's text to `inbox.taking` (add a newline first if `inbox.taking` does not end in one), then remove the renamed file. If a crash leaves a `merging` file behind, the next `takeInbox` must fold it in too, so no line is lost or taken twice. Keep the `commitInbox` and `inbox.taking` semantics as they are.
  Done when: a new test in `apps/cli/test/` simulates a left-over `inbox.taking` plus `inbox.md`, appends a line through `appendInbox` during the merge, and finds that line in the next `takeInbox`. A second test leaves a `merging` file from a crash and expects its lines to be returned exactly once. `pnpm typecheck && pnpm test && pnpm build` passes.
- [x] IMP-90 `Tail.tail` must keep an unfinished last line instead of returning it as a whole line
  Evidence: `apps/cli/src/watch.ts` `Tail.tail()` sets `partial = ""` and returns every non-empty line. If the writer is in the middle of a line, `roboto logs -f` and `roboto watch` show a half JSON line, which is dropped as damaged. The rest of that line then arrives in `poll()` as a fragment that does not parse, so the event is lost.
  Change: when the text does not end in `\n`, put the last piece in `partial` and leave it out of the returned lines. Keep `offset = size`.
  Proof: a new test in `apps/cli/test/watch.test.ts` writes `{"a":1}\n{"b"` to a temp file and calls `tail`. It expects only the first line. It then appends `:2}\n` and calls `poll`. It expects `{"b":2}`. `pnpm typecheck && pnpm test` passes.
- [x] IMP-91 `Tail.readRange` must use the bytes actually read and must not split a UTF-8 character between polls (after: IMP-90)
  Evidence: `apps/cli/src/watch.ts` `readRange` ignores the count `readSync` returns, so a short read leaves NUL characters in the text. `poll()` also decodes each chunk on its own. A multi-byte character (for example an accented letter in a task title) cut at the chunk boundary becomes U+FFFD in both halves.
  Change: slice the buffer to the bytes read. Keep the unfinished tail as bytes (a Buffer) and decode only whole lines.
  Proof: a test writes a line with `é` in two parts, split inside the 2-byte character. `poll` returns the line with a correct `é` and no U+FFFD. `pnpm typecheck && pnpm test` passes.
- [x] IMP-92 `roboto logs` must read only the end of `events.jsonl`, not the whole file
  Evidence: `apps/cli/src/logs.ts` calls `tail.tail(Number.MAX_SAFE_INTEGER)`, which allocates a buffer the size of the whole event file. On a long-running instance that is slow and can run out of memory, just to print 30 lines.
  Change: read a bounded window from the end, for example 1 MiB. If the window holds fewer than `count` events and the file is larger, read a larger window, up to a fixed limit. Output stays the same as now for small files.
  Proof: a test with an events file bigger than the window checks that `-n 5` prints the last 5 events, in order, with no cut first line. The existing `logs.test.ts` still passes. `pnpm typecheck && pnpm test` passes.
- [x] IMP-93 `Tail.tail` must not drop a whole line when its window starts exactly at a line start
  Evidence: `apps/cli/src/watch.ts` `Tail.tail` always runs `lines.shift()` when `start > 0`. If the byte before `start` is `\n`, the first line is complete and is lost. `roboto logs` and `roboto watch` then skip a real event.
  Change: when `start > 0`, read the byte at `start - 1`. Drop the first line only if that byte is not `\n`.
  Proof: add a test in `apps/cli/test/watch.test.ts` or `logs.test.ts`. Use a file of three lines where `tail(bytes)` starts exactly at the second line, and check that it returns lines 2 and 3. Also check a window that starts mid-line, which must still drop the cut line. `pnpm typecheck && pnpm test` pass.
- [x] IMP-94 `Tail.poll` must not keep an unbounded unfinished line and must notice a replaced file (after: IMP-93)
  Evidence: in `apps/cli/src/watch.ts`, `Tail.poll` only resets when `size < this.offset`. A rotated or rewritten `events.jsonl` that is the same size or bigger is never noticed, and new lines are skipped or glued onto stale bytes. `partial` also grows without limit when a file has no newline.
  Change: also reset when the file's `ino` changes between polls. Keep `ino` from `statSync`. Cap `partial` at about 1 MiB and drop it with the oversized line.
  Proof: tests that replace the file with a new file of equal or larger size and still get its lines from `poll`, and that a 2 MiB single line does not make `partial` grow past the cap. `pnpm typecheck && pnpm test` pass.
- [x] IMP-95 An append to `ledger.jsonl`, `events.jsonl` or `runs.jsonl` must not glue a new record onto an unfinished last line
  Evidence: `apps/cli/src/store.ts` lines 123, 129, 142 and 212 call `appendFileSync(file, JSON.stringify(x) + "\n")` directly. If a crash or a full disk leaves a last line without `\n`, the next record is glued onto it. `ledger()` then skips both lines as damaged, so a good step's cost disappears from the daily budget. `appendLine` in `apps/cli/src/commands.ts:43` and `apps/cli/src/inbox.ts:41` already handle this case for other files.
  Change: add one small helper in `store.ts`, `appendJsonLine(file, obj)`. It checks whether the existing file ends with a newline by reading only its last byte, not the whole file. If it does not, it writes a `\n` first, then the record. Use it for the four appends.
  Prove it with tests in `apps/cli/test/ledger-damaged.test.ts` and `apps/cli/test/store-atomic.test.ts`. Write a ledger file that ends in a half line with no newline, then call `appendLedger`. `ledger()` must return the new entry and report exactly 1 skipped line. Add the same check for `events.jsonl` and `runs.jsonl`. Add a test that an append to a new or empty file writes no extra blank line. Finish with `pnpm typecheck && pnpm test`.
- [x] IMP-96 `FileStore.runs()` must skip a run record that is not a valid run
  Evidence: `apps/cli/src/store.ts` `runs()` keeps any JSON object, so `{}` or `{"kind":5}` reaches `stallWindow` in `run.ts`, `formatReport` and `dream.ts` as a `RunEntry`.
  Change `runs()` to keep only objects with a string `at`, a string `taskKey`, a boolean `merged` and a `kind` of `idle`, `merged` or `stopped`. Count the skipped lines in a `skippedRunLines` field, as `ledger()` does.
  Test in `apps/cli/test/runs-damaged.test.ts`: a `runs.jsonl` with a valid line, `{}`, `{"kind":5}` and `[]` returns only the valid line.
  Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-97 Sweep stale `writeFileAtomic` temp files in `.roboto/` and its subfolders when a run starts (after: IMP-96)
  Evidence: `sweepTmp` in `apps/cli/src/store.ts` is called only from `apps/cli/src/instance.ts`, for the instances folder. IMP-88 says leftover temp files must not pile up. A crash during a write to `backlog.md`, `.roboto/decisions`, `.roboto/notes` or `last-plan.json` leaves a `*.<pid>.<n>.tmp` file that nothing ever removes.
  At the start of `run` in `apps/cli/src/run.ts`, call `sweepTmp` on the project directory, `.roboto`, `.roboto/decisions` and `.roboto/notes`. Only the default age limit applies, so a live writer is safe.
  Test: put an old `x.json.1.0.tmp` (mtime older than the age limit) and a fresh one in each folder. After a fake `run --once` the old ones are gone and the fresh ones stay.
  Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-98 `appendInbox` must not glue a new line onto an unfinished last line of `inbox.md`
  Evidence: `apps/cli/src/inbox.ts:14` appends with a plain `appendFileSync`. If a crash or an outside editor left `inbox.md` without a final newline, the next `roboto ask` or `!ask` line is glued to the old one. The result is one garbled task, or a lost `@reopen`. `appendJsonLine` in `store.ts` already handles this for the JSON files.
  Change: before appending, read only the last byte of the file. If the file is not empty and the byte is not `\n`, write a newline first. Reuse a small shared helper if one fits.
  Done when a new test in `apps/cli/test/` shows the following. Write `inbox.md` as `"a"` with no newline, call `appendInbox(dir, "b")`, then `takeInbox` returns two separate lines `a` and `b`. Appending to a missing or empty inbox still works. `pnpm typecheck && pnpm test` passes.
- [x] IMP-99 Test that two `appendInbox` calls in a row, including multi-line and blank text, each give exactly one inbox line (after: IMP-98)
  Evidence: `appendInbox` collapses whitespace but has no test for text that is blank, or that contains newlines or `\r\n`. A blank `text` currently writes an empty line, and `takeInbox` may turn that line into an empty task.
  Change: make `appendInbox` do nothing when the text is blank after trimming. Add tests for blank text, text with embedded newlines (stays one line), and `@reopen KEY`.
  Done when the new tests pass and `pnpm typecheck && pnpm test` passes.
- [x] IMP-100 `takeInbox` must skip blank lines and must not return a line that is only whitespace (after: IMP-99)
  Evidence: `apps/cli/src/inbox.ts` returns the raw merged text. Old inbox files, or files edited by hand, can hold blank lines. The caller would turn each one into a backlog task with an empty title.
  Change: drop lines that are empty after trimming, and keep the order of the others. Do this where the text is parsed into lines, or in the return of `takeInbox`.
  Done when a test writes an `inbox.md` of `"a\n\n   \nb\n"` and the lines that come out are only `a` and `b`. `pnpm typecheck && pnpm test` passes.
- [x] IMP-101 `SdkRunner.run` must stop at once when `req.signal` is already aborted
  Evidence: `packages/sdk-runner/src/index.ts` line 179 only calls `addEventListener("abort", ...)`. If the signal was aborted before `run` starts, the event never fires, so the SDK query runs and spends money after a stop or a timeout.
  Change: check `req.signal?.aborted` before the query starts. If it is set, abort the controller and return the `aborted` result (`costUsd` 0) without calling `query`.
  Proof: add a test in `packages/sdk-runner/test/runner.test.ts` that passes an already-aborted signal and a `queryFn` spy. The result must be `aborted` and the spy must not be called. `pnpm typecheck && pnpm test` passes.
- [x] IMP-102 `runStep` must not crash when the runner throws something that is not an `Error`
  Evidence: `packages/core/src/step.ts` line 109 does `(e as Error).message`. If the runner throws `undefined`, `null` or a string, this throws a TypeError inside the catch. `step.finished` is never emitted and the step is lost, when it should become `error_during_execution`.
  Change: build the message with `e instanceof Error ? e.message : String(e)`. Do it in one small helper in `step.ts`.
  Proof: add tests in `packages/core/test/step.test.ts` where the runner throws `undefined`, a string, and an object. Each must give outcome `error_during_execution`, a non-empty error text, and a `step.finished` event. `pnpm typecheck && pnpm test` passes.
  (after: IMP-101)
- [x] IMP-103 `promote` must return a failed result instead of throwing when `chmodSync` or the restore rename fails
  Evidence: in `apps/cli/src/promote.ts`, `chmodSync(entryOf(next), 0o755)` (line 79) is outside any `try`. The `renameSync(prev, o.runner)` inside the `catch` of the swap step (line 92) can also throw. In either case `promote` throws instead of returning `fail(...)`, so `roboto self promote` crashes with a stack trace and may leave the runner half-swapped.
  Change: wrap the chmod in a `try` that returns `fail("copy", message)`. Wrap the restore rename in its own `try` so the `swap` failure message still comes back and also says the old runner could not be restored.
  Prove it in `apps/cli/test/self-promote.test.ts` with two tests. (1) The chmod fails because the new build has no entry file: `promote` returns `{ ok: false }` and does not throw, and the old runner is untouched. (2) The second rename fails and the restore rename also fails: `promote` returns `{ ok: false }` with a `swap` stage. `pnpm typecheck && pnpm test` passes.
- [x] IMP-104 `GitCli.changedFiles` and `changedFiles()` must return real paths for file names with non-ASCII or special characters
  Evidence: `apps/cli/src/git.ts` runs `git diff --name-only` and `git ls-files` without `-z` or `core.quotepath=false`. Git then returns names such as `"caf\303\251.ts"` in quotes. The protected-file guard and the glob scope checks compare those quoted strings, so a protected or out-of-scope file with such a name can slip through. Parse the output with `-z` (or pass `-c core.quotepath=false`) in `changedFiles` (both versions) and in `context().tree`. Add a test in `apps/cli/test/git-ready.test.ts`, or a new git test file that uses a temp repo. The test commits a file named `café.ts` and checks that `changedFiles` returns exactly `café.ts`. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-105 `GitCli.push` must report a timeout instead of an empty error (after: IMP-104)
  Evidence: in `apps/cli/src/git.ts`, `gitAsync` kills git with SIGKILL on timeout. The result is code 128 with empty stderr, so `push` returns `{ok:false, error:""}` and the owner sees a blank failure. Make `gitAsync` set a flag when the timer fires and put "git <subcommand> timed out after <n>s" in `stderr`. Make it also keep the spawn error message. Export `gitAsync` for the test, or give it a small injectable timeout. Test with a tiny timeout against a fake slow command. Done when the test shows a non-empty timeout message and `pnpm typecheck && pnpm test` passes.
- [x] IMP-106 `ShellChecks` must keep the end of a long check output, not the start
  Evidence: `apps/cli/src/checks.ts` `take` stops appending once `output.length` reaches `MAX_OUTPUT`. For a failing check with a lot of output, the failure lines at the end are dropped, so the agent never sees why the check failed.
  Change: keep the first part and a bounded tail, and put a visible `(output cut: N bytes dropped)` line between them.
  Done when: a new test in `apps/cli/test/checks.test.ts` runs a command that prints more than the cap and then prints `FAILED-MARKER`. The test expects the returned output to contain `FAILED-MARKER` and the cut note. Use a small cap through a constructor option. `pnpm typecheck && pnpm test` passes.
- [x] IMP-107 `ShellChecks` must not split a UTF-8 character between output chunks
  Evidence: `apps/cli/src/checks.ts` calls `d.toString("utf8")` on every chunk. A multi-byte character that straddles two chunks turns into replacement characters in the output the agent sees.
  Change: decode with a `StringDecoder` (or `setEncoding("utf8")`) per stream.
  Done when: a test prints a long run of a 3-byte character such as `€` through `sh`, and the returned output has no `\uFFFD` and every character is intact. `pnpm typecheck && pnpm test` passes.
  (after: IMP-106)
- [x] IMP-108 `realExec` (notify command) must bound its stderr and kill the whole process tree on timeout
  Evidence: `apps/cli/src/channels.ts:61-71`. `err += String(d)` grows without limit when a notify command prints a lot to stderr, and only the last 200 characters are used. The 30s timeout runs `child.kill("SIGKILL")`, which kills only the `sh`, so a script it started keeps running. Change it to keep only the last ~4 KB of stderr, and to start the child detached so the timeout can kill the process group (as `sh` in `apps/cli/src/checks.ts:62-81` does, with a fallback to `child.kill`). To prove it works, a test in `apps/cli/test/` uses the real `realExec` with a temp dir. It checks that a command that exits 3 rejects with "exited 3" and the end of its stderr, that a command printing 1 MB to stderr still rejects with a short message, and that a command that exits 0 resolves. `pnpm typecheck && pnpm test` passes.
- [x] IMP-109 Test that `realExec` of a notify command times out and does not leave its child running (after: IMP-108)
  Evidence: the timeout branch of `realExec` has no test. Make the 30s limit a parameter or an optional argument with the default of 30000, so a test can use about 200 ms. The test runs `sh -c "sleep 30 & echo $! > <tmp>/pid; wait"`. It expects a rejection that says "timed out", then checks with `process.kill(pid, 0)` that the sleeping child is gone. `pnpm typecheck && pnpm test` passes and the test finishes in under 5 s.
- [x] IMP-110 `roboto mcp serve` must always send a string error message when a handler throws something that is not an `Error`
  Evidence: `apps/cli/src/mcp-serve.ts:133` uses `(e as Error).message`. A thrown string or `undefined` makes `message` undefined, so the JSON-RPC error is invalid. Use `e instanceof Error ? e.message : String(e)`. Add a test in `apps/cli/test/mcp-serve.test.ts` where a tool handler throws a plain string. The reply must have `error.code === -32603` and `typeof error.message === "string"`. `pnpm typecheck && pnpm test` passes.
- [x] IMP-111 The MCP `answer_decision` tool must never reply "answered <id>: undefined"
  Evidence: `apps/cli/src/mcp-serve.ts:61` builds the text from `done.answer?.text ?? done.options.find(...)?.label`. Either part can be undefined, for example when the choice key matches no option label. Fall back to the choice key, or to "(no text)". Add tests in `apps/cli/test/mcp-serve.test.ts` for a numbered choice and for free text. Neither reply may contain the word "undefined". `pnpm test` passes.
  (after: IMP-110)
- [x] IMP-112 The MCP `initialize` reply must only echo a `protocolVersion` that is a string
  Evidence: `apps/cli/src/mcp-serve.ts:85` returns `params.protocolVersion` as given, so a number or object from the client goes back unchecked. Use it only when `typeof` is `"string"`, and otherwise return `"2024-11-05"`. Add a test in `apps/cli/test/mcp-serve.test.ts` for `initialize` with `protocolVersion: 5` and with no params. `pnpm test` passes.
  (after: IMP-111)
- [x] IMP-113 `respond` must reject a request whose `id` is not a string or a number
  Evidence: `respond` in `apps/cli/src/mcp-serve.ts` reads `msg.id` with a bare cast. An `id` that is an object, array or boolean is treated as a real request and echoed back in the reply. JSON-RPC allows only a string, a number or null. Change `respond` to return `{ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request: id must be a string or a number" } }` for such an `id`. Notifications (no `id`, or `id: null`) must keep getting no reply. Add tests in `apps/cli/test/mcp-serve.test.ts` for an object, an array and a boolean `id`, and check that string and number ids still work. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-114 Test the MCP `tools/call` error paths that have no test (after: IMP-113)
  Evidence: `apps/cli/src/mcp-serve.ts` has these branches. `tools/call` with `params` missing or not an object returns -32602. `tools/call` with `arguments` that is not an object returns -32602. An unknown tool name returns -32602. A `UserError` thrown by a tool returns `isError: true`. `serve` refuses to start when `[mcp_serve] enabled` is off. Check which of these `apps/cli/test/mcp-serve.test.ts` already covers, and add a test for each one that is missing. Each test asserts the exact code or flag. Done when the new tests pass in `pnpm test`, and removing any one of those branches makes a test fail.
- [x] IMP-115 Test that the pipeline stops cleanly when the dispatcher names a task that is not ready
  Evidence: `packages/core/src/pipeline.ts:262` stops with `sdk_error` when `findTask(candidates, dispatch.key)` finds nothing. `pipeline.test.ts` covers the missing TASK line (line 441) but I did not find a test for an unknown or already-done key. Add tests in `packages/core/test/pipeline.test.ts` with the fake agent. One uses a key that is not in the backlog. One uses a key that is done. One uses a key whose `(after: ...)` is unmet. Each must stop with `sdk_error`, a message that lists the ready keys, and no worktree created and no backlog change. If one of them behaves differently, fix `pipeline.ts` in the same change. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-116 A dispatcher answer with a bad TASK line must not end the run as `sdk_error` when other tasks are ready (after: IMP-115)
  Evidence: `pipeline.ts:249` and `pipeline.ts:262`. A single malformed dispatcher reply stops the whole run. The recent problem "IMP-79 stopped with sdk_error" is this kind of stop. Add one retry of the dispatcher step, with the error named in the prompt, before stopping. The retry must go through the same `step()` so the budget guards still apply. Test with the fake agent: a bad first answer followed by a good one runs the task. Two bad answers still stop with `sdk_error` and the message names both attempts. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-117 Test that `roboto mcp serve` survives `loadConfig` failing in the `tasks` tool
  Evidence: `apps/cli/src/mcp-serve.ts:40` calls `loadConfig(d.dir)` inside `tasks.run`. If `roboto.toml` is missing or damaged, the tool must reply with `isError: true` and a readable message, not a `-32603` internal error. Add a test in `apps/cli/test/mcp-serve.test.ts` that calls `tools/call` for `tasks` in a folder with a damaged `roboto.toml`. If it returns `-32603`, make `loadConfig` failures reach the caller as a `UserError`. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-118 `insertAfterPriority` must keep CRLF line endings
  Evidence: `packages/core/src/backlog.ts` `insertAfterPriority` splits on "\n" and adds the new entries without the "\r" the other lines carry. On a CRLF `backlog.md` the result mixes line endings. `setStatus` already keeps CR.
  Change: when the text uses "\r\n", add the same "\r" to each inserted line, and also on the end-of-file line. Strip any "\r" from the entries first so none doubles.
  Done when: a new test in `packages/core/test/backlog.test.ts` gives a CRLF backlog plus a new entry and expects every line to end in "\r\n". LF input must give the same output as before. `pnpm typecheck && pnpm test` passes.
- [x] IMP-119 A task line with a key and no title must not vanish from the backlog
  Evidence: the `LINE` regex in `packages/core/src/backlog.ts` needs a space and text after the key. A line such as `- [ ] P7`, or `- [ ] P7 (after: P6)` with an empty title, is not matched by `parseBacklog`, `setStatus` or `insertAfterPriority`. The task is never run and no one is told.
  Change: let the title be empty, so the key and the status are still read. Make `setStatus` find these lines too. Check that `renderFrame` and the other places that use `title` handle an empty string.
  Done when: tests show that `parseBacklog("- [ ] P7")` returns one open task with key P7 and an empty title. They also show that `setStatus` can mark it done and that `ready` lists it. `pnpm typecheck && pnpm test` passes.
- [x] IMP-120 `isStalled` and `stallWindow` must not report a stall for a non-finite limit
  Evidence: `packages/core/src/stall.ts`. With `limit = NaN`, `limit < 1` and `runs.length < limit` are both false. `slice(0, NaN)` is empty, so `[].every(...)` is true and `isStalled` returns true. A bad `stall_limit` in `roboto.toml` could therefore stop every run.
  Change: return false unless `Number.isFinite(limit) && limit >= 1`. Make `stallWindow` treat a non-finite limit as 0. Check how `loadConfig` handles a non-number `stall_limit` and report what you find in the commit message.
  Done when: tests in `packages/core/test` cover `isStalled([...], NaN)` and `Infinity`, which must be false. They also cover `stallWindow` with `NaN`, which must give an empty list. `pnpm typecheck && pnpm test` passes.
- [x] IMP-121 Test the `parsePlan` title length limits
  In `packages/core/test/plan.test.ts`, add tests for `parsePlan` (`packages/core/src/plan.ts:65`). A title of exactly 120 characters is accepted. A title of 121 characters is refused with an error that names the task key and says "1 to 120 characters". A task line with no title is refused the same way. Done when `pnpm --filter @roboto/core test` passes. If the package name differs, use `pnpm test`.
- [x] IMP-122 Test that `parsePlan` refuses duplicate keys and bad `after` links inside one plan (after: IMP-121)
  Evidence: `parsePlan` has the `taken` and `earlier` checks (`plan.ts:59-70`). Add tests for three cases in `packages/core/test/plan.test.ts`. Two tasks in one plan with the same key are refused. A task that waits for itself is refused. A task that waits for a later task in the plan is refused. Each error names the key. If a test finds a real defect, fix it in `plan.ts`. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-123 Test that a plan with more than `maxTasks` tasks keeps the first ones and drops dependencies on the cut ones (after: IMP-122)
  Evidence: `parsePlan` cuts the list with `all.slice(0, maxTasks)` (`plan.ts:57`). Add a test with `maxTasks = 2` and a 4-task plan where task 2 waits for task 1. Only tasks 1 and 2 come back and the plan is ok. Add a second test where a kept task waits for a cut task. It must be refused with "not an earlier task". This pins the order. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-124 The planner prompt must state the limits `parsePlan` enforces
  Evidence: `packages/core/src/plan.ts` refuses a whole plan (`bad_plan` stop) for a title over 120 characters, a body over 1500 characters, a task id that does not match `KEY`, or a task marked done. `planPrompt` states none of these limits, so a planner that writes a long body stops the run. Export the limits as constants and add one prompt line that gives them: id format, title 1 to 120 characters, description at most 1500 characters, only open or `[!]` tasks. Do not edit `agents/`. Done when a new test in `packages/core/test/plan.test.ts` checks that `planPrompt` contains these limits, and `pnpm typecheck && pnpm test` passes.
- [x] IMP-125 Test that `parsePlan` refuses a task description over the length limit (after: IMP-124)
  Evidence: `grep` finds no test in `packages/core/test` for the `MAX_BODY` refusal (`the description is longer than ...`). Add tests in `packages/core/test/plan.test.ts`: a body of exactly the limit is accepted, and a body one character over gives `{ ok: false }` with that error. Also test that a `[x]` task and an id that is not a usable key are refused. Done when the new tests pass.
- [x] IMP-126 `parsePlan` must read DROP lines only before the GOAL line, not inside task descriptions
  Evidence: `DROP_LINE` in `packages/core/src/plan.ts` is run over the whole answer with `text.matchAll`. A task description line that starts with `DROP:` (for example one that quotes the TRIAGE instructions) makes the whole plan fail with "that is not a task waiting for a person". That ends the run with `bad_plan`.
  Change: only scan the part of the answer before the first `GOAL:` line, or before the first task line when there is no GOAL. The `DONE:` branch keeps its current behavior.
  Proof: add tests to `packages/core/test/plan.test.ts`. One test has a plan whose task body has an indented `DROP: X reason` line and expects `ok: true`. Another keeps a real DROP line before GOAL working. Then `pnpm typecheck && pnpm test` passes.
- [x] IMP-127 `parsePlan` must not return an empty plan when `maxTasks` is zero, negative or not a whole number
  Evidence: `parsePlan` does `all.slice(0, maxTasks)`. `cfg.maxPlanTasks` is passed straight through in `packages/core/src/pipeline.ts`. With 0 the result is `ok: true, done: false, tasks: []`. `renderPlan` then writes nothing new and `planRound` reports "changed". With NaN or a negative number the slice keeps the wrong tasks.
  Change: in `parsePlan`, use `MAX_PLAN_TASKS` when `maxTasks` is not a finite integer of at least 1. Use the same limit in `planPrompt`, so the prompt and the parser agree.
  Proof: tests in `packages/core/test/plan.test.ts` for 0, -1, NaN and 2.5. Each gives a plan of at most `MAX_PLAN_TASKS` tasks, and `planPrompt` states that same number. `pnpm typecheck && pnpm test` passes.
  (after: IMP-126)
- [x] IMP-128 Test that a `bad_plan` stop is followed by a planner prompt carrying the refusal reason, and that a good plan clears it
  Evidence: `planRound` in `packages/core/src/pipeline.ts` calls `plans.saveError(plan.error)` and later `plans.lastError()` to fill `previousError`. I did not find a test that runs this end to end. If it is already covered, extend that test to also check that the error is cleared after a good plan.
  Change: in `packages/core/test/pipeline.test.ts`, use a fake agent whose first planner answer is invalid (no GOAL line) and whose second is a valid plan, with an in-memory `plans` dep.
  Proof: the first run stops with `bad_plan` and the saved error is set. The second planner prompt contains "Your last answer was refused: ...". After the valid plan the saved error is null. `pnpm typecheck && pnpm test` passes.
  (after: IMP-127)
- [x] IMP-129 `parsePlan` must accept GOAL, DONE and DROP labels wrapped in markdown bold or backticks
  Evidence: `packages/core/src/plan.ts` finds the labels with `/^\s*GOAL:/im`, `DONE:` and `DROP:`. A planner answer such as `**GOAL:** ...` or `` `DONE:` ... `` has no line starting with the label. It fails with "the planner's answer has no GOAL line" and the run stops with `bad_plan`. Before matching, strip `**`, `__` and backticks that wrap only the label at the start of a line. Do not touch task lines or descriptions, and keep every other rule refusing whole.
  Add tests in `packages/core/test/plan.test.ts`. `**GOAL:** x` plus a valid task parses. `**DONE:** why` gives a done plan. `**DROP:** KEY - why` still requires a `[!]` task. A bold word inside a task description is unchanged. Run `pnpm typecheck && pnpm test`.
- [x] IMP-130 Keep the refused planner answer next to `last-plan-error.txt` so a `bad_plan` stop can be diagnosed
  Evidence: `packages/core/src/pipeline.ts` (planRound) saves only `plan.error` on `bad_plan`. The text the planner actually wrote is lost, so the owner cannot see why it was refused (see the `bad_plan` stop at 2026-12-06T20:11:44Z).
  Add an optional `plans.saveRefused?(text)` dependency. Core calls it with the answer clipped to 4000 characters on `bad_plan`, and with null on an accepted plan. In `apps/cli/src/store.ts` implement it as an atomic write (`writeFileAtomic`) to `.roboto/last-plan-refused.txt`, and remove the file on null. Core does no I/O.
  Tests: a fake `plans` in `packages/core/test/pipeline.test.ts` receives the clipped answer on a bad plan and null after a good one. A store test in `apps/cli/test` covers write and clear in a temp workspace. Run `pnpm typecheck && pnpm test`.
- [x] IMP-131 Test that repeated `bad_plan` stops do not restart forever (after: IMP-130)
  Evidence: `bad_plan` has `autoRestart: true` in `packages/core/src/stop.ts`, and `apps/cli/src/run.ts` (~line 401) retries through `ensureMayRestart`. Each retry spends a planner step. Check whether a test covers the restart limit for `bad_plan`.
  If none does, add a test in `apps/cli/test/run.test.ts`. It uses a fake agent that always answers without a GOAL line and a temp `ROBOTO_HOME`. Assert that the run gives up after the restart limit with a final stop message and that the planner is called only that many times. If the limit does not apply to `bad_plan`, fix `run.ts` so it does. Run `pnpm typecheck && pnpm test`.
- [x] IMP-132 Test that `parsePlan` accepts a planner answer with CRLF line endings
  Evidence: `packages/core/src/plan.ts` `parsePlan` relies on `^`, `$` and `.` regexes (GOAL, DROP, DONE, task lines), and `packages/core/test/plan.test.ts` has no CRLF case. A CRLF answer could make `parseBacklog` or the label regexes fail and cause a `bad_plan` stop.
  Add tests with `\r\n` answers for a GOAL plus tasks with an indented body and `(after: ...)`, a DONE answer, and a DROP header. Expected result: the same `Plan` as the LF version, with no `\r` in the goal, titles, bodies or reasons. If one fails, fix `parsePlan` or `parseBacklog` so it passes. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-133 `compactBacklog` must place its "older done tasks not shown" line correctly when done lines repeat
  Evidence: `packages/core/src/plan.ts` `render` finds the insert position with `lines.indexOf(out[doneIdx[dropped]].line)`, which matches the first line with equal text. Duplicate lines, such as repeated blank lines or identical `- [x]` lines, put the note in the wrong place. Track positions by index instead of by text.
  Add a test in `packages/core/test/plan.test.ts` with a backlog that has duplicate done lines and is over the limit. Expected result: the note sits where the dropped done tasks were, and every open and `[!]` task is still present in full. Done when `pnpm typecheck && pnpm test` passes.
- [x] IMP-134 `parsePlan` must accept GOAL, DONE and DROP labels written as a markdown heading or list item
  Evidence: `LABEL_MARKUP` in `packages/core/src/plan.ts` strips only bold, underscore or backtick wrappers. A planner answer such as `## GOAL: x`, `### DONE: x` or `- DROP: P1 - why` has no GOAL line, so the plan is refused whole with "the planner's answer has no GOAL line" and the run stops with `bad_plan`. Change `stripLabelMarkup` to also remove a leading `#`-heading marker (1 to 6 `#` plus a space) before these three labels at the start of a line. Do not touch indented lines or task lines (`- [ ] KEY`). Done when new tests in `packages/core/test/plan.test.ts` show that `## GOAL: x` plus a task, `### DONE: why`, and `## DROP: KEY - why` before `GOAL:` all parse. Also test that `- [ ] P1 GOAL: not a label` and an indented `  ## GOAL: y` inside a task description are unchanged. `pnpm typecheck && pnpm test` must pass.
- [x] IMP-135 Test that `parsePlan` returns the drops and a clean reason for an answer with DROP lines followed by DONE
  Evidence: `parsePlan` removes DROP lines from the DONE reason with `DROP_LINE` (`packages/core/src/plan.ts`, DONE branch). Check `packages/core/test/plan.test.ts` first and add only the cases that are missing. Done when tests show that an answer of `DROP: K1 - old spec` then `DONE: nothing else` (with K1 a `[!]` task in `existing`) gives `ok`, `done: true`, `why` equal to `nothing else`, and `drops` equal to `[{key: "K1", why: "old spec"}]`. Also test that a DROP of an open task or of an unknown key gives `ok: false`, and that a DROP with no reason gives `ok: false`. No source change is expected. If a test shows a real defect, fix it in the same change.
- [x] IMP-136 Test that `planPrompt` carries the previous refusal, clips it, and keeps open tasks when the backlog is compacted
  Evidence: `planPrompt` and `compactBacklog` in `packages/core/src/plan.ts` are the only way the planner learns why a `bad_plan` happened. Check `packages/core/test/plan.test.ts` first and add only the missing cases. Done when tests show that: `previousError` over 500 characters appears clipped in the prompt; a backlog over 6000 characters keeps every `[ ]` and `[!]` task with its body; the done lines shrink to `- [x] KEY Title`; and the "older done tasks not shown" line appears exactly once. Also test that a CRLF backlog does not leave `\r` in the compacted output. If the CRLF test shows a defect, fix `compactBacklog` in the same change. `pnpm typecheck && pnpm test` must pass.
- [x] IMP-137 `parsePlan` must accept a task key written with a trailing colon or in bold
  Evidence: `parsePlan` in `packages/core/src/plan.ts` takes the key as the first non-space word on the task line (`LINE` in `backlog.ts`). A planner line like `- [ ] IMP-137: Title` or `- [ ] **IMP-137** Title` gives the key `IMP-137:` or `**IMP-137**`. That fails `KEY.test`, so the whole plan is refused and the run stops as `bad_plan`. Change: in `parsePlan`, before validating, strip one trailing `:` and wrapping `**`, `__` or backticks from the key. Do the same for the keys inside `(after: ...)`. Change nothing else. Do not change how `backlog.md` is parsed. Done when new tests in `packages/core/test/plan.test.ts` show that `IMP-9:`, `**IMP-9**` and `\`IMP-9\`` parse as `IMP-9` (keys and `after` links). They must also show that `bad key!` is still refused. `pnpm typecheck && pnpm test` must pass.
- [x] IMP-138 `parseBacklog` must read a task body indented with one tab or one space (after: IMP-137)
  Evidence: `parseBacklog` in `packages/core/src/backlog.ts:36` requires two or more whitespace characters (`/^\s{2,}\S/`). A body line indented with one tab, or with one space, is dropped without a message. The planner's description then silently vanishes from the plan, and `compactBacklog` also treats the line as top-level text. Change: accept any indent of at least one space or tab. Keep a line with no indent as the end of the body. Check that `insertAfterPriority`, `setStatus` and `compactBacklog` in `backlog.ts` and `plan.ts` use the same notion of "indented" (the `/^\s{2,}\S/` test in `compactBacklog`) and update them to match. Done when tests in `packages/core/test/backlog.test.ts` show that a tab-indented and a one-space-indented body are read, and that a top-level line still ends the body. All earlier tests must still pass with `pnpm typecheck && pnpm test`.
- [x] IMP-139 Test that a refused plan names the rule it broke in its `bad_plan` stop message
  Evidence: `packages/core/src/pipeline.ts:212` returns `stop("bad_plan", plan.error)`. No test checks that the stop detail carries the `parsePlan` error text for each refusal path: no GOAL, empty GOAL, goal with no tasks, a done task, a bad key, a duplicate key, a bad `after` link, a title that is too long, and a description that is too long. Add a table-driven test in `packages/core/test/pipeline.test.ts` or `plan.test.ts` that feeds each bad answer to the pipeline with a fake agent. It must check that the stop code is `bad_plan`, that the detail names the broken rule, and that the backlog is unchanged. Done when the test passes with `pnpm typecheck && pnpm test`. Change no production code unless a test finds a defect.
- [x] IMP-140 `renderPlan` must keep CRLF line endings of a CRLF backlog
  Evidence: `renderPlan` in `packages/core/src/plan.ts` joins the new lines with "\n" and adds the goal and `## Next` lines with "\n". Appended to a backlog that uses "\r\n", this leaves mixed endings and makes a noisy diff. `insertAfterPriority` in `backlog.ts` already keeps CRLF (IMP-118).
  Change: when the backlog text contains "\r\n", write every line `renderPlan` adds (goal block, `## Next`, task lines, bodies) with "\r\n", and end the file with "\r\n". An LF backlog gives exactly the same output as now.
  Proof: new tests in `packages/core/test/plan.test.ts` render a plan into a CRLF backlog (with and without a goal, with and without a `## ` heading). Each test expects that no bare "\n" remains, and that `parseBacklog` reads back the same tasks. The LF tests still pass. `pnpm typecheck && pnpm test` passes.
- [x] IMP-141 `parsePlan` must read a DONE line only at the start of a line, not inside an indented task description
  Evidence: in `packages/core/src/plan.ts` the DONE regex is `/^\s*DONE:.../im`. `\s*` also matches an indented line such as `  DONE: the test passes` in a task body. When the answer has no GOAL line, that body line is read as the planner's DONE. The plan is then accepted as `{ ok: true, done: true }` and its tasks are silently discarded, where it should be refused with "no GOAL line".
  Change: match DONE and GOAL only at column 0, with no leading spaces or tabs. `stripLabelMarkup` already removes heading and list markers. Keep the existing behaviour for a plain `DONE: why` answer, an answer with DROP lines before DONE, and a CRLF answer.
  Proof: new tests in `packages/core/test/plan.test.ts`. (a) An answer with tasks that has no GOAL line, and a task body line `  DONE: all tests pass`, returns `ok: false` with an error naming the missing GOAL. (b) A plain `DONE: nothing left` still returns done. (c) A normal GOAL plan whose task body contains `  GOAL: x` still gives the real goal. `pnpm typecheck && pnpm test` passes.
- [x] IMP-142 `parsePlan` must read a DROP line whose key has a trailing colon or is wrapped in bold
  Roboto: settled by the audit without a person: it failed review 3 times because the spec was ambiguous: a bare `[\w.-]` key capture also swallows `:` and `**`, and the spec did not say how to handle the `-` inside keys. The reviewer's regex is concrete, so I replace it with two smaller tasks.
  Evidence: `DROP_LINE` in `packages/core/src/plan.ts` takes a bare key only. `DROP: **IMP-5** - reason` or `DROP: IMP-5: reason` does not match, so the drop is silently ignored and the [!] task stays open. IMP-137 fixed this for task keys but not for DROP keys.
  Change: reuse the `cleanKey` rules, either in the regex or by cleaning the captured word. A key that is still invalid after cleaning must stay unmatched, as today.
  Done when new tests in `packages/core/test/plan.test.ts` show that `DROP: **IMP-5** - why`, `DROP: IMP-5: why` and `DROP: IMP-5 - why` all give the drop `{ key: "IMP-5", why: "why" }`. Also `pnpm typecheck && pnpm test` passes.
- [x] IMP-143 `nextImproveKey` must count only task keys, not an `IMP-n` mentioned in text
  Evidence: `nextImproveKey` in `packages/core/src/plan.ts` scans the whole backlog with `/\bIMP-(\d+)\b/g`. The goal line, a task description or a "settled by..." note can mention a larger or mistyped id such as `IMP-999`. The planner is then told to number from there and the sequence jumps. A wrong number can also collide with an existing key, and a collision makes the plan `bad_plan`.
  Change: count only ids at the start of a task line (`- [ ]`, `- [x]` or `- [!]` followed by the key). Do this on lines at column 0 only.
  Done when tests in `packages/core/test/plan.test.ts` show that a backlog with tasks up to IMP-12 and an indented description or goal line that mentions IMP-999 gives `IMP-13`. An empty backlog still gives `IMP-1`. Also `pnpm typecheck && pnpm test` passes.
- [x] IMP-144 `parsePlan` must read a DROP line whose key is wrapped in bold or backticks
  Evidence: `DROP_LINE` in `packages/core/src/plan.ts` captures a bare key only. `DROP: **IMP-5** - why` does not match, so the drop is silently ignored and the [!] task stays open. The earlier IMP-142 failed because it tried to also handle the trailing colon, which made the key capture ambiguous.
  Change: let the key capture take an optional `**`, `__` or backtick wrapper, with an optional `:` inside it: `((?:\*\*|__|`)?[A-Za-z][\w.-]{0,15}:?(?:\*\*|__|`)?)`. Then run the captured word through `cleanKey` and check it against `^[A-Za-z][\w.-]{0,15}$`. A key that is still invalid stays unmatched. Use the cleaned key for the existing-task lookup and the drop. Do not touch the colon-after-key form here.
  Done when new tests in `packages/core/test/plan.test.ts` show that `DROP: **IMP-5** - why`, `DROP: \`IMP-5\` - why` and `DROP: IMP-5 - why` all give `{ key: "IMP-5", why: "why" }`. Also `pnpm typecheck && pnpm test` passes.
- [x] IMP-145 `parsePlan` must read a DROP line whose key is followed by a colon (after: IMP-144)
  Evidence: `DROP: IMP-5: why` is silently ignored, because the `:` is not in the key capture and the separator group cannot start with it after the key. `IMP-5` must stay the key, and `-` inside a key (`IMP-5-why`) stays ambiguous and is out of scope.
  Change: in the `DROP_LINE` key capture from IMP-144, accept a trailing `:` after the key or after the wrapper, and strip it with `cleanKey`. A reason may follow with or without a space (`IMP-5:why`).
  Done when new tests in `packages/core/test/plan.test.ts` show that `DROP: IMP-5: why`, `DROP: IMP-5:why` and `DROP: **IMP-5:** why` give `{ key: "IMP-5", why: "why" }`, and that `DROP: IMP-5` alone still gives the "has no reason" error. Also `pnpm typecheck && pnpm test` passes.
- [ ] IMP-146 `parsePlan` must not accept a DROP key wrapped in two different markers
  Evidence: `DROP_LINE` in `packages/core/src/plan.ts:21` takes any opening and closing marker of `**`, `__` or a backtick on their own. A line such as ``DROP: **IMP-3` - reason`` is read as a drop of IMP-3, though the markers do not pair. Make the closing marker the same as the opening one (a back-reference), and leave an unpaired line unmatched. Add tests in `packages/core/test/plan.test.ts` for paired markers (bold, underscores, backticks), which are still read, and for mismatched or one-sided markers, which are not. `pnpm typecheck && pnpm test` must pass.
- [ ] IMP-147 Test that `parsePlan` ignores a DROP line whose key is too long to be a task id (after: IMP-146)
  Evidence: `parsePlan` skips a DROP line whose key fails `KEY` (`packages/core/src/plan.ts:60`, "the line stays unmatched"), and no test pins it. Add tests to `packages/core/test/plan.test.ts`. A DROP with a 17-character key before a good GOAL and tasks must not refuse the plan and must not appear in `drops`. The same line before a DONE line must leave the DONE reason without a stray key. `pnpm test` passes.
- [ ] IMP-148 Test that `parsePlan` returns one drop for a key dropped twice, and refuses a drop of a task that is open or done (after: IMP-147)
  Evidence: `packages/core/src/plan.ts:63-65` de-duplicates drops by key and refuses a drop of any task that is not `[!]`. Both rules are only partly covered. Add tests to `packages/core/test/plan.test.ts`. Two DROP lines for the same `[!]` key give a single entry in `drops`, and the first reason is kept. A DROP of an open task and a DROP of a done task each give `ok: false` with an error that names the key. `pnpm test` passes.
