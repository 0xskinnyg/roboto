/**
 * The scene of `roboto`, `roboto run` and `roboto watch`: a mother orb-weaver seen from the side, her young,
 * her web and her habitat, drawn like a blackwork tattoo: solid black bodies with negative-space markings,
 * stippled shading, long jointed legs that taper to a point, and hair-fine silk.
 *
 * It is drawn on a grid of dots (two across and four down in each terminal cell) and printed as braille
 * characters, which is what gives the lines their fineness. Pure: the same inputs give the same picture.
 */

export type Tag = "web" | "ground" | "leaf" | "spider" | "young" | "prey" | "dew" | "prop";

export interface SceneOptions {
  mood: string;
  tick: number;
  cols: number;
  rows: number;
  /** What the spider is holding or showing, drawn in the upper right. */
  prop?: readonly string[];
  /** Draws only these layers (for looking at one thing at a time). */
  only?: ReadonlyArray<Tag>;
  /** Colors one kind of mark; the default leaves everything plain. */
  paint?: (tag: Tag, s: string) => string;
}

// ------------------------------------------------------------------ the dot grid

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** The braille dot for each (row, column) of a cell. */
const DOT = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

class Bits {
  readonly d: Uint8Array;
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.d = new Uint8Array(w * h);
  }
  on(x: number, y: number) {
    x = Math.round(x);
    y = Math.round(y);
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.d[y * this.w + x] = 1;
  }
  off(x: number, y: number) {
    x = Math.round(x);
    y = Math.round(y);
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.d[y * this.w + x] = 0;
  }
  get(x: number, y: number) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h ? this.d[y * this.w + x]! : 0;
  }
  /** A filled (or, with `v` 0, cleared) disc. */
  disc(cx: number, cy: number, r: number, v: 0 | 1 = 1) {
    const set = v ? this.on.bind(this) : this.off.bind(this);
    if (r < 0.6) return set(cx, cy);
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y);
  }
  /** A thin straight line. */
  line(x0: number, y0: number, x1: number, y1: number, v: 0 | 1 = 1) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= n; i++) (v ? this.on : this.off).call(this, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
  }
  /** A smooth stroke through the points, thick at the start and thin at the end: a leg, a fang, a blade of grass. */
  stroke(pts: ReadonlyArray<readonly [number, number]>, r0: number, r1: number, v: 0 | 1 = 1) {
    const path = smooth(pts);
    let total = 0;
    for (let i = 1; i < path.length; i++) total += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
    let run = 0;
    for (let i = 0; i < path.length; i++) {
      if (i) run += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
      this.disc(path[i]![0], path[i]![1], r0 + (r1 - r0) * (total ? run / total : 0), v);
    }
    return path;
  }
  /** An ellipse, filled by `density` (0 clear, 1 solid, between: stippled), turned by `rot`. */
  ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, density: (u: number, v: number) => number) {
    const R = Math.max(rx, ry) + 1;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    for (let y = Math.floor(cy - R); y <= Math.ceil(cy + R); y++)
      for (let x = Math.floor(cx - R); x <= Math.ceil(cx + R); x++) {
        const dx = x - cx;
        const dy = y - cy;
        const u = (dx * c + dy * s) / rx;
        const v = (-dx * s + dy * c) / ry;
        if (u * u + v * v > 1) continue;
        const dens = density(u, v);
        if (dens >= 1 || (dens > 0 && dens * 16 > BAYER[((y & 3) << 2) | (x & 3)]!)) this.on(x, y);
      }
  }
  /** An outline of an ellipse, one dot wide. */
  ring(cx: number, cy: number, rx: number, ry: number, rot = 0, v: 0 | 1 = 1) {
    const n = Math.ceil(Math.PI * 2 * Math.max(rx, ry) * 1.5);
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2;
      const px = Math.cos(t) * rx;
      const py = Math.sin(t) * ry;
      (v ? this.on : this.off).call(this, cx + px * Math.cos(rot) - py * Math.sin(rot), cy + px * Math.sin(rot) + py * Math.cos(rot));
    }
  }
}

