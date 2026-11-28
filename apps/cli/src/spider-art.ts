/**
 * The scene of `roboto`, `roboto run` and `roboto watch`: a mother orb-weaver, seen from the side, with her
 * young, her web and her habitat, drawn on a character grid that fills the screen. Pure: the same inputs give
 * the same picture. ASCII only (plus ° for dew), so it survives any terminal.
 */

export type Tag = "web" | "ground" | "leaf" | "spider" | "young" | "prey" | "dew" | "prop";

export interface SceneOptions {
  mood: string;
  tick: number;
  cols: number;
  rows: number;
  /** What the spider is holding or showing, drawn in the upper right. */
  prop?: readonly string[];
  /** Colors one kind of mark; the default leaves everything plain. */
  paint?: (tag: Tag, s: string) => string;
}

class Canvas {
  readonly ch: string[][];
  readonly tag: (Tag | "")[][];
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.ch = Array.from({ length: h }, () => Array<string>(w).fill(" "));
    this.tag = Array.from({ length: h }, () => Array<Tag | "">(w).fill(""));
  }
  put(x: number, y: number, c: string, tag: Tag, over = true) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    if (!over && this.ch[y]![x] !== " ") return;
    this.ch[y]![x] = c;
    this.tag[y]![x] = tag;
  }
  /** Draws art with its top-left at (x, y). A space is see-through, unless `solid`: that clears what lies between the first and last mark of each row. */
  stamp(x: number, y: number, art: readonly string[], tag: Tag, solid = false) {
    art.forEach((row, dy) => {
      const first = row.search(/\S/);
      const last = row.search(/\s*$/) - 1;
      for (let dx = 0; dx < row.length; dx++) {
        const c = row[dx]!;
        if (c !== " ") this.put(x + dx, y + dy, c, tag);
        else if (solid && first >= 0 && dx > first && dx < last) this.put(x + dx, y + dy, " ", tag);
      }
    });
  }
  render(paint: (tag: Tag, s: string) => string): string[] {
    return this.ch.map((row, y) => {
      let out = "";
      let run = "";
      let runTag: Tag | "" = "";
      const flush = () => {
        if (run) out += runTag ? paint(runTag, run) : run;
        run = "";
      };
      const end = row.join("").search(/\s*$/);
      for (let x = 0; x < end; x++) {
        const t = this.tag[y]![x]!;
        if (t !== runTag) {
          flush();
          runTag = t;
        }
        run += row[x]!;
      }
      flush();
      return out;
    });
  }
}

// ------------------------------------------------------------------ the spider

/** The abdomen: a big marked oval; the dense middle is the cross on the back of a garden spider. */
const ABDOMEN = [
  "        _.-\"\"\"\"\"\"\"-._",
  "     ,-'   :::::::   `-.",
  "   ,'  .:::':':':':::.   `.",
  "  /  .::':.:.:::.:.:'::.   \\",
  " |  ::'.:::'.:::'.::':::::  |",
  " |  ::.:::'.:' ':.:::'.:::  |",
  "  \\  `::.'::.:::'.::'.::'  /",
  "   `.   `':::::::'':'    ,'",
  "     `-._      ___     _.-'",
  "         `--.......--'",
];

/** The head and thorax, facing right: the eyes, and the fangs. */
const HEAD = (eyes: string): string[] => [
  "    _.--._",
  "  ,'  ooo `.",
  " /  (" + eyes + ")  \\",
  "|    '''''    |",
  " \\   \\||/   /",
  "  `-._\\/_.-'",
];

/** One leg from (x, y): out and up to the knee, then down to the ground. `dir` is 1 to the right, -1 to the left. */
function leg(cv: Canvas, x: number, y: number, dir: 1 | -1, rise: number, reach: number, ground: number) {
  let cx = x;
  let cy = y;
  for (let i = 0; i < rise; i++) {
    cx += dir;
    cy -= 1;
    cv.put(cx, cy, dir > 0 ? "/" : "\\", "spider");
  }
  for (let i = 0; i < reach; i++) {
    cx += dir;
    cv.put(cx, cy, "_", "spider");
  }
  while (cy < ground) {
    cx += dir;
    cy += 1;
    cv.put(cx, cy, dir > 0 ? "\\" : "/", "spider");
  }
}

