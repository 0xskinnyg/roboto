# Roboto backlog

Roboto reads this file, in order, to decide what to build next. One task per line:
`- [ ]` open, `- [x]` done, `- [!]` needs a person. `(after: X)` waits for task X.
The executor never edits this file; Roboto marks tasks done itself. Add tasks at the bottom or the top
(the order is the priority), in your own commit.

## Next
- [ ] P1 Many projects in parallel: the instance registry and `roboto ps`
  Each live instance writes `~/.roboto/instances/<hash-of-dir>.json` ({dir, pid, startedAt, heartbeatAt, task})
  when it takes its lock, refreshes it with the heartbeat, and removes it on release (put the pure parts in
  packages/core, the file I/O in apps/cli/src/instance.ts; `ROBOTO_HOME` overrides `~/.roboto` so tests use a
  temp dir). Add `roboto ps` listing every live instance (project folder, pid, uptime, current task, today's cost
  from that project's ledger), skipping and cleaning entries whose pid is dead. Test with a temp ROBOTO_HOME and
  a fake `pidAlive`.
- [ ] P2 The machine-wide budget is enforced (after: P1)
  `[budget] global_daily_usd` exists in the config but nothing enforces it. Every step's cost is also appended
  to `~/.roboto/ledger.jsonl` (project, UTC day, usd). Before each step, the budget left is the smaller of the
  project's daily cap and the machine's global cap minus what all projects spent today; when it is zero Roboto
  waits for 00:00 UTC and says which cap it hit. Pure function in packages/core, tested with several projects'
  entries; no real clock.
- [ ] P3 `roboto up` starts several projects at once (after: P1)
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
- [ ] S3 A step has a time limit
  Add `step_timeout_minutes` (default 30) to the config in packages/shared, and pass it to the pipeline
  through `PipelineConfig`. In packages/core/src/pipeline.ts abort every step that runs longer: combine the
  run's signal with a timeout, and when the timeout fires, stop the run with a new restartable stop code
  `timeout` (add it to packages/shared and packages/core/src/stop.ts, with its message). Test it with a
  runner that never finishes and a very short timeout (tens of milliseconds, never real minutes).
- [ ] S5 `roboto report`
  `roboto report [dir] [--day YYYY-MM-DD]` (default: today, UTC) prints what Roboto did that day: tasks
  merged, runs that stopped and why, steps and cost by role, and the total against the daily budget. Put the
  formatting in a pure function in packages/core taking the ledger and run entries; test it.
- [ ] S6 Write scope as an SDK hook (after: S1)
  In packages/sdk-runner add `writeScopeHook(owns, cwd)`, a PreToolUse hook that denies Edit, Write,
  MultiEdit and NotebookEdit calls whose path is outside `cwd` (watch for `..` and absolute paths) or, when
  the agent file lists `owns` globs, outside them (use `matchesAny` from @roboto/core). Wire it into
  `buildOptions` through the SDK's `hooks` option; read the types in
  node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts first. Unit-test the hook function with sample
  tool inputs; do not call the real API.
- [ ] S7 Irreversible shell commands are denied by a hook (after: S6)
  In packages/sdk-runner add `bashGuardHook()`, a PreToolUse hook for Bash that denies: force pushes,
  deleting the base branch, `rm -rf` outside the working directory, package publishing, `git config`, and
  reading `~/.ssh` or `~/.config/gh`. Plain `git push` is allowed. Wire it in `buildOptions`. Unit-test each
  rule with commands that should and should not match.
- [ ] S8 The agent's environment has no git or GitHub credentials
  In packages/sdk-runner add `agentEnv(env)`, returning `env` without GH_TOKEN, GITHUB_TOKEN, NPM_TOKEN,
  SSH_AUTH_SOCK and any variable ending in `_SECRET` or `_PASSWORD`. Keep ANTHROPIC_API_KEY: the SDK needs it.
  Use it in `buildOptions`. Test it.
- [ ] S9 `roboto repo create`
  `roboto repo create <owner/name> [--public]` creates a GitHub repository with the `gh` CLI, adds it as
  `origin` and pushes the current branch. Build the `gh` command line in a pure function and test it; run
  it through the `Exec` type from apps/cli/src/doctor.ts so tests can fake `gh`.
- [ ] S10 Deploying to a VPS
  Add `scripts/roboto.service` (a systemd unit that runs `roboto run` for a dedicated clone, restarts on
  failure, and reads its environment from a file) and `docs/DEPLOY.md` explaining, step by step: creating a
  `roboto` user, installing Node 22 and pnpm, setting the git identity and an SSH deploy key with write
  access, putting ANTHROPIC_API_KEY in the environment file, running `roboto doctor`, and starting the
  service. Add a test that the unit file has the expected keys.
- [ ] S11 A read-only HTTP API
  Create `apps/api` with Hono: `GET /api/v1/status`, `GET /api/v1/events?limit=`, `GET /api/v1/runs`,
  reading the project's `.roboto/` files through the same store code the CLI uses (move `FileStore` to a
  shared package if needed). Test with `app.request`. No auth yet; bind to 127.0.0.1 by default.
- [x] S12 Tokens in the ledger
- [x] S13 One instance per workspace (after: S1)
  `roboto run` takes a lock in `.roboto/instance.lock` (process id and a heartbeat time rewritten every
  30 seconds). A second `roboto run` in the same workspace exits with "already running (pid N)"; a lock whose
  heartbeat is older than 2 minutes, or whose process is gone, is taken over. Pure lock rules in
  packages/core (taking `now` in), file handling in apps/cli. Test the rules, and a real second run.
- [ ] S14 `roboto ps` (after: S13)
  Each instance adds itself to `~/.roboto/instances/<hash of path>.json` (path, pid, started, heartbeat) and
  removes itself on exit. `roboto ps` lists the live ones, dropping stale entries, with the workspace, the
  task being worked on and today's spend. Take the home folder as a parameter so tests never touch the real one.
- [ ] S15 Prompt and go (after: S13)
  `roboto "<prompt>"` with no subcommand: if `roboto.toml` is missing, write one from detected settings
  (default branch; checks from package.json scripts `typecheck`, `test`, `build` with the package manager that
  has a lockfile, else pyproject or Makefile targets); never enable push on a detected config. With no backlog, the planner of S18 plans from the repository and the prompt; otherwise `ask` the
  prompt, and start or attach to this workspace's instance, streaming events until Ctrl-C (which detaches).
  SPEC.md section 16 question 0 has the defaults to follow. Test detection on temp folders.
- [ ] S16 A machine-wide spending cap (after: S14)
  `[budget] global_daily_usd` already exists in the config but is not enforced across instances. Sum today's
  spend of every live and recent instance from `~/.roboto/instances`, and stop a run with `budget_day` when the
  machine total reaches the cap. Test with two temp workspaces sharing one fake home.
- [ ] S17 Efficiency benchmark harness (after: S5, S12)
  `docs/BENCHMARK.md` and `scripts/benchmark.sh`: a fixed list of small tasks on a fixed repository, run with a
  stated model, and the report of tokens and dollars per passing task. Do not write any result into the README
  until a real run produced it.
- [x] S18 The planner: no backlog, Roboto writes one