/** A Catmull-Rom curve through the points. */
function smooth(pts: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  if (pts.length < 3) return pts.map((p) => [p[0], p[1]]);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const n = Math.max(6, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.8));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push([pts[pts.length - 1]![0], pts[pts.length - 1]![1]]);
  return out;
}

// ------------------------------------------------------------------ the spider

interface Pose {
  /** Which way she faces: 1 to the right, -1 to the left. */
  dir: 1 | -1;
  /** Which feet are lifted: 0 or 1. */
  step: number;
  /** The eyes: open, closed (asleep), blinking, or crossed out. */
  eyes: "open" | "closed" | "dead";
  /** Which of the big eyes looks where; changes a little over time. */
  gaze: number;
}

type P = readonly [number, number];

/** Where each leg goes: shoulder, knee, ankle, foot, in her own measures (feet on y = 0, up is negative). */
const NEAR: ReadonlyArray<readonly P[]> = [
  [[24, -34], [74, -96], [118, -70], [140, 0]],
  [[18, -32], [40, -112], [86, -96], [100, 0]],
  [[2, -32], [-24, -108], [-74, -86], [-112, 0]],
  [[-6, -30], [-52, -84], [-92, -62], [-74, 0]],
];
const FAR: ReadonlyArray<readonly P[]> = [
  [[26, -36], [84, -82], [132, -58], [166, -2]],
  [[20, -34], [56, -98], [102, -78], [124, -2]],
  [[4, -34], [-40, -94], [-92, -68], [-136, -2]],
  [[-2, -32], [-64, -66], [-108, -46], [-98, -2]],
];

/**
 * Draws a spider whose feet stand at (ox, oy), `s` times her full size, onto `L`: eight long jointed legs,
 * then a black body in front of them with a clear line around it.
 */
