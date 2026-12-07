import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";

// Each stub appends one record: tool, comma-separated APPLE_* names, whether a TAURI_SIGNING_PRIVATE_KEY* is set, then args.
const SEPARATOR = "\u001e";
const shellStub = `#!/bin/sh
tool=\${0##*/}
apple=$(env | sed -n 's/^\\(APPLE_[^=]*\\)=.*/\\1/p' | tr '\\n' ',')
if env | grep -q '^TAURI_SIGNING_PRIVATE_KEY'; then private=1; else private=0; fi
line="$tool${SEPARATOR}$apple${SEPARATOR}$private"
for argument in "$@"; do line="$line${SEPARATOR}$argument"; done
printf '%s\\n' "$line" >> "$TEST_COMMAND_LOG"
has() { wanted=$1; shift; for argument in "$@"; do [ "$argument" = "$wanted" ] && return 0; done; return 1; }
case $tool in
  security) printf '%s\\n' '1) TEST "Developer ID Application: Test (ABCDEFGHIJ)"' ;;
  xcrun)
    if [ "$1" = notarytool ]; then
      accepted='{"status":"Accepted"}'
      printf '%s' "\${TEST_NOTARY_RESPONSE:-$accepted}"
      printf 'notary diagnostic %s\\n' "$*" >&2
      [ "$TEST_NOTARY_FAILURE" = 1 ] && exit 3
    elif [ "$1" = vtool ]; then printf 'platform MACOS\\nminos 14.0\\n'
    else printf '/fake/tool\\n'; fi
    [ "$1" = stapler ] && [ "$2" = staple ] && [ "$TEST_STAPLE_FAILURE" = 1 ] && exit 3 ;;
  lipo) printf 'arm64\\n' ;;
  codesign)
    if has --display "$@"; then
      if [ "$TEST_PRODUCTION_SIGNING" = 1 ]; then printf 'Authority=Developer ID Application: Test (ABCDEFGHIJ)\\nTeamIdentifier=ABCDEFGHIJ' >&2
      else printf 'Signature=adhoc' >&2; fi
      printf '\\nflags=0x10002(adhoc,runtime)\\nInfo.plist entries=14\\nSealed Resources version=2 rules=13 files=1\\n' >&2
    fi ;;
  minisign) has -V "$@" && [ "$TEST_SIGNATURE_FAILURE" = 1 ] && exit 3 ;;
esac
exit 0
`;
// npm parses the Tauri config, so it stays a Node stub.
const npmStub = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2);
fs.appendFileSync(process.env.TEST_COMMAND_LOG,['npm',Object.keys(process.env).filter(k=>k.startsWith('APPLE_')).join(','),Object.keys(process.env).some(k=>k.startsWith('TAURI_SIGNING_PRIVATE_KEY'))?'1':'0',...args].join('${SEPARATOR}')+'\\n');
if(args[0]==='run'&&args[1]==='build') {
 const dist=path.join(process.cwd(),'dist/assets');fs.mkdirSync(dist,{recursive:true});
 fs.writeFileSync(path.join(dist,'index.js'),(process.env.TEST_OMIT_PUBLIC_AUTH==='url'?'':process.env.VITE_SUPABASE_URL||'')+' '+(process.env.TEST_OMIT_PUBLIC_AUTH==='key'?'':process.env.VITE_SUPABASE_PUBLISHABLE_KEY||process.env.VITE_SUPABASE_ANON_KEY||'')+' '+(process.env.TEST_OMIT_PUBLIC_BROKER==='1'?'':process.env.VITE_CALENDAR_BROKER_ORIGIN||''));
 return;
}
const config=JSON.parse(fs.readFileSync(args[args.indexOf('--config')+1],'utf8'));
const bundle=path.join(process.cwd(),'src-tauri/target/aarch64-apple-darwin/release/bundle');
const app=path.join(bundle,'macos/Cadence.app');fs.mkdirSync(path.join(app,'Contents/MacOS'),{recursive:true});fs.mkdirSync(path.join(bundle,'dmg'),{recursive:true});
fs.writeFileSync(path.join(app,'Contents/Info.plist'),'<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.cadence.desktop</string><key>CFBundleShortVersionString</key><string>'+(config.version||'0.1.0')+'</string><key>LSMinimumSystemVersion</key><string>14.0</string><key>CFBundleExecutable</key><string>cadence</string></dict></plist>');
fs.writeFileSync(path.join(app,'Contents/MacOS/cadence'),'synthetic '+(config.version||'0.1.0')+' '+(process.env.CADENCE_LEGACY_KEYCHAIN_QA==='1'?'app.cadence.desktop.auth.legacy-qa':''),{mode:0o755});
if(config.bundle?.createUpdaterArtifacts!==false){fs.writeFileSync(app+'.tar.gz','synthetic archive');fs.writeFileSync(app+'.tar.gz.sig',Buffer.from('synthetic signature').toString('base64'));}
if(process.env.TEST_OMIT_DMG!=='1'&&config.bundle?.targets?.includes('dmg')!==false) fs.writeFileSync(path.join(bundle,'dmg/Cadence_aarch64.dmg'),'synthetic image');
`;

type Call = { tool: string; args: string[]; appleKeys?: string[]; privateKey?: boolean };
type Result = { status: number | null; stdout: string; stderr: string };

const directories: string[] = [];
afterAll(() => { for (const directory of directories) rmSync(directory, { recursive: true, force: true }); });

// Every test gets its own directory, so the tests run concurrently.
function setup() {
  const directory = mkdtempSync(path.join(tmpdir(), "cadence-release-cli-"));
  directories.push(directory);
  const desktop = path.join(directory, "apps", "desktop");
  const log = path.join(directory, "commands.jsonl");
  mkdirSync(path.join(desktop, "scripts"), { recursive: true });
  mkdirSync(path.join(desktop, "src-tauri"));
  mkdirSync(path.join(directory, "scripts"));
  mkdirSync(path.join(directory, "bin"));
  for (const file of ["release.mjs", "release-config.mjs", "verify-updater-signature.mjs", "verify-updater-archive.py", "verify-dmg.py", "verify-entitlements.py"]) {
    cpSync(path.join("apps/desktop/scripts", file), path.join(desktop, "scripts", file));
  }
  writeFileSync(path.join(desktop, "src-tauri", "tauri.conf.json"), JSON.stringify({ version: "0.1.0",
    app: { windows: [{ label: "main", title: "Cadence" }], security: { csp: "default-src 'self'; connect-src https://app.cadence-me.com" } },
    bundle: { macOS: { minimumSystemVersion: "14.0", hardenedRuntime: true } } }));
  writeFileSync(path.join(directory, "scripts", "check-interactions.mjs"), `import fs from 'node:fs';
