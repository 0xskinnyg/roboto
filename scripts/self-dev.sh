#!/usr/bin/env bash
# Run Roboto on its own repository, safely.
#
#   scripts/self-dev.sh            run the loop (about one reviewed task an hour)
#   scripts/self-dev.sh --once     do one run and exit
#   scripts/self-dev.sh --fake     use the demo agent: nothing is sent to Anthropic
#   scripts/self-dev.sh --refresh  rebuild the frozen runner from this checkout first
#
# Roboto never runs the code it is changing. This script builds a frozen copy of Roboto (the runner),
# and the runner works on a separate clone (the dev clone). Roboto's merges land in the dev clone and
# are pushed to origin; you pull them into your own checkout. When you want the runner to pick up what
# Roboto has built, run --refresh yourself. See docs/SELF_DEVELOPMENT.md.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
dev="${ROBOTO_DEV_DIR:-$HOME/roboto-dev}"
runner="${ROBOTO_RUNNER_DIR:-$HOME/.roboto-runner}"
refresh=0
pass=()
for a in "$@"; do
  if [ "$a" = "--refresh" ]; then refresh=1; else pass+=("$a"); fi
done

for bin in node git pnpm npm; do
  command -v "$bin" >/dev/null 2>&1 || { echo "self-dev: $bin is not installed." >&2; exit 1; }
done
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "self-dev: Node 22 or newer is required." >&2; exit 1; }

# 1. The frozen runner: the built CLI, the agents, and the Agent SDK it loads at run time.
if [ "$refresh" = 1 ] || [ ! -f "$runner/apps/cli/dist/roboto.mjs" ]; then
  echo "== building the frozen runner from $here"
  (cd "$here" && pnpm install --frozen-lockfile && pnpm build)
  rm -rf "$runner/apps" "$runner/agents"
  mkdir -p "$runner/apps/cli/dist" "$runner/agents"
  cp -R "$here/apps/cli/dist/." "$runner/apps/cli/dist/"
  cp "$here"/agents/*.md "$runner/agents/"
  sdk="$(node -p "require('$here/apps/cli/package.json').dependencies['@anthropic-ai/claude-agent-sdk']")"
  codex="$(node -p "require('$here/apps/cli/package.json').dependencies['@openai/codex-sdk']")"
  printf '{"name":"roboto-runner","private":true,"type":"module","dependencies":{"@anthropic-ai/claude-agent-sdk":"%s","@openai/codex-sdk":"%s"}}\n' "$sdk" "$codex" > "$runner/package.json"
  (cd "$runner" && npm install --omit=dev --no-audit --no-fund --silent)
  chmod +x "$runner/apps/cli/dist/roboto.mjs"
fi
roboto="node $runner/apps/cli/dist/roboto.mjs"

# 2. The dev clone: where Roboto works. Not your checkout.
origin="$(git -C "$here" remote get-url origin 2>/dev/null || true)"
if [ ! -d "$dev/.git" ]; then
  [ -n "$origin" ] || { echo "self-dev: this checkout has no 'origin' remote to clone from. Create the GitHub repo first." >&2; exit 1; }
  echo "== cloning $origin into $dev"
  git clone "$origin" "$dev"
else
  if [ -n "$(git -C "$dev" status --porcelain)" ]; then
    echo "self-dev: $dev has uncommitted changes. Roboto only works in a clean clone." >&2
    exit 1
  fi
  git -C "$dev" pull --ff-only --quiet
fi

# 3. Is this machine ready, then go.
$roboto doctor "$dev"
exec $roboto run "$dev" ${pass[@]+"${pass[@]}"}