function spider(L: Bits, ox: number, oy: number, s: number, pose: Pose) {
  const T = (p: P): [number, number] => [ox + pose.dir * p[0] * s, oy + p[1] * s];
  const fine = s >= 0.42; // small ones have no room for markings
  const thick = (r: number) => Math.max(0.5, r * s);

  const N = new Bits(L.w, L.h);
  const leg = (pts: readonly P[], i: number, near: boolean) => {
    const lifted = (i + pose.step) % 2 === 0;
    const q = pts.map((p, k): P => (k === 3 && lifted ? [p[0] + (p[0] > 0 ? 7 : -7), p[1] - 9] : k === 2 && lifted ? [p[0], p[1] - 6] : p));
    const target = near ? N : L;
    target.stroke(q.map(T), near ? thick(2.4) : thick(1.5), 0.5);
    // the knees are a little thicker
    for (const k of [1, 2]) {
      const [x, y] = T(q[k]!);
      target.disc(x, y, thick(near ? 2.8 : 1.9));
    }
  };
  FAR.forEach((p, i) => leg(p, i + 1, false));
  NEAR.forEach((p, i) => leg(p, i, true));
  // the near legs stand clear of the far ones, with a gap of one dot around them
  const gap = (src: Bits, dst: Bits, r: number) => {
    for (let y = 0; y < src.h; y++)
      for (let x = 0; x < src.w; x++)
        if (src.get(x, y)) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + 1) dst.off(x + dx, y + dy);
  };
  gap(N, L, 1);
  for (let i = 0; i < N.d.length; i++) if (N.d[i]) L.d[i] = 1;

  // the body is drawn apart, so that a clear line can be left around it in the legs
  const B = new Bits(L.w, L.h);
  const [ax, ay] = T([-34, -44]);
  const arx = 33 * s;
  const ary = 26 * s;
  const rot = pose.dir * 0.2;
  // black, with a stippled shoulder where the light falls
  B.ellipse(ax, ay, arx, ary, rot, (u, v) => ((u + 0.42 * pose.dir * -1) ** 2 + (v + 0.52) ** 2 < 0.22 ? 0.45 : 1));
  if (fine) {
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    const at = (u: number, v: number): P => [ax + (u * arx * c - v * ary * sn), ay + (u * arx * sn + v * ary * c)];
    // a leaf-shaped marking cut out of the black, and a line of dots down it
    B.stroke([at(-0.66, 0.02), at(-0.3, -0.42), at(0.24, -0.38), at(0.7, 0.02)], 0.7, 0.7, 0);
    B.stroke([at(-0.66, 0.02), at(-0.3, 0.46), at(0.24, 0.4), at(0.7, 0.02)], 0.7, 0.7, 0);
    for (const u of [-0.45, -0.2, 0.05, 0.3]) {
      const [x, y] = at(u, 0.02);
      B.disc(x, y, Math.max(0.9, 2.1 * s), 0);
    }
  }
  const [wx, wy] = T([-5, -38]);
  B.disc(wx, wy, 5 * s);
  const [hx, hy] = T([18, -40]);
  B.ellipse(hx, hy, 22 * s, 19 * s, pose.dir * -0.35, (u, v) => ((u - 0.15 * pose.dir) ** 2 + (v + 0.5) ** 2 < 0.16 ? 0.45 : 1));
  // fangs and palps
  B.stroke([T([32, -28]), T([38, -19]), T([35, -8])], thick(3), 0.5);
  B.stroke([T([26, -27]), T([31, -17]), T([28, -7])], thick(2.4), 0.5);
  B.stroke([T([32, -35]), T([48, -33]), T([54, -19])], thick(2.3), 0.7);
  if (fine) {
    // the eyes are cut out of the black, the big ones with a bright pupil
    const eye = (p: P, r: number, pupil: boolean) => {
      const [x, y] = T(p);
      if (pose.eyes === "open") {
        B.disc(x, y, Math.max(1.2, r * s), 0);
        if (pupil) B.disc(x + pose.dir * 0.5, y + (pose.gaze % 2 ? 0.7 : 0), 0.7);
      } else if (pose.eyes === "closed") B.line(x - r * s, y, x + r * s, y, 0);
      else {
        const k = Math.max(1.2, r * s * 0.8);
        B.line(x - k, y - k, x + k, y + k, 0);
        B.line(x - k, y + k, x + k, y - k, 0);
      }
    };
    eye([31, -45], 3.4, true);
    eye([36, -38], 2.7, true);
    eye([25, -52], 2.2, false);
    eye([32, -53], 1.9, false);
    eye([19, -53], 1.6, false);
  }
  // clear the gap, then put the body down
  for (let y = 0; y < B.h; y++)
    for (let x = 0; x < B.w; x++)
      if (B.get(x, y)) {
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx * dx + dy * dy <= 5) L.off(x + dx, y + dy);
      }
  for (let i = 0; i < B.d.length; i++) if (B.d[i]) L.d[i] = 1;
}

// ---------------------------------------------------------------- the things

/** A fly: a body, two wings, six legs. */
function fly(L: Bits, x: number, y: number, s: number, t: number, wrapped: boolean) {
  const jitter = wrapped ? 0 : (t % 2) * 1.2;
  L.ellipse(x, y, 7 * s, 4 * s, 0, () => 1);
  L.disc(x + 8 * s, y - 1 * s, 3 * s);
  if (wrapped) {
    // silk wound around it
    for (let k = -8; k <= 8; k += 3) L.line(x + k * s, y - 6 * s, x + (k + 5) * s, y + 6 * s, 1);
    L.ring(x, y, 9 * s, 6 * s, 0);
    return;
  }
  L.ring(x - 2 * s, y - 7 * s - jitter, 7 * s, 3 * s, -0.4);
  L.ring(x + 2 * s, y - 8 * s + jitter, 6 * s, 2.5 * s, 0.3);
  for (const k of [-4, 0, 4]) {
    L.line(x + k * s, y + 3 * s, x + (k - 2) * s, y + 8 * s);
    L.line(x + k * s, y + 3 * s, x + (k + 2) * s, y + 8 * s + jitter);
  }
}

