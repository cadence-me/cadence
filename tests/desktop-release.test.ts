import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createReleaseBuildEnvironment, createReleaseOverlay, validateReleaseConfiguration, validateSigningEnvironment, decodeUpdaterPublicKey,
  createPreviewBuildEnvironment, createPreviewOverlay, validatePreviewConfiguration, validatePreviewBuildEnvironment,
  createDevBuildEnvironment, createDevOverlay, validateDevConfiguration, validateDevBuildEnvironment, compareVersions,
  validateDesktopPublicServiceEnvironment, PREVIEW_ENDPOINT, STABLE_ENDPOINT, UPDATER_QA_ENDPOINT } from "../apps/desktop/scripts/release-config.mjs";

const publicKey = Buffer.from("untrusted comment: test public key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n").toString("base64");
const env = { CADENCE_UPDATER_PUBLIC_KEY: publicKey, CADENCE_UPDATER_ENDPOINT: "https://updates.cadence-test.org/latest.json" };
const base = { productName: "Cadence Desktop Spike", identifier: "app.cadence.desktop-spike", version: "0.1.0", app: { windows: [{ label: "main", title: "Spike", width: 1040 }] }, bundle: { macOS: { minimumSystemVersion: "14.0", hardenedRuntime: true } } };

describe("desktop release preparation", () => {
  it("embeds production Keychain entitlements and the supplied profile without applying them to previews", () => {
    const signing = { ...env, CADENCE_APPLE_PROVISIONING_PROFILE: "/protected/Cadence.provisionprofile" };
    expect(createReleaseOverlay(base, signing).bundle.macOS).toEqual({
      entitlements: "Entitlements.plist", files: { "embedded.provisionprofile": signing.CADENCE_APPLE_PROVISIONING_PROFILE },
    });
    const preview = createPreviewOverlay(base, { ...signing, CADENCE_UPDATER_ENDPOINT: PREVIEW_ENDPOINT }, "0.1.1-preview.46");
    expect(preview.bundle.macOS).not.toHaveProperty("entitlements");
    expect(preview.bundle.macOS).not.toHaveProperty("files");
  });
  it("embeds a normalized key envelope and rejects base64 accepted by permissive Node decoding but rejected by the updater", () => {
    const overlay = createReleaseOverlay(base, { ...env, CADENCE_UPDATER_PUBLIC_KEY: `  ${publicKey}\n` });
    expect(overlay.plugins.updater.pubkey).toBe(publicKey);
    expect(validateReleaseConfiguration(base, overlay)).toEqual([]);
    expect(publicKey.endsWith("=")).toBe(true);
    for (const malformed of [publicKey.replace(/=+$/, ""), `${publicKey}=`, Buffer.concat([Buffer.from("untrusted comment: "), Buffer.from([0xff]),
      Buffer.from("\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n")]).toString("base64")]) {
      expect(() => decodeUpdaterPublicKey(malformed)).toThrow();
    }
  });
  it("builds an explicit ad hoc preview with the dedicated feed without modifying production configuration", () => {
    const preview = createPreviewOverlay(base, { ...env, CADENCE_UPDATER_ENDPOINT: PREVIEW_ENDPOINT, APPLE_PASSWORD: "private-password" }, "0.1.1-preview.2");
    expect(preview).toMatchObject({ version: "0.1.1-preview.2", identifier: "app.cadence.desktop", productName: "Cadence",
      bundle: { createUpdaterArtifacts: true, macOS: { signingIdentity: "-", minimumSystemVersion: "14.0", hardenedRuntime: true } } });
    expect(validatePreviewConfiguration(base, preview)).toEqual([]);
    expect(base.version).toBe("0.1.0");
    expect(base.bundle.macOS).not.toHaveProperty("signingIdentity");
    expect(JSON.stringify(preview)).not.toContain("private-password");
  });
  it("allows only the exact reviewed QA feed alongside the dedicated preview feed", () => {
    const preview = createPreviewOverlay(base, { ...env, CADENCE_UPDATER_ENDPOINT: UPDATER_QA_ENDPOINT }, "0.1.1-preview.46");
    expect(validatePreviewConfiguration(base, preview)).toEqual([]);
    for (const endpoint of [UPDATER_QA_ENDPOINT.replace("https:", "http:"), `${UPDATER_QA_ENDPOINT}?other=1`,
      UPDATER_QA_ENDPOINT.replace("20260928", "20260929"), UPDATER_QA_ENDPOINT.replace("cadence-me/", "another-owner/")]) {
      expect(validatePreviewConfiguration(base, createPreviewOverlay(base, { ...env, CADENCE_UPDATER_ENDPOINT: endpoint }, "0.1.1-preview.46")).length).toBeGreaterThan(0);
    }
  });
  it("requires an explicit preview version and prevents previews using an unreviewed update channel", () => {
    for (const version of ["", "0.1.1", "0.1.1-beta.1", "0.1.1-preview.01", "../0.1.1-preview.1"]) {
      expect(validatePreviewConfiguration(base, createPreviewOverlay(base, { ...env, CADENCE_UPDATER_ENDPOINT: PREVIEW_ENDPOINT }, version)).length).toBeGreaterThan(0);
    }
    const wrongFeed = createPreviewOverlay(base, env, "0.1.1-preview.1");
    expect(validatePreviewConfiguration(base, wrongFeed).join(" ")).toContain("dedicated preview feed");
    const wrongIdentity = createPreviewOverlay(base, { ...env, CADENCE_UPDATER_ENDPOINT: PREVIEW_ENDPOINT }, "0.1.1-preview.1");
    wrongIdentity.bundle.macOS.signingIdentity = "Developer ID Application: Example";
    expect(validatePreviewConfiguration(base, wrongIdentity).join(" ")).toContain("ad hoc");
  });
  it("removes every Apple credential from preview child processes while preserving updater signing and forcing CI", () => {
    const caller = { PATH: "/release/tools", CI: "false", APPLE_ID: "secret-id", APPLE_PASSWORD: "secret-password",
      APPLE_CERTIFICATE: "secret-certificate", APPLE_API_KEY_PATH: "/private/key", APPLE_SIGNING_IDENTITY: "Developer ID Application: Example",
      TAURI_SIGNING_PRIVATE_KEY: "updater-private-key", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "updater-password", TAURI_CONFIG: "unreviewed", TAURI_BUNDLER_DMG_IGNORE_CI: "true" };
    expect(createPreviewBuildEnvironment(caller)).toEqual({ PATH: "/release/tools", CI: "true", TAURI_BUNDLER_DMG_IGNORE_CI: "false", VITE_CADENCE_CHATGPT_PLAN: "", VITE_CADENCE_ALONGSIDE: "1",
      CADENCE_LEGACY_KEYCHAIN_QA: "1", TAURI_SIGNING_PRIVATE_KEY: "updater-private-key", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "updater-password" });
    expect(caller.APPLE_PASSWORD).toBe("secret-password");
    const publicAuth = { VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" };
    expect(validatePreviewBuildEnvironment({ TAURI_SIGNING_PRIVATE_KEY: "updater-key", ...publicAuth })).toEqual([]);
    expect(validatePreviewBuildEnvironment({}).join(" ")).toContain("TAURI_SIGNING_PRIVATE_KEY");
    expect(validatePreviewBuildEnvironment(caller).join(" ")).toContain("TAURI_CONFIG");
    expect(validateSigningEnvironment({ TAURI_SIGNING_PRIVATE_KEY: "updater-key" }).join(" ")).toContain("VITE_SUPABASE_URL");
  });
  it("refuses account-sync preview builds without public Supabase configuration", () => {
    const signing = { TAURI_SIGNING_PRIVATE_KEY: "updater-key" };
    const anonPayload = Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url");
    expect(validatePreviewBuildEnvironment({ ...signing, VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_ANON_KEY: `x.${anonPayload}.x` })).toEqual([]);
    for (const candidate of [
      signing,
      { ...signing, VITE_SUPABASE_URL: "http://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" },
      { ...signing, VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_secret_private" },
      { ...signing, VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_ANON_KEY: `x.${Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url")}.x` },
    ]) expect(validatePreviewBuildEnvironment(candidate).length).toBeGreaterThan(0);
  });
  it("requires a public production service origin explicitly permitted by the native CSP", () => {
    const native = JSON.parse(readFileSync("apps/desktop/src-tauri/tauri.conf.json", "utf8"));
    const origin = "https://app.cadence-me.com";
    for (const value of [origin, `${origin}/`, `  ${origin}  `, "https://cadence-blush-three.vercel.app"]) {
      expect(validateDesktopPublicServiceEnvironment({ VITE_CALENDAR_BROKER_ORIGIN: value }, native)).toEqual([]);
    }
    for (const value of [undefined, "", "http://app.cadence-me.com", "https://example.com", "https://localhost",
      "https://user:private-password@app.cadence-me.com", `${origin}/api`, `${origin}?key=private-key`, `${origin}#fragment`]) {
      const errors = validateDesktopPublicServiceEnvironment({ VITE_CALENDAR_BROKER_ORIGIN: value }, native);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join(" ")).not.toMatch(/private-password|private-key/);
    }
    const blocked = { app: { security: { csp: "default-src 'self'; connect-src https://*.cadence-me.com" } } };
    expect(validateDesktopPublicServiceEnvironment({ VITE_CALENDAR_BROKER_ORIGIN: origin }, blocked).join(" ")).toContain("production CSP");
    for (const policy of [native.app.security.csp, native.app.security.devCsp]) {
      expect(policy).toContain(` ${origin};`);
      expect(policy).toContain("https://cadence-blush-three.vercel.app");
    }
    expect(validatePreviewBuildEnvironment({ TAURI_SIGNING_PRIVATE_KEY: "updater-key",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" })).toEqual([]);
  });
  it("disables Finder scripting even when the caller environment overrides CI defaults", () => {
    const caller = { CI: "false", TAURI_BUNDLER_DMG_IGNORE_CI: "true", CADENCE_LEGACY_KEYCHAIN_QA: "1", PATH: "/release/tools" };
    expect([createReleaseBuildEnvironment(caller), caller]).toEqual([
      { CI: "true", TAURI_BUNDLER_DMG_IGNORE_CI: "false", PATH: "/release/tools", VITE_CADENCE_CHATGPT_PLAN: "", VITE_CADENCE_ALONGSIDE: "1" },
      { CI: "false", TAURI_BUNDLER_DMG_IGNORE_CI: "true", CADENCE_LEGACY_KEYCHAIN_QA: "1", PATH: "/release/tools" },
    ]);
  });
  it.concurrent.each([".env.production", ".env.local"])("keeps the published plan switch off when %s enables it", async (filename) => {
    const directory = mkdtempSync(join(tmpdir(), "cadence-plan-release-"));
    try {
      writeFileSync(join(directory, filename), "VITE_CADENCE_CHATGPT_PLAN=1\n");
      const environments = [{}, createReleaseBuildEnvironment({}), createDevBuildEnvironment({ VITE_CADENCE_CHATGPT_PLAN: "1" })];
      // One child reads each caller environment in turn, as Vite sees it in a build started with exactly that environment.
      const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "--eval", `import { loadEnv } from "vite";
const values = JSON.parse(process.argv[2]).map((environment) => {
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, { NODE_ENV: "production", ...environment });
  return loadEnv("production", process.argv[1], "VITE_").VITE_CADENCE_CHATGPT_PLAN;
});
process.stdout.write(JSON.stringify(values));`, directory, JSON.stringify(environments)], { env: { NODE_ENV: "production" } });
        let stdout = "", stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
        child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
      expect(result.status, result.stderr).toBe(0);
      const [unpinned, release, dev] = JSON.parse(result.stdout);
      // Exercise Vite's actual precedence, including a file that would activate an unpinned build.
      expect(unpinned).toBe("1");
      expect(release).toBe("");
      expect(dev).toBe("1");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it("uses the final identity without mutating active native configuration or copying signing secrets", () => {
    const overlay = createReleaseOverlay(base, { ...env, TAURI_SIGNING_PRIVATE_KEY: "private-value", APPLE_PASSWORD: "private-password" });
    expect(overlay).toMatchObject({ productName: "Cadence", identifier: "app.cadence.desktop", bundle: { createUpdaterArtifacts: true } });
    expect(overlay.app.windows[0]).toMatchObject({ title: "Cadence", width: 1040 });
    expect(base.identifier).toBe("app.cadence.desktop-spike");
    expect(JSON.stringify(overlay)).not.toContain("private-");
    expect(validateReleaseConfiguration(base, overlay)).toEqual([]);
  });
  it("rejects absent, placeholder, insecure, credential-bearing and retired-repo endpoints or invalid keys", () => {
    for (const endpoint of [
      "",
      "http://updates.cadence-test.org/latest.json",
      "https://example.com/latest.json",
      "https://updates.invalid/latest.json",
      "https://user:secret@updates.cadence-test.org/latest.json",
      "https://github.com/emixd12/cadence/releases/download/desktop-stable/latest.json",
      "https://github.com/emixd12/habit-tracking-app/releases/download/desktop-stable/latest.json",
    ]) {
      expect(validateReleaseConfiguration(base, createReleaseOverlay(base, { ...env, CADENCE_UPDATER_ENDPOINT: endpoint })).length).toBeGreaterThan(0);
    }
    expect(validateReleaseConfiguration(base, createReleaseOverlay(base, { ...env, CADENCE_UPDATER_ENDPOINT: STABLE_ENDPOINT }))).toEqual([]);
    for (const key of ["", "placeholder", Buffer.from("private key data").toString("base64")]) {
      expect(() => decodeUpdaterPublicKey(key)).toThrow();
    }
  });
  it("rejects weakened native identity, TLS, minimum OS and artifact settings", () => {
    const good = createReleaseOverlay(base, env);
    for (const overlay of [
      { ...good, identifier: base.identifier },
      { ...good, bundle: { ...good.bundle, createUpdaterArtifacts: false } },
      { ...good, plugins: { updater: { ...good.plugins.updater, dangerousAcceptInvalidCerts: true } } },
    ]) expect(validateReleaseConfiguration(base, overlay).length).toBeGreaterThan(0);
    expect(validateReleaseConfiguration({ ...base, bundle: { macOS: { minimumSystemVersion: "13.0", hardenedRuntime: false } } }, good).length).toBeGreaterThan(0);
  });
  it("builds dev-signed apps with production entitlements, the stable feed and no release artifacts", () => {
    const signing = { ...env, CADENCE_UPDATER_ENDPOINT: STABLE_ENDPOINT, CADENCE_APPLE_PROVISIONING_PROFILE: "/protected/Cadence.provisionprofile" };
    const overlay = createDevOverlay(base, signing, "0.1.1-dev.1");
    expect(overlay).toMatchObject({ version: "0.1.1-dev.1", identifier: "app.cadence.desktop", productName: "Cadence",
      bundle: { targets: ["app"], createUpdaterArtifacts: false, macOS: { entitlements: "Entitlements.plist", signingIdentity: "-",
        files: { "embedded.provisionprofile": signing.CADENCE_APPLE_PROVISIONING_PROFILE } } } });
    expect(validateDevConfiguration(base, overlay)).toEqual([]);
    expect(base.version).toBe("0.1.0");
  });
  it("rejects dev versions that a release from the same source could precede, other feeds and release artifacts", () => {
    const signing = { ...env, CADENCE_UPDATER_ENDPOINT: STABLE_ENDPOINT, CADENCE_APPLE_PROVISIONING_PROFILE: "/protected/Cadence.provisionprofile" };
    for (const version of ["", "0.1.1", "0.1.0-dev.1", "0.0.9-dev.4", "0.1.1-dev.0", "0.1.1-dev.01", "0.1.1-preview.1", "../0.1.1-dev.1"]) {
      expect(validateDevConfiguration(base, createDevOverlay(base, signing, version)).length).toBeGreaterThan(0);
    }
    expect(validateDevConfiguration(base, createDevOverlay(base, signing, "0.1.0-dev.1")).join(" ")).toContain("above the source version 0.1.0");
    for (const endpoint of [PREVIEW_ENDPOINT, UPDATER_QA_ENDPOINT, "https://updates.cadence-test.org/latest.json"]) {
      expect(validateDevConfiguration(base, createDevOverlay(base, { ...signing, CADENCE_UPDATER_ENDPOINT: endpoint }, "0.1.1-dev.1")).join(" ")).toContain("stable feed");
    }
    const good = createDevOverlay(base, signing, "0.1.1-dev.1");
    for (const overlay of [
      { ...good, bundle: { ...good.bundle, targets: ["app", "dmg"] } },
      { ...good, bundle: { ...good.bundle, createUpdaterArtifacts: true } },
      createDevOverlay(base, { ...signing, CADENCE_APPLE_PROVISIONING_PROFILE: undefined }, "0.1.1-dev.1"),
      { ...good, bundle: { ...good.bundle, macOS: { ...good.bundle.macOS, signingIdentity: "Developer ID Application: Example (ABCDEFGHIJ)" } } },
      { ...good, identifier: base.identifier },
    ]) expect(validateDevConfiguration(base, overlay).length).toBeGreaterThan(0);
    expect(validateDevConfiguration({ ...base, version: "not-semver" }, good).join(" ")).toContain("source version");
  });
  it("gives the dev Tauri build no Apple credential or updater key, so it cannot notarize or sign release artifacts", () => {
    const caller = { PATH: "/release/tools", CI: "false", APPLE_ID: "secret-id", APPLE_PASSWORD: "secret-password", APPLE_TEAM_ID: "ABCDEFGHIJ",
      APPLE_API_ISSUER: "issuer", APPLE_API_KEY: "key-id", APPLE_API_KEY_PATH: "/private/key", APPLE_CERTIFICATE: "secret-certificate",
      APPLE_SIGNING_IDENTITY: "Developer ID Application: Example (ABCDEFGHIJ)", TAURI_SIGNING_PRIVATE_KEY: "updater-private-key",
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "updater-password", TAURI_CONFIG: "unreviewed", CADENCE_LEGACY_KEYCHAIN_QA: "1",
      VITE_SUPABASE_URL: "https://project.supabase.co" };
    expect(createDevBuildEnvironment(caller)).toEqual({ PATH: "/release/tools", CI: "true", TAURI_BUNDLER_DMG_IGNORE_CI: "false",
      VITE_SUPABASE_URL: caller.VITE_SUPABASE_URL });
    expect(caller.APPLE_PASSWORD).toBe("secret-password");
    const publicValues = { VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com" };
    expect(validateDevBuildEnvironment({ ...publicValues, APPLE_SIGNING_IDENTITY: caller.APPLE_SIGNING_IDENTITY })).toEqual([]);
    expect(validateDevBuildEnvironment(publicValues).join(" ")).toContain("APPLE_SIGNING_IDENTITY");
    expect(validateDevBuildEnvironment({ ...publicValues, APPLE_SIGNING_IDENTITY: "-" }).join(" ")).toContain("Developer ID Application");
    expect(validateDevBuildEnvironment({ APPLE_SIGNING_IDENTITY: caller.APPLE_SIGNING_IDENTITY }).join(" ")).toMatch(/VITE_SUPABASE_URL.*VITE_CALENDAR_BROKER_ORIGIN/);
    expect(validateDevBuildEnvironment({ ...publicValues, APPLE_SIGNING_IDENTITY: caller.APPLE_SIGNING_IDENTITY, TAURI_CONFIG: "{}" }).join(" ")).toContain("TAURI_CONFIG");
  });
  it("orders versions by SemVer precedence, so the next release supersedes its dev builds", () => {
    const ordered = ["0.1.2", "0.1.5", "0.1.6-dev.1", "0.1.6-dev.2", "0.1.6-dev.10", "0.1.6-rc.1", "0.1.6", "0.1.10", "1.0.0-dev.1"];
    for (const [index, version] of ordered.entries()) {
      for (const later of ordered.slice(index + 1)) {
        expect(compareVersions(version, later)).toBe(-1);
        expect(compareVersions(later, version)).toBe(1);
      }
      expect(compareVersions(version, version)).toBe(0);
    }
    expect(compareVersions("0.1.6-dev", "0.1.6-dev.1")).toBe(-1);
    expect(() => compareVersions("0.1", "0.1.6")).toThrow();
  });
  it("requires real signing and one complete notarization credential set without printing values", () => {
    expect(validateSigningEnvironment({})).toHaveLength(6);
    const credentials = { APPLE_SIGNING_IDENTITY: "Developer ID Application: Test (ABCDEFGHIJ)", TAURI_SIGNING_PRIVATE_KEY: "test-key", APPLE_ID: "private@example.org", APPLE_PASSWORD: "private-password", APPLE_TEAM_ID: "ABCDEFGHIJ",
      VITE_SUPABASE_URL: "https://project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      VITE_CALENDAR_BROKER_ORIGIN: "https://app.cadence-me.com" };
    expect(validateSigningEnvironment(credentials)).toEqual([]);
    expect(validateSigningEnvironment({ ...credentials, APPLE_SIGNING_IDENTITY: "-" })).toHaveLength(1);
    expect(validateSigningEnvironment({ ...credentials, APPLE_PASSWORD: "" }).join(" ")).not.toContain("private@example.org");
    // Ticket 299: a published build never turns on the hidden ChatGPT plan feature.
    expect(validateSigningEnvironment({ ...credentials, VITE_CADENCE_CHATGPT_PLAN: "1" }).join(" ")).toContain("VITE_CADENCE_CHATGPT_PLAN");
    expect(validateSigningEnvironment({ ...credentials, VITE_CADENCE_CHATGPT_PLAN: "" })).toEqual([]);
    // Ticket 365 (owner decision, 2026-11-28): published builds ship alongside enabled.
    expect(validateSigningEnvironment({ ...credentials, VITE_CADENCE_ALONGSIDE: "1" })).toEqual([]);
    expect(validateSigningEnvironment({ ...credentials, VITE_CADENCE_ALONGSIDE: "" })).toEqual([]);
  });
});
