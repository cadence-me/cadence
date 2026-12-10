// Writes interaction-markers.lock.json: one line per interactive control in
// the product's source, so a pull request shows which control was added or
// removed. scripts/check-interactions.mjs compares the committed lock with a
// fresh scan and names the interactions to re-read; that check needs no Git
// and no codegen run, so it also holds in Dagger and the release preflight.
// describeStale prints the same per-file message when "npm run codegen"
// rewrites the lock or "npm run codegen:check" finds it stale, so the prompt to
// review the tied interactions reaches the person in every command.
import { describeLockDrift, LOCK_PATH, parseLock, renderLock, scanSources, SOURCE_ROOTS } from "../lib/interaction-markers.mjs";

const REGISTRY_PATH = "interaction-registry.json";
/** One scan per codegen pass: generate() runs twice and describeStale once more on the same ctx. */
const scans = new WeakMap();
const scan = (ctx) => {
  if (!scans.has(ctx)) scans.set(ctx, scanSources(ctx));
  return scans.get(ctx);
};

export const generator = {
  name: "interaction-markers",
  description: "interaction-markers.lock.json: one line per interactive control",
  sources: [...SOURCE_ROOTS.map((root) => `${root}/**/*.{tsx,astro,js}`), "scripts/lib/interaction-markers.mjs"],
  generate(ctx) {
    return { outputs: [{ path: LOCK_PATH, content: renderLock(scan(ctx).files) }] };
  },
  verify(ctx) {
    return scan(ctx).problems;
  },
  describeStale(ctx) {
    let registry = null;
    try {
      registry = JSON.parse(ctx.read(REGISTRY_PATH) ?? "null");
    } catch {
      registry = null;
    }
    const lock = parseLock(ctx.read(LOCK_PATH) ?? "") ?? new Map();
    const messages = describeLockDrift({
      lock,
      files: scan(ctx).files,
      interactions: Array.isArray(registry?.interactions) ? registry.interactions : [],
      exclusions: Array.isArray(registry?.source_exclusions) ? registry.source_exclusions : [],
      // In a write run the lock is already rewritten; only the commit is left.
      ...(ctx.check ? {} : { afterReview: `commit ${LOCK_PATH}, which "npm run codegen" just rewrote` }),
    });
    return messages.length > 0 ? messages : ["The controls are unchanged; only the lock's layout differs."];
  },
};
