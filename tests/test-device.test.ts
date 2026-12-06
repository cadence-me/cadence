import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { runInNewContext } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";

// The synthetic SSH peer. It logs each call as \x1e-terminated arguments ending in \x1d, and keeps state in marker files.
const sshStub = `#!/bin/sh
mode=$TEST_DEVICE_MODE
state=$TEST_DEVICE_STATE
for command; do :; done
{ for argument; do printf '%s\\036' "$argument"; done; printf '\\035'; } >> "$TEST_DEVICE_LOG"
[ "$mode" = ssh-failure ] && exit 255
case $command in *swiftc*|"umask 077;"*) exit 0 ;; esac
case $command in
  *"Print :CFBundleExecutable"*) echo cadence-desktop-spike ;;
  "ps -axww -o pid=,comm=")
    echo "777 /bin/sh"
    echo "778 pgrep -f /Applications/Cadence.app/Contents/MacOS/"
    if [ "$mode" != no-app ]; then
      if [ -e "$state.restarted" ] || { [ -e "$state.installed" ] && [ "$mode" = changed-process ]; }; then pid=222; else pid=111; fi
      echo "$pid /Applications/Cadence.app/Contents/MacOS/cadence-desktop-spike"
    fi
    if [ "$mode" = two-apps ]; then echo "333 /Applications/Cadence.app/Contents/MacOS/cadence-desktop-spike"; fi ;;
  *"Print :CFBundleShortVersionString"*)
    if [ "$mode" = transient-bundle ] && [ -e "$state.installed" ] && [ ! -e "$state.missing-once" ]; then : > "$state.missing-once"
    elif [ ! -e "$state.installed" ]; then echo 0.1.5
    elif [ "$mode" = wrong-version ]; then echo 0.2.0
    else echo 0.1.6; fi ;;
  */axelement*)
    case $command in *"ready to install"*) case $command in *"Cadence 0.1.6 is ready to install."*) ;; *) exit 1 ;; esac ;; esac
    case $command in *"'Install update'"*) : > "$state.installed" ;; esac
    case $command in *"'Restart Cadence'"*)
      if [ "$mode" = ax-denied ]; then echo '{"error":"windows","axError":-25211}'; exit 1; fi
      : > "$state.restarted" ;;
    esac
    echo '{"width":100,"axError":0}' ;;
  */click*) if [ "$mode" = click-refused ]; then echo "Cadence is not frontmost." >&2; exit 1; fi ;;
  *screencapture*)
    if [ "$mode" = screen-denied ]; then echo "could not create image from display" >&2; exit 1; fi
    echo iVBORw0KGgoAAA== ;;
  osascript*) echo "synthetic AX result" ;;
esac
exit 0
`;

type Result = { status: number | null; stdout: string; stderr: string };
const directories: string[] = [];
afterAll(() => { for (const directory of directories) rmSync(directory, { recursive: true, force: true }); });