/** A leaf: a lens with a midrib, hanging from a stem. */
function leaf(L: Bits, x: number, y: number, len: number, tilt: number) {
  const c = Math.cos(tilt);
  const sn = Math.sin(tilt);
  const at = (u: number, v: number): P => [x + u * c - v * sn, y + u * sn + v * c];
  L.stroke([at(0, 0), at(len * 0.3, -len * 0.16), at(len * 0.7, -len * 0.12), at(len, 0)], 0.6, 0.6);
  L.stroke([at(0, 0), at(len * 0.3, len * 0.16), at(len * 0.7, len * 0.12), at(len, 0)], 0.6, 0.6);
  L.line(...at(0, 0), ...at(len * 0.85, 0));
  for (const u of [0.3, 0.5, 0.7]) {
    L.line(...at(len * u, 0), ...at(len * (u + 0.12), -len * 0.1));
    L.line(...at(len * u, 0), ...at(len * (u + 0.12), len * 0.1));
  }
}

// ---------------------------------------------------------------- the habitat

interface Layers {
  web: Bits;
  ground: Bits;
  leaf: Bits;
  spider: Bits;
  young: Bits;
  prey: Bits;
  dew: Bits;
}

/** The orb web: threads out from the hub, rings of silk that sag between them, and drops of dew. */
function web(L: Layers, hx: number, hy: number, torn: boolean, tick: number) {
  const W = L.web.w;
  const H = L.web.h;
  const rays = 17;
  const reach = Math.hypot(W, H);
  const angle = (i: number) => (i / rays) * Math.PI * 2 + 0.11 + ((i * 7) % 5) * 0.018;
  const gone = (a: number) => torn && Math.cos(a) > 0.2 && Math.sin(a) > 0.1; // the lower right is torn away
  for (let i = 0; i < rays; i++) {
    const a = angle(i);
    if (gone(a)) {
      // a broken thread hanging
      L.web.line(hx, hy, hx + Math.cos(a) * 30, hy + Math.sin(a) * 30);
      continue;
    }
    L.web.line(hx, hy, hx + Math.cos(a) * reach, hy + Math.sin(a) * reach);
  }
  // rings: each joins the points of neighbouring threads with a curve that sags toward the hub
  const radii: number[] = [];
  for (let r = 8, step = 9; r < reach; r += step, step = Math.min(30, step + 2.2)) radii.push(r);
  for (const [k, r] of radii.entries()) {
    for (let i = 0; i < rays; i++) {
      const a0 = angle(i);
      const a1 = angle((i + 1) % rays) + (i + 1 === rays ? Math.PI * 2 : 0);
      if (gone(a0) || gone(a1)) continue;
      const am = (a0 + a1) / 2;
      const sag = r * 0.93;
      const p0: P = [hx + Math.cos(a0) * r, hy + Math.sin(a0) * r];
      const p1: P = [hx + Math.cos(am) * sag, hy + Math.sin(am) * sag];
      const p2: P = [hx + Math.cos(a1) * r, hy + Math.sin(a1) * r];
      for (const [p, q] of [[p0, p1], [p1, p2]] as Array<[P, P]>) L.web.line(p[0], p[1], q[0], q[1]);
      if ((k * 5 + i * 3) % 11 === 0) {
        const phase = (Math.floor(tick / 6) + i + k) % 4;
        L.dew.ring(p1[0], p1[1] - 2, 1.6, 1.6);
        if (phase !== 3) L.dew.disc(p1[0] - 0.5, p1[1] - 2.5, 0.6);
      }
    }
  }
  // the threads the web hangs from
  L.web.line(hx, hy, hx - 2, 6);
  L.web.line(hx, hy, hx + 16, 7);
}

