import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";

// Runs the real verifier with stubbed codesign/security output. Signed-artifact evidence comes from release runs.
const script = path.resolve("apps/desktop/scripts/verify-entitlements.py");
const team = "HK26VT477G";
const identifier = `${team}.app.cadence.desktop`;

function plist(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">${body}</plist>
`;
}

// Production also signs the Hardened Runtime location entitlement, which profiles never list.
function entitlements(groups = [identifier], extra = "<key>com.apple.security.personal-information.location</key><true/>"): string {
  return `<dict>
  <key>com.apple.application-identifier</key><string>${identifier}</string>
  <key>com.apple.developer.team-identifier</key><string>${team}</string>
  <key>keychain-access-groups</key><array>${groups.map((group) => `<string>${group}</string>`).join("")}</array>
  ${extra}
</dict>`;
}

function profile({ teamId = team, groups = [`${team}.*`], expires = "2031-09-17T00:00:00Z" } = {}): string {
  return plist(`<dict>
  <key>TeamIdentifier</key><array><string>${teamId}</string></array>
  <key>ExpirationDate</key><date>${expires}</date>
  <key>Entitlements</key><dict>
    <key>com.apple.application-identifier</key><string>${identifier}</string>
    <key>com.apple.developer.team-identifier</key><string>${team}</string>
    <key>keychain-access-groups</key><array>${groups.map((group) => `<string>${group}</string>`).join("")}</array>
  </dict>
</dict>`);
}

const directories: string[] = [];
afterAll(() => { for (const directory of directories) rmSync(directory, { recursive: true, force: true }); });

// Every test has its own directory, so they run concurrently.
function setup() {
  const directory = mkdtempSync(path.join(tmpdir(), "cadence-entitlements-"));
  directories.push(directory);
  const app = path.join(directory, "Cadence.app");
  mkdirSync(path.join(app, "Contents"), { recursive: true });
  mkdirSync(path.join(directory, "bin"));
  const expected = path.join(directory, "Entitlements.plist");
  writeFileSync(expected, plist(entitlements()));
  writeFileSync(path.join(directory, "signed.plist"), plist(entitlements()));
  writeFileSync(path.join(directory, "profile.plist"), profile());
  writeFileSync(path.join(app, "Contents", "embedded.provisionprofile"), "synthetic signed profile");
  // codesign prints signed entitlements; security prints the decoded profile.
  for (const [tool, source] of [["codesign", "signed.plist"], ["security", "profile.plist"]]) {
    const stub = path.join(directory, "bin", tool);
    writeFileSync(stub, `#!/bin/sh\nexec cat '${path.join(directory, source)}'\n`);
    chmodSync(stub, 0o700);
  }
  const env = { ...process.env, PATH: `${path.join(directory, "bin")}:${process.env.PATH}` };
  const verify = () => new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
    const child = spawn("python3", ["-I", script, app, expected], { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stderr }));
  });
  return { directory, app, expected, verify };
}

type Context = ReturnType<typeof setup>;

describe.skipIf(process.platform === "win32")("production entitlement verifier", () => {
  it.concurrent("accepts signed entitlements that match and a profile that authorizes them", async () => {
    const { verify } = setup();
    const result = await verify();
    expect(result.status, result.stderr).toBe(0);
  });

  it.concurrent.each([
    ["missing signed entitlements", ({ directory }: Context) => writeFileSync(path.join(directory, "signed.plist"), ""), "could not be read"],
    ["a different Keychain group", ({ directory }: Context) => writeFileSync(path.join(directory, "signed.plist"), plist(entitlements([`${team}.other`]))), "do not exactly match"],
    ["no embedded profile", ({ app }: Context) => rmSync(path.join(app, "Contents", "embedded.provisionprofile")), "must embed"],
    ["a symlinked profile", ({ directory, app }: Context) => {
      rmSync(path.join(app, "Contents", "embedded.provisionprofile"));
      symlinkSync(path.join(directory, "profile.plist"), path.join(app, "Contents", "embedded.provisionprofile"));
    }, "must embed"],
    ["another team's profile", ({ directory }: Context) => writeFileSync(path.join(directory, "profile.plist"), profile({ teamId: "ABCDEFGHIJ" })), "different team"],
    ["an expired profile", ({ directory }: Context) => writeFileSync(path.join(directory, "profile.plist"), profile({ expires: "2020-01-01T00:00:00Z" })), "expired"],
    ["a profile without the Keychain group", ({ directory }: Context) => writeFileSync(path.join(directory, "profile.plist"), profile({ groups: ["ABCDEFGHIJ.*"] })), "keychain-access-groups"],
    ["a false location entitlement", ({ directory, expected }: Context) => {
      const value = plist(entitlements([identifier], "<key>com.apple.security.personal-information.location</key><false/>"));
      writeFileSync(expected, value); writeFileSync(path.join(directory, "signed.plist"), value);
    }, "must be true"],
    ["another runtime exception the profile does not authorize", ({ directory, expected }: Context) => {
      const value = plist(entitlements([identifier], "<key>com.apple.security.cs.disable-library-validation</key><true/>"));
      writeFileSync(expected, value); writeFileSync(path.join(directory, "signed.plist"), value);
    }, "does not authorize com.apple.security.cs.disable-library-validation"],
  ] as const)("rejects %s", async (_name, change, message) => {
    const context = setup();
    change(context);
    const result = await context.verify();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });
});

describe("production location access (Ticket 165)", () => {
  // Hardened Runtime blocks Location Services unless the signature carries this entitlement.
  it("signs the location entitlement and declares the macOS usage strings", () => {
    const native = path.resolve("apps/desktop/src-tauri");
    expect(readFileSync(path.join(native, "Entitlements.plist"), "utf8"))
      .toMatch(/<key>com\.apple\.security\.personal-information\.location<\/key>\s*<true\/>/);
    const info = readFileSync(path.join(native, "Info.plist"), "utf8");
    expect(info).toContain("<key>NSLocationUsageDescription</key>");
    expect(info).toContain("<key>NSLocationWhenInUseUsageDescription</key>");
  });
});
