import { isAbsolute, relative, resolve } from "node:path";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";

const BASE_BRANCHES = new Set(["main", "master"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ash", "ksh", "fish", "csh", "tcsh"]);
const WRAPPERS = new Set(["sudo", "command", "env", "nohup", "time", "exec", "xargs", "nice", "timeout", "setsid", "doas", "stdbuf", "ionice"]);
/** Wrappers whose first non-flag word is a value, not the command (`timeout 10 cmd`). */
const WRAPPER_POSITIONALS: Record<string, number> = { timeout: 1 };
/** Wrapper options that take a separate value. The value is not the command. */
const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  sudo: new Set(["-u", "-g", "-C", "-h", "-p", "--user", "--group", "--close-from", "--host", "--prompt"]),
  env: new Set(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"]),
  xargs: new Set(["-I", "-n", "-P", "-d", "-L", "--max-args", "--max-procs", "--delimiter", "--max-lines"]),
  nice: new Set(["-n", "--adjustment"]),
  time: new Set(["-f", "-o", "--format", "--output"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  doas: new Set(["-u", "-C"]),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
  ionice: new Set(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata", "--pid", "--pgid", "--uid"]),
};
const SECRET_PATH = /(~[^/\s]*|\$\{?HOME\}?|\/(Users|home)\/[^/\s]+|\/root)\/((\.ssh|\.config\/gh)(\/|$)|\.roboto\/secrets\.env(?![\w.-]))/;

/** True when the word's basename is exactly `secrets.env`, so a relative path after `cd ~/.roboto` is caught. */
function isSecretsEnvWord(word: string): boolean {
  const cleaned = word.replace(/["'`]/g, "").replace(/[;&|)]+$/, "");
  return cleaned.split("/").pop() === "secrets.env";
}

/** Splits a command into simple commands, each a list of words. Quotes group words; `& ; |`, parentheses, backticks and newlines separate commands. */
export function splitCommand(command: string): string[][] {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) segments.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (c === "&" || c === ";" || c === "|" || c === "\n" || c === "(" || c === ")" || c === "`") endSegment();
    else if (c === " " || c === "\t") endWord();
    else {
      word += c;
      inWord = true;
    }
  }
  endSegment();
  return segments;
}

const isFlag = (w: string) => w.startsWith("-") && w !== "-";
/** True when a short-flag cluster such as `-fu` contains `letter`. */
const hasShort = (w: string, letter: string) => /^-[A-Za-z]+$/.test(w) && w.includes(letter);

/** True for a base branch name, bare or as `refs/heads/<name>`. */
const isBase = (name: string) => BASE_BRANCHES.has(name.replace(/^refs\/heads\//, ""));

/** Git global options that take their value as the next word (`--opt=value` stays one word). */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

/** Config keys that run commands or move hooks; `git -c` must not set them. */
const DANGEROUS_CONFIG_KEYS = new Set(["core.sshcommand", "core.hookspath", "core.fsmonitor", "core.pager", "core.editor", "credential.helper", "include.path"]);

/** A denial reason when `spec` (`key=value`) sets a dangerous config key, else null. */
function configKeyDenial(spec: string | undefined): string | null {
  if (spec === undefined) return null;
  const eq = spec.indexOf("=");
  const key = (eq < 0 ? spec : spec.slice(0, eq)).trim();
  const lower = key.toLowerCase();
  if (lower.startsWith("alias.") || DANGEROUS_CONFIG_KEYS.has(lower)) return `git -c ${key} can run commands or move hooks and is not allowed`;
  return null;
}

function checkGit(args: string[]): string | null {
  // Skip global options: `git -C dir -c k=v --git-dir .git push`.
  let i = 0;
  while (i < args.length && isFlag(args[i] as string)) {
    const a = args[i] as string;
    let denial: string | null = null;
    if (a === "-c" || a === "--config-env") denial = configKeyDenial(args[i + 1]);
    else if (a.startsWith("--config-env=")) denial = configKeyDenial(a.slice("--config-env=".length));
    else if (a.startsWith("-c") && a.length > 2 && !a.startsWith("--")) denial = configKeyDenial(a.slice(2));
    if (denial) return denial;
    i += GIT_VALUE_OPTIONS.has(a) ? 2 : 1;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === "config") return "git config is not allowed";
  if (sub === "filter-branch" || sub === "filter-repo") return `git ${sub} rewrites history irreversibly and is not allowed`;
  if (sub === "reflog") {
    const action = rest.find((a) => !isFlag(a));
    if (action === "expire" || action === "delete") return `git reflog ${action} destroys recovery history and is not allowed`;
  }
  if ((sub === "gc" || sub === "prune") && rest.some((a) => a === "--prune=now" || a === "--prune=all"))
    return `git ${sub} --prune=now deletes unreachable objects irreversibly and is not allowed`;
  if (sub === "push") {
    for (const a of rest) {
      if (a === "--force" || a === "--force-with-lease" || a.startsWith("--force-with-lease=") || a === "--force-if-includes" || hasShort(a, "f"))
        return "force push is not allowed";
      if (a.startsWith("+")) return "force push (+refspec) is not allowed";
      if (a === "--mirror" || a === "--prune" || a.startsWith("--prune=")) return "git push --mirror and --prune overwrite or delete remote branches and are not allowed";
      if (a.startsWith("--delete=") && isBase(a.slice("--delete=".length))) return "deleting the base branch is not allowed";
    }
    const deleting = rest.includes("--delete") || rest.some((a) => hasShort(a, "d"));
    for (const a of rest.filter((x) => !isFlag(x))) {
      if (isBase(a) && deleting) return "deleting the base branch is not allowed";
      if (a.startsWith(":") && isBase(a.slice(1))) return "deleting the base branch is not allowed";
    }
  }
  if (sub === "branch") {
    const deleting = rest.some((a) => a === "--delete" || hasShort(a, "d") || hasShort(a, "D"));
    if (deleting && rest.some((a) => isBase(a))) return "deleting the base branch is not allowed";
    const moving = rest.some((a) => a === "--move" || a === "--force" || hasShort(a, "m") || hasShort(a, "M") || hasShort(a, "f"));
    if (moving && rest.some((a) => !isFlag(a) && isBase(a))) return "moving, renaming or force-resetting the base branch is not allowed";
  }
  if (sub === "update-ref") {
    const deleting = rest.some((a) => a === "--delete" || hasShort(a, "d"));
    if (deleting && rest.some((a) => !isFlag(a) && isBase(a))) return "deleting the base branch ref is not allowed";
  }
  return null;
}

function outside(target: string, cwd: string): boolean {
  if (target.startsWith("~") || target.startsWith("$")) return true;
  const rel = relative(resolve(cwd), resolve(cwd, target));
  return rel === ".." || rel.startsWith("../") || isAbsolute(rel);
}

/** The words that are not flags or redirections (`2>/dev/null`, `< list`). */
function withoutRedirects(args: string[]): string[] {
  const operands: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const redirect = /^\d*[<>]+(.*)$/.exec(args[k] as string);
    if (!redirect) operands.push(args[k] as string);
    else if (redirect[1] === "") k++; // the target is the next word
  }
  return operands.filter((a) => !isFlag(a));
}

/** `xargs` is null when `rm` does not run under xargs, else the replacement strings (`-I{}`) xargs fills from stdin. */
function checkRm(args: string[], cwd: string, xargs: string[] | null): string | null {
  const flags = args.filter(isFlag);
  const recursive = flags.some((f) => f === "--recursive" || hasShort(f, "r") || hasShort(f, "R"));
  if (!recursive) return null;
  if (xargs !== null) {
    const operands = withoutRedirects(args);
    if (operands.length === 0 || operands.some((o) => xargs.some((r) => o.includes(r))))
      return "recursive rm of targets from stdin is not allowed";
  }
  const bad = args.filter((a) => !isFlag(a)).find((t) => outside(t, cwd));
  return bad === undefined ? null : `recursive rm of ${bad} is outside the working directory`;
}

/** The replacement string an xargs option sets, and how many words the option takes; null for other options. */
function xargsReplace(flag: string, next: string | undefined): { value: string | undefined; width: number } | null {
  const long = /^--replace(?:=(.*))?$/.exec(flag);
  if (long) return { value: long[1] || "{}", width: 1 };
  const short = /^-[0oprtx]*([IJi])(.*)$/.exec(flag);
  if (!short) return null;
  if (short[2]) return { value: short[2], width: 1 };
  return short[1] === "i" ? { value: "{}", width: 1 } : { value: next, width: 2 };
}

/** Finds where the real command starts in `words`. `xargs` is as in `checkRm`. */
function stripWrappers(words: string[]): { i: number; unsure: boolean; inner: string[]; xargs: string[] | null } {
  // Drop `VAR=value` prefixes and wrappers such as `sudo` or `env`, with their flags.
  // A flag that takes a separate value (`sudo -u root`) skips that value too.
  let i = 0;
  let wrapper = "";
  let unsure = false;
  let positionals = 0;
  const inner: string[] = [];
  let xargs: string[] | null = null;
  while (i < words.length) {
    const w = words[i] as string;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) i++;
    else if (WRAPPERS.has(w)) {
      wrapper = w;
      if (w === "xargs") xargs ??= [];
      positionals = WRAPPER_POSITIONALS[w] ?? 0;
      i++;
    } else if (positionals > 0 && !isFlag(w)) {
      positionals--;
      i++;
    } else if (i > 0 && isFlag(w)) {
      const replace = wrapper === "xargs" ? xargsReplace(w, words[i + 1]) : null;
      if (replace) {
        if (replace.value) xargs?.push(replace.value);
        i += replace.width;
      } else if (WRAPPER_VALUE_FLAGS[wrapper]?.has(w)) {
        if (wrapper === "env" && (w === "-S" || w === "--split-string") && words[i + 1] !== undefined) inner.push(words[i + 1] as string);
        i += 2;
      } else {
        if (!knownFlag(wrapper, w)) unsure = true; // an unknown option may take a value
        i++;
      }
    } else break;
  }
  return { i, unsure, inner, xargs };
}

/** The strings a shell with these arguments runs: the `-c` string and any here-strings. */
function shellStrings(args: string[]): string[] {
  const strings: string[] = [];
  const c = args.findIndex((a) => hasShort(a, "c"));
  const script = c >= 0 ? args[c + 1] : undefined;
  if (script !== undefined) strings.push(script);
  // A here-string (`bash <<< "git push -f"`) is run as a command line.
  for (let k = 0; k < args.length; k++) {
    const a = args[k] as string;
    if (!a.startsWith("<<<")) continue;
    const text = a.length > 3 ? a.slice(3) : args[k + 1];
    if (text !== undefined) strings.push(text);
  }
  return strings;
}

/** True when the command deletes: `rm`, `shred` or `unlink`, directly or through wrappers, shell strings or `eval`. */
function runsDelete(words: string[], depth: number): boolean {
  const { i, unsure, inner } = stripWrappers(words);
  const cmd = (words[i] ?? "").split("/").pop() ?? "";
  if (cmd === "rm" || cmd === "shred" || cmd === "unlink") return true;
  if (depth >= 4) return false;
  const args = words.slice(i + 1);
  const strings = [...inner];
  if (SHELLS.has(cmd)) strings.push(...shellStrings(args));
  if (cmd === "eval") strings.push(args.join(" "));
  if (strings.some((s) => splitCommand(s).some((w) => runsDelete(w, depth + 1)))) return true;
  // Not sure where the real command starts: try every later word.
  return unsure && words.slice(i + 1).some((_, k) => runsDelete(words.slice(i + 1 + k), depth + 1));
}

/** Denies `find` that deletes (`-delete`, or `-exec` of a delete command) from a starting path outside the working directory. */
function checkFind(args: string[], cwd: string, depth: number): string | null {
  // Leading words that do not start an expression are starting paths; `-H`, `-L`, `-P` and `-D x` come first.
  let i = 0;
  while (i < args.length && /^-[HLPO]/.test(args[i] as string)) i++;
  if (args[i] === "-D") i += 2;
  const paths: string[] = [];
  for (; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith("-") || a.startsWith("(") || a.startsWith("!") || a.startsWith(")")) break;
    paths.push(a);
  }
  const bad = (paths.length === 0 ? ["."] : paths).find((p) => outside(p, cwd));
  if (bad === undefined) return null;
  const deletes = args.some((a, k) => {
    if (a === "-delete") return true;
    if (a !== "-exec" && a !== "-execdir" && a !== "-ok" && a !== "-okdir") return false;
    // The command ends at `;`, or at the `+` that follows `{}`.
    const end = args.findIndex((w, j) => j > k && (w === ";" || (w === "+" && args[j - 1] === "{}")));
    return runsDelete(args.slice(k + 1, end < 0 ? args.length : end), depth);
  });
  return deletes ? `find ${bad} with -delete or an -exec that deletes is outside the working directory` : null;
}

/** Wrapper options known to take no value. */
const WRAPPER_PLAIN_FLAGS: Record<string, Set<string>> = {
  sudo: new Set(["-E", "-H", "-n", "-S", "-i", "-s", "-b", "-k", "-A"]),
  env: new Set(["-i", "-0", "-v"]),
  xargs: new Set(["-0", "-t", "-r", "-x", "-o"]),
  time: new Set(["-p", "-v", "-a"]),
  command: new Set(["-p", "-v", "-V"]),
  timeout: new Set(["--foreground", "--preserve-status", "-v", "--verbose"]),
  setsid: new Set(["-c", "-f", "-w", "--ctty", "--fork", "--wait"]),
  doas: new Set(["-n", "-s"]),
  ionice: new Set(["-t", "--ignore"]),
};

/** True when `flag` is understood: `--`, a no-value flag, or a value flag with the value attached (`-n1`, `--user=root`). */
function knownFlag(wrapper: string, flag: string): boolean {
  if (flag === "--" || WRAPPER_PLAIN_FLAGS[wrapper]?.has(flag)) return true;
  const values = WRAPPER_VALUE_FLAGS[wrapper];
  if (!values) return false;
  if (flag.startsWith("--")) return flag.includes("=") && values.has(flag.slice(0, flag.indexOf("=")));
  return values.has(flag.slice(0, 2));
}

function checkSegment(words: string[], cwd: string, depth: number, outerXargs: string[] | null): string | null {
  for (const w of words) if (SECRET_PATH.test(w) || isSecretsEnvWord(w)) return "reading ~/.ssh, ~/.config/gh or ~/.roboto/secrets.env is not allowed";
  const stripped = stripWrappers(words);
  const { i, unsure, inner } = stripped;
  // An outer `xargs` still applies to nested commands and later suffixes.
  const xargs = stripped.xargs === null ? outerXargs : [...(outerXargs ?? []), ...stripped.xargs];
  for (const s of inner) {
    const reason = depth < 4 ? checkBashCommand(s, cwd, depth + 1, xargs) : null;
    if (reason) return reason;
  }
  if (unsure && depth < 4) {
    // Not sure where the real command starts: check every suffix of the words as if it were the command.
    for (let k = i; k < words.length; k++) {
      const reason = checkSegment(words.slice(k), cwd, depth + 1, xargs);
      if (reason) return reason;
    }
  }
  const cmd = (words[i] ?? "").split("/").pop() ?? "";
  const args = words.slice(i + 1);
  if (SHELLS.has(cmd)) {
    if (depth >= 4) return null;
    for (const text of shellStrings(args)) {
      const reason = checkBashCommand(text, cwd, depth + 1, xargs);
      if (reason) return reason;
    }
    return null;
  }
  // `eval` runs its joined arguments as a new command line.
  if (cmd === "eval") return args.length > 0 && depth < 4 ? checkBashCommand(args.join(" "), cwd, depth + 1, xargs) : null;
  if (cmd === "git") return checkGit(args);
  if (cmd === "rm") return checkRm(args, cwd, xargs);
  if (cmd === "find") return checkFind(args, cwd, depth);
  if (["npm", "pnpm", "yarn", "cargo"].includes(cmd) && args.some((a, k) => a === "publish" && args[k - 1] !== "run")) return "publishing packages is not allowed";
  if (cmd === "twine" && args.includes("upload")) return "publishing packages is not allowed";
  return null;
}

/** The reason a Bash command must be denied, or `null` when it may run. Pure. */
export function checkBashCommand(command: string, cwd: string, depth = 0, xargs: string[] | null = null): string | null {
  for (const words of splitCommand(command)) {
    const reason = checkSegment(words, cwd, depth, xargs);
    if (reason) return reason;
  }
  return null;
}

/** A PreToolUse hook that denies irreversible or credential-touching Bash commands. */
export function bashGuardHook(cwd: string): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse" || input.tool_name !== "Bash") return {};
    const command = (input.tool_input as { command?: unknown } | undefined)?.command;
    if (typeof command !== "string") return {};
    const reason = checkBashCommand(command, cwd);
    if (!reason) return {};
    return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } };
  };
}