fs.appendFileSync(process.env.TEST_COMMAND_LOG, JSON.stringify({tool:'interactions',args:process.argv.slice(2)})+'\\n');
if(process.argv.includes('--desktop-release')) { process.stderr.write('updater interaction is still planned'); process.exit(1); }
`);
  for (const tool of ["security", "xcrun", "minisign", "python3", "lipo", "codesign", "npm", "spctl"]) {
    const executable = path.join(directory, "bin", tool);
    writeFileSync(executable, tool === "npm" ? npmStub : shellStub); chmodSync(executable, 0o700);
  }
  const environment: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV, ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("APPLE_") && !key.startsWith("TAURI_") && !key.startsWith("CADENCE_UPDATER_") && !key.startsWith("VITE_"))) };
  Object.assign(environment, { PATH: `${path.join(directory, "bin")}:${process.env.PATH}`, TEST_COMMAND_LOG: log,
    CADENCE_APPLE_PROVISIONING_PROFILE: path.join(directory, "Cadence.provisionprofile"),
    CADENCE_UPDATER_ENDPOINT: "https://github.com/cadence-me/cadence/releases/download/desktop-preview/latest.json",
    CADENCE_UPDATER_PUBLIC_KEY: Buffer.from("untrusted comment: test public key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n").toString("base64") });
  writeFileSync(environment.CADENCE_APPLE_PROVISIONING_PROFILE!, "synthetic profile");
  const calls = (): Call[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => {
    if (line.startsWith("{")) return JSON.parse(line);
    const [tool, apple, privateKey, ...args] = line.split(SEPARATOR);
    return { tool, args, appleKeys: apple.split(",").filter(Boolean), privateKey: privateKey === "1" };
  }) : [];
  const run = (args: string[], env = environment) => new Promise<Result>((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(desktop, "scripts", "release.mjs"), ...args], { env });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  const previewPath = (version = "0.1.1-preview.1") => path.join(desktop, ".release", "preview", version);
  const devEnvironment = (overrides: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv => ({ ...environment,
    CADENCE_UPDATER_ENDPOINT: "https://github.com/cadence-me/cadence/releases/download/desktop-stable/latest.json",
    CADENCE_RELEASE_STORE: path.join(directory, "store"), APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)",
    VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", TEST_PRODUCTION_SIGNING: "1", ...overrides });
  const devPath = (version = "0.1.1-dev.1") => path.join(directory, "store", "dev-builds", version);
  const builtApp = () => path.join(desktop, "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle", "macos", "Cadence.app");
  return { directory, desktop, environment, calls, run, previewPath, devEnvironment, devPath, builtApp };
}

// These tests exercise orchestration with stubbed platform tools. They do not prove native signing or installation.
describe.skipIf(process.platform !== "darwin" || process.arch !== "arm64")("desktop candidate CLI", () => {
  it.concurrent("allows preview preparation without Apple credentials, private keys, or completed updater evidence", async () => {
    const { desktop, environment, calls, run } = setup();
    const result = await run(["preview-check", "0.1.1-preview.1"]);
    expect(result.status, result.stderr).toBe(0);
    expect(calls().find(({ tool }) => tool === "interactions")?.args).toEqual([]);
    expect(calls().some(({ tool }) => tool === "security" || tool === "npm")).toBe(false);
    expect(existsSync(path.join(desktop, ".release"))).toBe(false);
    const missingKey = await run(["preview-build", "0.1.1-preview.1"]);
    expect(missingKey.status).toBe(1);
    expect(missingKey.stderr).toContain("TAURI_SIGNING_PRIVATE_KEY");
    const missingPublicAuth = await run(["preview-build", "0.1.1-preview.1"], { ...environment, TAURI_SIGNING_PRIVATE_KEY: "synthetic-key" });
    expect(missingPublicAuth.status).toBe(1);
    expect(missingPublicAuth.stderr).toContain("VITE_SUPABASE_URL");
    expect(calls().some(({ tool }) => tool === "npm")).toBe(false);
  });

  it.concurrent("keeps final production parity strict while candidate construction still reaches strict Apple artifact checks", async () => {
    const { desktop, environment, calls, run } = setup();
    const production = { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)", APPLE_ID: "test@example.invalid",
      APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ", TAURI_SIGNING_PRIVATE_KEY: "synthetic-key",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", CADENCE_LEGACY_KEYCHAIN_QA: "1" };
    const readiness = await run(["check"], production);
    expect(readiness.status).toBe(1);
    expect(readiness.stderr).toContain("updater interaction is still planned");
    const candidate = await run(["build"], production);
    expect(calls().filter(({ tool }) => tool === "interactions").map(({ args }) => args)).toEqual([["--desktop-release"], []]);
    expect(calls().some(({ tool }) => tool === "npm")).toBe(true);
    expect(candidate.status).toBe(1);
    expect(candidate.stderr).toContain("expected Developer ID authority");
    expect(readFileSync(path.join(desktop, "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle", "macos", "Cadence.app", "Contents", "MacOS", "cadence"), "utf8"))
      .not.toContain("app.cadence.desktop.auth.legacy-qa");
    expect(existsSync(path.join(desktop, ".release", "artifact-verification.json"))).toBe(false);
  });

  it.concurrent("rejects a production artifact containing the preview-only Keychain marker", async () => {
    const { desktop, environment, run } = setup();
    const production = { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)", APPLE_ID: "test@example.invalid",
      APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ", TAURI_SIGNING_PRIVATE_KEY: "synthetic-key",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" };
    expect((await run(["build"], production)).status).toBe(1);
    const bundle = path.join(desktop, "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle");
    const executable = path.join(bundle, "macos", "Cadence.app", "Contents", "MacOS", "cadence");
    writeFileSync(executable, `${readFileSync(executable, "utf8")}app.cadence.desktop.auth.legacy-qa`);
    const result = await run(["verify", bundle], production);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("The production app must not use the legacy macOS login Keychain path");
    expect(existsSync(path.join(desktop, ".release", "artifact-verification.json"))).toBe(false);
  });

  it.concurrent("rejects a production build before frontend construction when public Supabase configuration is absent", async () => {
    const { environment, calls, run } = setup();
    const production = { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)", APPLE_ID: "test@example.invalid",
      APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ", TAURI_SIGNING_PRIVATE_KEY: "synthetic-key" };
    const result = await run(["build"], production);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("VITE_SUPABASE_URL");
    expect(calls().some(({ tool }) => tool === "npm")).toBe(false);
  });

  it.concurrent.each([undefined, "https://app.cadence-me.com/api", "https://unreviewed.cadence-me.com"])(
    "rejects a production build before frontend construction with unavailable or unreviewed service configuration: %s", async (origin) => {
      const { environment, calls, run } = setup();
      const result = await run(["build"], { ...environment, VITE_CALENDAR_BROKER_ORIGIN: origin,
        APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)", APPLE_ID: "test@example.invalid",
        APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ", TAURI_SIGNING_PRIVATE_KEY: "synthetic-key",
        VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("VITE_CALENDAR_BROKER_ORIGIN");
      expect(calls().some(({ tool }) => tool === "npm")).toBe(false);
    });

  it.concurrent("refuses to package a production frontend that omits its reviewed service origin", async () => {
    const { desktop, environment, calls, run } = setup();
    const result = await run(["build"], { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com",
      APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)", APPLE_ID: "test@example.invalid",
      APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ", TAURI_SIGNING_PRIVATE_KEY: "synthetic-key",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", TEST_OMIT_PUBLIC_BROKER: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("freshly built desktop frontend omits VITE_CALENDAR_BROKER_ORIGIN");
    expect(calls().filter(({ tool, args }) => tool === "npm" && args[0] === "exec")).toHaveLength(0);
    expect(existsSync(path.join(desktop, ".release", "artifact-verification.json"))).toBe(false);
  });

  it.concurrent("rejects a production build before frontend construction when its provisioning profile is unavailable", async () => {
    const { directory, environment, calls, run } = setup();
    const result = await run(["build"], { ...environment, CADENCE_APPLE_PROVISIONING_PROFILE: path.join(directory, "missing.provisionprofile") });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("CADENCE_APPLE_PROVISIONING_PROFILE");
    expect(calls().some(({ tool }) => tool === "npm")).toBe(false);
  });

  it.concurrent.each(["Apple ID", "API key"])("notarizes the production DMG with %s credentials before stapling and strict verification", async (route) => {
    const { directory, desktop, environment, calls, run } = setup();
    const keyPath = path.join(directory, "notary.p8");
    writeFileSync(keyPath, "synthetic API key");
    const production: NodeJS.ProcessEnv = { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)",
      TAURI_SIGNING_PRIVATE_KEY: "synthetic-key", TEST_PRODUCTION_SIGNING: "1",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      ...(route === "Apple ID" ? { APPLE_ID: "test@example.invalid", APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ" }
        : { APPLE_API_ISSUER: "synthetic-issuer", APPLE_API_KEY: "synthetic-key-id", APPLE_API_KEY_PATH: keyPath }) };
    const result = await run(["build"], production);
    expect(result.status, result.stderr).toBe(0);
    const commands = calls();
    const notaryIndex = commands.findIndex(({ tool, args }) => tool === "xcrun" && args[0] === "notarytool");
    const dmg = realpathSync(path.join(desktop, "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle", "dmg", "Cadence_aarch64.dmg"));
    expect(commands[notaryIndex].args).toEqual(["notarytool", "submit", dmg,
      ...(route === "Apple ID" ? ["--apple-id", production.APPLE_ID, "--password", production.APPLE_PASSWORD, "--team-id", production.APPLE_TEAM_ID]
        : ["--key", keyPath, "--key-id", production.APPLE_API_KEY, "--issuer", production.APPLE_API_ISSUER]), "--wait", "--output-format", "json"]);
    expect(commands[notaryIndex].appleKeys).toEqual([]);
    expect(commands[notaryIndex].privateKey).toBe(false);
    expect(commands[notaryIndex + 1]).toMatchObject({ tool: "xcrun", args: ["stapler", "staple", dmg] });
    expect(commands.findIndex(({ tool, args }) => tool === "npm" && args[0] === "exec")).toBeLessThan(notaryIndex);
    expect(commands.findIndex(({ tool, args }) => tool === "codesign" && args[0] === "--display")).toBeGreaterThan(notaryIndex + 1);
    expect(commands.filter(({ tool, args }) => tool === "xcrun" && args[0] === "stapler" && args[1] === "validate")).toHaveLength(2);
    const entitlementChecks = commands.filter(({ tool, args }) => tool === "python3" && args[0]?.endsWith("verify-entitlements.py"));
    expect(entitlementChecks).toHaveLength(1);
    expect(entitlementChecks[0].args.slice(1)).toEqual([
      path.join(path.dirname(dmg), "..", "macos", "Cadence.app"),
      path.join(realpathSync(desktop), "src-tauri", "Entitlements.plist"),
    ].map((file) => path.resolve(file)));
    expect(existsSync(path.join(desktop, ".release", "artifact-verification.json"))).toBe(true);
    const report = JSON.parse(readFileSync(path.join(desktop, ".release", "artifact-verification.json"), "utf8"));
    expect(report.frontendPublicConfiguration).toEqual({ source: "fresh frontend before Tauri build",
      present: ["VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY", "VITE_CALENDAR_BROKER_ORIGIN"] });
    expect(JSON.stringify(report)).not.toContain("sb_publishable_test");
    expect(JSON.stringify(report)).not.toContain("https://app.cadence-me.com");
    expect(result.stdout + result.stderr).not.toContain("notary diagnostic");
    expect(result.stdout + result.stderr).not.toContain("synthetic-password");
  });

  it.concurrent.each([
    { TEST_NOTARY_RESPONSE: '{"status":"Invalid"}' },
    { TEST_NOTARY_RESPONSE: '{"status":"Rejected"}' },
    { TEST_NOTARY_RESPONSE: '{"status":"In Progress"}' },
    { TEST_NOTARY_RESPONSE: "null" },
    { TEST_NOTARY_RESPONSE: "invalid JSON synthetic-password" },
    { TEST_NOTARY_FAILURE: "1" },
  ])("blocks stapling and verification when DMG notarization fails: %j", async (failure) => {
    const { desktop, environment, calls, run } = setup();
    const result = await run(["build"], { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)",
      APPLE_ID: "test@example.invalid", APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ",
      TAURI_SIGNING_PRIVATE_KEY: "synthetic-key", TEST_PRODUCTION_SIGNING: "1", ...failure,
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("DMG notarization submission");
    expect(result.stdout + result.stderr).not.toContain("synthetic-password");
    expect(result.stdout + result.stderr).not.toContain("notary diagnostic");
    expect(calls().some(({ tool, args }) => tool === "xcrun" && args[0] === "notarytool")).toBe(true);
    expect(calls().some(({ tool, args }) => tool === "xcrun" && args[0] === "stapler")).toBe(false);
    expect(calls().some(({ tool }) => tool === "codesign")).toBe(false);
    expect(existsSync(path.join(desktop, ".release", "artifact-verification.json"))).toBe(false);
  });

  it.concurrent.each(["TEST_OMIT_DMG", "TEST_STAPLE_FAILURE"])("blocks verification and its report when %s is set", async (failure) => {
    const { desktop, environment, calls, run } = setup();
    const result = await run(["build"], { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)",
      APPLE_ID: "test@example.invalid", APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ",
      TAURI_SIGNING_PRIVATE_KEY: "synthetic-key", TEST_PRODUCTION_SIGNING: "1", [failure]: "1",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" });
    expect(result.status).toBe(1);
    if (failure === "TEST_OMIT_DMG") expect(calls().some(({ tool, args }) => tool === "xcrun" && args[0] === "notarytool")).toBe(false);
    expect(calls().some(({ tool }) => tool === "codesign")).toBe(false);
    expect(existsSync(path.join(desktop, ".release", "artifact-verification.json"))).toBe(false);
  });

  it.concurrent("stages two verified previews separately, strips Apple secrets, and refuses to replace existing evidence", async () => {
    const { desktop, environment, calls, run, previewPath } = setup();
    const buildEnvironment = { ...environment, APPLE_ID: "must-not-inherit", APPLE_PASSWORD: "must-not-inherit", APPLE_SIGNING_IDENTITY: "must-not-inherit",
      TAURI_SIGNING_PRIVATE_KEY: "synthetic-updater-key", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "synthetic-updater-password", TAURI_SIGNING_PRIVATE_KEY_PATH: "/synthetic/key",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" };
    const first = await run(["preview-build", "0.1.1-preview.1"], buildEnvironment);
    expect(first.status, first.stderr).toBe(0);
    expect(existsSync(path.join(desktop, "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle", "macos", "Cadence.app"))).toBe(false);
    const reportPath = path.join(previewPath(), "artifact-verification.json");
    const savedReport = readFileSync(reportPath, "utf8");
    const report = JSON.parse(savedReport);
    expect(report).toMatchObject({ version: "0.1.1-preview.1", milestone: "unnotarized preview", publication: "not performed",
      downloadedLaunch: "not verified by this script", upgradePreservation: "not verified by this script" });
    for (const artifact of report.artifacts) expect(existsSync(artifact.file)).toBe(true);
    const second = await run(["preview-build", "0.1.1-preview.2"], buildEnvironment);
    expect(second.status, second.stderr).toBe(0);
    expect(readFileSync(reportPath, "utf8")).toBe(savedReport);
    expect(existsSync(path.join(previewPath(), "bundle", "macos", "Cadence.app"))).toBe(false);
    for (const artifact of report.artifacts) expect(existsSync(artifact.file)).toBe(true);
    expect(existsSync(path.join(previewPath("0.1.1-preview.2"), "bundle", "macos", "Cadence.app"))).toBe(true);
    const repeated = await run(["preview-build", "0.1.1-preview.1"], buildEnvironment);
    expect(repeated.status).toBe(1);
    expect(repeated.stderr).toContain("existing evidence was not replaced");
    const npmCalls = calls().filter(({ tool }) => tool === "npm");
    expect(npmCalls).toHaveLength(4);
    expect(npmCalls.filter(({ args }) => args.slice(0, 2).join(" ") === "run build")).toHaveLength(2);
    for (const call of npmCalls.filter(({ args }) => args.includes("--config"))) {
      const config = JSON.parse(readFileSync(call.args[call.args.indexOf("--config") + 1], "utf8"));
      expect(config.build.beforeBuildCommand).toBe("");
    }
    expect(calls().filter(({ tool }) => tool !== "interactions").every(({ appleKeys }) => appleKeys?.length === 0)).toBe(true);
    expect(calls().filter(({ tool }) => tool !== "npm").every(({ privateKey }) => !privateKey)).toBe(true);
    expect(calls().some(({ tool }) => tool === "spctl")).toBe(false);
    expect(calls().some(({ tool, args }) => tool === "xcrun" && args.includes("stapler"))).toBe(false);
    expect(calls().some(({ tool, args }) => tool === "xcrun" && args[0] === "notarytool")).toBe(false);
    expect(calls().filter(({ tool, args }) => tool === "python3" && args[0]?.endsWith("verify-dmg.py"))).toHaveLength(2);
    expect(calls().some(({ tool, args }) => tool === "python3" && args[0]?.endsWith("verify-entitlements.py"))).toBe(false);
    expect(calls().filter(({ tool, args }) => tool === "python3" && args[0]?.endsWith("verify-updater-archive.py"))).toHaveLength(5);
    const recheck = await run(["preview-verify", "0.1.1-preview.2", path.join(previewPath("0.1.1-preview.2"), "bundle")]);
    expect(recheck.status, recheck.stderr).toBe(0);
    expect(JSON.parse(readFileSync(path.join(previewPath("0.1.1-preview.2"), "artifact-verification.json"), "utf8"))
      .frontendPublicConfiguration).toBe("not verified by this command");
  });

  it.concurrent("preserves every unpacked app when a retained archive changes, and permits an idempotent retry", async () => {
    const { environment, run, previewPath } = setup();
    const env = { ...environment, TAURI_SIGNING_PRIVATE_KEY: "synthetic-key",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" };
    expect((await run(["preview-build", "0.1.1-preview.1"], env)).status).toBe(0);
    const oldApp = path.join(previewPath(), "bundle", "macos", "Cadence.app");
    const archive = `${oldApp}.tar.gz`;
    const original = readFileSync(archive);
    writeFileSync(archive, "corrupt archive");
    const failed = await run(["preview-build", "0.1.1-preview.2"], env);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("no longer matches");
    expect(existsSync(oldApp)).toBe(true);
    const keptApp = path.join(previewPath("0.1.1-preview.2"), "bundle", "macos", "Cadence.app");
    expect(existsSync(keptApp)).toBe(true);
    writeFileSync(archive, original);
    const pruned = await run(["preview-prune", "0.1.1-preview.2"]);
    expect(pruned.status, pruned.stderr).toBe(0);
    expect(existsSync(oldApp)).toBe(false);
    expect(existsSync(keptApp)).toBe(true);
    expect((await run(["preview-prune", "0.1.1-preview.2"])).status).toBe(0);
    expect((await run(["preview-prune", "../../outside"])).status).toBe(1);
  });

  it.concurrent("never publishes staged evidence after updater signature verification fails", async () => {
    const { environment, run, previewPath } = setup();
    const result = await run(["preview-build", "0.1.1-preview.1"], { ...environment, TAURI_SIGNING_PRIVATE_KEY: "synthetic-key", TEST_SIGNATURE_FAILURE: "1",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("signature verification failed");
    expect(existsSync(path.join(previewPath(), "bundle"))).toBe(false);
    expect(existsSync(path.join(previewPath(), "artifact-verification.json"))).toBe(false);
  });

  it.concurrent.each(["url", "key"])("refuses to invoke Tauri or stage when the frontend omits the public auth %s", async (missing) => {
    const { environment, calls, run, previewPath } = setup();
    const result = await run(["preview-build", `0.1.1-preview.${missing === "url" ? "1" : "2"}`], { ...environment, TAURI_SIGNING_PRIVATE_KEY: "synthetic-key", TEST_OMIT_PUBLIC_AUTH: missing,
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("freshly built desktop frontend omits its reviewed public Supabase configuration");
    expect(calls().filter(({ tool, args }) => tool === "npm" && args[0] === "exec")).toHaveLength(0);
    expect(existsSync(path.join(previewPath(`0.1.1-preview.${missing === "url" ? "1" : "2"}`), "bundle"))).toBe(false);
    expect(existsSync(path.join(previewPath(`0.1.1-preview.${missing === "url" ? "1" : "2"}`), "artifact-verification.json"))).toBe(false);
  });

  it.concurrent("builds a dev-signed app without notarization, DMG or updater artifacts, and stages each version once", async () => {
    const { desktop, calls, run, devEnvironment, devPath, builtApp } = setup();
    mkdirSync(path.join(desktop, "src-tauri", "migrations"));
    writeFileSync(path.join(desktop, "src-tauri", "migrations", "0001_initial.sql"), "CREATE TABLE example (id INTEGER);");
    writeFileSync(path.join(desktop, "src-tauri", "migrations", "0002_more.sql"), "ALTER TABLE example ADD COLUMN name TEXT;");
    const env = devEnvironment({ APPLE_ID: "test@example.invalid", APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ",
      TAURI_SIGNING_PRIVATE_KEY: "synthetic-key", CADENCE_LEGACY_KEYCHAIN_QA: "1" });
    const check = await run(["dev-check", "0.1.1-dev.1"], env);
    expect(check.status, check.stderr).toBe(0);
    expect(check.stdout).toContain("Nothing was built, notarized or published");
    const result = await run(["dev-build", "0.1.1-dev.1"], env);
    expect(result.status, result.stderr).toBe(0);
    const commands = calls();
    expect(commands.some(({ tool, args }) => tool === "xcrun" && ["notarytool", "stapler"].includes(args[0]))).toBe(false);
    expect(commands.some(({ tool }) => tool === "spctl" || tool === "minisign")).toBe(false);
    const tauri = commands.find(({ tool, args }) => tool === "npm" && args[0] === "exec")!;
    expect(tauri.appleKeys).toEqual([]);
    expect(tauri.privateKey).toBe(false);
    const config = JSON.parse(readFileSync(tauri.args[tauri.args.indexOf("--config") + 1], "utf8"));
    expect(config).toMatchObject({ version: "0.1.1-dev.1", bundle: { targets: ["app"], createUpdaterArtifacts: false,
      macOS: { entitlements: "Entitlements.plist", signingIdentity: "-" } }, plugins: { updater: { endpoints: [env.CADENCE_UPDATER_ENDPOINT] } } });
    const signIndex = commands.findIndex(({ tool, args }) => tool === "codesign" && args[0] === "--force");
    expect(commands[signIndex].args.slice(0, -1)).toEqual(["--force", "--sign", "Developer ID Application: Test (ABCDEFGHIJ)", "--options", "runtime",
      "--timestamp=none", "--entitlements", path.join(realpathSync(desktop), "src-tauri", "Entitlements.plist")]);
    expect(commands[signIndex].args.at(-1)).toMatch(/\/store\/dev-builds\/\.candidate-[^/]+\/bundle\/macos\/Cadence\.app$/);
    expect(signIndex).toBeGreaterThan(commands.indexOf(tauri));
    expect(signIndex).toBeLessThan(commands.findIndex(({ tool, args }) => tool === "codesign" && args[0] === "--display"));
    expect(commands.filter(({ tool, args }) => tool === "python3" && args[0]?.endsWith("verify-entitlements.py"))).toHaveLength(1);
    expect(commands.some(({ tool, args }) => tool === "python3" && /verify-(dmg|updater-archive)\.py$/.test(args[0] ?? ""))).toBe(false);
    const app = path.join(devPath(), "bundle", "macos", "Cadence.app");
    expect(existsSync(app)).toBe(true);
    expect(existsSync(builtApp())).toBe(false);
    expect(readFileSync(path.join(app, "Contents", "MacOS", "cadence"), "utf8")).not.toContain("app.cadence.desktop.auth.legacy-qa");
    const report = JSON.parse(readFileSync(path.join(devPath(), "dev-verification.json"), "utf8"));
    expect(report).toMatchObject({ milestone: "dev-signed build", version: "0.1.1-dev.1", app, teamIdentifier: "ABCDEFGHIJ",
      notarization: "not performed", publication: "not performed",
      frontendPublicConfiguration: { present: ["VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY", "VITE_CALENDAR_BROKER_ORIGIN"] },
      source: { sqliteSchemaVersion: 2, unmergedMigrations: ["0001_initial.sql", "0002_more.sql"] } });
    expect(JSON.stringify(report)).not.toMatch(/sb_publishable_test|synthetic-password|test@example\.invalid/);
    expect(result.stdout + result.stderr).not.toContain("synthetic-password");
    const repeated = await run(["dev-build", "0.1.1-dev.1"], env);
    expect(repeated.status).toBe(1);
    expect(repeated.stderr).toContain("existing builds are never replaced");
  });

  it.concurrent("stages no dev build without the Developer ID signature, the stable feed or an identity", async () => {
    const { run, devEnvironment, devPath, builtApp } = setup();
    const adHoc = await run(["dev-build", "0.1.1-dev.1"], devEnvironment({ TEST_PRODUCTION_SIGNING: "" }));
    expect(adHoc.status).toBe(1);
    expect(adHoc.stderr).toContain("expected Developer ID authority");
    expect(existsSync(devPath())).toBe(false);
    expect(existsSync(builtApp())).toBe(true);
    const unreviewed = await run(["dev-build", "0.1.1-dev.2"], devEnvironment({ APPLE_SIGNING_IDENTITY: "",
      CADENCE_UPDATER_ENDPOINT: "https://github.com/cadence-me/cadence/releases/download/desktop-preview/latest.json" }));
    expect(unreviewed.status).toBe(1);
    expect(unreviewed.stderr).toMatch(/stable feed[\s\S]*APPLE_SIGNING_IDENTITY/);
    expect((await run(["dev-build", "0.1.0-dev.1"], devEnvironment())).stderr).toContain("above the source version 0.1.0");
    expect(existsSync(devPath("0.1.1-dev.2"))).toBe(false);
  });

  it.concurrent("rejects a production build when the fresh frontend omits reviewed public auth", async () => {
    const { environment, calls, run } = setup();
    const production = { ...environment, VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com", APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)", APPLE_ID: "test@example.invalid",
      APPLE_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "ABCDEFGHIJ", TAURI_SIGNING_PRIVATE_KEY: "synthetic-key", TEST_OMIT_PUBLIC_AUTH: "key",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" };
    const result = await run(["build"], production);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("freshly built desktop frontend omits its reviewed public Supabase configuration");
    expect(calls().filter(({ tool, args }) => tool === "npm" && args[0] === "exec")).toHaveLength(0);
  });
});
