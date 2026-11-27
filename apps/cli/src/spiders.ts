// Roboto's face. The spiders are plain ASCII on purpose: they survive any terminal, log and paste.

export const SPIDER_SMALL = [
  " /\\ /\\ ",
  "//\\V/\\\\",
  "( o.o ) ",
  "\\\\/^\\// ",
];

export const SPIDER_HANGING = [
  "   |   ",
  "   |   ",
  " /\\|/\\ ",
  "(o_._o)",
  " /\\^/\\ ",
];

export const SPIDER_TINY = ["/\\o.o/\\"];

/** ROBOTO in a two-row block font. */
const FONT: Record<string, [string, string]> = {
  R: ["█▀█", "█▀▄"],
  O: ["█▀█", "█▄█"],
  B: ["█▀▄", "█▄▀"],
  T: ["▀█▀", " █ "],
};

export function wordmark(word = "ROBOTO"): [string, string] {
  const top: string[] = [];
  const bottom: string[] = [];
  for (const ch of word) {
    const g = FONT[ch];
    if (!g) throw new Error(`no glyph for ${ch}`);
    top.push(g[0]);
    bottom.push(g[1]);
  }
  return [top.join(" "), bottom.join(" ")];
}

function padTo(lines: readonly string[], height: number, width: number): string[] {
  const out = lines.map((l) => l.padEnd(width));
  while (out.length < height) out.push(" ".repeat(width));
  return out;
}

/** Side by side, top aligned, `gap` spaces between blocks. */
export function sideBySide(blocks: readonly (readonly string[])[], gap = 3): string[] {
  const height = Math.max(...blocks.map((b) => b.length));
  const padded = blocks.map((b) => padTo(b, height, Math.max(...b.map((l) => [...l].length))));
  const rows: string[] = [];
  for (let i = 0; i < height; i++) rows.push(padded.map((b) => b[i]!).join(" ".repeat(gap)).trimEnd());
  return rows;
}

export function banner(tagline = "multi-agent dev orchestrator"): string {
  const [top, bottom] = wordmark();
  const title = [top, bottom, "", tagline];
  const rows = sideBySide([SPIDER_HANGING, ["", ...title], SPIDER_SMALL], 3);
  return rows.join("\n");
}

/** A little crowd, for the `spiders` command. */
export function crowd(width = 60): string {
  const row = (s: readonly string[], n: number) => sideBySide(Array.from({ length: n }, () => s), 4);
  const n = Math.max(2, Math.floor(width / 12));
  return [...row(SPIDER_SMALL, n), "", ...row(SPIDER_HANGING, n)].join("\n");
}

/** Tint one line, only when stdout is a terminal that wants color. */
export function color(on: boolean) {
  const wrap = (code: string) => (s: string) => (on ? `\u001b[${code}m${s}\u001b[0m` : s);
  return { dim: wrap("2"), red: wrap("31"), green: wrap("32"), yellow: wrap("33"), magenta: wrap("35"), bold: wrap("1") };
}

export function wantsColor(env: NodeJS.ProcessEnv, isTTY: boolean): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") return true;
  return isTTY;
}
