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
