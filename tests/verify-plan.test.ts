import { describe, expect, it } from "vitest";

import { planVerify } from "../scripts/verify.mjs";

/** scripts/verify.mjs: which steps a change runs. */
const ran = (changed: string[] | null, fast = false) =>
  planVerify({ changed, fast })
    .filter((step) => step.skip === null)
    .map((step) => step.name);

describe("verify plan", () => {
  it("runs each check once for a shared code change", () => {
    const steps = ran(["components/Button.tsx"]);
    expect(steps).toEqual([
      "codegen:check",
      "agents:check",
      "map:check",
      "resolvers:check",
      "migrations:check",
      "changes:check",
      "lint",
      "typecheck",
      "test",
      "build",
      "desktop:build",
    ]);
  });

  it("typechecks the Mac app under --fast, where its build is skipped", () => {
    expect(ran(["components/Button.tsx"], true)).toContain("desktop:typecheck");
    expect(ran(["components/Button.tsx"], true)).not.toContain("desktop:build");
  });

  it("skips lint, tests and builds for a docs-only change, as CI does", () => {
    expect(ran(["docs/UI_SPEC.md", "STATUS.md"])).toEqual([
      "codegen:check",
      "agents:check",
      "map:check",
      "resolvers:check",
      "migrations:check",
      "changes:check",
      "typecheck",
    ]);
  });

  it("runs everything when a changed document is one that tests read, or Git cannot say", () => {
    expect(ran(["docs/TICKETS.md"])).toContain("test");
    expect(ran(null)).toContain("test");
    expect(ran([])).toContain("test");
  });

  it("runs the web-client runner tests only when the runner changes", () => {
    expect(ran(["scripts/acceptance/web-client.mjs"], true)).toContain("test:web-client");
    expect(ran(["scripts/mcp-session-broker.mjs"])).toContain("test:web-client");
    expect(ran(["components/Button.tsx"])).not.toContain("test:web-client");
    expect(ran(null)).not.toContain("test:web-client");
  });
});