/** The branch across the top with its leaves, and the ground with its stones and grass. Returns the y of the ground. */
function habitat(L: Layers, tick: number): number {
  const W = L.leaf.w;
  const H = L.leaf.h;
  // the branch
  const wave = (x: number) => 4 + Math.sin(x / 31) * 2.4;
  L.ground.stroke(Array.from({ length: Math.ceil(W / 14) + 1 }, (_, i): P => [i * 14, wave(i * 14)]), 3.6, 2.1);
  for (let x = 20; x < W - 10; x += 47 + ((x * 3) % 17)) {
    L.ground.stroke([[x, wave(x)], [x + 6, wave(x) + 7], [x + 12, wave(x) + 16]], 1.4, 0.6); // a twig
    leaf(L.leaf, x + 12, wave(x) + 16, 18 + (x % 9), 1.2 + Math.sin(x) * 0.5);
  }
  for (let x = 40; x < W - 20; x += 59) leaf(L.leaf, x, wave(x) + 3, 15 + (x % 7), 2.0 - Math.cos(x / 5) * 0.4);

  // the ground: a line, then stipple that grows darker toward the bottom
  const top = H - 15;
  const edge = (x: number) => top + Math.sin(x / 9) * 1.5 + Math.sin(x / 3.1) * 0.6;
  for (let x = 0; x < W; x++) {
    L.ground.on(x, edge(x));
    for (let y = Math.ceil(edge(x)) + 1; y < H; y++) {
      const depth = (y - edge(x)) / (H - edge(x));
      if (depth * 16 * 1.15 > BAYER[((y & 3) << 2) | (x & 3)]! - 1.2 * Math.sin(x / 5)) L.ground.on(x, y);
    }
  }
  // stones
  for (let x = 30; x < W - 30; x += 71) {
    const y = edge(x) + 1;
    L.ground.ellipse(x, y, 9 + (x % 5), 4.5, 0, (u, v) => (v > 0.1 ? 1 : u + v < -0.5 ? 0 : 0.5));
    L.ground.ring(x, y, 9 + (x % 5), 4.5);
  }
  // grass, swaying a little
  for (let x = 4; x < W - 4; x += 9 + ((x * 5) % 8)) {
    const g = 10 + ((x * 7) % 14);
    const sway = Math.sin(tick / 9 + x / 6) * 2.2;
    L.leaf.stroke([[x, edge(x)], [x + sway * 0.4 + ((x % 3) - 1) * 2, edge(x) - g * 0.55], [x + sway + ((x % 5) - 2) * 3, edge(x) - g]], 1.5, 0.4);
  }
  return Math.round(top);
}

// ----------------------------------------------------------------- the picture

const ORDER: Array<Exclude<Tag, "prop">> = ["spider", "young", "prey", "dew", "leaf", "ground", "web"];

