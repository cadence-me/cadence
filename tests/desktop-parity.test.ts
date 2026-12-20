import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkInteractions, scanWorkingTree, type InteractionSources } from "../scripts/check-interactions.mjs";

type Platform = {
  applicability: string;
  status: string;
  implementation?: string[];
  evidence?: string[];
  follow_up?: string;
  reason?: string;
};
type Registry = {
  interactions: Array<{ id: string; implementation?: string[]; platforms: Record<string, Platform> }>;
};

const directory = mkdtempSync(join(tmpdir(), "cadence-desktop-parity-"));
const registryText = readFileSync("interaction-registry.json", "utf8");
afterAll(() => rmSync(directory, { recursive: true, force: true }));

// No case edits a source file, so every in-process check reuses one scan of the working tree.
let sources: InteractionSources;
beforeAll(() => {
  sources = scanWorkingTree();
});

let checks = 0;
function registryFile(mutate?: (registry: Registry) => void) {
  const registry = JSON.parse(registryText) as Registry;
  mutate?.(registry);
  const file = join(directory, `registry-${checks++}.json`);
  writeFileSync(file, JSON.stringify(registry));
  return file;
}

/** scripts/check-interactions.mjs --registry <mutated copy> [--desktop-release], run in process. */
function check(mutate?: (registry: Registry) => void, release = false) {
  return checkInteractions({ registryPath: registryFile(mutate), desktopRelease: release, sources });
}

/** The command itself, for its argument parsing, output streams and exit code. */
function command(args: string[]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/check-interactions.mjs", ...args]);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function desktop(registry: Registry): Platform {
  return registry.interactions.find((entry) => entry.id === "INT-TIMELINE-005")!.platforms.desktop;
}

function planned(registry: Registry) {
  const platform = desktop(registry);
  platform.status = "planned";
  platform.follow_up = "docs/TICKETS.md#ticket-111-desktop-tracking-parity";
  delete platform.implementation;
  delete platform.evidence;
}

