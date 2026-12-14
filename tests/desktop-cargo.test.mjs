import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILD_IMAGE_COMMAND, chooseMode, containerArgs, IMAGE, MANIFEST, withManifest } from "../scripts/desktop-cargo.mjs";
import { parseLinks, prepareLegacyZoneinfo, PROBE_ZONE, withLegacyZoneinfo } from "../scripts/legacy-zoneinfo.mjs";

// The Linux cargo wrapper and the legacy zone names for the desktop contract harness
// (Ticket 400). Neither check runs cargo or Docker.
describe("desktop cargo wrapper", () => {
  it("keeps macOS and capable Linux hosts on their own cargo and sends the rest to the image", () => {
    expect(chooseMode({ platform: "darwin", hasCargo: true, hasLinuxLibraries: false })).toBe("native");
    expect(chooseMode({ platform: "linux", hasCargo: true, hasLinuxLibraries: true })).toBe("native");
    expect(chooseMode({ platform: "linux", hasCargo: true, hasLinuxLibraries: false })).toBe("container");
    expect(chooseMode({ platform: "linux", hasCargo: false, hasLinuxLibraries: true })).toBe("container");
    expect(chooseMode({ platform: "darwin", requested: "container", hasCargo: true })).toBe("container");
    expect(() => chooseMode({ platform: "linux", requested: "docker" })).toThrow("must be native, container or auto");
  });

  it("adds the crate's manifest only when none is named", () => {
    expect(withManifest(["test", "--lib"], "/repo")).toEqual(["test", "--manifest-path", path.join("/repo", MANIFEST), "--lib"]);
    expect(withManifest(["build", "--manifest-path", "x/Cargo.toml"], "/repo")).toEqual(["build", "--manifest-path", "x/Cargo.toml"]);
    expect(withManifest(["build", "--manifest-path=x/Cargo.toml"], "/repo")).toEqual(["build", "--manifest-path=x/Cargo.toml"]);
    expect(withManifest(["--version"], "/repo")).toEqual(["--version"]);
  });

  it("runs as the caller with the repository at its own path and cargo's cache outside it", () => {
    const args = containerArgs({ args: ["test", "--lib"], repoRoot: "/w/repo", cwd: "/w/repo", cargoHome: "/c/cargo-home", uid: 1000, gid: 1000 });
    expect(args).toEqual(expect.arrayContaining(["--user", "1000:1000", "--volume", "/w/repo:/w/repo", "--volume", "/c/cargo-home:/cargo-home", "--workdir", "/w/repo"]));
    expect(args.slice(-4)).toEqual([IMAGE, "cargo", "test", "--lib"]);
    expect(args).not.toContain("-t");
    expect(args.join(" ")).not.toContain("CARGO_TARGET_DIR");
    expect(() => containerArgs({ args: [], repoRoot: "/w/repo", cwd: "/w", cargoHome: "/c", uid: 1, gid: 1 })).toThrow("inside /w/repo");
  });

  it("names the command that builds a missing image from the checked-in Dockerfile", () => {
    expect(BUILD_IMAGE_COMMAND).toBe(`docker build -t ${IMAGE} -f scripts/desktop-cargo.Dockerfile scripts`);
    expect(fs.readFileSync("scripts/desktop-cargo.Dockerfile", "utf8")).toContain("rustup toolchain install 1.100.1");
  });
});

describe("legacy zone names", () => {
  const dirs = [];
  const temp = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-zoneinfo-")); dirs.push(dir); return dir; };
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

  function systemWithout() {
    const system = temp();
    fs.mkdirSync(path.join(system, "Asia"));
    fs.writeFileSync(path.join(system, "Asia", "Kolkata"), "TZif-kolkata");
    fs.writeFileSync(path.join(system, "tzdata.zi"), "# version 2026a\nL Asia/Kolkata Asia/Calcutta\nL Asia/Calcutta Asia/Old_Calcutta\nL Asia/Kolkata ../escape\n");
    return system;
  }

  it("reads link lines", () => {
    expect(parseLinks("# version\nZ Asia/Kolkata 5:30 - IST\nL Asia/Kolkata Asia/Calcutta\n")).toEqual([["Asia/Kolkata", "Asia/Calcutta"]]);
  });

  it("leaves the environment alone when the zoneinfo already has the legacy names", () => {
    const system = systemWithout();
    fs.writeFileSync(path.join(system, "Asia", "Calcutta"), "TZif-kolkata");
    expect(prepareLegacyZoneinfo({ env: {}, systemDir: system, outDir: path.join(temp(), "out") })).toBeNull();
    expect(withLegacyZoneinfo({ A: "1" }, { systemDir: system, outDir: path.join(temp(), "out") })).toEqual({ A: "1" });
  });

  it("builds a copy with every link, chained links included, and reuses it", () => {
    const system = systemWithout();
    const outDir = path.join(temp(), "zoneinfo");
    expect(prepareLegacyZoneinfo({ env: {}, systemDir: system, outDir })).toBe(outDir);
    expect(fs.readFileSync(path.join(outDir, PROBE_ZONE), "utf8")).toBe("TZif-kolkata");
    expect(fs.readFileSync(path.join(outDir, "Asia", "Old_Calcutta"), "utf8")).toBe("TZif-kolkata");
    expect(fs.existsSync(path.join(path.dirname(outDir), "escape"))).toBe(false);
    const built = fs.statSync(path.join(outDir, PROBE_ZONE)).mtimeMs;
    expect(withLegacyZoneinfo({}, { systemDir: system, outDir }).TZDIR).toBe(outDir);
    expect(fs.statSync(path.join(outDir, PROBE_ZONE)).mtimeMs).toBe(built);
  });

  it("says what to install when the system zoneinfo cannot supply the names", () => {
    const system = temp();
    expect(() => prepareLegacyZoneinfo({ env: {}, systemDir: system, outDir: path.join(temp(), "out") })).toThrow("Install tzdata");
  });
});
