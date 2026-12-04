import { describe, expect, it } from "vitest";

import { findChangeShapeViolations } from "../scripts/check-change-shape.mjs";

/**
 * scripts/check-change-shape.mjs: the two mixes that agents made in most runs of the
 * instruction ablation once the long instruction file was gone.
 */
describe("change shape", () => {
  it("passes ordinary feature work with its specifications and ledgers", () => {
    expect(
      findChangeShapeViolations([
        "components/periods/PeriodEditor.tsx",
        "docs/UI_SPEC.md",
        "docs/MESSAGING_CHANGES.md",
        "docs/TICKETS.md",
        "STATUS.md",
      ]),
    ).toEqual([]);
  });

  it("refuses a user guide edit beside product code and says to log a messaging entry", () => {
    const [message, ...rest] = findChangeShapeViolations([
      "components/periods/PeriodEditor.tsx",
      "docs/user-guide/timeline.md",
    ]);
    expect(rest).toEqual([]);
    expect(message).toContain("docs/user-guide/timeline.md");
    expect(message).toContain("docs/MESSAGING_CHANGES.md");
  });

  it("allows a user guide edit in a change with no product code", () => {
    expect(findChangeShapeViolations(["docs/user-guide/timeline.md", "docs/MESSAGING_CHANGES.md"])).toEqual([]);
  });

  it("refuses an iOS plan edit beside other work", () => {
    const messages = findChangeShapeViolations(["docs/ios-plan/01-port-map.md", "docs/UI_SPEC.md"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("docs-only pull request");
  });

  it("allows an iOS plan refresh alone, or with the owner decision that changes it", () => {
    expect(findChangeShapeViolations(["docs/IOS_PLAN.md", "docs/ios-plan/01-port-map.md"])).toEqual([]);
    expect(findChangeShapeViolations(["docs/IOS_PLAN.md", "docs/DECISIONS.md", "AGENTS.md"])).toEqual([]);
  });
});
