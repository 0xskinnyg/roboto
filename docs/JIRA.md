# Jira

Roboto keeps one Jira ticket for every task in `backlog.md`. A worker of its own does it
(`packages/backlog-worker`); Roboto's core only ever reads and writes `backlog.md` and knows nothing about Jira.

## Set up once

1. Create an API token (any Jira plan, free included): https://id.atlassian.com/manage-profile/security/api-tokens
2. `roboto jira setup` asks for the token first (paste it; it is not shown), then your Jira site (`acme.atlassian.net`
   or just `acme`) and the email of your Atlassian account (Enter takes your git email). It signs in, lists your
   projects and lets you pick one (a single project is chosen for you), and only then saves: the token in
   `~/.roboto/secrets.env` (mode 600), the rest in `.roboto/jira.json`. Neither is committed. Without a terminal pass
   `--site`, `--email`, `--project` and `--token-env`.

## It runs with Roboto

There is nothing to start. Once set up, the worker starts with `roboto start` and `roboto run` and stops with them. It
only runs when setup is complete and the token is found; otherwise Roboto says why in one line and carries on.

- `roboto status` shows a `jira` line: `on: PROJ at acme.atlassian.net` or `off: not set up`.
- `roboto jira status` shows the site, project, account, whether the token is found, and how many tickets exist.
- `roboto jira sync` does one pass by hand (the worker does the same by itself).
- `roboto jira remove` turns the worker off and forgets the token. Tickets stay in Jira.

## What it does

- First start with a full backlog and no tickets: a ticket for every task. Afterwards a ticket for every new task, and
  title, text and state follow the backlog. Open → To Do, done → Done, `[!]` → Blocked (or the label `blocked` if the
  workflow has no Blocked status). The backlog wins: edits to those fields in Jira are overwritten.
- When Roboto starts a task, its ticket moves from To Do to In Progress (within a minute; the worker reads which task is
  running from Roboto's instance registry). If the project has no such step the ticket stays as it is.
- A blocked task's ticket description ends with a generated block: why it is blocked (the backlog text, which holds the
  last feedback) and `How to unblock:`. When Roboto asked an open question for that task (`roboto decide`), the block names
  the question, the command and the options. Once the task is unblocked the block is removed on the next sync.
- A ticket you create in Jira with the label `roboto` becomes a backlog task named by its Jira key. It goes to the front of the queue, right after the last `roboto ask` or earlier imported ticket (first in, first out), not to the end.
- Roboto comments on the ticket when it starts a task, when it merges (with the commit link) and when it is blocked.
- Tickets carry the labels `roboto` and `roboto-task:<KEY>`.

Uses Jira Cloud's REST API v3 with basic auth (email and token). Atlassian's remote MCP server is not used: it signs in with
OAuth in a browser and is awkward on free plans.

## It syncs by itself

Roboto looks at Jira once a minute while it runs (one search call), so a ticket you make in Jira with the `roboto` label becomes a backlog task within about a minute, with no command. The tasks are committed to the backlog before the next task starts. Jira Cloud has no socket to listen on; its webhooks need a public web address, which a laptop does not have, so polling is the right tool here. `roboto jira sync` still exists to force a pass now.
