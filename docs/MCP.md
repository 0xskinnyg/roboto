# External MCP servers

Give some roles extra tools from an MCP server. In `roboto.toml`:

```toml
[[mcp.server]]
name = "docs"                                  # tools appear as mcp__docs__<tool>
type = "http"                                  # or "stdio"
url = "https://mcp.example.com/mcp"
headers_env = { Authorization = "DOCS_TOKEN" } # header -> NAME of an environment variable, never the value
roles = ["executor"]                           # which roles get the server
tools = ["search"]                             # tools allowed without asking

[[mcp.server]]
name = "local"
type = "stdio"
command = "npx"
args = ["-y", "some-mcp-server"]
roles = ["planner"]
```

- An `http` server takes `url` and `headers_env`; a `stdio` server takes `command` and `args`.
- `tools` is an allow-list. When empty, no tool of that server is pre-approved.
- A server whose environment variable is unset is left out of the run. `roboto doctor` reports it as a warning; it never stops a run.

## Tools

`roboto mcp serve` (enabled with `[mcp_serve] enabled = true` in `roboto.toml`) gives other agents these tools:

- `status`: Budget, last step and roles of the Roboto in this repository.
- `tasks`: Open and done task counts, what is ready next, what needs the owner, and the open questions (ids for `answer_decision`).
- `ask`: Tell Roboto what to do: it becomes a task at the top of the backlog before the next run.
- `answer_decision`: Answer a question Roboto asked: a choice number, or free text.
