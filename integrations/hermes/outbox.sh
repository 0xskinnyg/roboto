#!/usr/bin/env bash
# Roboto's exec channel: appends each message to a queue file that drain.sh hands to Hermes.
# roboto.toml:  [notify.exec]  command = "/path/to/integrations/hermes/outbox.sh"
# The message is on stdin; ROBOTO_EVENT, ROBOTO_TITLE and ROBOTO_PROJECT are in the environment.
set -euo pipefail
queue="${ROBOTO_OUTBOX:-$HOME/.roboto-outbox}"
{ cat; echo; echo "---"; } >> "$queue"