/** The big spider, her feet on `ground`. `pose` makes her step; `lift` is a hop. */
function giant(cv: Canvas, x: number, ground: number, eyes: string, pose: number, lift: number) {
  const top = ground - 19 - lift;
  const headX = x + 27;
  const y0 = top + 12; // where the legs leave the body
  // four legs a side: the far ones are drawn first and stand behind the body, the near ones in front of it
  const far: Array<[number, 1 | -1, number, number]> = [
    [headX + 12, 1, 2, 7],
    [headX + 8, 1, 3 + pose, 5],
    [headX + 5, -1, 3, 6 - pose],
    [headX + 3, -1, 2 + pose, 10],
  ];
  const near: Array<[number, 1 | -1, number, number]> = [
    [headX + 11, 1, 3, 3],
    [headX + 9, 1, 4 + pose, 1],
    [headX + 3, -1, 4 - pose, 6],
    [headX + 1, -1, 2, 11 - pose],
  ];
  for (const [lx, d, rise, reach] of far) leg(cv, lx, y0 - 1, d, rise, reach, ground);
  cv.stamp(x, top + 3, ABDOMEN, "spider", true);
  for (const [lx, d, rise, reach] of near) leg(cv, lx, y0, d, rise, reach, ground);
  cv.stamp(headX, top + 6, HEAD(eyes), "spider", true); // the face is never crossed by a leg
}

const SMALL_BODY = (eyes: string): string[] => ["   .-\"\"\"-.", " ,'  :::  `.   _", "/  ::.:.::  \\ (o)\\", "\\   ':::'   /(" + eyes + ")", " `-._____.-'  \\/"];

/** The smaller spider, for a smaller screen. */
function small(cv: Canvas, x: number, ground: number, eyes: string, pose: number, lift: number) {
  const top = ground - 8 - lift;
  const y0 = top + 4;
  const legs: Array<[number, 1 | -1, number, number]> = [
    [x + 13, 1, 2 + pose, 1],
    [x + 12, 1, 3, 1],
    [x + 6, -1, 2, 1 + pose],
    [x + 4, -1, 3, 1],
  ];
  for (const [lx, d, rise, reach] of legs) leg(cv, lx, y0, d, rise, reach, ground);
  cv.stamp(x, top, SMALL_BODY(eyes), "spider", true);
}

// -------------------------------------------------------------------- the young

const YOUNG = (t: number): string[] => [" .-.", t % 2 ? "(:)o>" : "(:)O>", t % 2 ? " /|\\" : " \\|/"];

// ------------------------------------------------------------------ the habitat

/** Radial threads and rings of silk across the screen, hub at (hx, hy), and dew on the threads. */
function web(cv: Canvas, hx: number, hy: number, tear: boolean, dew: number) {
  const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 1], [-2, 1], [2, -1], [-2, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
  for (const [dx, dy] of dirs) {
    if (tear && dx > 0 && dy > 0) continue; // the lower right is torn away
    const c = dy === 0 ? "-" : dx === 0 ? "|" : dx * dy > 0 ? "\\" : "/";
    let x = hx;
    let y = hy;
    for (;;) {
      x += dx;
      y += dy;
      if (x < 0 || y < 0 || x >= cv.w || y >= cv.h) break;
      if ((Math.abs(x - hx) + Math.abs(y - hy)) % 2 === 0 || dy === 0) cv.put(x, y, dy === 0 ? (Math.abs(x - hx) % 2 ? " " : "-") : c, "web", false);
    }
  }
  const rings = Math.ceil(Math.max(cv.w / 2, cv.h) / 9);
  for (let r = 1; r <= rings; r++) {
    const rx = r * 16;
    const ry = r * 5.5;
    const steps = Math.ceil(Math.PI * 2 * rx * 0.8);
    for (let i = 0; i < steps; i += 2) {
      const t = (i / steps) * Math.PI * 2;
      const x = Math.round(hx + Math.cos(t) * rx);
      const y = Math.round(hy + Math.sin(t) * ry);
      if (tear && x > hx && y > hy) continue;
      cv.put(x, y, ".", "web", false);
    }
  }
  for (let i = 0; i < 6; i++) {
    const x = Math.round(hx + Math.cos(i * 1.7) * (10 + i * 5));
    const y = Math.round(hy + Math.sin(i * 1.7) * (3 + i * 1.5));
    cv.put(x, y, ["o", "°", "*", "."][(dew + i) % 4]!, "dew");
  }
}

