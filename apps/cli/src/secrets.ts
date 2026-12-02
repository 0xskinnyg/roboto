import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

/** Writes one secret; the folder is private to the owner and so is the file. `value` null removes it. */
export function saveSecret(home: string, name: string, value: string | null): void {
  if (!SECRET_NAME.test(name)) throw new Error(`"${name}" is not a valid variable name`);
  if (value !== null && /[\r\n]/.test(value)) throw new Error("a secret cannot contain a line break");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const all = loadSecrets(home);
  if (value === null) delete all[name];
  else all[name] = value;
  const body = Object.entries(all).map(([k, v]) => `${k}=${v}`).join("\n") + (Object.keys(all).length ? "\n" : "");
  const tmp = join(home, `${SECRETS_FILE}.${process.pid}.tmp`);
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, join(home, SECRETS_FILE));
}
