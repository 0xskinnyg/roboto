# Roboto develops Roboto

Roboto can work through its own `backlog.md`: pick a task, build it in a worktree, run `pnpm typecheck`,
`pnpm test` and `pnpm build`, have a second agent review it, merge it, and push. About one task an hour.

```sh
scripts/self-dev.sh --fake    # watch one cycle for free: nothing is sent to Anthropic
scripts/self-dev.sh --once    # one real task
scripts/self-dev.sh           # keep going, around the clock
```

`--fake` uses a demo agent that really edits and commits a file, so you see the worktree, the checks, the
merge and the push happen without spending anything.

## Why it does not break itself

A program that rewrites its own code while it runs is how loops end up broken at 3 a.m. Roboto avoids that
with three separations:

1. **A frozen runner.** `self-dev.sh` builds a copy of Roboto into `~/.roboto-runner` and runs that. Roboto's
   changes never touch the code that is running. When you want the runner to use what Roboto has built,
   review the merged work, pull it, and run `scripts/self-dev.sh --refresh`.
2. **A dev clone.** The runner works in `~/roboto-dev`, a separate clone, never in your checkout. Your
   uncommitted work cannot collide with a merge. Pull what it pushed whenever you like.
3. **Protected files.** `roboto.toml` lists files the executor may not change: `SPEC.md`, `CLAUDE.md`,
   `agents/`, `docs/DECISIONS.md`, the CI workflows and this script. A change that touches one is never
   merged; the branch is kept so you can look at it. `backlog.md`, `roboto.toml` and `.roboto/` are always
   protected. Roboto edits the backlog itself, only to mark a task done or `[!]`.

Every change also has to pass the checks and be approved by a reviewer agent that sees only the plan and the
diff. If it is not approved in three rounds, the task is marked `[!]` with the reason and Roboto moves on.

## What you do

- **Steer it** by editing `backlog.md` in your own checkout, committing, and pushing. The order is the
  priority. Roboto pulls before each session (`self-dev.sh`) and uses the file in its dev clone.
- **Review** what it merged: `git log --first-parent` in your checkout after a pull. Each task is one merge.
- **Unblock** tasks marked `[!]`: read the note under the task, fix the cause or reword the task, and
  change `[!]` back to `[ ]`.
- **Stop** it with Ctrl-C (it finishes the current step), or `roboto pause ~/roboto-dev` to hold it between
  runs and `roboto resume ~/roboto-dev` to continue.

## Cost

The daily budget in `roboto.toml` (`[budget] daily_usd`) is a hard cap, counted per UTC day from the ledger.
A step never gets more than what is left of the day, and when the day is spent Roboto waits for 00:00 UTC.
Each step also has its own cap (`maxBudgetUsd` in `agents/*.md`).

## When it stops

`roboto run` prints why. A `human` stop on a task means the task is marked `[!]` and the next one is tried.
`guard`, `dirty_tree` and `stall` stop the loop, because retrying would not help: fix the cause and start it
again. `merge_conflict`, `sdk_error`, `crash` and `max_turns` are retried automatically, at most three times
an hour.

## First run

```sh
./scripts/install.sh && roboto doctor      # in your checkout: identity, remote, push access, Anthropic key
export ANTHROPIC_API_KEY=...
scripts/self-dev.sh --fake                  # free: watch a cycle
scripts/self-dev.sh --once                  # one real task (S1 is small)
```

## The short way: `roboto start`

`roboto start` with no folder does all of the above by itself.

- It keeps its own clone and runner under `~/.roboto` (`ROBOTO_HOME`, `ROBOTO_ORIGIN`, `ROBOTO_DEV_DIR`, `ROBOTO_RUNNER_DIR` change that), clones on the first start and builds the runner.
- It runs non-stop (`step_delay_seconds = 0`) under a supervisor: a crash restarts it with a back-off, a stop that needs a person is retried every 10 minutes.
- After a merge that changed code Roboto runs (`apps/`, `packages/`, `agents/`, lockfile, tsconfig), it builds the clone into `runner.next`, checks that it starts, swaps it in (the old one stays as `runner.prev`) and restarts on it. A build that fails changes nothing. A new version that crashes twice right after starting is rolled back. Turn it off with `[self] auto_promote = false`.
- A dream worker (`agents/dreamer.md`, read-only) rewrites `.roboto/memory.md` after every 5 merges or an idle hour. Roboto checks it (size, headings, no secrets) before it replaces the old one, and the dispatcher, planner and executor read it first. Settings: `[dream]`.
- Every promotion also points the `roboto` command on your PATH (`~/.local/bin/roboto`, or `$ROBOTO_BIN_DIR`) at the runner, when that command is a symlink. So every project you start with `roboto` runs the newest promoted version, with no manual pull and build. A project that is already running switches the next time it restarts.
- **Which folder you are in does not matter.** `roboto status | logs | watch | stop | pause | resume | report | ask | config | jira | discord` typed in your checkout of Roboto's own repository (for example `~/workspace/roboto`) act on Roboto's clone (`~/.roboto/dev`) and say so. So `roboto jira setup` is done once. Give a folder to use another.
- `roboto self status | promote | rollback` look at and move the runner by hand.
- **After you change Roboto's code yourself**: push it to GitHub, then run `roboto self update`. It stops Roboto, brings the clone level with GitHub in both directions (merging what GitHub has, pushing what only the clone has; a real conflict is undone and explained, never left half done), rebuilds the runner, and starts it again.
