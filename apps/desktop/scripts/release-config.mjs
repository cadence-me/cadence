export const RELEASE_IDENTIFIER = "app.cadence.desktop";
export const RELEASE_NAME = "Cadence";
export const RELEASE_TARGET = "aarch64-apple-darwin";
export const PREVIEW_ENDPOINT = "https://github.com/cadence-me/cadence/releases/download/desktop-preview/latest.json";
export const UPDATER_QA_ENDPOINT = "https://github.com/cadence-me/cadence/releases/download/desktop-updater-qa-20260928/latest.json";
export const STABLE_ENDPOINT = "https://github.com/cadence-me/cadence/releases/download/desktop-stable/latest.json";
export const DEV_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-dev\.[1-9]\d*$/;

function createBuildEnvironment(env) {
  const buildEnvironment = { ...env, CI: "true", TAURI_BUNDLER_DMG_IGNORE_CI: "false" };
  delete buildEnvironment.CADENCE_LEGACY_KEYCHAIN_QA;
  return buildEnvironment;
}

export function createReleaseBuildEnvironment(env) {
  // An explicit empty value outranks Vite's .env files. An absent key does not.
  // Ticket 365 (owner decision, 2026-11-28): published builds ship the alongside setting enabled.
  return { ...createBuildEnvironment(env), VITE_CADENCE_CHATGPT_PLAN: "", VITE_CADENCE_ALONGSIDE: "1" };
}

export function createPreviewBuildEnvironment(env) {
  // Never let installed Apple credentials turn a preview into an accidental notarization submission.
  return { ...createReleaseBuildEnvironment(Object.fromEntries(Object.entries(env)
    .filter(([key]) => !key.startsWith("APPLE_") && key !== "TAURI_CONFIG"))), CADENCE_LEGACY_KEYCHAIN_QA: "1" };
}

export function createDevBuildEnvironment(env) {
  // Tauri gets no Apple credential, so it signs ad hoc and cannot notarize, and no updater key,
  // so it cannot sign release artifacts. release.mjs applies the Developer ID signature afterwards.
  return createBuildEnvironment(Object.fromEntries(Object.entries(env)
    .filter(([key]) => !(key.startsWith("APPLE_") || key.startsWith("TAURI_SIGNING_PRIVATE_KEY") || key === "TAURI_CONFIG"))));
}

export function createReleaseOverlay(base, env) {
  return {
    productName: RELEASE_NAME,
    identifier: RELEASE_IDENTIFIER,
    build: { beforeBuildCommand: "" },
    app: { windows: base.app.windows.map((window) => ({ ...window, title: RELEASE_NAME })) },
    bundle: { targets: ["app", "dmg"], createUpdaterArtifacts: true,
      macOS: { entitlements: "Entitlements.plist",
        files: { "embedded.provisionprofile": env.CADENCE_APPLE_PROVISIONING_PROFILE ?? "" } } },
    plugins: { updater: { pubkey: (env.CADENCE_UPDATER_PUBLIC_KEY ?? "").trim(), endpoints: [env.CADENCE_UPDATER_ENDPOINT ?? ""], dangerousInsecureTransportProtocol: false, dangerousAcceptInvalidCerts: false, dangerousAcceptInvalidHostnames: false } },
  };
}

export function createPreviewOverlay(base, env, version) {
  const overlay = createReleaseOverlay(base, env);
  return { ...overlay, version, bundle: { ...overlay.bundle,
    macOS: { signingIdentity: "-", minimumSystemVersion: "14.0", hardenedRuntime: true } } };
}

export function createDevOverlay(base, env, version) {
  // Production identity, entitlements and profile, but only the app bundle: no DMG and no updater archive.
  // Tauri signs ad hoc, without contacting Apple; release.mjs then signs with the Developer ID identity.
  const overlay = createReleaseOverlay(base, env);
  return { ...overlay, version, bundle: { ...overlay.bundle, targets: ["app"], createUpdaterArtifacts: false,
    macOS: { ...overlay.bundle.macOS, signingIdentity: "-" } } };
}

export function validatePreviewConfiguration(base, overlay) {
  const errors = validateReleaseConfiguration({ ...base, version: overlay.version }, overlay);
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-preview\.[1-9]\d*$/.test(overlay.version ?? "")) {
    errors.push("An explicit preview SemVer such as 0.1.1-preview.1 is required.");
  }
  if (overlay.bundle?.macOS?.signingIdentity !== "-") errors.push("Preview builds require ad hoc signing.");
  if (![PREVIEW_ENDPOINT, UPDATER_QA_ENDPOINT].includes(overlay.plugins?.updater?.endpoints?.[0])) errors.push("Preview builds must use the dedicated preview feed or reviewed updater QA feed in cadence-me/cadence.");
  return errors;
}

