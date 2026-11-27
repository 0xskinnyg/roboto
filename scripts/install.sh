#!/usr/bin/env bash
# Build Roboto from this checkout and put `roboto` on your PATH (~/.local/bin).
set -euo pipefail
cd "$(dirname "$0")/.."

node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$node_major" -lt 22 ]; then
  echo "roboto: Node 22 or newer is required (found: $(node -v 2>/dev/null || echo none))." >&2
  echo "        macOS: brew install node@22   |   or use nvm / fnm" >&2
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1; then
  corepack enable 2>/dev/null || true
  command -v pnpm >/dev/null 2>&1 || { echo "roboto: pnpm not found. Run: npm i -g pnpm" >&2; exit 1; }
fi

pnpm install --frozen-lockfile
pnpm build

bin="${ROBOTO_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$bin"
ln -sf "$PWD/apps/cli/dist/roboto.mjs" "$bin/roboto"
chmod +x apps/cli/dist/roboto.mjs
echo "installed: $bin/roboto"
case ":$PATH:" in *":$bin:"*) ;; *) echo "add to your shell profile: export PATH=\"$bin:\$PATH\"" ;; esac
"$bin/roboto"
