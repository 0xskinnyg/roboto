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

**Status: milestone M0.** The CLI, config and the rules of the pipeline (stop codes, budget, stall) exist
and are tested. The agents and the pipeline itself arrive in M1 and M2. See [SPEC.md](SPEC.md) for the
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
| `roboto status [dir]` | Shows the repo's config, today's budget and runs |
| `roboto spiders` | Meet the spiders |
| `--no-spiders` | Plain output. `NO_COLOR=1` turns color off |

## Develop

```sh
pnpm install
pnpm typecheck && pnpm test
pnpm build && node apps/cli/dist/roboto.mjs --version
```

Layout: `apps/cli` (the command), `packages/core` (pipeline rules, no I/O), `packages/shared` (schemas),
`SPEC.md` (design), `docs/DECISIONS.md`.
