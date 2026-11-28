/**
 * The scene behind `roboto watch`: an orb-weaver among its webs, drawn by a few small helpers
 * (legs traced step by step, a body stamped on top, web corners, prey) onto a character grid.
 * Pure: the same mood and tick always give the same picture. ASCII only, plus ° and · for dew.
 */

export const SCENE_ROWS = 9;
export const SCENE_COLS = 46;

/** A canvas of characters. A space in a stamp is see-through. */
class Canvas {
  readonly rows: string[][];
  constructor(readonly w = SCENE_COLS, readonly h = SCENE_ROWS) {
    this.rows = Array.from({ length: h }, () => Array<string>(w).fill(" "));
  }
  set(x: number, y: number, ch: string) {
    if (y >= 0 && y < this.h && x >= 0 && x < this.w) this.rows[y]![x] = ch;
  }
  /** Draws `art` with its top-left at (x, y); `solid` clears what is under it, between its first and last mark on each row. */
  stamp(x: number, y: number, art: readonly string[], solid = false) {
    art.forEach((line, dy) => {
      const first = line.search(/\S/);
      const last = line.search(/\s*$/) - 1;
      for (let dx = 0; dx < line.length; dx++) {
        const ch = line[dx]!;
        if (ch !== " ") this.set(x + dx, y + dy, ch);
        else if (solid && first >= 0 && dx > first && dx < last) this.set(x + dx, y + dy, " ");
      }
    });
  }
  /** Draws a path of moves such as "UL3 L2 DL4" starting next to (x, y). Diagonals use / and \, flat runs _ . */
  trace(x: number, y: number, path: string, mirror = false) {
    const D: Record<string, [number, number, string]> = { L: [-1, 0, "_"], R: [1, 0, "_"], U: [0, -1, "|"], D: [0, 1, "|"], UL: [-1, -1, "\\"], UR: [1, -1, "/"], DL: [-1, 1, "/"], DR: [1, 1, "\\"] };
    const SWAP: Record<string, string> = { L: "R", R: "L", UL: "UR", UR: "UL", DL: "DR", DR: "DL" };
    for (const tok of path.split(" ")) {
      const m = /^([A-Z]+)(\d+)$/.exec(tok);
      if (!m) continue;
      const name = mirror ? (SWAP[m[1]!] ?? m[1]!) : m[1]!;
      const [dx, dy, ch] = D[name]!;
      for (let i = 0; i < Number(m[2]); i++) {
        x += dx;
        y += dy;
        this.set(x, y, ch);
      }
    }
  }
  lines(): string[] {
    return this.rows.map((r) => r.join("").replace(/\s+$/, ""));
  }
}

// ------------------------------------------------------------------ the spider

/** Four legs a side, from the front pair to the back pair: [row of the shoulder, path]. Two poses make it step. */
const LEGS: ReadonlyArray<ReadonlyArray<[number, string]>> = [
  [[2, "UL1 L2 DL2"], [3, "L1 UL1 L2 DL3"], [4, "L1 DL1 L2 DL2"], [5, "DL1 L1 DL2"]],
  [[2, "UL2 L1 DL1 D1"], [3, "L2 UL1 L1 DL2"], [4, "L1 DL1 L3 DL1"], [5, "DL2 L2 DL1"]],
];

const BODY = (eyes: string): string[] => [
  `  (${eyes})  `,
  " /(vvvvv)\\ ",
  "/.;;|;|;;.\\",
  "|;;;###;;;|",
  "|;;;###;;;|",
  "\;;;|;|;;;/",
  " `.;;;;;.' ",
  "   `---'   ",
];

/** The spider with its centre column at `cx`, top at `top`. */
function spider(cv: Canvas, cx: number, top: number, eyes: string, pose: number) {
  const shoulderL = cx - 5;
  const shoulderR = cx + 5;
  for (const [row, path] of LEGS[pose % 2]!) {
    cv.trace(shoulderL, top + row - 1, path);
    cv.trace(shoulderR, top + row - 1, path, true);
  }
  cv.stamp(cx - 5, top, BODY(eyes), true);
}

// --------------------------------------------------------------------- the web

const MIRROR: Record<string, string> = { "/": "\\", "\\": "/", "(": ")", ")": "(", "`": "'", "'": "`", ",": ".", ".": "," };
const flip = (row: string) => [...row].reverse().map((ch) => MIRROR[ch] ?? ch).join("");

/** A web in the top corner, with a dewdrop that twinkles. `left` picks the corner. */
const CORNER = [
  "|----.-----.----",
  "|\\  `.  \\  `.  ",
  "| \\   `-.\\   `. ",
  "|  \\  .-' \\ .-'  ",
  "|   \\'  .-'-'    ",
  "|    \\.-'        ",
];

function corner(cv: Canvas, left: boolean, dew: number) {
  const w = Math.max(...CORNER.map((r) => r.length));
  const rows = CORNER.map((r) => r.padEnd(w));
  cv.stamp(left ? 0 : cv.w - w, 0, left ? rows : rows.map(flip));
  cv.set(left ? 6 : cv.w - 7, 2, ["o", "°", "*", "."][dew % 4]!);
}

/** A thread from above, with a little sway. */
function thread(cv: Canvas, x: number, to: number, sway: number) {
  for (let y = 0; y < to; y++) cv.set(x + (y < to - 1 ? 0 : sway), y, y === 0 ? "'" : "|");
}

// ---------------------------------------------------------------------- things

/** Something small caught in the web. */
const FLY = [["}{"], ["><"], ["}{"], ["<>"]];

/** An egg sac with the young hatching: they come out and go back in. */
function eggs(cv: Canvas, x: number, y: number, t: number) {
  cv.stamp(x, y, ["(@@)", " `'"], false);
  cv.set(x + 5 + (t % 3), y + 1, ".");
  cv.set(x + 6 - (t % 2), y + 2, ",");
}

export function spiderScene(mood: string, tick: number): string[] {
  const t = Math.floor(tick / 4);
  const cv = new Canvas();
  const blink = t % 7 === 6;
  const walking = mood === "building" || mood === "checking" || mood === "dispatching" || mood === "reviewing" || mood === "planning";
  const eyes = mood === "resting" || mood === "away" ? "- -" : mood === "stopped" ? (t % 2 ? "x x" : "x_x").replace("x_x", "x x") : mood === "celebrating" ? "^ ^" : blink ? "- -" : (["o o", "O o", "o o", "o O"][t % 4]!);
  const torn = mood === "stopped";

  corner(cv, true, Math.floor(tick / 6));
  if (!torn) corner(cv, false, Math.floor(tick / 6) + 2);

  // something to eat, caught in the right-hand web, until it is eaten
  if (!torn && mood !== "celebrating") cv.stamp(cv.w - 9, 2, [FLY[t % 4]![0]!]);
  eggs(cv, 1, 6, t);

  const cx = Math.floor(cv.w / 2);
  if (mood === "resting" || mood === "away") {
    const sway = [0, 0, 1, 1][t % 4]!;
    thread(cv, cx + sway, 1, 0);
    spider(cv, cx + sway, 1, eyes, 0);
  } else if (torn) {
    thread(cv, cx, 2, 0);
    cv.set(cx - 3, 1, "'");
    cv.set(cx + 3, 0, ",");
    spider(cv, cx, 1, eyes, 1);
  } else {
    spider(cv, cx, 1, eyes, walking ? t % 2 : 0);
  }
  if (mood === "celebrating") cv.stamp(cx + 9, 6, [t % 2 ? "(~~#~~)" : "(~#~~#)", " `---'"]);
  return cv.lines();
}
