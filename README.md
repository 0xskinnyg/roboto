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

```
⣶⣶⣶⣦⣤⣤⣤⣤⣤⣤⣀⣀⣀⣀⣀⣀⣀⣀⣀    ⠈⡟⢄⡀      ⢀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣠⣤⣤⣤⣤⣤⣤⣤⣶⣶⣶⣶⣶⣶⣶⣶⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿
⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡿⠿⢀⠿⠿⠿⠟⠛⠛⠛⠛⠛⠋⠉⠉⠉⠉⠉⠉⢻⣯⠉⠉     ⠣⣀
   ⠉⠉⠉⠉⠉⠉⠉⠉⠻⣿⡛⠛⣦⢴⣒⣖⣖⣲⢴⣄⠛⠛⠛⠛⠛⠛⠛⠛⠛⠛⠋⠉⠉⠉⠉⠉⠻⣯⡁⡼⣟⣹ ⡰⢀⡔⡝⣇⡲⡖⠁   ⢸⢇       ⠑⠙⢷⡀  ⢀⣀⣀⠤⠬⡖
      ⡇     ⠈⢀⢸⢹⣿⣿⣿⣿⣿⣿⣿⡇⠤⣀⡀ ⡠⠃ ⠈⠢⢄⣀⠴⠉⢆ ⣀⠈⢷⡄⠈⢉⡿⣎⢸⢪⡷⡟⠰⣏⠇ ⡀ ⢸ ⠱⢀⡠⣀⡀⣀⣀⠤⠤⡵⠻⡄⠉⠁   ⢸
     ⢠⠃      ⠘⠈⠳⢝⣟⣻⣻⣋⡷⢫⠸⡀ ⠈⢹⠒⠤⢄⣀ ⡸⠑⠢⡀ ⠸⠥⠇⢼⠹⣆⠙ ⠔⢸⣹⡹⠁ ⣠⣜⡉⢍⢳⢸⠤⢠⢃⢀⡤⠓⡤⡀ ⢠⠃ ⠘⣤⠤⣄⣀⢀⠇
    ⢀⠇       ⡰⠁⢸⣧⣆⡶  ⡎     ⠘⣀⡤⠤⠤⢤⡀⠢⠤⣈⡶⢍⢣⢱⠇⣠⠖⠋⠉⠒⠦⣄⢀⡀⡾⠃⢀⣤⣤⢄⠁⢀⢈⠆⠊⠐⠁⢣⠉⢆⢀   ⢸⠑⢢⡬⠗⣄
   ⢀⠏       ⢠⠃⡰⢹⠟⣏  ⡜    ⢀⠔⠋⣀⣀⣀ ⣄⠹⡄⢀⣠⠯⠵⣿⡟⢠⠃⠴⢀⡤⠔⢂⣬⢵⡤⣀ ⢻⣿⣷⣵⣷⣷⣿⡧⡄  ⢸⡘⠸⡈⢣⡀  ⠳⣼⠈⡶⡚⠣
⣀⠤⠤⢼⠤⠤⠤⠤⠤⠤⠒⠒⢗⠒⡧⢺⠱⡸⠊⠉⢫⠉⠉⢀⡴⣁⡠⠭⢥⡀⠈⠑⢄⠂⢹⡀⠒⢫⡩⢪ ⡟ ⡠⠋⢀⡴⠋⠃⢀⢹⢀⣙⠢⡀⠉⠁⠤⠈⠹⠇⠉⣀⣀⣀⠇⡇⣇⢳⠑    ⠙⠺⣌⡯
   ⠈⠢        ⠣⣀⣀⡀⠇   ⠱⢀⡾⠋  ⠰ ⠉⣀⣀⠈⠃ ⣇⠠⠊⢙⠎⢰⠁⣰⠁⣠⠋⡠⠔⠊⠁⠈⡆⠈⢳⠘⢦  ⣀⠖⠂⠉⠒⡄ ⠈⠈ ⡹⢠⠔⠒⠤⣄⠢⠤⠤⠉
  ⢀⠔⣊⣉⡉⠱⡄   ⢀⠏⢀⡤⢈⣳⣄⣀⢀⢠⡞⢀⠉⠉⠁⣴⣾⣿⣿⣿⢝⢕⢄⠘⠄ ⣀⢀⢈⡀⠁⡜⡡⠎⠁  ⠉ ⢇ ⡀⢣⣠⢣⡺⠑⠲⡌⠳⡀⢸   ⡔⢠⠃⣠⠔⠒⣂⣉⢦⡀⠃
 ⡴⠵⠒⠒ ⠙⠆⢣   ⡸⢀⢋⠴⢁⠤⢸⠰⢃⠎⢣⠐⢀ ⢸⣿⣿⣿⣿⣷⣕⢕⢕⢕⣤⣾⣕⢕⢵⣿⣦⠐⠰⡼⠣⡀   ⢸ ⢠⠈⡆⢀⢇⠣⡀⣈⢣⡙⡄⠇ ⡞ ⠇ ⣁⣀⡉ ⢀⣑⠳⡀
⢼⠁⠂⢠⣶⣾⣗⢔⢄⠁⢀⢀⢁⠁⠎⠌⠁⠉⡰⢁⠇⡌⠘⡄⢋⠇⠘⣿⣿⣿⣿⣿⣿⣿⣿⣿⢿⣿⣿⣿⣿⣿⡿⠤⣄⠹⡀⠘⢄⢠⠃⢸⢠⠋⡜⠘⡄⠈⡆⠑⡄⢀⠁⣠⣔⢆⣄⢀⢔⢕⢝⣿⣿⣷⡄  ⡷
⢸  ⢿⣿⣿⣷⣵⣵⣷⣷⣵⣿⣇⣀⠿⢀⡜⢁⠎⡄⠸⡈⠹⡀  ⠈⠙⠿⢿⣿⣿⠿⠟⠋⠈⠛⠿⠿⠟⣟⢧ ⠸⡄⠃⠒⠒⠫⢀⠘⡄⢰⠁⡀⢳ ⠸⡀⠑⡄⡠⣿⣷⣷⣿⣿⣷⣷⣿⣿⣿⣿⠇ ⢠⠃
 ⢣⢺⠁⠙⠻⠿⠿⠛⠉⠛⠛⢻⣧⠘⢀⠞⢤⠞⢱⠃⣄⢧⠘⢳⢆⠔⠁ ⣰⡆   ⢀⠏⠈⣿⠐⢲ ⡞⠞ ⠑⣴⡇⣴⣒⢠⠇⡜⡇⡇⡟⡀⠈⠃ ⠳⢀⠹⡄⣾⠛⠛⠋ ⠙⠛⠿⠟⠛⠁⢀⢀⠇⣀
⠒⠈⠇⢄⠤⠤⠤⠤⣾⡇⢼⣥⠘⠁⣖⠈⣝⣕⣕⠸⠍⠛⠈⠍⠁⠃⠆⠍⠑⢿⠇⢄⣀⣀⠤⠤⠤⢿⠇⠤⠤⠤⠔⠒⠉⠙⠁⣤⠠⠋⣽⠁⠃⠘⠃⡽⠇⠒⠢⠤⠈⣷⠈⠁⠁⠤⠤⠤⠤⢿⠇⠒⠒⠍⠁⠜ ⠄
⢕⢅⢕⢅⢕⢅⢕⢅⠅⢄⠅⢍⠟⢿⠿⢿⢿⢟⢟⢕⢕⢕⢕⢅⢕⢅⢕⢅⠅⢅⠅⢄⠅⢅⢕⢅⢕⢅⠕⢅⠅⢄⠅⢅⠕⢅⢝⢝⢟⢟⢿⢿⢟⢟⢝⢅⢕⢅⠅⢄⠅⠉⠁⢄⢕⢅⢕⢅⢕⢅⠕⢅⠕⢅⢕⢅⢕⢅
⢽⢵⢽⢵⢽⢵⢽⢵⢕⢵⢕⢵⢕⢵⢝⢵⢽⣽⢽⣽⢽⣽⢽⢵⢽⢵⢝⢵⢕⢵⢕⢵⢕⢵⢽⢵⢽⢵⢝⢵⢕⢵⢕⢵⢝⢵⢽⢵⢽⣽⢽⣽⢽⣵⢽⢵⢝⢵⢕⢵⢕⢵⢕⢵⢽⢵⢽⣵⢽⢵⢝⢵⢝⢵⢝⢵⢝⢵
⣿⣿⣿⣿⣿⣿⣿⣿⣿⣽⣿⣽⣿⣽⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣽⣿⣽⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣽⣿⣽⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣽⣿⣽⣿⣽⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣽⣿⣽⣿⣿
```

