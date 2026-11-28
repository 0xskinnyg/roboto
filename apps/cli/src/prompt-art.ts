/**
 * The art of the bare-`roboto` prompt screen: a mother spider with her spiderlings, in plain ASCII.
 * Three frames (she shifts her legs, the young bob). Every line is at most 80 columns. Pure.
 */

const FRAMES: readonly (readonly string[])[] = [
  [
    String.raw`            /\     ___     /\            `,
    String.raw`           /  \ _.'   '._ /  \           `,
    String.raw`          /  /\/  (o) (o) \/\  \          `,
    String.raw`         /  /  \    ___    /  \  \        `,
    String.raw`        /_ /    '-./vvv\.-'    \ _\       `,
    String.raw`          '    .-(  \_/  )-.    '         `,
    String.raw`              /  '-.___.-'  \             `,
    String.raw`             /_/  /     \  \_\            `,
    String.raw`   .:.  .:.     .:.   .:.  .:.  .:.       `,
    String.raw`   (o)  (o)     (o)   (o)  (o)  (o)       `,
  ],
  [
    String.raw`          _/\_     ___     _/\_          `,
    String.raw`         /    \ _.'   '._ /    \         `,
    String.raw`        /  /\_/  (O) (O) \_/\  \        `,
    String.raw`       /_ /   \    ___    /   \ _\       `,
    String.raw`         '     '-./^^^\.-'     '         `,
    String.raw`            .-.-(  \_/  )-.-.            `,
    String.raw`           /   / '-.___.-' \   \         `,
    String.raw`          /_  /_/    |    \_\  _\        `,
    String.raw`   .:.  .:.     .:.   .:.  .:.  .:.       `,
    String.raw`   (o)  (o)     (o)   (o)  (o)  (o)       `,
  ],
  [
    String.raw`             __     ___     __            `,
    String.raw`          __/  \_.'   '._/  \__           `,
    String.raw`         /  /\_/ (o) (o) \_/\  \          `,
    String.raw`        /_ /   \    ___    /   \ _\       `,
    String.raw`          '    '-./vvv\.-'    '           `,
    String.raw`           .--.-(  \_/  )-.--.            `,
    String.raw`          /  /  '-.___.-'  \  \           `,
    String.raw`         /_ /_/  /     \  \_\ _\          `,
    String.raw`   .:.   .:.    .:.   .:.   .:.  .:.      `,
    String.raw`   (o)   (o)    (o)   (o)   (o)  (o)      `,
  ],
];

/** The frame for step `i` (it wraps). With `animate` false it is always the first frame. */
export function spiderFrame(i: number, opts: { animate: boolean }): readonly string[] {
  const first = FRAMES[0] as readonly string[];
  if (!opts.animate) return first;
  const n = FRAMES.length;
  return FRAMES[((Math.trunc(i) % n) + n) % n] ?? first;
}

export const SPIDER_FRAME_COUNT = FRAMES.length;
