# Providers and roles

## From the command line

```
roboto models                                   # who runs what, and what is missing
roboto models set executor codex/gpt-example --effort high
roboto models set dispatcher opus
roboto models set all sonnet                    # every role at once
roboto models reset executor                    # back to the agent file's default
```

A name like `sonnet`, `opus`, `haiku` or `gpt-...` is enough; otherwise write `codex/<name>` or `claude/<name>`.
These commands edit `[roles.*]` in `roboto.toml` and nothing else; comments stay. Below is what they write.

Each role (dispatcher, executor, observer) is an agent file in `agents/`. Which provider and model runs it is set there,
and can be changed per project in `roboto.toml` without editing the file:

```toml
[roles.dispatcher]
model = "sonnet"                 # Claude, the default provider

[roles.executor]
provider = "codex"               # OpenAI Codex
model = "<a model name your Codex account can use>"
effort = "high"

[roles.observer]
model = "opus"
```

Providers: `claude` (Claude Agent SDK) and `codex` (OpenAI Codex SDK). A step goes to the provider named by its role.
Only the providers in use are loaded, and `roboto doctor` checks sign-in for each.

## Access

- Claude: `ANTHROPIC_API_KEY`, or a signed-in Claude Code.
- Codex: `OPENAI_API_KEY` (or `CODEX_API_KEY`), or `codex login`.

## Cost

Claude reports dollars. Codex reports tokens only, so Roboto estimates its cost:

```toml
[pricing."<model>"]
input_per_mtok = 2.0
cached_input_per_mtok = 0.5      # optional
output_per_mtok = 10.0
unpriced_step_usd = 1            # top level: what a step costs when a model has no price above
```

Reasoning tokens count as output. The estimate can run high, which is the safe side for a cap. A model with no price is
charged `unpriced_step_usd` per step, never zero. Estimated costs are marked `estimated` in `.roboto/ledger.jsonl`.

## Limits of Codex steps

The Codex SDK has no turn or dollar limit, so a step's cap is checked after it ends, and only the step timeout stops a
runaway step. Codex runs unattended (`approvalPolicy: never`) in a sandbox: `workspace-write` for a role that can edit,
`read-only` otherwise. Set `sandbox` on an agent or role to change it.

## Not verified here

The Codex runner is tested against a fake SDK. It has not run against a real account.
