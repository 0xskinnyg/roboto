# Roboto

```
█▀█ █▀█ █▀▄ █▀█ ▀█▀ █▀█
█▀▄ █▄█ █▄▀ █▄█  █  █▄█   multi-agent dev orchestrator
```

Roboto develops software projects on its own, in small reviewed steps. It picks the next task from a
backlog, plans it, builds it in an isolated git worktree, has a separate agent review it, and merges it,
or stops and asks you. Every step has a cost cap. The core loop is the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript.md); any role can run on
OpenAI Codex instead.

## The idea: efficient, and prompt-and-go

**Efficient, by design.** The orchestrator is plain code, so waiting, pacing, budgets, git, checks and merging
cost no tokens. Every task starts from a fresh, small context. Each role gets the cheapest model that can do
it, tests run as commands and only failures go back to an agent, and every step has a hard cap. The aim is to
spend less per finished, reviewed change than an interactive assistant does. **This is a design goal, not yet a
measured result.** ([SPEC.md](SPEC.md), "Measuring efficiency").

**Prompt and go.** Run `roboto "add dark mode"` in any folder with a git repository and it
sets itself up, queues the task and starts working. Each workspace gets its own orchestrator, so many projects,
or many users on a machine, are many independent instances. If there is no backlog, Roboto reads the repository, writes a goal and a plan of small tasks, and builds toward
it, planning again when the tasks run out *(built, tested with the demo agent only)*. You can also run `roboto init`, `roboto ask` and
`roboto run` yourself, with a `backlog.md` you write.

## Autonomous audits

Roboto works through your backlog by default and then waits. Set `improve = true` in
`roboto.toml` to opt into audits after the backlog is complete. Audits should identify
a reproducible defect affecting the goal and include a measurable acceptance check.

The `improve_total_tasks` setting caps audit-created tasks per backlog goal. It defaults
to 3 and persists across restarts. Set it to 0 to disable audit creation. The
`improve_tasks` setting limits tasks in a single audit. Changing the backlog goal
starts a new allowance. Existing backlog tasks remain available for review and execution.

## Try it

You need Node 22+ and git. Download this repository (or `git clone` it), then:

```sh
./scripts/install.sh      # installs dependencies, builds, links `roboto` into ~/.local/bin
roboto                    # in a terminal: the prompt screen (type a task, /status /pause /resume /stop /tasks /help, Esc leaves). Piped: the banner
roboto init ~/code/my-repo
roboto status ~/code/my-repo
```

Without installing: `pnpm install && pnpm roboto status <repo>`.

| Command | What it does |
|---|---|
| `roboto init [dir]` | Writes `roboto.toml` and a `.roboto/` state folder in a git repository |
| `roboto doctor [dir]` | Checks the machine can run Roboto on its own: git identity, remote, push access, GitHub and Anthropic credentials. Prints the fix for each failure |
| `roboto repo create <owner/name> [--public]` | Creates the GitHub repository with `gh` (private unless `--public`), adds it as `origin` and pushes the current branch. Refuses if `origin` already exists |
| `roboto step [dir] -p "..."` | Runs one agent (`-a dispatcher\|executor\|observer`) on the repo once; records events and cost. `--fake` runs a scripted agent that costs nothing |
| `roboto up <dirs...>` | Starts several projects at once, each as its own background instance |
| `roboto down [dir] [--all]` | Stops the running instance of a project, or every instance on the machine |
| `roboto ps` | Lists the Roboto instances running on this machine, with the workspace, the task and today's spend |
| `roboto logs [dir] [-n <count>] [-f]` | Prints the last events Roboto recorded (default 30), in the format `roboto step` prints. `-f` keeps printing new ones until Ctrl-C |
| `roboto report [dir] [--day YYYY-MM-DD]` | What Roboto did on a day (UTC, default today): merges, stops, steps and cost by role, and the budget |
| `roboto status [dir]` | Shows whether Roboto is running (green) or paused (red), the repo's config, roles, backlog, today's budget and last step |
| `roboto run [dir]` | Develops the repo from its `backlog.md`, one reviewed task at a time: worktree, checks, review, merge, push. `--once` does one run, `--fake` uses a demo agent, `--watch` shows the live spider view in the same terminal (one command, no second window). Without a backlog it plans one |
| `roboto models [set\|reset]` | See and change each role's provider and model, e.g. `roboto models set executor codex/<model>` |
| `roboto ask "..."` | Adds a task at the front of the backlog, after the last earlier `roboto ask` or `roboto`-labelled Jira task, before the next run (also `!ask` from Discord) |
| `roboto watch [dir]` | Watch it work, live: an animated spider per role (reading, typing, reviewing, planning, checking, resting) and a line saying what it is doing right now. `--plain` prints one line per event; `--once` shows one frame |
| `roboto pause` | Hold the loop between runs |
| `roboto resume` | Lift a pause and continue |
| `roboto stop [--now]` | Stop Roboto after the task it is on (`--now`: at once). Ctrl-C in `run --watch` only leaves the view: Roboto runs as its own background process and keeps going |
| `roboto config [set <name> <value>]` | Change step delay, budget, review rounds and more while Roboto runs; a resting Roboto wakes and uses it at once. `roboto config set step_delay_seconds 0` is nonstop |
| `roboto start [dir]` | With no folder, Roboto works on its own code and memory and keeps running; with a folder it develops that repository |
| `roboto self status\|promote\|update\|rollback` | Roboto's own code: where it lives, switching to a new build, going back |
| `roboto discord setup\|status\|remove` | Talk to Roboto from Discord: guided setup, status, and removal |
| `roboto jira setup\|sync\|status\|remove` | Keep one Jira ticket per backlog task. Set it up once (an email and an API token, any Jira plan); the worker then starts and stops with Roboto. See [docs/JIRA.md](docs/JIRA.md) |
| `roboto decide [dir]` / `roboto decide <id> <number\|"text">` | Lists the questions Roboto asked and is waiting on, or answers one. Also answerable from Discord and Jira |
| `roboto mcp serve [dir]` | Lets an MCP client talk to Roboto over stdio. Off unless `[mcp_serve] enabled = true`. To give Roboto's own roles extra tools, see [docs/MCP.md](docs/MCP.md) |
| `roboto "<prompt>"` | Prompt and go: sets up the workspace if needed, queues the prompt and starts or attaches to its instance. Ctrl-C detaches |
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
exactly what is missing.

This works today. `roboto run` develops a repository from its backlog; `roboto up` starts several projects as background
instances, and `roboto start` with no folder works on Roboto itself. Daily caps stop it before it overspends (`global_daily_usd`
covers every instance on the machine), and Discord carries the questions it needs the owner to answer
(`roboto decide`). To keep it running unattended on a server, install
[scripts/roboto.service](scripts/roboto.service), a systemd unit that runs `roboto run --foreground` and
restarts it on failure. [docs/DEPLOY.md](docs/DEPLOY.md) has the install steps, and
[docs/OWNER_CHECKS.md](docs/OWNER_CHECKS.md) lists what only the owner can do. There is no separate
`roboto daemon` command; the service runs `run`.

## Develop

```sh
pnpm install
pnpm typecheck && pnpm test
pnpm build && node apps/cli/dist/roboto.mjs --version
```

Layout: `apps/cli` (the command), `packages/core` (pipeline rules, no I/O), `packages/shared` (schemas),
`SPEC.md` (design), `docs/DECISIONS.md`, [docs/OWNER_CHECKS.md](docs/OWNER_CHECKS.md) (steps only the owner can do).
