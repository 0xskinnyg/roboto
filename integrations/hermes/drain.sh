#!/usr/bin/env bash
# For a Hermes script job: prints what Roboto queued, then empties the queue. Hermes delivers what the script prints.
# Prints nothing when the queue is empty, so Hermes has nothing to send.
set -euo pipefail
queue="${ROBOTO_OUTBOX:-$HOME/.roboto-outbox}"
[ -s "$queue" ] || exit 0
taking="$queue.$$"
mv "$queue" "$taking"
cat "$taking"
rm -f "$taking"
