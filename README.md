# Roboto

```
   |                                      /\ /\
   |      █▀█ █▀█ █▀▄ █▀█ ▀█▀ █▀█        //\V/\\
 /\|/\    █▀▄ █▄█ █▄▀ █▄█  █  █▄█        ( o.o )
(o_._o)                                  \\/^\//
 /\^/\    multi-agent dev orchestrator
```

Roboto develops software projects on its own, in small reviewed steps. It picks the next task from a
backlog, plans it, builds it in an isolated git worktree, has a separate agent review it, and merges it,
or stops and asks you. Every step has a cost cap. The core loop is the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript.md).

**Status: milestone M2.** The CLI, the config, the pipeline rules (stop codes, budget, stall) and the three
agents exist. `roboto step` runs one agent through the Claude Agent SDK, records its events and cost, and stops
at the daily cap. `roboto run` chains them into the pipeline: dispatch, execute, check, review, merge, push. See [SPEC.md](SPEC.md) for the
whole design and the milestones.

## Try it

You need Node 22+ and git. Download this repository (or `git clone` it), then:

```sh
./scripts/install.sh      # installs dependencies, builds, links `roboto` into ~/.local/bin
roboto                    # the banner
roboto init ~/code/my-repo
roboto status ~/code/my-repo
```

Without installing: `pnpm install && pnpm roboto status <repo>`.

| Command | What it does |
|---|---|
| `roboto init [dir]` | Writes `roboto.toml` and a `.roboto/` state folder in a git repository |
| `roboto doctor [dir]` | Checks the machine can run Roboto on its own: git identity, remote, push access, GitHub and Anthropic credentials. Prints the fix for each failure |
| `roboto step [dir] -p "..."` | Runs one agent (`-a dispatcher\|executor\|observer`) on the repo once; records events and cost. `--fake` runs a scripted agent that costs nothing |
| `roboto status [dir]` | Shows the repo's config, today's budget and runs |
| `roboto run [dir]` | Develops the repo from its `backlog.md`, one reviewed task at a time: worktree, checks, review, merge, push. `--once` does one run, `--fake` uses a demo agent |
| `roboto pause` / `resume` | Hold the loop between runs, or continue |
| `roboto spiders` | Meet the spiders |
| `--no-spiders` | Plain output. `NO_COLOR=1` turns color off |

## Roboto develops Roboto

`scripts/self-dev.sh` runs Roboto on its own backlog: one reviewed, tested, merged task about every hour,
from a frozen copy of itself so it never edits the code it is running. Try a cycle for free with
`scripts/self-dev.sh --fake`. How it stays safe, and how you steer it: [docs/SELF_DEVELOPMENT.md](docs/SELF_DEVELOPMENT.md).

## Mix models, and talk to it

Each role can use a different provider and model: Opus to dispatch, a GPT model through Codex to execute
([docs/PROVIDERS.md](docs/PROVIDERS.md)): `roboto models set executor codex/<model>`. Roboto can message you on Discord or through any script, including Hermes,
and take commands back: `!status`, `!ask`, `!pause` ([docs/NOTIFY.md](docs/NOTIFY.md)). From a terminal: `roboto ask "..."`.

## The goal: leave it on a VPS

Roboto is built to run unattended on a VPS, under its own user, with real credentials: it creates the
repository, commits as the identity configured in git, pushes after every merge, and takes a step about
every hour, around the clock, inside a daily budget. Run `roboto doctor` on the box first; it tells you
exactly what is missing. The daemon that does the work is milestone M3 (see [SPEC.md](SPEC.md)); today
the CLI, the config and the rules exist.

## Develop

```sh
pnpm install
pnpm typecheck && pnpm test
pnpm build && node apps/cli/dist/roboto.mjs --version
```

Layout: `apps/cli` (the command), `packages/core` (pipeline rules, no I/O), `packages/shared` (schemas),
`SPEC.md` (design), `docs/DECISIONS.md`.
