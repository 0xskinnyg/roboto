# Working on Roboto

Read `SPEC.md` first; it is the source of truth. Milestone order is in section 14.

- TypeScript strict, pnpm workspaces. `pnpm typecheck && pnpm test` must pass before every commit.
- `packages/core` and `packages/shared` do no I/O (no fs, no network, no clock; pass `now` in).
- Every stop code and guard has a test. No guard without a test.
- Tests never call the real Anthropic API. Use a fake agent.
- One concern per commit, conventional messages (`feat(core): ...`). No force-push to `main`.
- Do not change `SPEC.md`, `agents/` or `docs/DECISIONS.md` unless the task says so.
- The CLI bundle must run alone: `pnpm build && node apps/cli/dist/roboto.mjs --version`.