export function validatePreviewBuildEnvironment(env) {
  const errors = [];
  if (!env.TAURI_SIGNING_PRIVATE_KEY?.trim()) errors.push("TAURI_SIGNING_PRIVATE_KEY is required to sign preview updater artifacts.");
  if (env.TAURI_CONFIG) errors.push("Unset TAURI_CONFIG; preview configuration comes from the reviewed preview overlay.");
  errors.push(...validateDesktopPublicSupabaseEnvironment(env));
  return errors;
}

export function validateDevConfiguration(base, overlay) {
  const errors = validateNativeConfiguration({ ...base, version: overlay.version }, overlay);
  if (!DEV_VERSION_PATTERN.test(overlay.version ?? "")) errors.push("An explicit dev SemVer such as 0.1.6-dev.1 is required.");
  else {
    try {
      // A release cut from this source must never be older than the dev build it replaces.
      if (compareVersions(overlay.version.split("-")[0], (base.version ?? "").split("+")[0]) <= 0) errors.push(`The dev version must start above the source version ${base.version}.`);
    } catch { errors.push("The source version in tauri.conf.json must be a SemVer version."); }
  }
  if (overlay.bundle?.createUpdaterArtifacts !== false || overlay.bundle?.targets?.join() !== "app") errors.push("Dev-signed builds produce only the app bundle, without a DMG or updater archive.");
  if (overlay.bundle?.macOS?.entitlements !== "Entitlements.plist" || !overlay.bundle?.macOS?.files?.["embedded.provisionprofile"]) errors.push("Dev-signed builds require the production entitlements and provisioning profile.");
  if (overlay.bundle?.macOS?.signingIdentity !== "-") errors.push("Tauri must sign dev builds ad hoc; release.mjs applies the Developer ID signature.");
  if (overlay.plugins?.updater?.endpoints?.[0] !== STABLE_ENDPOINT) errors.push("Dev-signed builds must use the stable feed, so the next published release replaces them.");
  return errors;
}

export function validateDevBuildEnvironment(env, base) {
  const errors = [...validateDesktopPublicSupabaseEnvironment(env), ...validateDesktopPublicServiceEnvironment(env, base)];
  if (!env.APPLE_SIGNING_IDENTITY?.startsWith("Developer ID Application:")) errors.push("APPLE_SIGNING_IDENTITY must select a valid Developer ID Application certificate.");
  if (env.TAURI_CONFIG) errors.push("Unset TAURI_CONFIG; dev-signed configuration comes from the reviewed dev overlay.");
  return errors;
}

// SemVer precedence for the release, prerelease and dev versions Cadence uses.
export function compareVersions(left, right) {
  const parse = (value) => {
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(value ?? "");
    if (!match) throw new Error(`${value} is not a SemVer version.`);
    return { core: match.slice(1, 4).map(BigInt), prerelease: match[4]?.split(".") ?? [] };
  };
  const [a, b] = [parse(left), parse(right)];
  for (let index = 0; index < 3; index++) if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1;
  if (!a.prerelease.length || !b.prerelease.length) return Math.sign(b.prerelease.length - a.prerelease.length);
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
    const [x, y] = [a.prerelease[index], b.prerelease[index]];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const [xNumeric, yNumeric] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (xNumeric && yNumeric) return BigInt(x) < BigInt(y) ? -1 : 1;
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function validateDesktopPublicSupabaseEnvironment(env) {
  const errors = [];
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || env.VITE_SUPABASE_ANON_KEY?.trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error();
  } catch { errors.push("VITE_SUPABASE_URL must be a valid public HTTPS URL."); }
  if (!isPublicSupabaseKey(key)) errors.push("VITE_SUPABASE_PUBLISHABLE_KEY or legacy VITE_SUPABASE_ANON_KEY must contain a public Supabase key.");
  return errors;
}

export function validateDesktopPublicServiceEnvironment(env, base) {
  const origin = env.VITE_CALENDAR_BROKER_ORIGIN?.trim();
  let parsed;
  try {
    parsed = new URL(origin);
    if (!isReleaseUrl(origin) || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error();
  } catch {
    return ["VITE_CALENDAR_BROKER_ORIGIN must contain a public HTTPS origin for production Calendar, Daily Brief, and Travel."];
  }
  if (base) {
    const sources = base.app?.security?.csp?.split(";").map((directive) => directive.trim().split(/\s+/))
      .find(([directive]) => directive === "connect-src")?.slice(1) ?? [];
    if (!sources.includes(parsed.origin)) return ["The production CSP must explicitly allow VITE_CALENDAR_BROKER_ORIGIN in connect-src."];
  }
  return [];
}

function isPublicSupabaseKey(value) {
  if (!value || /^(?:sb_secret_|sbp_)/.test(value)) return false;
  if (value.startsWith("sb_publishable_")) return value.length > "sb_publishable_".length;
  const parts = value.split(".");
  if (parts.length !== 3) return false;
  try { return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).role === "anon"; }
  catch { return false; }
}

