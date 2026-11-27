#!/usr/bin/env bash
# Usage: ask.sh "what you want done". Queues it; Roboto adds it to the backlog before its next run.
set -euo pipefail
[ $# -gt 0 ] || { echo "usage: ask.sh \"what you want done\"" >&2; exit 2; }
exec "${ROBOTO_BIN:-roboto}" ask --dir "${ROBOTO_DIR:?set ROBOTO_DIR to the project folder}" "$@"