`roboto spiders` shows it in your terminal, and the live view (`roboto watch`) swaps in the spider that is working. `--no-spiders` turns the pictures off, `NO_COLOR=1` the colors.

## The idea: efficient, and prompt-and-go

**Efficient, by design.** The orchestrator is plain code, so waiting, pacing, budgets, git, checks and merging
cost no tokens. Every task starts from a fresh, small context. Each role gets the cheapest model that can do
it, tests run as commands and only failures go back to an agent, and every step has a hard cap. The aim is to
spend less per finished, reviewed change than an interactive assistant does. **This is a design goal, not yet a
measured result.** Roboto records tokens and cost for every step, and the claim will carry numbers only from a
published benchmark with its method and raw data ([SPEC.md](SPEC.md), "Measuring efficiency").

**Prompt and go.** Run `roboto "add dark mode"` in any folder with a git repository and it
sets itself up, queues the task and starts working. Each workspace gets its own orchestrator, so many projects,
or many users on a machine, are many independent instances. If there is no backlog, Roboto reads the repository, writes a goal and a plan of small tasks, and builds toward
it, planning again when the tasks run out *(built, tested with the demo agent only)*. You can also run `roboto init`, `roboto ask` and
`roboto run` yourself, with a `backlog.md` you write.

**Status: milestones M0 to M2b are done, and M3 (the rails) is built.** The CLI, the config, the pipeline rules (stop codes, budget, stall,
step time limit) and the agents exist. `roboto step` runs one agent through the Claude Agent SDK, records its events, tokens and
cost, and stops at the daily cap. `roboto run` chains them into the pipeline: dispatch, execute, check, review, merge, push. Also built:
per-role providers and models, Discord and script notifications, one instance per workspace, `roboto ps`, `roboto logs`,
`roboto report`, `roboto repo create`, prompt and go, the planner (tested with the demo agent only), `roboto up` and `roboto down` to
start and stop several projects at once, a machine-wide daily spending cap (`global_daily_usd`, stop code `budget_day`), decisions
(Roboto asks you a question at a stop and you answer with `roboto decide` or in Discord), the `ask_owner` tool, and `roboto mcp serve`, and the Jira worker (`roboto jira`).
Not built yet: the REST API, the efficiency benchmark results and the VPS daemon (`roboto daemon`). See [SPEC.md](SPEC.md) for the
whole design and the milestones.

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
| `roboto ask "..."` | Adds a task at the top of the backlog before the next run (also `!ask` from Discord) |
| `roboto watch [dir]` | Watch it work, live: an animated spider per role (reading, typing, reviewing, planning, checking, resting) and a line saying what it is doing right now. `--plain` prints one line per event; `--once` shows one frame |
| `roboto pause` / `resume` | Hold the loop between runs, or continue |
| `roboto stop [--now]` | Stop Roboto after the task it is on (`--now`: at once). Ctrl-C in `run --watch` only leaves the view: Roboto runs as its own background process and keeps going |
| `roboto config [set <name> <value>]` | Change step delay, budget, review rounds and more while Roboto runs; a resting Roboto wakes and uses it at once. `roboto config set step_delay_seconds 0` is nonstop |
| `roboto start [dir]` | With no folder, Roboto works on its own code and memory and keeps running; with a folder it develops that repository |
| `roboto self status\|promote\|update\|rollback` | Roboto's own code: where it lives, switching to a new build, going back |
| `roboto discord setup\|status\|remove` | Talk to Roboto from Discord: guided setup, status, and removal |
| `roboto jira setup\|sync\|status\|remove` | Keep one Jira ticket per backlog task. Set it up once (an email and an API token, any Jira plan); the worker then starts and stops with Roboto. See [docs/JIRA.md](docs/JIRA.md) |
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