/** A branch across the top with leaves, and the ground with grass and stones. */
function habitat(cv: Canvas, ground: number, t: number) {
  const w = cv.w;
  for (let x = 0; x < w; x++) cv.put(x, 0, x % 7 === 3 ? "=" : "-", "ground");
  for (let x = 4; x < w - 4; x += 13) cv.stamp(x, 1, ["\\_", " \\_"], "leaf");
  for (let x = 0; x < w; x++) {
    cv.put(x, ground + 1, ["_", ".", "-", ".", "_"][(x * 7) % 5]!, "ground");
    cv.put(x, ground + 2, ["^", "~", ".", ":", "'"][(x * 11) % 5]!, "ground");
  }
  for (let x = 2; x < w - 2; x += 5 + ((x * 3) % 4)) {
    const sway = (Math.floor(t / 2) + x) % 2;
    cv.put(x, ground, sway ? "/" : "|", "leaf");
    cv.put(x + 1, ground, sway ? "|" : "\\", "leaf");
    cv.put(x, ground - 1, sway ? "'" : ".", "leaf");
  }
  for (let x = 9; x < w - 6; x += 23) cv.stamp(x, ground - 1, ["_.-._", "(_____)"], "ground");
}

// ----------------------------------------------------------------- the picture

export function spiderScene(o: SceneOptions): string[] {
  const t = Math.floor(o.tick / 4);
  const w = Math.max(30, o.cols);
  const h = Math.max(8, o.rows);
  const cv = new Canvas(w, h);
  const mood = o.mood;
  const torn = mood === "stopped";
  const asleep = mood === "resting" || mood === "away";
  const big = h >= 24 && w >= 78;
  const ground = h - 3;
  const eyes = asleep ? "- -" : torn ? "x x" : mood === "celebrating" ? "^ ^" : t % 7 === 6 ? "- -" : (["o o", "O o", "o o", "o O"][t % 4]!);
  const walking = !asleep && !torn && mood !== "celebrating";
  const lift = mood === "celebrating" && t % 2 ? 1 : 0;

  web(cv, Math.floor(w / 2), Math.floor(h * 0.4), torn, Math.floor(o.tick / 6));
  habitat(cv, ground, t);

  // the mother, her feet on the ground
  const width = big ? 41 : 26;
  const mx = Math.max(1, Math.floor((w - width) / 2));
  (big ? giant : small)(cv, mx, ground, eyes, walking ? t % 2 : 0, lift);

  // the young: two beside her, more wherever there is room
  const youngX = [Math.max(1, mx - 10), Math.min(w - 8, mx + width + 3)];
  for (const [i, x] of youngX.entries()) cv.stamp(x + (walking ? (t + i) % 2 : 0), ground - 3, YOUNG(t + i), "young", true);
  if (w >= 100) cv.stamp(Math.floor(w * 0.12), Math.floor(h * 0.3), ["(:)o"], "young");
  if (w >= 90) cv.stamp(Math.floor(w * 0.82), Math.floor(h * 0.62), ["o(:)"], "young");
  cv.put(Math.floor(w * 0.2) + (t % 3), Math.floor(h * 0.2), "x", "young");
  cv.put(Math.floor(w * 0.75) - (t % 4), Math.floor(h * 0.25) + (t % 2), "x", "young");

  // something to eat in the web, until she has eaten it
  if (!torn && mood !== "celebrating") cv.stamp(Math.floor(w * 0.22), Math.floor(h * 0.14), [["}{", "><", "}{", "<>"][t % 4]!], "prey");
  if (mood === "celebrating") cv.stamp(Math.floor(w * 0.2), Math.floor(h * 0.14), [t % 2 ? "(~~#~~)" : "(~#~~#)", " `---'"], "prey");
  if (torn) cv.stamp(Math.floor(w * 0.86), Math.floor(h * 0.45), ["'  ,", " ' "], "web");
  if (asleep) cv.stamp(mx + width - 4, ground - (big ? 21 : 10), [["z", " z", "  z", " z"][t % 4]! + " Z"], "prop");

  if (o.prop?.length) cv.stamp(Math.max(1, w - 28), 2, o.prop, "prop", true);
  return cv.render(o.paint ?? ((_t, s) => s));
}
