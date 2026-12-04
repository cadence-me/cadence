import { describe, expect, it } from "vitest";

import { AGENTS_MAX_BYTES, brokenCitations, ownedInstructions } from "../scripts/check-agents.mjs";

/** scripts/check-agents.mjs: the size cap and the citation check on AGENTS.md. */
const existing = new Set(["docs", "docs/OPERATIONS.md", "scripts", "STATUS.md", "apps", "apps/desktop"]);
const check = (content) =>
  brokenCitations(content, { pathExists: (file) => existing.has(file), scripts: new Set(["verify"]) });

describe("AGENTS.md citations", () => {
  it("passes paths and scripts that exist", () => {
    expect(check("See `docs/OPERATIONS.md`, `apps/desktop/`, `STATUS.md` and `npm run verify -- --fast`.")).toEqual([]);
  });

  it("reports a missing path and a missing script once each", () => {
    expect(check("`docs/GONE.md` and `docs/GONE.md`, `GONE.md`, `npm run gone`.")).toEqual([
      "docs/GONE.md",
      "GONE.md",
      "npm run gone",
    ]);
  });

  it("does not read slash prose or placeholders as paths", () => {
    expect(check("Use `read/write`, `GET/POST`, `and/or`, `origin/main` and `tests/x.test.ts`.")).toEqual([]);
  });
});

describe("AGENTS.md owned text", () => {
  it("stops before the block that next dev appends", () => {
    const ours = "# AGENTS.md\n\nRules.\n";
    const tool = "\n## This is NOT the Next.js you know\n\nRead `node_modules/next/dist/docs/` and `read/write`.\n";
    expect(ownedInstructions(ours + tool)).toBe(`${ours}`);
    expect(ownedInstructions(ours)).toBe(ours);
    expect(check(ownedInstructions(ours + tool))).toEqual([]);
    expect(AGENTS_MAX_BYTES).toBeLessThanOrEqual(4_000);
  });
});
