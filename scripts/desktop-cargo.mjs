#!/usr/bin/env node
// Runs cargo for apps/desktop/src-tauri (Ticket 400), the root of the Cargo workspace that also
// holds crates/cadence-local-store and crates/cadence-local-store-ffi (Ticket 407; add
// --workspace to reach them, as npm run desktop:native:test does). On macOS, or on Linux with cargo and
// the Tauri system libraries, it runs the host's cargo unchanged. Otherwise it runs the same
// cargo command in the Rust image described by scripts/desktop-cargo.Dockerfile, as the
// calling user, with no sudo:
//
//   npm run desktop:cargo -- test --lib
//   npm run desktop:cargo -- build --features contract-harness --bin local-store-contract
//
// Without --manifest-path the crate's manifest is added. In the container the repository is
// mounted at its own path, so the build lands where a host build would
// (apps/desktop/src-tauri/target, ignored by git) and the contract tests find the binary.
// Cargo's registry and git caches live outside the repository in
// ~/.cache/cadence-desktop-cargo/cargo-home.
//
// CADENCE_DESKTOP_CARGO=native|container forces a mode; the default is auto.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const IMAGE = "cadence-native-dependency-audit:1.100.1";
export const MANIFEST = "apps/desktop/src-tauri/Cargo.toml";
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The pkg-config modules the Tauri crates link against on Linux. */
export const LINUX_LIBRARIES = Object.freeze(["webkit2gtk-4.1", "javascriptcoregtk-4.1", "libsoup-3.0"]);
export const BUILD_IMAGE_COMMAND = `docker build -t ${IMAGE} -f scripts/desktop-cargo.Dockerfile scripts`;

/** Which way cargo runs here: "native" or "container". Throws on a mode it does not know. */
export function chooseMode({ platform, requested = "", hasCargo, hasLinuxLibraries }) {
  const mode = requested || "auto";
  if (mode === "native" || mode === "container") return mode;
  if (mode !== "auto") throw new Error(`CADENCE_DESKTOP_CARGO must be native, container or auto, not ${mode}.`);
  if (platform === "darwin") return "native";
  return hasCargo && hasLinuxLibraries ? "native" : "container";
}

/** The cargo arguments, with the crate's manifest added when none is named. */
export function withManifest(args, repoRoot = REPO_ROOT) {
  if (args.some((arg) => arg === "--manifest-path" || arg.startsWith("--manifest-path="))) return [...args];
  if (!args.length || args[0].startsWith("-")) return [...args];
  return [args[0], "--manifest-path", path.join(repoRoot, MANIFEST), ...args.slice(1)];
}

/** The `docker run` arguments for one cargo command in the image. */
export function containerArgs({ args, repoRoot, cwd, cargoHome, uid, gid, tty = false, image = IMAGE }) {
  const relative = path.relative(repoRoot, cwd);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`Run cargo from inside ${repoRoot}; the container sees only the repository.`);
  return [
    "run", "--rm", ...(tty ? ["-t"] : []),
    "--user", `${uid}:${gid}`,
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=1g",
    "--env", "HOME=/tmp", "--env", "CARGO_HOME=/cargo-home", "--env", "CARGO_TERM_COLOR",
    "--volume", `${repoRoot}:${repoRoot}`,
    "--volume", `${cargoHome}:/cargo-home`,
    "--workdir", cwd,
    image, "cargo", ...args,
  ];
}

const run = (command, args, options = {}) => spawnSync(command, args, { stdio: "inherit", ...options });
const quiet = (command, args) => spawnSync(command, args, { stdio: "ignore" });
const succeeds = (command, args) => { const result = quiet(command, args); return !result.error && result.status === 0; };

export function cacheDir(home = os.homedir()) {
  return path.join(home, ".cache", "cadence-desktop-cargo");
}

function main(argv) {
  const args = withManifest(argv);
  const mode = chooseMode({
    platform: process.platform,
    requested: process.env.CADENCE_DESKTOP_CARGO,
    hasCargo: process.platform === "darwin" || succeeds("cargo", ["--version"]),
    hasLinuxLibraries: process.platform === "linux" && succeeds("pkg-config", ["--exists", ...LINUX_LIBRARIES]),
  });
  if (mode === "native") return run("cargo", args).status ?? 1;

  if (!succeeds("docker", ["version", "--format", "{{.Server.Version}}"])) {
    console.error("desktop-cargo: this host has no cargo with the Tauri libraries and Docker is not reachable.");
    console.error(`Install Rust and ${LINUX_LIBRARIES.join(", ")} (see scripts/desktop-cargo.Dockerfile), or start Docker.`);
    return 2;
  }
  if (!succeeds("docker", ["image", "inspect", IMAGE])) {
    console.error(`desktop-cargo: the image ${IMAGE} is missing. Build it once (about 5 minutes, 4 GB), from the repository root:`);
    console.error(`  ${BUILD_IMAGE_COMMAND}`);
    return 2;
  }
  const cargoHome = path.join(cacheDir(), "cargo-home");
  fs.mkdirSync(cargoHome, { recursive: true });
  const docker = (cargoArgs) => run("docker", containerArgs({
    args: cargoArgs, repoRoot: REPO_ROOT, cwd: process.cwd(), cargoHome,
    uid: process.getuid(), gid: process.getgid(), tty: Boolean(process.stdout.isTTY),
  })).status ?? 1;
  // An --offline command needs the registry filled once; fetch it on the first run.
  if (args.includes("--offline") && !fs.existsSync(path.join(cargoHome, "registry"))) {
    const manifest = args[args.indexOf("--manifest-path") + 1] ?? path.join(REPO_ROOT, MANIFEST);
    const fetched = docker(["fetch", "--locked", "--manifest-path", manifest]);
    if (fetched !== 0) return fetched;
  }
  return docker(args);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`desktop-cargo: ${error instanceof Error ? error.message : error}`);
    process.exit(2);
  }
}
