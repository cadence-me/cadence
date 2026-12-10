/**
 * Seeded random source for the sync chaos simulator. Every random choice in a scenario,
 * including each identifier `crypto.randomUUID()` hands out, comes from one of these, so
 * a seed replays the same schedule of edits, faults and syncs.
 */
export type Prng = {
  /** A float in [0, 1). */
  next: () => number;
  /** An integer in [0, bound). */
  int: (bound: number) => number;
  /** An integer in [low, high], both included. */
  between: (low: number, high: number) => number;
  chance: (probability: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
  /** An item chosen in proportion to its weight. */
  weighted: <T>(items: readonly (readonly [T, number])[]) => T;
  shuffle: <T>(items: readonly T[]) => T[];
  uuid: () => `${string}-${string}-${string}-${string}-${string}`;
  /** An independent stream, so adding a draw in one part of a scenario leaves the rest unchanged. */
  fork: (label: string) => Prng;
};

function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

export function createPrng(seed: number | string): Prng {
  const label = String(seed);
  // sfc32, seeded from four independent hashes of the label.
  let a = hash(`a:${label}`), b = hash(`b:${label}`), c = hash(`c:${label}`), d = hash(`d:${label}`);
  const word = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const sum = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + sum) | 0;
    return sum >>> 0;
  };
  for (let warm = 0; warm < 16; warm += 1) word();
  const next = () => word() / 0x1_0000_0000;
  const int = (bound: number) => {
    if (!Number.isInteger(bound) || bound <= 0) throw new Error(`The random bound ${bound} is invalid.`);
    return Math.floor(next() * bound);
  };
  const hex = (length: number) => Array.from({ length }, () => int(16).toString(16)).join("");
  return {
    next,
    int,
    between: (low, high) => low + int(high - low + 1),
    chance: (probability) => next() < probability,
    pick: (items) => {
      if (!items.length) throw new Error("Cannot pick from an empty list.");
      return items[int(items.length)]!;
    },
    weighted: (items) => {
      const total = items.reduce((sum, [, weight]) => sum + weight, 0);
      if (total <= 0) throw new Error("Weighted choice needs a positive total weight.");
      let remaining = next() * total;
      for (const [item, weight] of items) {
        remaining -= weight;
        if (remaining < 0) return item;
      }
      return items[items.length - 1]![0];
    },
    shuffle: (items) => {
      const result = [...items];
      for (let index = result.length - 1; index > 0; index -= 1) {
        const other = int(index + 1);
        [result[index], result[other]] = [result[other]!, result[index]!];
      }
      return result;
    },
    uuid: () => `${hex(8)}-${hex(4)}-4${hex(3)}-${"89ab"[int(4)]}${hex(3)}-${hex(12)}`,
    fork: (name) => createPrng(`${label}/${name}`),
  };
}