// Exercise the CLI with a synthetic SSH peer. These tests never connect to a
// device, run Swift, or establish installed release acceptance.
// Every test has its own directory, so they run concurrently.
describe("test-device CLI", () => {
  const target = { name: "test-mac", host: "test-host", user: "qa", process: "Custom Cadence" };
  function setup() {
    const directory = mkdtempSync(path.join(tmpdir(), "cadence-test-device-"));
    directories.push(directory);
    const inventory = path.join(directory, "devices.json");
    const log = path.join(directory, "commands.log");
    mkdirSync(path.join(directory, "bin"));
    writeFileSync(inventory, JSON.stringify({ devices: [target] }));
    const ssh = path.join(directory, "bin", "ssh");
    writeFileSync(ssh, sshStub);
    chmodSync(ssh, 0o700);
    const env = { ...process.env, PATH: `${path.join(directory, "bin")}:${process.env.PATH}`,
      CADENCE_TEST_DEVICES: inventory, TEST_DEVICE_LOG: log, TEST_DEVICE_STATE: path.join(directory, "state") };
    const calls = (): { args: string[]; command: string }[] => existsSync(log)
      ? readFileSync(log, "utf8").split("\u001d").slice(0, -1).map((record) => {
        const args = record.split("\u001e").slice(0, -1);
        return { args, command: args.at(-1)! };
      }) : [];
    const run = (args: string[], mode = "") => new Promise<Result>((resolve, reject) => {
      const child = spawn(process.execPath, ["scripts/test-device.mjs", "--poll-ms=10", ...args], { env: { ...env, TEST_DEVICE_MODE: mode } });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill(), 10_000);
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
    return { directory, inventory, calls, run };
  }

  it.concurrent("uses the configured process and retains strict host checking", async () => {
    const { calls, run } = setup();
    const result = await run(["ax", "test-mac", "find", "Sync now"]);
    expect(result.status, result.stderr).toBe(0);
    expect(calls().at(-1)?.command).toContain("'Custom Cadence' 'Sync now'");
    expect(calls().at(-1)?.args).toEqual(expect.arrayContaining(["BatchMode=yes", "StrictHostKeyChecking=yes", "--", "qa@test-host"]));
  });

  it.concurrent("passes a VM copy's own key and pinned host key while keeping strict checking", async () => {
    const { inventory, calls, run } = setup();
    writeFileSync(inventory, JSON.stringify({ devices: [{ ...target, host: "192.168.64.7", identity: "/keys/id", knownHosts: "/keys/Cadence Release/known_hosts", hostKeyAlias: "cadence-loc-vm" }] }));
    const result = await run(["ax", "test-mac", "find", "Device location"]);
    expect(result.status, result.stderr).toBe(0);
    expect(calls().at(-1)?.args).toEqual(expect.arrayContaining(["StrictHostKeyChecking=yes", "IdentitiesOnly=yes", "-i", "/keys/id",
      'UserKnownHostsFile="/keys/Cadence Release/known_hosts"', "HostKeyAlias=cadence-loc-vm", "qa@192.168.64.7"]));
  });

  it.concurrent.each([{ identity: "relative/id" }, { knownHosts: "" }, { knownHosts: '/keys/a"b' }, { hostKeyAlias: "-oProxyCommand=x" }])("rejects unsafe SSH fields before SSH: %j", async (extra) => {
    const { inventory, calls, run } = setup();
    writeFileSync(inventory, JSON.stringify({ devices: [{ ...target, ...extra }] }));
    expect((await run(["check", "test-mac"])).status).toBe(1);
    expect(calls()).toEqual([]);
  });

  it.concurrent("passes documented find patterns unchanged and bounds them before SSH", async () => {
    const { calls, run } = setup();
    const result = await run(["ax", "test-mac", "find", "Sync now|Synced (just now)?"]);
    expect(result.status, result.stderr).toBe(0);
    expect(calls().at(-1)?.command).toContain("'Sync now|Synced (just now)?'");
    const before = calls().length;
    for (const pattern of ["", "x".repeat(201), "Sync\nnow"]) {
      const rejected = await run(["ax", "test-mac", "find", pattern]);
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain("Invalid find pattern");
    }
    expect(calls()).toHaveLength(before);
  });

  it.concurrent("preserves quotes and shell metacharacters as one remote AX argument", async () => {
    const { calls, run } = setup();
    const value = "Bob's $(touch /tmp/do-not-run)";
    const result = await run(["ax", "test-mac", "press", "AXButton", value]);
    expect(result.status, result.stderr).toBe(0);
    expect(calls().at(-1)?.command).toContain("'Bob'\\''s $(touch /tmp/do-not-run)'");
  });

  it.concurrent.each([null, { ...target, user: "-o" }, { ...target, host: "host;echo" }, { ...target, app: "relative.app" }])("rejects malformed inventory entries before SSH: %j", async (entry) => {
    const { inventory, calls, run } = setup();
    writeFileSync(inventory, JSON.stringify({ devices: [entry] }));
    expect((await run(["check", "test-mac"])).status).toBe(1);
    expect(calls()).toEqual([]);
  });

  it.concurrent("rejects duplicate device names instead of choosing the first", async () => {
    const { inventory, calls, run } = setup();
    writeFileSync(inventory, JSON.stringify({ devices: [target, { ...target, host: "other-host" }] }));
    expect((await run(["check", "test-mac"])).stderr).toContain("Duplicate device name");
    expect(calls()).toEqual([]);
  });

  it.concurrent("does not confuse a shell mentioning the app with a running Cadence process", async () => {
    const { calls, run } = setup();
    const result = await run(["ax", "test-mac", "locate", "AXButton", "Sync now"], "no-app");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Cadence is not running");
    expect(calls().some(({ command }) => command.includes("/axelement\""))).toBe(false);
  });

  it.concurrent("refuses ambiguous running copies", async () => {
    const { calls, run } = setup();
    const result = await run(["click", "test-mac", "12", "34"], "two-apps");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Multiple copies");
    expect(calls().some(({ command }) => command.includes("/click\""))).toBe(false);
  });

  it.concurrent("requires the exact expected downloaded update", async () => {
    const { calls, run } = setup();
    const result = await run(["update-install", "test-mac", "0.1.7"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("0.1.7 is not ready");
    expect(calls().some(({ command }) => command.includes("'Install update'"))).toBe(false);
  });

  it.concurrent("stops on an unexpected installed version without restarting", async () => {
    const { calls, run } = setup();
    const result = await run(["update-install", "test-mac", "0.1.6"], "wrong-version");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unexpected installed version 0.2.0");
    expect(calls().some(({ command }) => command.includes("'Restart Cadence'"))).toBe(false);
  });

  it.concurrent("does not report an unrelated process change during installation as a restart", async () => {
    const { run } = setup();
    const result = await run(["update-install", "test-mac", "0.1.6"], "changed-process");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("process changed during installation");
    expect(result.stdout).not.toContain("restarted:");
  });

  it.concurrent("never clicks pre-install coordinates when macOS denies fresh accessibility", async () => {
    const { calls, run } = setup();
    const result = await run(["update-install", "test-mac", "0.1.6"], "ax-denied");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("installed 0.1.6 on disk");
    expect(result.stderr).toContain("installed but was not restarted");
    expect(result.stdout).not.toContain("restarted:");
    expect(calls().some(({ command }) => command.includes("'Check for updates'") || command.includes("/click\""))).toBe(false);
  });

  it.concurrent("confirms a named restart using the configured executable and expected version", async () => {
    const { calls, run } = setup();
    const result = await run(["update-install", "test-mac", "0.1.6"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("restarted: pid 222, version 0.1.6");
    expect(calls().some(({ command }) => command.includes("/click\""))).toBe(false);
  });

  it.concurrent("tolerates the brief missing bundle during updater replacement", async () => {
    const { run } = setup();
    const result = await run(["update-install", "test-mac", "0.1.6"], "transient-bundle");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("restarted: pid 222, version 0.1.6");
  });

  it.concurrent("passes the exact Cadence PID to the guarded click and surfaces refusal", async () => {
    const { calls, run } = setup();
    const result = await run(["click", "test-mac", "12", "34"], "click-refused");
    expect(result.status).toBe(1);
    expect(calls().at(-1)?.command).toContain("/click\" '111' '12' '34'");
    expect(result.stderr).toContain("Cadence is not frontmost");
  });

  it.concurrent("writes a device screenshot as a private PNG and names the missing grant on failure", async () => {
    const { directory, calls, run } = setup();
    const file = path.join(directory, "shot.png");
    const result = await run(["screenshot", "test-mac", file]);
    expect(result.status).toBe(0);
    expect(readFileSync(file).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(calls().at(-1)?.command).toContain("screencapture -x -t png");
    const denied = await run(["screenshot", "test-mac", path.join(directory, "denied.png")], "screen-denied");
    expect(denied.status).toBe(1);
    expect(denied.stderr).toContain("Screen Recording grant");
    expect(existsSync(path.join(directory, "denied.png"))).toBe(false);
    expect((await run(["screenshot", "test-mac", path.join(directory, "shot.jpg")])).status).toBe(1);
  });

  it.concurrent("fails a device read when SSH fails instead of interpreting empty output", async () => {
    const { run } = setup();
    const result = await run(["ax", "test-mac", "locate", "AXButton", "Sync now"], "ssh-failure");
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("restarted:");
  });
});

describe("device JXA helpers", () => {
  it.each(["read", "find", "press"])("%s selects the supplied process and fails if it does not exist", (helper) => {
    let selected = "";
    const context = { Application: () => ({ processes: { byName: (name: string) => {
      selected = name;
      return { exists: () => false };
    } } }) };
    const script = readFileSync(`scripts/test-device-ax/${helper}.js`, "utf8");
    expect(() => runInNewContext(script + '\nrun(["Configured Cadence", "AXButton", "Sync now"]);', context)).toThrow("process not found");
    expect(selected).toBe("Configured Cadence");
  });
});