export function spiderScene(o: SceneOptions): string[] {
  const cols = Math.max(30, o.cols);
  const rows = Math.max(8, o.rows);
  const W = cols * 2;
  const H = rows * 4;
  const t = Math.floor(o.tick / 4);
  const mk = () => new Bits(W, H);
  const L: Layers = { web: mk(), ground: mk(), leaf: mk(), spider: mk(), young: mk(), prey: mk(), dew: mk() };
  const mood = o.mood;
  const torn = mood === "stopped";
  const asleep = mood === "resting" || mood === "away";
  const walking = !asleep && !torn && mood !== "celebrating";

  web(L, Math.round(W * 0.52), Math.round(H * 0.36), torn, o.tick);
  const ground = habitat(L, o.tick);

  // the mother
  const s = Math.max(0.3, Math.min((W * 0.6) / 300, ((ground - 12) * 0.8) / 115));
  const lift = mood === "celebrating" && t % 2 ? 4 * s : 0;
  const ox = Math.round(W * 0.47);
  const eyes = asleep ? "closed" : torn ? "dead" : t % 7 === 6 ? "closed" : "open";
  const pose: Pose = { dir: 1, step: walking ? t % 2 : 0, eyes, gaze: t % 4 };
  spider(L.spider, ox, ground + 1 - lift, s, pose);

  // her young: one beside her, one on a thread, and more where there is room
  const kid = (x: number, y: number, k: number, dir: 1 | -1, step: number, eyesOpen = true) => spider(L.young, x, y, k, { dir, step, eyes: eyesOpen ? "open" : "closed", gaze: 0 });
  kid(Math.round(W * 0.12), ground + 1, 0.2, 1, walking ? (t + 1) % 2 : 0, !asleep);
  kid(Math.round(W * 0.86), ground + 1, 0.22, -1, walking ? t % 2 : 0, !asleep);
  const dangle = Math.round(H * 0.3 + Math.sin(o.tick / 7) * 3);
  L.web.line(Math.round(W * 0.74), 6, Math.round(W * 0.74), dangle - 4);
  kid(Math.round(W * 0.74), dangle + 8, 0.14, 1, t % 2, !asleep);
  if (W >= 180) kid(Math.round(W * 0.28), Math.round(H * 0.5), 0.1, -1, t % 2);
  if (W >= 220) kid(Math.round(W * 0.93), Math.round(H * 0.46), 0.1, 1, (t + 1) % 2);

  // something to eat, caught in the web; after a merge it is wrapped
  if (!torn) fly(L.prey, Math.round(W * 0.24), Math.round(H * 0.2), Math.max(0.9, s * 1.2), t, mood === "celebrating");

  // clear a thin gap in the silk and the ground around her, so that she reads as black on white
  const halo = (src: Bits, r: number) => {
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (!src.get(x, y)) continue;
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r) for (const l of [L.web, L.dew, L.leaf]) l.off(x + dx, y + dy);
      }
  };
  halo(L.spider, 2);
  halo(L.young, 1);
  halo(L.prey, 1);

  // render: one braille character for each cell, from the first layer that has a dot in it
  const grid: Array<Array<{ ch: string; tag: Tag | "" }>> = [];
  for (let cy = 0; cy < rows; cy++) {
    const line: Array<{ ch: string; tag: Tag | "" }> = [];
    for (let cx = 0; cx < cols; cx++) {
      let cell = { ch: " ", tag: "" as Tag | "" };
      for (const tag of ORDER) {
        if (o.only && !o.only.includes(tag)) continue;
        let m = 0;
        for (let r = 0; r < 4; r++) for (let c = 0; c < 2; c++) if (L[tag].get(cx * 2 + c, cy * 4 + r)) m |= DOT[r]![c]!;
        if (m) {
          cell = { ch: String.fromCharCode(0x2800 + m), tag };
          break;
        }
      }
      line.push(cell);
    }
    grid.push(line);
  }
  // the prop is plain text, in the upper right
  const put = (x: number, y: number, text: string, tag: Tag) => {
    for (let i = 0; i < text.length; i++) if (y >= 0 && y < rows && x + i >= 0 && x + i < cols) grid[y]![x + i] = { ch: text[i]!, tag };
  };
  if (o.prop?.length) o.prop.forEach((line, i) => put(Math.max(1, cols - 28), 2 + i, line.padEnd(26), "prop"));
  if (asleep) put(Math.round(ox / 2 + 28 * s), Math.max(1, Math.round((ground - 95 * s) / 4)), ["z", " z", "  z", " z"][t % 4]! + " Z", "prop");

  const paint = o.paint ?? ((_t: Tag, s: string) => s);
  return grid.map((line) => {
    let end = line.length;
    while (end > 0 && line[end - 1]!.ch === " ") end--;
    let out = "";
    let run = "";
    let tag: Tag | "" = "";
    const flush = () => {
      if (run) out += tag ? paint(tag, run) : run;
      run = "";
    };
    for (let i = 0; i < end; i++) {
      if (line[i]!.tag !== tag) {
        flush();
        tag = line[i]!.tag;
      }
      run += line[i]!.ch;
    }
    flush();
    return out;
  });
}
