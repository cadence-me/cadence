import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

type Platform = {
  applicability: string;
  status: string;
  implementation?: string[];
  evidence?: string[];
  follow_up?: string;
  reason?: string;
};
type Registry = {
  desktop_import_exceptions: Array<{ id: string; desktop_files: string[]; reason: string }>;
  interactions: Array<{ id: string; platforms: Record<string, Platform> }>;
};

const directory = mkdtempSync(join(tmpdir(), "cadence-desktop-parity-"));
const registryText = readFileSync("interaction-registry.json", "utf8");
afterAll(() => rmSync(directory, { recursive: true, force: true }));

let checks = 0;
// Each check writes its own registry file, so checks run concurrently.
function check(mutate?: (registry: Registry) => void, release = false) {
  const registry = JSON.parse(registryText) as Registry;
  mutate?.(registry);
  const file = join(directory, `registry-${checks++}.json`);
  writeFileSync(file, JSON.stringify(registry));
  return new Promise<{ status: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/check-interactions.mjs", "--registry", file, ...(release ? ["--desktop-release"] : [])]);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  });
}

function desktop(registry: Registry): Platform {
  return registry.interactions.find((entry) => entry.id === "INT-TIMELINE-005")!.platforms.desktop;
}

// Each case spawns scripts/check-interactions.mjs (about 0.5 s alone, several at once); under the full
// suite the default 5 s timeout is too short.
describe("desktop interaction parity gate", { timeout: 30_000 }, () => {
  it.concurrent("accepts an explicit planned fixture and blocks desktop release", async () => {
    const planned = (registry: Registry) => {
      const platform = desktop(registry);
      platform.status = "planned";
      platform.follow_up = "docs/TICKETS.md#ticket-111-desktop-tracking-parity";
      delete platform.implementation;
      delete platform.evidence;
    };
    const [baseline, release] = await Promise.all([check(planned), check(planned, true)]);
    expect(baseline.output).toContain("interactions:check passed");
    expect(baseline.status).toBe(0);
    expect(release.status).toBe(1);
    expect(release.output).toContain("INT-TIMELINE-005 desktop is incomplete for desktop release (planned)");
  });

  it.concurrent("rejects missing platforms and unresolved follow-up ticket references", async () => {
    const missing = await check((registry) => {
      delete registry.interactions[0].platforms.mobile;
      desktop(registry).follow_up = "docs/TICKETS.md#ticket-999-no-such-ticket";
    });
    expect(missing.status).toBe(1);
    expect(missing.output).toContain("needs a platform record");
    expect(missing.output).toContain("reference does not resolve");
  });

  it.concurrent("rejects claimed implementation without real desktop code and evidence", async () => {
    const [missing, webOnly, benchOnly, noControl] = await Promise.all([check((registry) => {
      Object.assign(desktop(registry), {
        status: "implemented",
        implementation: ["apps/desktop/src/does-not-exist.tsx"],
        evidence: ["tests/does-not-exist.test.ts"],
      });
    }), check((registry) => {
      Object.assign(desktop(registry), {
        status: "implemented",
        implementation: ["components/timeline/StatusButtons.tsx"],
        evidence: ["scripts/check-interactions.mjs"],
      });
    }, true), check((registry) => {
      for (const interaction of registry.interactions) {
        if (interaction.platforms.desktop.applicability !== "applicable") continue;
        Object.assign(interaction.platforms.desktop, {
          status: "implemented",
          implementation: ["apps/desktop/src/main.tsx"],
          evidence: ["tests/desktop-native-spike.test.ts"],
        });
      }
    }, true), check((registry) => {
      // A real desktop file without a control (a .ts module) is not a cataloged source either.
      Object.assign(desktop(registry), {
        status: "implemented",
        implementation: ["apps/desktop/src/local-actions.ts"],
        evidence: ["tests/desktop-store-contract.test.ts"],
      });
    })]);
    expect(missing.status).toBe(1);
    expect(missing.output).toContain("reference does not exist: apps/desktop/src/does-not-exist.tsx");
    expect(missing.output).toContain("reference does not exist: tests/does-not-exist.test.ts");
    expect(webOnly.status).toBe(1);
    expect(webOnly.output).toContain("needs a desktop implementation reference");
    expect(webOnly.output).toContain("structural checks alone do not prove desktop parity");
    expect(benchOnly.status).toBe(1);
    expect(benchOnly.output).toContain("needs a cataloged desktop source linked to this interaction");
    expect(noControl.status).toBe(1);
    expect(noControl.output).toContain("INT-TIMELINE-005 desktop needs a cataloged desktop source linked to this interaction");
  });

  it.concurrent("rejects a desktop record that cites a desktop screen which does not import the control", async () => {
    const entry = (registry: Registry, id: string) => registry.interactions.find((interaction) => interaction.id === id)!.platforms.desktop;
    const [crossWired, falseClaim, staleException, missingException, crossWiredException] = await Promise.all([
      // The Mac Export screen is cataloged, but it does not import the behavior list that INT-BEHAVIOR-001 renders.
      check((registry) => {
        entry(registry, "INT-BEHAVIOR-001").implementation = ["apps/desktop/src/export-screen.tsx"];
      }),
      // A deferred interaction claimed as implemented by citing an unrelated desktop screen, at release.
      check((registry) => {
        const platform = entry(registry, "INT-AUTH-015");
        delete platform.reason;
        delete platform.follow_up;
        Object.assign(platform, {
          applicability: "applicable",
          status: "implemented",
          implementation: ["apps/desktop/src/export-screen.tsx"],
          evidence: ["tests/prompt-library-ui.test.tsx"],
        });
      }, true),
      check((registry) => {
        registry.desktop_import_exceptions.push({ id: "INT-EXPORT-009", desktop_files: ["apps/desktop/src/export-screen.tsx"], reason: "Not needed." });
      }),
      check((registry) => {
        registry.desktop_import_exceptions = registry.desktop_import_exceptions.filter((exception) => exception.id !== "INT-SETTINGS-004");
      }),
      // An excepted record still may not move to another desktop screen.
      check((registry) => {
        entry(registry, "INT-SETTINGS-004").implementation = ["apps/desktop/src/export-screen.tsx", "components/settings/NotificationPermissionPanel.tsx"];
      }),
    ]);
    expect(crossWired.status).toBe(1);
    expect(crossWired.output).toContain("INT-BEHAVIOR-001 desktop needs its cited apps/desktop files (apps/desktop/src/export-screen.tsx) to reach the control: they import none of the top-level implementation's interactive files");
    expect(falseClaim.status).toBe(1);
    expect(falseClaim.output).toContain("INT-AUTH-015 desktop needs its cited apps/desktop files (apps/desktop/src/export-screen.tsx) to reach the control");
    expect(staleException.status).toBe(1);
    expect(staleException.output).toContain("INT-EXPORT-009 is in desktop_import_exceptions, but the Mac's imports now reach its control.");
    expect(missingException.status).toBe(1);
    expect(missingException.output).toContain("they do not import the desktop record's shared files components/settings/NotificationPermissionPanel.tsx");
    expect(crossWiredException.status).toBe(1);
    expect(crossWiredException.output).toContain("INT-SETTINGS-004 desktop cites apps/desktop/src/export-screen.tsx, but its desktop_import_exceptions entry accepts apps/desktop/src/settings-screen.tsx.");
  });
});