describe("desktop interaction parity gate", () => {
  it("accepts an explicit planned fixture and blocks desktop release", () => {
    const [baseline, release] = [check(planned), check(planned, true)];
    expect(baseline.output).toContain("interactions:check passed");
    expect(baseline.status).toBe(0);
    expect(release.status).toBe(1);
    expect(release.output).toContain("INT-TIMELINE-005 desktop is incomplete for desktop release (planned)");
  });

  it("rejects missing platforms and unresolved follow-up ticket references", () => {
    const missing = check((registry) => {
      delete registry.interactions[0].platforms.mobile;
      desktop(registry).follow_up = "docs/TICKETS.md#ticket-999-no-such-ticket";
    });
    expect(missing.status).toBe(1);
    expect(missing.output).toContain("needs a platform record");
    expect(missing.output).toContain("reference does not resolve");
  });

  it("rejects claimed implementation without real desktop code and evidence", () => {
    const [missing, webOnly, benchOnly, noControl] = [check((registry) => {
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
    })];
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

  it("rejects a desktop record that cites a desktop screen which does not import the control", () => {
    const entry = (registry: Registry, id: string) => registry.interactions.find((interaction) => interaction.id === id)!.platforms.desktop;
    const [crossWired, falseClaim, unrenderedPanel, slotOnly] = [
      // The Mac data settings module is cataloged, but it does not import the behavior list that INT-BEHAVIOR-001 renders.
      check((registry) => {
        entry(registry, "INT-BEHAVIOR-001").implementation = ["apps/desktop/src/settings-screen.tsx"];
      }),
      // A deferred interaction claimed as implemented by citing an unrelated desktop screen, at release.
      check((registry) => {
        const platform = entry(registry, "INT-AUTH-015");
        delete platform.reason;
        delete platform.follow_up;
        Object.assign(platform, {
          applicability: "applicable",
          status: "implemented",
          implementation: ["apps/desktop/src/settings-screen.tsx"],
          evidence: ["tests/export-panel-ui.test.tsx"],
        });
      }, true),
      // The Mac's notification controls live in settings-screen.tsx; it never renders the web NotificationPermissionPanel.
      check((registry) => {
        entry(registry, "INT-SETTINGS-004").implementation!.push("components/settings/NotificationPermissionPanel.tsx");
      }),
      // settings-screen.tsx only hosts the categoryControls slot; product.tsx renders CategoryPanel into it.
      check((registry) => {
        const platform = entry(registry, "INT-SETTINGS-010");
        platform.implementation = platform.implementation!.filter((file) => file !== "apps/desktop/src/product.tsx");
      }),
    ];
    expect(crossWired.status).toBe(1);
    expect(crossWired.output).toContain("INT-BEHAVIOR-001 desktop needs its cited apps/desktop files (apps/desktop/src/settings-screen.tsx) to reach the control: they import none of the top-level implementation's interactive files");
    expect(falseClaim.status).toBe(1);
    expect(falseClaim.output).toContain("INT-AUTH-015 desktop needs its cited apps/desktop files (apps/desktop/src/settings-screen.tsx) to reach the control");
    expect(unrenderedPanel.status).toBe(1);
    expect(unrenderedPanel.output).toContain("INT-SETTINGS-004 desktop needs its cited apps/desktop files (apps/desktop/src/settings-screen.tsx) to reach the control: they do not import the desktop record's shared files components/settings/NotificationPermissionPanel.tsx");
    expect(slotOnly.status).toBe(1);
    expect(slotOnly.output).toContain("INT-SETTINGS-010 desktop needs its cited apps/desktop files (apps/desktop/src/settings-screen.tsx) to reach the control");
  });

  it("does not count a type-only import, and records the self-cited desktop file as a known pass", () => {
    const interaction = (registry: Registry, id: string) => registry.interactions.find((entry) => entry.id === id)!;
    const [typeOnly, typeOnlyShared, selfCited] = [
      // onboarding-guide.tsx imports only the DesktopScreen type from desktop-app.tsx, where the account row lives.
      check((registry) => {
        interaction(registry, "INT-SHELL-003").platforms.desktop.implementation = ["apps/desktop/src/onboarding-guide.tsx"];
      }),
      // product.tsx imports only the NoteShortcutAction type from NoteShortcutControls.tsx; the Mac renders none of its controls.
      check((registry) => {
        interaction(registry, "INT-BEHAVIOR-029").platforms.desktop.implementation!.push("components/note-shortcuts/NoteShortcutControls.tsx#NoteShortcutSettings");
      }),
      // Known limit: an apps/desktop file cited in both lists witnesses itself, so this wrong claim passes.
      // The docs tell an agent to add a Mac file to the top-level list only when it renders the control.
      check((registry) => {
        const entry = interaction(registry, "INT-BEHAVIOR-001");
        entry.platforms.desktop.implementation = ["apps/desktop/src/settings-screen.tsx"];
        entry.implementation!.push("apps/desktop/src/settings-screen.tsx");
      }),
    ];
    expect(typeOnly.status).toBe(1);
    expect(typeOnly.output).toContain("INT-SHELL-003 desktop needs its cited apps/desktop files (apps/desktop/src/onboarding-guide.tsx) to reach the control: they import none of the top-level implementation's interactive files");
    expect(typeOnlyShared.status).toBe(1);
    expect(typeOnlyShared.output).toContain("INT-BEHAVIOR-029 desktop needs its cited apps/desktop files (apps/desktop/src/product.tsx) to reach the control: they do not import the desktop record's shared files components/note-shortcuts/NoteShortcutControls.tsx");
    expect(selfCited.status).toBe(0);
    expect(selfCited.output).toContain("interactions:check passed");
  });
});

// One spawn per case, run one after another: the command prints exactly what checkInteractions returns.
describe("desktop interaction parity command", () => {
  it("--desktop-release passes the working tree on stdout with exit code 0", async () => {
    const result = await command(["--desktop-release"]);
    expect(result).toEqual({ status: 0, stdout: checkInteractions({ desktopRelease: true, sources }).output, stderr: "" });
    expect(result.stdout).toContain("interactions:check passed");
  });

  it("--registry passes a planned desktop record", async () => {
    const file = registryFile(planned);
    const result = await command(["--registry", file]);
    expect(result).toEqual({ status: 0, stdout: checkInteractions({ registryPath: file, sources }).output, stderr: "" });
    expect(result.stdout).toContain("interactions:check passed");
  });

  it("--registry with --desktop-release blocks a planned desktop record on stderr with exit code 1", async () => {
    const file = registryFile(planned);
    const result = await command(["--registry", file, "--desktop-release"]);
    expect(result).toEqual({ status: 1, stdout: "", stderr: checkInteractions({ registryPath: file, desktopRelease: true, sources }).output });
    expect(result.stderr).toContain("INT-TIMELINE-005 desktop is incomplete for desktop release (planned)");
  });
});
