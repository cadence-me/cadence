/**
 * Locale-independent string order and case folding for core (Ticket 401).
 *
 * Core runs in hosts whose default locale is the person's (a browser, the Mac web view, a phone's
 * JavaScript engine). A bare `localeCompare`, `toLocaleLowerCase` or `toLocaleUpperCase` reads that
 * default, so Lithuanian, Turkish or Danish hosts would reorder titles, fold case differently and
 * change fingerprints. `npm run core:check` rejects the bare forms; use these helpers instead.
 *
 * - `compareCodePoints`: ids, timestamps, dates, enum-like keys, refs, object keys, and anything that
 *   feeds a fingerprint, a persisted or synced order, or a database-order parity rule. Unicode
 *   code-point order, which equals UTF-8 byte order: PostgreSQL `COLLATE "C"`, SQLite `BINARY` and
 *   Rust `str` ordering. It differs from JavaScript's `<` only for characters outside the Basic
 *   Multilingual Plane, which `<` orders by UTF-16 code unit.
 * - `compareDisplayText`: orderings a person sees (Behavior titles, category names, summary lines).
 *   A fixed `en-US` collator, which is what every existing output was produced and pinned with.
 * - `comparePinnedEnglishOrder`: the same fixed `en-US` collator, for the few canonical orders that
 *   feed a stored fingerprint or a persisted JSON shape and were first computed with an English host's
 *   `localeCompare`. Code-point order would change them for real data (`README.md` before
 *   `manifest.json`, camelCase keys such as `scheduledForUtc` and `scheduleExternalId`), so they keep
 *   English collation. New canonical orders use `compareCodePoints`.
 * - `foldCase`: case-insensitive matching keys. Locale-independent Unicode lowercasing, the same
 *   result `toLocaleLowerCase()` gave on an English host.
 */

const DISPLAY_LOCALE = "en-US";
const displayCollator = new Intl.Collator(DISPLAY_LOCALE);

/** Unicode code-point order: negative, zero or positive, like `localeCompare`. */
export function compareCodePoints(left: string, right: string): number {
  if (left === right) return 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftUnit = left.charCodeAt(index);
    const rightUnit = right.charCodeAt(index);
    if (leftUnit !== rightUnit) return codePointRank(leftUnit) - codePointRank(rightUnit);
  }
  return left.length - right.length;
}

/**
 * At the first differing UTF-16 code unit, surrogates (U+D800–U+DFFF, which encode U+10000 and above)
 * must sort after U+E000–U+FFFF. Shifting the two ranges gives code-point order without decoding.
 */
function codePointRank(unit: number): number {
  if (unit >= 0xd800 && unit <= 0xdfff) return unit + 0x2000;
  if (unit >= 0xe000) return unit - 0x800;
  return unit;
}

/** Display order for text a person reads, with a fixed locale rather than the host default. */
export function compareDisplayText(left: string, right: string): number {
  return displayCollator.compare(left, right);
}

/**
 * English collation for an existing fingerprint or persisted canonical order. See the file comment:
 * do not use it for new orders.
 */
export function comparePinnedEnglishOrder(left: string, right: string): number {
  return displayCollator.compare(left, right);
}

/** Locale-independent lowercase for case-insensitive matching keys. */
export function foldCase(value: string): string {
  return value.toLowerCase();
}
