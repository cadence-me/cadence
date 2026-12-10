// Writes interaction-markers.lock.json: one line per interactive control in
// the product's source, so a pull request shows which control was added or
// removed. scripts/check-interactions.mjs compares the committed lock with a
// fresh scan and names the interactions to re-read; that check needs no Git
// and no codegen run, so it also holds in Dagger and the release preflight.
import { LOCK_PATH, renderLock, scanSources, SOURCE_ROOTS } from "../lib/interaction-markers.mjs";

export const generator = {
  name: "interaction-markers",
  description: "interaction-markers.lock.json: one line per control that names no interaction in source",
  sources: [...SOURCE_ROOTS.map((root) => `${root}/**/*.{tsx,astro,js}`), "scripts/lib/interaction-markers.mjs"],
  generate(ctx) {
    return { outputs: [{ path: LOCK_PATH, content: renderLock(scanSources(ctx).files) }] };
  },
  verify(ctx) {
    return scanSources(ctx).problems;
  },
};
