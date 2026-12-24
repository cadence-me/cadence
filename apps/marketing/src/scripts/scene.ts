// Geometry for the code-drawn lines around the two horse illustrations.
// The Astro components use it to draw the resting state at build time, and the
// homepage script uses it to move the dots, waves and bars with scroll. The
// horses themselves are separate image layers and never move.

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Hero arc: fitted to the original drawing (850 x 620 canvas). */
export const heroArc = { cx: 359.8, cy: 299.8, r: 264.9, from: 171, to: -28, dotAt: -35.6, dotTravel: -118 };

export function pointOnCircle(cx: number, cy: number, r: number, deg: number): [number, number] {
  return [cx + r * Math.cos(rad(deg)), cy + r * Math.sin(rad(deg))];
}

/** Hero dot position for scroll progress t in [0, 1]. */
export function heroDot(t: number): [number, number] {
  return pointOnCircle(heroArc.cx, heroArc.cy, heroArc.r, heroArc.dotAt + t * heroArc.dotTravel);
}

export const heroBars: ReadonlyArray<readonly [number, number]> = [
  [100, 3], [121, 8], [143, 6], [165, 8], [186, 10], [207, 12], [228, 15], [249, 16], [271, 20], [293, 25],
  [315, 32], [338, 44], [361, 58], [384, 72], [407, 90], [429, 8], [450, 8], [471, 10], [493, 8],
];

/** Closing scene (2000 x 667 canvas). */
export type Wave = { base: number; amp: number; length: number; phase: number; speed: number; front: boolean; faint: boolean };

export const closingWaves: ReadonlyArray<Wave> = [
  { base: 495, amp: 62, length: 900, phase: 0.2, speed: 1.0, front: false, faint: false },
  { base: 500, amp: 48, length: 760, phase: 2.6, speed: -0.8, front: false, faint: false },
  { base: 488, amp: 30, length: 1150, phase: 1.2, speed: 0.6, front: false, faint: true },
  { base: 505, amp: 40, length: 640, phase: 4.0, speed: 0.9, front: true, faint: true },
  { base: 470, amp: 70, length: 1400, phase: 3.1, speed: -0.5, front: false, faint: false },
  { base: 520, amp: 22, length: 520, phase: 5.2, speed: 1.2, front: true, faint: true },
];

export function waveY(wave: Wave, shift: number, x: number): number {
  const envelope = 0.8 + 0.2 * Math.cos(((x - 1000) / 1000) * Math.PI);
  return wave.base + wave.amp * envelope * Math.sin((x / wave.length) * 2 * Math.PI + wave.phase + shift * wave.speed) + (x - 1000) * 0.012;
}

export function wavePath(wave: Wave, shift: number, from = 0, to = 2000, step = 12): string {
  let d = "";
  for (let x = from; x <= to; x += step) d += `${d ? "L" : "M"}${x} ${waveY(wave, shift, x).toFixed(1)}`;
  return d;
}

/** Dots that ride a wave: x, wave index, colour token, radius. */
export const closingDots: ReadonlyArray<{ x: number; wave: number; tone: "blue" | "rust"; r: number }> = [
  { x: 160, wave: 0, tone: "rust", r: 4 },
  { x: 428, wave: 1, tone: "blue", r: 4.5 },
  { x: 657, wave: 0, tone: "blue", r: 4 },
  { x: 1770, wave: 1, tone: "rust", r: 4 },
  { x: 1935, wave: 4, tone: "blue", r: 4.5 },
];

export const closingArc = { cx: 1150, cy: 330, r: 290 };

export const closingBars: ReadonlyArray<readonly [number, number]> = [
  [1072, 10], [1099, 13], [1125, 17], [1152, 22], [1179, 30], [1205, 39], [1229, 54], [1252, 57], [1275, 58], [1301, 6], [1326, 5], [1377, 6],
];

/** Everything that depends on scroll progress p in [0, 1]. p = 0.5 is the resting state. */
export function closingState(p: number) {
  const shift = (p - 0.5) * 1.6;
  return {
    waves: closingWaves.map((wave) => wavePath(wave, shift)),
    dots: closingDots.map((dot) => {
      const x = dot.x + (p - 0.5) * 60 * (dot.wave % 2 ? 1 : -1);
      return [x, waveY(closingWaves[dot.wave], shift, x)] as [number, number];
    }),
    arcDots: [
      pointOnCircle(closingArc.cx, closingArc.cy, closingArc.r, -127 + p * 26),
      pointOnCircle(closingArc.cx, closingArc.cy, closingArc.r, -38 - p * 22),
    ] as [[number, number], [number, number]],
    bars: closingBars.map(([x, h], i) => {
      const k = Math.max(0.15, Math.min(1, ((p * 1.9 - 0.25) * 12) / (i + 4)));
      return `M${x} 600V${(600 - h * k).toFixed(1)}`;
    }),
  };
}
