// Ticket 409: types and validation for the future iPhone app's Live Activity push tokens.
// Contract only: no table, no route and no migration exist for these yet. The activation
// ticket decides where registrations are stored and which route accepts them.
//
// ActivityKit hands the app two kinds of token
// (https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications):
// - a push-to-start token per ActivityAttributes type (`pushToStartTokenUpdates`, iOS 17.2+),
//   which starts a new Live Activity from the server;
// - an update token per running activity (`pushTokenUpdates`), which updates and ends it.
// Both change over time; the app sends the current set and the server replaces the old one.

export type ApnsEnvironment = "sandbox" | "production";

export const APNS_ENVIRONMENTS: readonly ApnsEnvironment[] = ["sandbox", "production"];

/** Input bounds for one registration. Structural limits, not rules about a person's data. */
export const LIVE_ACTIVITY_REGISTRATION_LIMITS = Object.freeze({
  maxPushToStartTokens: 8,
  maxActivityTokens: 32,
});

export type PushToStartTokenRegistration = Readonly<{
  /** The Swift ActivityAttributes type name the token starts activities of. */
  attributesType: string;
  /** Lowercase hex APNs token. */
  token: string;
}>;

export type ActivityUpdateTokenRegistration = Readonly<{
  /** ActivityKit's `Activity.id`. */
  activityId: string;
  attributesType: string;
  token: string;
}>;

export type LiveActivityTokenRegistration = Readonly<{
  /** A random UUID the app generates once per install. */
  deviceId: string;
  /** The `aps-environment` the build was signed with; tokens only work on that APNs host. */
  environment: ApnsEnvironment;
  pushToStartTokens: readonly PushToStartTokenRegistration[];
  activityTokens: readonly ActivityUpdateTokenRegistration[];
}>;

export type RegistrationProblem = Readonly<{
  field: string;
  problem: "required" | "invalid" | "duplicate" | "too_many" | "unknown_field";
}>;

export type RegistrationParseResult =
  | Readonly<{ ok: true; value: LiveActivityTokenRegistration }>
  | Readonly<{ ok: false; problems: readonly RegistrationProblem[] }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVITY_ID = /^[A-Za-z0-9-]{1,128}$/;
const ATTRIBUTES_TYPE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
/** APNs tokens are hex bytes. Apple says not to assume a fixed length; 32 bytes is typical. */
const APNS_TOKEN = /^(?:[0-9a-f]{2}){16,256}$/;

/** Returns the token in lowercase when it is a plausible APNs token, else null. */
export function normalizeApnsToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.toLowerCase();
  return APNS_TOKEN.test(token) ? token : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownFields(record: Record<string, unknown>, allowed: readonly string[], prefix: string): RegistrationProblem[] {
  return Object.keys(record)
    .filter((key) => !allowed.includes(key))
    .sort()
    .map((key) => ({ field: `${prefix}${key}`, problem: "unknown_field" as const }));
}

function list(
  input: Record<string, unknown>,
  key: string,
  max: number,
  problems: RegistrationProblem[],
): unknown[] {
  const value = input[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push({ field: key, problem: "invalid" });
    return [];
  }
  if (value.length > max) {
    problems.push({ field: key, problem: "too_many" });
    return [];
  }
  return value;
}

/**
 * Validates a device's Live Activity token registration. Strict: unknown fields, duplicate
 * attribute types or activity IDs and malformed tokens are problems, never ignored.
 */
export function parseLiveActivityTokenRegistration(input: unknown): RegistrationParseResult {
  if (!isRecord(input)) return { ok: false, problems: [{ field: "", problem: "invalid" }] };
  const problems: RegistrationProblem[] = unknownFields(
    input,
    ["deviceId", "environment", "pushToStartTokens", "activityTokens"],
    "",
  );

  const deviceId = input.deviceId;
  if (deviceId === undefined) problems.push({ field: "deviceId", problem: "required" });
  else if (typeof deviceId !== "string" || !UUID.test(deviceId)) problems.push({ field: "deviceId", problem: "invalid" });

  const environment = input.environment;
  if (environment === undefined) problems.push({ field: "environment", problem: "required" });
  else if (!APNS_ENVIRONMENTS.includes(environment as ApnsEnvironment)) problems.push({ field: "environment", problem: "invalid" });

  const pushToStartTokens: PushToStartTokenRegistration[] = [];
  const seenTypes = new Set<string>();
  list(input, "pushToStartTokens", LIVE_ACTIVITY_REGISTRATION_LIMITS.maxPushToStartTokens, problems).forEach((item, index) => {
    const prefix = `pushToStartTokens[${index}].`;
    if (!isRecord(item)) {
      problems.push({ field: `pushToStartTokens[${index}]`, problem: "invalid" });
      return;
    }
    problems.push(...unknownFields(item, ["attributesType", "token"], prefix));
    const token = normalizeApnsToken(item.token);
    const attributesType = typeof item.attributesType === "string" && ATTRIBUTES_TYPE.test(item.attributesType) ? item.attributesType : null;
    if (!attributesType) problems.push({ field: `${prefix}attributesType`, problem: item.attributesType === undefined ? "required" : "invalid" });
    if (!token) problems.push({ field: `${prefix}token`, problem: item.token === undefined ? "required" : "invalid" });
    if (attributesType && seenTypes.has(attributesType)) problems.push({ field: `${prefix}attributesType`, problem: "duplicate" });
    if (attributesType) seenTypes.add(attributesType);
    if (attributesType && token) pushToStartTokens.push({ attributesType, token });
  });

  const activityTokens: ActivityUpdateTokenRegistration[] = [];
  const seenActivities = new Set<string>();
  list(input, "activityTokens", LIVE_ACTIVITY_REGISTRATION_LIMITS.maxActivityTokens, problems).forEach((item, index) => {
    const prefix = `activityTokens[${index}].`;
    if (!isRecord(item)) {
      problems.push({ field: `activityTokens[${index}]`, problem: "invalid" });
      return;
    }
    problems.push(...unknownFields(item, ["activityId", "attributesType", "token"], prefix));
    const token = normalizeApnsToken(item.token);
    const activityId = typeof item.activityId === "string" && ACTIVITY_ID.test(item.activityId) ? item.activityId : null;
    const attributesType = typeof item.attributesType === "string" && ATTRIBUTES_TYPE.test(item.attributesType) ? item.attributesType : null;
    if (!activityId) problems.push({ field: `${prefix}activityId`, problem: item.activityId === undefined ? "required" : "invalid" });
    if (!attributesType) problems.push({ field: `${prefix}attributesType`, problem: item.attributesType === undefined ? "required" : "invalid" });
    if (!token) problems.push({ field: `${prefix}token`, problem: item.token === undefined ? "required" : "invalid" });
    if (activityId && seenActivities.has(activityId)) problems.push({ field: `${prefix}activityId`, problem: "duplicate" });
    if (activityId) seenActivities.add(activityId);
    if (activityId && attributesType && token) activityTokens.push({ activityId, attributesType, token });
  });

  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    value: {
      deviceId: (deviceId as string).toLowerCase(),
      environment: environment as ApnsEnvironment,
      pushToStartTokens,
      activityTokens,
    },
  };
}
