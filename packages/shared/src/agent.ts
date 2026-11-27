import { parse as parseYaml } from "yaml";
import { z } from "zod";

/** Who runs a role's loop. `claude` is the Claude Agent SDK; `codex` is OpenAI's Codex SDK (GPT models). */
export const PROVIDERS = ["claude", "codex"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const SANDBOXES = ["read-only", "workspace-write", "danger-full-access"] as const;

export const PERMISSION_MODES = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"] as const;

/** The frontmatter of agents/<name>.md. SPEC.md section 6. */
export const AgentFrontmatterSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]*$/, "lowercase letters, digits and dashes"),
    provider: z.enum(PROVIDERS).default("claude"),
    model: z.string().min(1),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
    maxTurns: z.number().int().min(1).default(30),
    maxBudgetUsd: z.number().positive().default(0.5),
    permissionMode: z.enum(PERMISSION_MODES).default("default"),
    tools: z.array(z.string().min(1)).default([]),
    disallowedTools: z.array(z.string().min(1)).default([]),
    /** Codex only: how far the agent may reach. Default: read-only for a role that cannot write, else workspace-write. */
    sandbox: z.enum(SANDBOXES).optional(),
    /** Glob patterns the agent may write. Enforced by a hook in M3. */
    owns: z.array(z.string().min(1)).default([]),
  })
  .strict();

export type AgentSpec = z.infer<typeof AgentFrontmatterSchema> & {
  /** The role prompt: the file's body. */
  prompt: string;
};

export class AgentFileError extends Error {
  override name = "AgentFileError";
}

/** Parse one agent file. `fileName` is checked against the `name` in the frontmatter. */
export function parseAgentFile(text: string, fileName: string): AgentSpec {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new AgentFileError(`${fileName}: the file must start with a --- frontmatter block`);
  let raw: unknown;
  try {
    raw = parseYaml(m[1]!);
  } catch (e) {
    throw new AgentFileError(`${fileName}: the frontmatter is not valid YAML: ${(e as Error).message}`);
  }
  const res = AgentFrontmatterSchema.safeParse(raw);
  if (!res.success) {
    const lines = res.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new AgentFileError(`${fileName}: invalid frontmatter:\n${lines.join("\n")}`);
  }
  const base = fileName.replace(/\.md$/, "");
  if (res.data.name !== base) throw new AgentFileError(`${fileName}: name "${res.data.name}" must match the file name "${base}"`);
  const prompt = m[2]!.trim();
  if (prompt === "") throw new AgentFileError(`${fileName}: the prompt (the text after the frontmatter) is empty`);
  return { ...res.data, prompt };
}

/** What `[roles.<name>]` in roboto.toml may change about an agent: who runs it, with which model, and its limits. */
export interface RoleOverride {
  provider?: Provider;
  model?: string;
  effort?: AgentSpec["effort"];
  maxTurns?: number;
  maxBudgetUsd?: number;
  sandbox?: AgentSpec["sandbox"];
}

export function applyRoleOverride(spec: AgentSpec, o: RoleOverride | undefined): AgentSpec {
  if (!o) return spec;
  const next = { ...spec };
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
  return next;
}
