# Efficiency benchmark

The method behind the claim "uses less", from SPEC.md ("Measuring efficiency"). Roboto states a number only after a run
described here produced it.

## Method
- **Repository**: one fixed repository, pinned by URL and commit SHA in `scripts/benchmark.sh` (`REPO_URL`, `REPO_SHA`).
  Both are still `PIN_BEFORE_RUN`: pin them, and copy them here, before the first real run. A real run refuses to start until then.
- **Tasks**: the list below. Each has an id, a prompt and a pass check (exit 0 means passed). Every task starts from a clean
  checkout at the pinned SHA.
- **Pass**: the pass check succeeds after Roboto's run. Only passing tasks count in the metric.
- **Same acceptance checks** for Roboto and for the interactive baseline.

| id | prompt | pass check |
|----|--------|------------|
| T1 | Add a --version flag that prints the version from package.json. | `npm test` |
| T2 | Fix the off-by-one error in the first function that has a failing test. | `npm test` |
| T3 | Add a unit test for the least-tested exported function. | `npm test` |
| T4 | Rename the most confusing variable in the main module and update its uses. | `npm test` |
| T5 | Document every exported function in the README with one line each. | `test -s README.md` |

The task wording and checks must fit the pinned repository; adjust them when pinning, in this file and in the script together,
and never after a run.

## Model
The model is stated for every run and set for all roles with `roboto models set all <model>`. The script does it from `--model`
(default `sonnet`). A run's model is recorded in `RUN.txt` and in each ledger entry.

## Running it
```
pnpm build
scripts/benchmark.sh --dry-run                       # prints the plan; never calls the API
scripts/benchmark.sh --model sonnet --repo-dir ~/bench/repo --out docs/benchmark-runs/<date>
```
It needs `ANTHROPIC_API_KEY`, `git`, `node` and `jq`, and it spends real money.

## Interactive baseline
Run the same tasks with an interactive assistant on the same model: a fresh checkout at the pinned SHA per task, the same
prompt typed as given, no extra hints, stopping when the pass check passes or the assistant gives up. Record its tokens and
dollars from the provider's usage page or the assistant's own report, and keep that record in `docs/benchmark-runs/<date>/baseline.md`.
Compare cost per passing task.

## Raw ledgers
Output of each run goes to `docs/benchmark-runs/<date>/` and is committed: `ledger.jsonl` (every step with model, tokens and
dollars, and whether the dollars are estimated), `report-<day>.txt` (`roboto report --day`), `results.tsv` (per task:
id, passed 1/0, tokens, dollars) and `RUN.txt`.

## Metric
Tokens and dollars per passing task: the sum of input, output and reasoning tokens, and of `costUsd`, over all tasks in the
run (passing or not, since failed attempts cost money), divided by the number of passing tasks. A run with no passing task
has no figure. Note when dollars are estimated.

## Results
No run yet.

## Claims
A number goes into the README only from a recorded run in `docs/benchmark-runs/`, and the README names that run. Until then
the README says "designed to".
