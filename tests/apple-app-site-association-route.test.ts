import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/.well-known/apple-app-site-association/route";
import { config as proxyConfig } from "@/proxy";

const PATH = "/.well-known/apple-app-site-association";

describe("Apple App Site Association (Ticket 409)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["both unset", undefined, undefined],
    ["team ID unset", undefined, "app.cadence.ios"],
    ["bundle ID unset", "HK26VT477G", undefined],
    ["both blank", "", ""],
  ])("returns an uncached empty 404 when %s", async (_label, teamId, bundleId) => {
    vi.stubEnv("APPLE_IOS_TEAM_ID", teamId);
    vi.stubEnv("APPLE_IOS_BUNDLE_ID", bundleId);
    const response = GET();

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
  });

  it.each([
    ["a lowercase team ID", "hk26vt477g", "app.cadence.ios"],
    ["a short team ID", "HK26VT477", "app.cadence.ios"],
    ["a team ID with punctuation", "HK26VT47-G", "app.cadence.ios"],
    ["a single-label bundle ID", "HK26VT477G", "cadence"],
    ["a bundle ID with a space", "HK26VT477G", "app.cadence ios"],
    ["a bundle ID with a trailing dot", "HK26VT477G", "app.cadence."],
    ["a bundle ID that injects JSON", "HK26VT477G", 'app.cadence.ios"],"x":["'],
  ])("returns 404 for %s", (_label, teamId, bundleId) => {
    vi.stubEnv("APPLE_IOS_TEAM_ID", teamId);
    vi.stubEnv("APPLE_IOS_BUNDLE_ID", bundleId);

    expect(GET().status).toBe(404);
  });

  it("serves the association document as cacheable JSON when both are set", async () => {
    vi.stubEnv("APPLE_IOS_TEAM_ID", "HK26VT477G");
    vi.stubEnv("APPLE_IOS_BUNDLE_ID", "app.cadence.ios");
    const response = GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.json()).toEqual({
      applinks: {
        details: [
          {
            appIDs: ["HK26VT477G.app.cadence.ios"],
            components: [{ "/": "/login/confirm", "?": { token_hash: "?*" }, comment: "Emailed sign-in link" }],
          },
        ],
      },
      webcredentials: { apps: ["HK26VT477G.app.cadence.ios"] },
    });
  });

  it("follows a replaced Team ID and trims pasted whitespace", async () => {
    vi.stubEnv("APPLE_IOS_TEAM_ID", " ABCDE12345\n");
    vi.stubEnv("APPLE_IOS_BUNDLE_ID", "app.cadence.ios\n");
    const body = await GET().json();

    expect(body.webcredentials.apps).toEqual(["ABCDE12345.app.cadence.ios"]);
    expect(body.applinks.details[0].appIDs).toEqual(["ABCDE12345.app.cadence.ios"]);
  });

  it("stays outside the session proxy so Apple's CDN reaches it without a redirect", () => {
    const matches = (pattern: string) =>
      pattern.endsWith("/:path*") ? PATH.startsWith(pattern.slice(0, -"/:path*".length)) : PATH === pattern;

    expect(proxyConfig.matcher.filter(matches)).toEqual([]);
  });
});
