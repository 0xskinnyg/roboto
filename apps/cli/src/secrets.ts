import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./store.js";

export const SECRETS_FILE = "secrets.env";
/** The one rule for a secret name, used when reading the file and when saving. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export function parseSecrets(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^([^=]+)=(.*)$/.exec(line.replace(/\r$/, ""));
    if (m && SECRET_NAME.test(m[1]!)) out[m[1]!] = m[2]!;
  }
  return out;
}

/** The secrets Roboto keeps for itself, in `<home>/secrets.env`. Missing file means none. */
export function loadSecrets(home: string): Record<string, string> {
  const f = join(home, SECRETS_FILE);
  return existsSync(f) ? parseSecrets(readFileSync(f, "utf8")) : {};
}

/** The environment a run uses: what is in the secrets file, overridden by what is really set. An unset (undefined) entry does not hide a saved secret. */
export const withSecrets = (env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv => {
  const out: NodeJS.ProcessEnv = { ...loadSecrets(home) };
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  return out;
};

/** `text` with every `name=` line set to `value` (or dropped when null); all other lines stay byte for byte. */
function editSecrets(text: string, name: string, value: string | null): string {
  let found = false;
  const lines = (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((line) => {
    if (!line.startsWith(`${name}=`)) return line;
    found = true;
    return value === null ? "" : `${name}=${value}${/\r?\n$/.exec(line)?.[0] ?? ""}`;
  });
  const body = lines.join("");
  if (found || value === null) return body;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const gap = body === "" || body.endsWith("\n") ? "" : eol;
  return `${body}${gap}${name}=${value}${eol}`;
}

/** Writes one secret; the folder is private to the owner and so is the file. `value` null removes it. */
export function saveSecret(home: string, name: string, value: string | null): void {
  if (!SECRET_NAME.test(name)) throw new Error(`"${name}" is not a valid variable name`);
  if (value !== null && /[\r\n]/.test(value)) throw new Error("a secret cannot contain a line break");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const file = join(home, SECRETS_FILE);
  const body = editSecrets(existsSync(file) ? readFileSync(file, "utf8") : "", name, value);
  writeFileAtomic(file, body, 0o600);
  chmodSync(file, 0o600);
}