export function decodeUpdaterPublicKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.trim())) throw new Error("CADENCE_UPDATER_PUBLIC_KEY must contain the Tauri public key, not a path.");
  const bytes = Buffer.from(value.trim(), "base64");
  const decoded = bytes.toString("utf8");
  if (bytes.toString("base64") !== value.trim() || !Buffer.from(decoded, "utf8").equals(bytes)) throw new Error("CADENCE_UPDATER_PUBLIC_KEY must use canonical base64 and valid UTF-8.");
  const lines = decoded.trim().split(/\r?\n/);
  const key = Buffer.from(lines[1] ?? "", "base64");
  if (lines.length !== 2 || !lines[0].startsWith("untrusted comment:") || key.length !== 42 || key.subarray(0, 2).toString() !== "Ed"
    || key.toString("base64") !== lines[1]) throw new Error("CADENCE_UPDATER_PUBLIC_KEY is not a Tauri Minisign public key.");
  return decoded;
}

export function validateReleaseConfiguration(base, overlay) {
  const errors = validateNativeConfiguration(base, overlay);
  if (overlay.bundle?.createUpdaterArtifacts !== true || !["app", "dmg"].every((target) => overlay.bundle?.targets?.includes(target))) errors.push("Release builds require signed updater artifacts, app and DMG targets.");
  return errors;
}

function validateNativeConfiguration(base, overlay) {
  const errors = [];
  if (overlay.identifier !== RELEASE_IDENTIFIER || overlay.productName !== RELEASE_NAME) errors.push("Release identity must be Cadence / app.cadence.desktop.");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(base.version ?? "")) errors.push("The native version must be a SemVer version.");
  if (base.bundle?.macOS?.minimumSystemVersion !== "14.0" || base.bundle?.macOS?.hardenedRuntime !== true) errors.push("Release builds require macOS 14.0 minimum and hardened runtime.");
  const updater = overlay.plugins?.updater;
  try { decodeUpdaterPublicKey(updater?.pubkey); } catch (error) { errors.push(error.message); }
  if (!["dangerousInsecureTransportProtocol", "dangerousAcceptInvalidCerts", "dangerousAcceptInvalidHostnames"].every((flag) => updater?.[flag] === undefined || updater[flag] === false)) errors.push("Updater transport and certificate validation cannot be disabled.");
  if (!Array.isArray(updater?.endpoints) || updater.endpoints.length !== 1 || !isReleaseUrl(updater.endpoints[0])) errors.push("CADENCE_UPDATER_ENDPOINT must be the owner's public HTTPS feed URL, without credentials or placeholders.");
  else if (/^https:\/\/github\.com\/emixd12\/(?:cadence|habit-tracking-app)\//i.test(updater.endpoints[0])) errors.push(`CADENCE_UPDATER_ENDPOINT uses a retired emixd12 repository URL; use ${STABLE_ENDPOINT} (or the cadence-me preview feed for previews).`);
  return errors;
}

export function isReleaseUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash
      && url.hostname.includes(".") && !/^(localhost|127\.|0\.)/.test(url.hostname)
      && !/(^|\.)(example\.(com|org|net)|invalid|test|localhost)$/.test(url.hostname);
  } catch { return false; }
}

export function validateSigningEnvironment(env, base) {
  const errors = [...validateDesktopPublicSupabaseEnvironment(env), ...validateDesktopPublicServiceEnvironment(env, base)];
  if (!env.APPLE_SIGNING_IDENTITY?.startsWith("Developer ID Application:")) errors.push("APPLE_SIGNING_IDENTITY must select a valid Developer ID Application certificate.");
  if (!env.TAURI_SIGNING_PRIVATE_KEY?.trim()) errors.push("TAURI_SIGNING_PRIVATE_KEY is required; production keys are never generated by this script.");
  // Ticket 299 (owner decision, 2026-11-12): published builds ship the ChatGPT plan feature dormant.
  if (env.VITE_CADENCE_CHATGPT_PLAN?.trim()) errors.push("Unset VITE_CADENCE_CHATGPT_PLAN; the ChatGPT plan feature stays hidden in published builds until the owner turns it on.");
  const appleId = env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID;
  const apiKey = env.APPLE_API_ISSUER && env.APPLE_API_KEY && env.APPLE_API_KEY_PATH;
  if (!appleId && !apiKey) errors.push("Set one complete Apple notarization credential set: APPLE_ID/PASSWORD/TEAM_ID or APPLE_API_ISSUER/KEY/KEY_PATH.");
  if (env.TAURI_CONFIG) errors.push("Unset TAURI_CONFIG; release configuration comes from the reviewed release overlay.");
  return errors;
}
