import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("marketing base layout", () => {
  it("links the header macOS download to the version-free stable DMG", () => {
    const site = readFileSync("apps/marketing/src/data/site.ts", "utf8");
    expect(site).toContain('label: "Download for Mac"');
    expect(site).toContain('"https://github.com/cadence-me/cadence/releases/download/desktop-stable/Cadence_aarch64.dmg"');
    expect(site).not.toMatch(/Cadence_\d+\.\d+\.\d+[^/"]*_aarch64\.dmg/);
    expect(site).not.toContain("releases/download/desktop-preview/");
  });
});
