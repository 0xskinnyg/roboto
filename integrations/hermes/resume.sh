#!/usr/bin/env bash
# Lets Hermes (or you) run: roboto resume  on the project in $ROBOTO_DIR.
set -euo pipefail
exec "${ROBOTO_BIN:-roboto}" resume "${ROBOTO_DIR:?set ROBOTO_DIR to the project folder}"
