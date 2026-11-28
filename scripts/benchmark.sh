#!/usr/bin/env bash
# Efficiency benchmark: run Roboto on a fixed list of small tasks and report tokens and dollars per passing task.
# Method, tasks and rules: docs/BENCHMARK.md. Real runs spend real money; --dry-run never calls the API.
#
#   scripts/benchmark.sh --dry-run
#   scripts/benchmark.sh --model sonnet --repo-dir ~/bench/repo --out docs/benchmark-runs/2026-11-28
set -euo pipefail

# The fixed repository. Pin both before the first real run (see docs/BENCHMARK.md); a real run refuses PIN_BEFORE_RUN.
REPO_URL="${BENCH_REPO_URL:-PIN_BEFORE_RUN}"
REPO_SHA="${BENCH_REPO_SHA:-PIN_BEFORE_RUN}"
# The fixed tasks: id|prompt|pass check (run in the checkout; exit 0 means the task passed). Keep in step with docs/BENCHMARK.md.
TASKS=(
  "T1|Add a --version flag that prints the version from package.json.|npm test"
  "T2|Fix the off-by-one error in the first function that has a failing test.|npm test"
  "T3|Add a unit test for the least-tested exported function.|npm test"
  "T4|Rename the most confusing variable in the main module and update its uses.|npm test"
  "T5|Document every exported function in the README with one line each.|test -s README.md"
)

here="$(cd "$(dirname "$0")/.." && pwd)"
model="" repo_dir="" out="" dry=0
while [ $# -gt 0 ]; do
  case "$1" in
    --model) model="${2:?--model needs a value}"; shift 2 ;;
    --repo-dir) repo_dir="${2:?--repo-dir needs a value}"; shift 2 ;;
    --out) out="${2:?--out needs a value}"; shift 2 ;;
    --dry-run) dry=1; shift ;;
    -h|--help) sed -n 2,6p "$0"; exit 0 ;;
    *) echo "benchmark: unknown argument $1" >&2; exit 2 ;;
  esac
done

model="${model:-sonnet}"
repo_dir="${repo_dir:-$HOME/roboto-benchmark/repo}"
out="${out:-$here/docs/benchmark-runs/$(date -u +%Y-%m-%d)}"
roboto="node $here/apps/cli/dist/roboto.mjs"

if [ "$dry" = 1 ]; then
  echo "benchmark (dry run: nothing is run, nothing is sent to Anthropic)"
  echo "model: $model   repo: $REPO_URL @ $REPO_SHA   checkout: $repo_dir   out: $out"
  echo "setup: clone $REPO_URL into $repo_dir; $roboto models set all $model"
  for t in "${TASKS[@]}"; do
    IFS='|' read -r id prompt check <<<"$t"
    echo "task $id: reset to $REPO_SHA; roboto ask \"$prompt\"; roboto run --once; check: $check"
  done
  echo "finish: copy .roboto/ledger.jsonl and 'roboto report --day <day>' into $out; print tokens and dollars per passing task"
  exit 0
fi

if [ "$REPO_URL" = PIN_BEFORE_RUN ] || [ "$REPO_SHA" = PIN_BEFORE_RUN ]; then
  echo "benchmark: pin the repository first (BENCH_REPO_URL and BENCH_REPO_SHA, and docs/BENCHMARK.md)." >&2
  exit 1
fi
for bin in node git jq; do command -v "$bin" >/dev/null 2>&1 || { echo "benchmark: $bin is not installed." >&2; exit 1; }; done
[ -f "$here/apps/cli/dist/roboto.mjs" ] || { echo "benchmark: run pnpm build first." >&2; exit 1; }

[ -d "$repo_dir/.git" ] || git clone "$REPO_URL" "$repo_dir"
mkdir -p "$out"
cd "$repo_dir"
$roboto models set all "$model" -d "$repo_dir"

passed=0
: > "$out/results.tsv"
for t in "${TASKS[@]}"; do
  IFS='|' read -r id prompt check <<<"$t"
  echo "== $id"
  git reset --hard -q "$REPO_SHA" && git clean -fdxq -e .roboto -e roboto.toml
  # Each task's cost is the ledger growth while it ran.
  before="$(cat .roboto/ledger.jsonl 2>/dev/null | wc -l | tr -d ' ')"
  $roboto ask -d "$repo_dir" "$prompt"
  $roboto run --once "$repo_dir" || echo "benchmark: $id: roboto stopped with an error"
  if bash -c "$check"; then ok=1; passed=$((passed + 1)); else ok=0; fi
  tail -n +"$((before + 1))" .roboto/ledger.jsonl 2>/dev/null \
    | jq -rs --arg id "$id" --argjson ok "$ok" \
      '[$id, $ok, (map((.usage.inputTokens // 0) + (.usage.outputTokens // 0) + (.usage.reasoningOutputTokens // 0)) | add // 0), (map(.costUsd) | add // 0)] | @tsv' \
    >> "$out/results.tsv"
done

cp .roboto/ledger.jsonl "$out/ledger.jsonl"
for day in $(jq -r '.day' "$out/ledger.jsonl" | sort -u); do $roboto report "$repo_dir" --day "$day" > "$out/report-$day.txt"; done
echo "model: $model   repo: $REPO_URL @ $REPO_SHA" > "$out/RUN.txt"

echo "== summary ($model): $passed of ${#TASKS[@]} tasks passed"
awk -F'\t' -v p="$passed" '{ tok += $3; usd += $4 } END {
  if (p == 0) { print "no task passed: no per-task figure"; exit }
  printf "tokens per passing task: %.0f\ndollars per passing task: $%.4f\n(all spend, passing or not, divided by passing tasks)\n", tok / p, usd / p }' "$out/results.tsv"
