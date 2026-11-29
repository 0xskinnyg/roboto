# Talking to Roboto

Roboto tells you what it did, and you can tell it what to do, from Discord, from a script, or from Hermes.
Nothing here is needed to run Roboto.

## What you get

By default: `merged`, `stopped`, `human` (a task needs you) and `budget` (daily cap reached). Choose with
`notify.events`. Idle runs are never sent.

## Discord, outbound only

Create a webhook in the channel's settings. Put its URL in the environment, and its *name* in the config:

```toml
[notify.discord]
webhook_env = "ROBOTO_DISCORD_WEBHOOK"
```

Secrets never go in `roboto.toml`. A named variable that is not set is skipped.

## Discord, the short way

```
roboto discord setup
```

It asks for the bot token (hidden), checks it and the Message Content Intent, prints the invite link (asking only for
View Channel, Send Messages and Read Message History) and waits for the bot to join, lets you pick the channel, and
then posts a pairing code: write `!pair <code>` in the channel and you are the owner. No user ids to look up. The token
goes to `~/.roboto/secrets.env` (mode 600, in a private folder). The channel, your id and the variable's name go to
`.roboto/local.toml`, which stays on this machine: git never sees it, so the clone stays clean and your ids are not
pushed. That file may only set `notify`; it cannot loosen a guard, a budget or a delay. `roboto discord status` shows what is set without printing the
token; `roboto discord remove` turns commands off and forgets the token. `--token-env NAME` reads the token from the
environment instead of asking, `--channel ID` skips the channel question. Make the channel private: anyone who can
read it sees what Roboto says.

## Discord, with commands (by hand)

Create a bot, invite it to the channel, turn on **Message Content Intent**, and give Roboto its token the same way:

```toml
[notify.discord]
bot_token_env = "ROBOTO_DISCORD_TOKEN"
channel_id = "123456789012345678"
allowed_user_ids = ["your-discord-user-id"]   # required: empty means commands are off
poll_seconds = 15
```

Commands (only from `allowed_user_ids`; everyone else is ignored):

| command | what it does |
| --- | --- |
| `!status` | budget, last step, roles |
| `!tasks` | what is open, and what needs you |
| `!ask <text>` | adds a task at the top of the backlog before the next run |
| `!reopen <KEY>` | opens a task again and removes Roboto's old notes under it |
| `!pause` / `!resume` | stop or continue starting new runs |

Anything you `!ask` becomes work for an agent that can change code and, on a VPS, push it. Keep the list short, and
do not add people you would not give a shell. What was said in the channel before Roboto started listening is ignored.

## Decisions over Discord

When Roboto needs an answer (see `roboto decide`), the bot posts the question once, with numbered choices. Reply to
that message (use Discord's reply) with a number, or with any text for Other (`0 do it by hand` works too). Only
`allowed_user_ids` can answer; replies from anyone else are ignored. Roboto confirms in the channel. A second reply to
a question that is already answered changes nothing and gets a short "already answered" note. A message that is not a
reply to the question is never taken as an answer.

## Any program

```toml
[notify.exec]
command = "/path/to/script"
```

The message is on stdin. `ROBOTO_EVENT`, `ROBOTO_TITLE` and `ROBOTO_PROJECT` are set. It must finish in 30 seconds.

## From the terminal

`roboto ask "text"` does what `!ask` does. The inbox is `.roboto/inbox.md`, one request per line; `@reopen KEY` reopens.

## Hermes

`integrations/hermes/` needs no changes to Hermes. Roboto's exec channel queues messages; a Hermes script job prints
and empties the queue, and Hermes delivers what the script prints. `install.sh` copies the scripts and prints the
commands to connect them. Hermes can run `status`, `pause`, `resume` and `ask` through the other scripts.
The `hermes cron` flags in `install.sh` are from its documentation and were not tried against a real install.
