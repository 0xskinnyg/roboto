import { defineConfig } from "tsup";

// One self-contained file: download the repo, `pnpm build`, run `node apps/cli/dist/roboto.mjs`.
export default defineConfig({
  entry: { roboto: "src/main.ts" },
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  // One file, so the bundle runs alone: dynamic imports are inlined instead of split into chunks.
  splitting: false,
  // The Agent and Codex SDKs ship a native binary, so it stays a normal dependency and loads only when an agent runs.
  external: ["@anthropic-ai/claude-agent-sdk", "@openai/codex-sdk"],
  noExternal: [/^(?!@anthropic-ai\/claude-agent-sdk|@openai\/codex-sdk).*/],
  outExtension: () => ({ js: ".mjs" }),
  // Dependencies such as commander are CommonJS; the shim lets them `require` node built-ins from an ESM bundle.
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __cr } from "node:module";\nconst require = __cr(import.meta.url);',
  },
});
