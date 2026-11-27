#!/usr/bin/env bash
# Copies the scripts to ~/.hermes/scripts and prints the commands that connect them. It changes nothing in Hermes itself.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dest="${HERMES_SCRIPTS:-$HOME/.hermes/scripts}"
mkdir -p "$dest"
for f in outbox drain status pause resume ask; do cp "$here/$f.sh" "$dest/roboto-$f.sh"; chmod +x "$dest/roboto-$f.sh"; done
cat <<EOF
Copied to $dest as roboto-<name>.sh.

1. Let Roboto queue messages. In roboto.toml:

     [notify.exec]
     command = "$dest/roboto-outbox.sh"

2. Let Hermes deliver them (check 'hermes cron --help' for your version's flags):

     hermes cron create "every 1m" --no-agent --script roboto-drain.sh --deliver discord

3. Let Hermes act for you: tell it to run roboto-status.sh, roboto-pause.sh, roboto-resume.sh or
   roboto-ask.sh "<text>", with ROBOTO_DIR set to the project folder.
EOF
