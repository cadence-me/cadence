import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { ProviderCallTimeoutError } from "../lib/services/provider-call-timeout";
import { adaptGoogleCalendarItem, GoogleCalendarProviderError, readGoogleCalendarCalendars, readGoogleCalendarEvents, sanitizeGoogleCalendarText, type GoogleCalendarFetch, type GoogleCalendarReadInput } from "../lib/services/google-calendar-provider";
import { createCalendarAuthorization, exchangeCalendarCode, GOOGLE_CALENDAR_SCOPES, openCalendarSecret, readCalendarOAuthConfig, sealCalendarSecret } from "@/lib/services/google-calendar-oauth";
import { dailyBriefReadsGoogleCalendar, googleCalendarUsesAgentMcp } from "@cadence/core/services/daily-brief-sources";
import { GOOGLE_CALENDAR_AI_TRANSPORT_ENV, isGoogleCalendarAiTransportEnabled, readGoogleCalendarAiTransportMode } from "@/lib/services/google-calendar-ai-transport";
import { createGoogleCalendarMcpCache, DEFAULT_MCP_DAILY_PROJECT_ALERT_THRESHOLD, DEFAULT_MCP_DAILY_USER_LIMIT } from "@/lib/services/google-calendar-mcp-cache";
import type { CalendarListEntry } from "@/lib/types/google-calendar";
import type { ExternalEventSnapshotV1 } from "@cadence/core/types/external-event";

const firstPageUrl = new URL("./fixtures/google-calendar/events-page-1.json", import.meta.url);
const secondPageUrl = new URL("./fixtures/google-calendar/events-page-2.json", import.meta.url);

describe("Google Calendar provider adapter", () => {
  it("uses each field's timezone for a moved recurring event and its original start", () => {
    const result = adaptGoogleCalendarItem(
      {
        id: "moved",
        recurringEventId: "series",
        iCalUID: "series@example.test",
        originalStartTime: { dateTime: "2026-11-03T09:00:00", timeZone: "Europe/London" },
        start: { dateTime: "2026-11-03T10:00:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-03T10:30:00", timeZone: "America/Chicago" },
      },
      { calendar: readInput(fetch).calendars[0], requestTimezone: "UTC" },
    );
    expect(result).toMatchObject({
      kind: "event",
      event: {
        startAt: "2026-11-03T15:00:00Z",
        endAt: "2026-11-03T16:30:00Z",
        recurrence: { originalStart: { kind: "timed", startAt: "2026-11-03T09:00:00Z" } },
      },
    });
  });

  it("rejects invalid calendar-list JSON without retrying the page", async () => {
    const fetchPage = vi.fn(async () => new Response("{"));
    await expect(
      readGoogleCalendarCalendars({ accessToken: "test-token", fetch: fetchPage, maxRetries: 1, sleep: async () => {} }),
    ).rejects.toMatchObject({ failure: { code: "malformed_provider_response", retryable: false } });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("honors caller cancellation while a response body is still pending", async () => {
    const abort = new AbortController();
    const reading = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const responseBody = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          reading.resolve(controller);
        },
      },
      { highWaterMark: 0 },
    );
    const fetchPage = vi.fn(async () => new Response(responseBody));
    const pending = readGoogleCalendarEvents({ ...readInput(fetchPage), signal: abort.signal, maxRetries: 1 });
    const controller = await reading.promise;
    abort.abort();
    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: "timeout", retryable: false } });
    controller.close();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("accepts empty presentation strings without treating coverage as incomplete", () => {
    expect(
      adaptGoogleCalendarItem(
        {
          id: "empty-details",
          summary: "",
          description: "",
          location: "",
          start: { dateTime: "2026-09-16T10:00:00Z" },
          end: { dateTime: "2026-09-16T11:00:00Z" },
        },
        { calendar: { id: "work", name: "Work", timezone: "UTC", primary: true, selected: true, accessRole: "owner" }, requestTimezone: "UTC" },
      ),
    ).toMatchObject({ kind: "event", event: { title: "", description: "", location: "" } });
  });

  it("lists every readable calendar page with strict normalized metadata", async () => {
    const fetcher: GoogleCalendarFetch = vi.fn(async (request, init) => {
      const url = new URL(request.toString());
      expect(init?.headers).toEqual({ authorization: "Bearer calendar-token" });
      expect(url.searchParams.get("showHidden")).toBe("true");
      expect(url.searchParams.get("minAccessRole")).toBe("reader");
      if (!url.searchParams.has("pageToken")) {
        return Response.json({
          nextPageToken: "second",
          items: [
            { id: "work", summary: "Work", timeZone: "America/New_York", primary: true, selected: true, accessRole: "owner" },
            { id: "busy-only", summary: "Busy only", timeZone: "UTC", accessRole: "freeBusyReader" },
          ],
        });
      }
      return Response.json({ items: [{ id: "home", summary: "Home", timeZone: "UTC", accessRole: "reader" }] });
    });

    await expect(readGoogleCalendarCalendars({ accessToken: "calendar-token", fetch: fetcher })).resolves.toEqual([
      { id: "home", name: "Home", timezone: "UTC", primary: false, selected: false, accessRole: "reader" },
      { id: "work", name: "Work", timezone: "America/New_York", primary: true, selected: true, accessRole: "owner" },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("prefers per-user calendar names while preserving IDs and falling back for blank overrides", async () => {
    const calendars = await readGoogleCalendarCalendars({
      accessToken: "calendar-token",
      fetch: async (request) => {
        expect(new URL(request.toString()).searchParams.get("fields")).toContain("summaryOverride");
        return Response.json({
          items: [
            { id: "subscribed", summary: "Calendar", summaryOverride: " Northwestern Work ", timeZone: "UTC", accessRole: "reader" },
            { id: "blank", summary: "Original name", summaryOverride: " ", timeZone: "UTC", accessRole: "reader" },
            { id: "absent", summary: "Unchanged name", timeZone: "UTC", accessRole: "owner" },
          ],
        });
      },
    });
    expect(calendars.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "subscribed", name: "Northwestern Work" },
      { id: "blank", name: "Original name" },
      { id: "absent", name: "Unchanged name" },
    ]);
    expect(
      adaptGoogleCalendarItem(
        { id: "meeting", summary: "Meeting", start: { dateTime: "2026-09-21T10:00:00Z" }, end: { dateTime: "2026-09-21T11:00:00Z" } },
        { calendar: calendars[0]!, requestTimezone: "UTC" },
      ),
    ).toMatchObject({ kind: "event", event: { calendarId: "subscribed", calendarName: "Northwestern Work" } });
  });

  it("rejects malformed calendar metadata with a typed provider error", async () => {
    const promise = readGoogleCalendarCalendars({
      accessToken: "calendar-token",
      fetch: async () => Response.json({ items: [{ id: "bad", summary: "Bad", timeZone: "not-a-zone", accessRole: "reader" }] }),
    });

    await expect(promise).rejects.toBeInstanceOf(GoogleCalendarProviderError);
    await expect(promise).rejects.toMatchObject({ failure: { code: "malformed_provider_response", retryable: false } });
  });

  it("reads bounded pages into a complete safe snapshot with recurrence and tombstones", async () => {
    const [firstPage, secondPage] = await Promise.all([fixture(firstPageUrl), fixture(secondPageUrl)]);
    const requests: URL[] = [];
    const fetcher: GoogleCalendarFetch = vi.fn(async (request, init) => {
      const url = new URL(request.toString());
      requests.push(url);
      expect(init?.headers).toEqual({ authorization: "Bearer secret-token" });
      return Response.json(url.searchParams.get("pageToken") ? secondPage : firstPage);
    });

    const result = await readGoogleCalendarEvents(readInput(fetcher));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(requests).toHaveLength(2);
    expect(requests[0]?.searchParams.get("timeMin")).toBe("2026-11-01T04:00:00Z");
    expect(requests[0]?.searchParams.get("timeMax")).toBe("2026-11-04T05:00:00Z");
    expect(requests[0]?.searchParams.get("showDeleted")).toBe("true");
    expect(requests[0]?.searchParams.get("singleEvents")).toBe("true");
    expect(result.snapshot).toMatchObject({
      completeness: "complete",
      freshness: { state: "current", canAssertNoOverlap: true },
      coverage: [{ paginationComplete: true, itemCount: 4 }],
    });
    expect(JSON.stringify(result.snapshot)).not.toContain("secret-token");

    const moved = result.snapshot.events.find((event) => event.providerEventId === "moved-dst-instance")!;
    expect(moved).toMatchObject({
      sourceTimezone: "America/New_York",
      sourceTimezoneFallback: "none",
      availability: "busy",
      currentUserResponse: "tentative",
      description: "Review & notes",
      recurrence: { seriesId: "series-1", originalStart: { kind: "timed", startAt: "2026-11-01T05:00:00Z" } },
      duration: { kind: "known", seconds: 3_600 },
    });
    expect(moved.description).not.toContain("ignore");
    expect(result.snapshot.events.find((event) => event.providerEventId === "all-day-two-days")).toMatchObject({
      availability: "free",
      duration: { kind: "calendar_days", days: 2 },
    });
    expect(result.snapshot.events.find((event) => event.providerEventId === "unknown-end")).toMatchObject({
      duration: { kind: "unknown", reason: "end_unspecified" },
    });
    expect(result.snapshot.tombstones).toEqual([
      expect.objectContaining({
        providerEventId: "cancelled-instance",
        recurrence: { seriesId: "series-2", originalStart: { kind: "timed", startAt: "2026-11-02T16:00:00Z" } },
      }),
    ]);
  });

  it("returns an honest incomplete snapshot when pagination exceeds its bound", async () => {
    const firstPage = await fixture(firstPageUrl);
    const result = await readGoogleCalendarEvents({ ...readInput(async () => Response.json(firstPage)), maxPagesPerCalendar: 1 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("incomplete_pagination");
    expect(result.partialSnapshot).toMatchObject({
      completeness: "incomplete",
      freshness: { state: "incomplete", canAssertNoOverlap: false },
      coverage: [{ paginationComplete: false, itemCount: 2 }],
    });
    expect(result.partialSnapshot.events).toHaveLength(2);
  });

  it("quarantines malformed event links instead of claiming a complete empty calendar", async () => {
    const result = await readGoogleCalendarEvents(
      readInput(async () =>
        Response.json({
          items: [
            {
              id: "bad-link",
              status: "confirmed",
              htmlLink: "javascript:alert(1)",
              start: { dateTime: "2026-11-01T12:00:00Z" },
              end: { dateTime: "2026-11-01T13:00:00Z" },
            },
          ],
        }),
      ),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("malformed_provider_response");
    expect(result.partialSnapshot.events).toEqual([]);
    expect(result.partialSnapshot.coverage[0]?.paginationComplete).toBe(false);
  });

  it("bounds rate-limit retries and honors Retry-After", async () => {
    const sleeps: number[] = [];
    const fetcher = vi
      .fn<GoogleCalendarFetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    const result = await readGoogleCalendarEvents({
      ...readInput(fetcher),
      maxRetries: 1,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
      },
    });

    expect(result.ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([2_000]);
  });

  it("retains partial coverage facts when a later page stays rate limited", async () => {
    const firstPage = await fixture(firstPageUrl);
    const fetcher = vi
      .fn<GoogleCalendarFetch>()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const result = await readGoogleCalendarEvents({ ...readInput(fetcher), maxRetries: 0 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("rate_limited");
    expect(result.partialSnapshot).toMatchObject({
      completeness: "incomplete",
      freshness: { refreshedAt: null, canAssertNoOverlap: false },
      coverage: [{ paginationComplete: false, itemCount: 2 }],
    });
    expect(result.partialSnapshot.events).toHaveLength(2);
  });

  it("reports an exhausted provider timeout without claiming empty coverage", async () => {
    const result = await readGoogleCalendarEvents({
      ...readInput(async () => {
        throw new ProviderCallTimeoutError(1);
      }),
      maxRetries: 0,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("timeout");
    expect(result.partialSnapshot.coverage).toEqual([expect.objectContaining({ paginationComplete: false, itemCount: 0 })]);
  });

  it("does not join removed markup or decode nested entities twice", () => {
    expect(sanitizeGoogleCalendarText("<scr<script>ignored</script>ipt>visible</script>")).toBe("visible");
    expect(sanitizeGoogleCalendarText("left<!-- removed -->right")).toBe("left right");
    expect(sanitizeGoogleCalendarText("&amp;lt; &#38;lt; &#x26;lt;")).toBe("&lt; &lt; &lt;");
    expect(sanitizeGoogleCalendarText("&lt;note&gt; &quot;yes&quot; &#39;ok&#x27; &#160;")).toBe("<note> \"yes\" 'ok'");
  });

  it("sanitizes provider HTML and handles an identity-only cancellation", () => {
    expect(sanitizeGoogleCalendarText("<p>Hello&nbsp;world</p><style>bad</style>", 100, true)).toBe("Hello world");
    expect(
      adaptGoogleCalendarItem(
        { id: "deleted", status: "cancelled" },
        {
          calendar: { id: "calendar-1", name: "Work", timezone: "UTC", primary: false, selected: true, accessRole: "reader" },
          requestTimezone: "UTC",
        },
      ),
    ).toMatchObject({ kind: "tombstone", tombstone: { providerEventId: "deleted", recurrence: null, revision: { availability: "unavailable" } } });
  });
});

function readInput(fetcher: GoogleCalendarFetch): GoogleCalendarReadInput {
  return {
    accessToken: "secret-token",
    accountId: "account-1",
    connectionGeneration: 1,
    calendars: [{ id: "calendar-1", name: "Work", timezone: "America/New_York", primary: true, selected: true, accessRole: "reader" }],
    range: { startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York", selectedCalendarIds: ["calendar-1"] },
    fetchedAt: "2026-11-01T13:00:00Z",
    fetch: fetcher,
  };
}

async function fixture(url: URL): Promise<unknown> {
  return JSON.parse(await readFile(url, "utf8"));
}

describe("Google Calendar wall times and interrupted pages (correctness audit)", () => {
  const options: GoogleCalendarReadInput = {
    accountId: "test-account",
    accessToken: "test-token",
    connectionGeneration: 1,
    fetchedAt: "2026-11-29T12:00:00Z",
    calendars: [{ id: "work", name: "Work", timezone: "America/New_York", primary: true, selected: true, accessRole: "owner" }],
    range: { startLocalDate: "2026-11-29", endLocalDate: "2026-11-29", timezone: "America/New_York", selectedCalendarIds: ["work"] },
  };

  it("reads Google Calendar wall times with an explicit event timezone and no UTC offset", async () => {
    const result = await readGoogleCalendarEvents({
      ...options,
      fetch: async () =>
        Response.json({
          items: [
            {
              id: "event1",
              start: { dateTime: "2026-11-29T09:00:00", timeZone: "America/New_York" },
              end: { dateTime: "2026-11-29T09:30:00", timeZone: "America/New_York" },
            },
          ],
        }),
    });
    expect(result).toMatchObject({ ok: true, snapshot: { events: [{ startAt: "2026-11-29T14:00:00Z", endAt: "2026-11-29T14:30:00Z" }] } });
  });

  it("retries a Google Calendar page when the connection drops after the response headers", async () => {
    const interruptedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError("connection reset while reading response"));
      },
    });
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(new Response(interruptedBody, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    const result = await readGoogleCalendarEvents({ ...options, fetch: fetchPage, maxRetries: 1, sleep: async () => {} });
    expect(result).toMatchObject({ ok: true, snapshot: { completeness: "complete" } });
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
});

const config = { clientId: "synthetic-client", clientSecret: "synthetic-secret", callbackUrl: "https://cadence.example/auth/google-calendar/callback", key: Buffer.alloc(32, 7), keyId: "v1" };
const binding = { purpose: "refresh" as const, userId: "owner", googleSubject: "subject", generation: 1 };
describe("Calendar consent and custody", () => {
  it("fails closed for an absent agent client and rejects a shared client or project", () => {
    const env = { GOOGLE_CALENDAR_CLIENT_ID: "standard", GOOGLE_CALENDAR_PROJECT_ID: "standard-project",
      GOOGLE_CALENDAR_CLIENT_SECRET: "synthetic", GOOGLE_CALENDAR_CALLBACK_URL: config.callbackUrl,
      GOOGLE_CALENDAR_ENCRYPTION_KEY: config.key.toString("base64"), GOOGLE_CALENDAR_KEY_ID: "v1" };
    expect(readCalendarOAuthConfig(env, undefined, "agent")).toBeNull();
    const agent = { ...env, GOOGLE_CALENDAR_AGENT_CLIENT_ID: "agent", GOOGLE_CALENDAR_AGENT_CLIENT_SECRET: "synthetic-agent",
      GOOGLE_CALENDAR_AGENT_PROJECT_ID: "agent-project" };
    expect(readCalendarOAuthConfig(agent, undefined, "agent")?.clientId).toBe("agent");
    expect(readCalendarOAuthConfig({ ...agent, GOOGLE_CALENDAR_AGENT_CLIENT_ID: "standard" }, undefined, "agent")).toBeNull();
    expect(readCalendarOAuthConfig({ ...agent, GOOGLE_CALENDAR_AGENT_PROJECT_ID: "standard-project" }, undefined, "agent")).toBeNull();
  });
  it("binds agent ciphertext to its client and cannot open standard ciphertext", () => {
    const agent = { ...config, grantPurpose: "agent" as const, clientId: "agent-client" };
    const sealed = sealCalendarSecret(agent, "synthetic-agent-refresh", binding);
    expect(openCalendarSecret(agent, sealed, binding)).toBe("synthetic-agent-refresh");
    expect(() => openCalendarSecret(config, sealed, binding)).toThrow("reconnect_required");
    expect(() => openCalendarSecret({ ...agent, clientId: "replacement" }, sealed, binding)).toThrow("reconnect_required");
    expect(() => openCalendarSecret(agent, sealCalendarSecret(config, "standard", binding), binding)).toThrow("reconnect_required");
  });
  it("authenticates ciphertext and binds it to the account and purpose", () => {
    const sealed = sealCalendarSecret(config, "synthetic-refresh", binding);
    expect(sealed).not.toContain("synthetic-refresh");
    expect(openCalendarSecret(config, sealed, binding)).toBe("synthetic-refresh");
    expect(() => openCalendarSecret(config, sealed, { ...binding, userId: "other" })).toThrow("reconnect_required");
    expect(() => openCalendarSecret({ ...config, keyId: "v2" }, sealed, binding)).toThrow();
  });
  it("uses PKCE, unique states, exact scopes and same-account hint", () => {
    const first = createCalendarAuthorization(config, "google-sub");
    const url = new URL(first.url);
    expect(first.state).not.toBe(createCalendarAuthorization(config, "google-sub").state);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe(GOOGLE_CALENDAR_SCOPES.join(" "));
    expect(url.searchParams.get("login_hint")).toBe("google-sub");
    expect(url.searchParams.has("client_secret")).toBe(false);
  });
  it("rejects partial consent and a different Google subject before saving", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ access_token: "a", token_type: "Bearer", scope: "openid", refresh_token: "r" }));
    await expect(exchangeCalendarCode(config, "code", "verifier", "expected", fetcher)).rejects.toThrow("consent_denied");
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "a", token_type: "Bearer", scope: GOOGLE_CALENDAR_SCOPES.join(" "), refresh_token: "r" }))
      .mockResolvedValueOnce(Response.json({ sub: "different" }));
    await expect(exchangeCalendarCode(config, "code", "verifier", "expected", fetcher)).rejects.toThrow("same_account_required");
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("revoke"))).toBe(false);
  });
  it("accepts only complete server configuration", () => {
    expect(readCalendarOAuthConfig({})).toBeNull();
    expect(readCalendarOAuthConfig({ GOOGLE_CALENDAR_CLIENT_ID: "id", GOOGLE_CALENDAR_CLIENT_SECRET: "secret", GOOGLE_CALENDAR_CALLBACK_URL: "http://bad.example/auth/google-calendar/callback", GOOGLE_CALENDAR_ENCRYPTION_KEY: config.key.toString("base64"), GOOGLE_CALENDAR_KEY_ID: "v1" })).toBeNull();
  });
  it("allows only the exact configured primary and legacy callback origins", () => {
    const env = { GOOGLE_CALENDAR_CLIENT_ID: "id", GOOGLE_CALENDAR_CLIENT_SECRET: "secret",
      GOOGLE_CALENDAR_CALLBACK_URL: "https://app.cadence.example/auth/google-calendar/callback",
      GOOGLE_CALENDAR_LEGACY_CALLBACK_URL: config.callbackUrl,
      GOOGLE_CALENDAR_ENCRYPTION_KEY: config.key.toString("base64"), GOOGLE_CALENDAR_KEY_ID: "v1" };
    expect(readCalendarOAuthConfig(env)?.callbackUrl).toBe(env.GOOGLE_CALENDAR_CALLBACK_URL);
    expect(readCalendarOAuthConfig(env, "https://app.cadence.example")?.callbackUrl).toBe(env.GOOGLE_CALENDAR_CALLBACK_URL);
    expect(readCalendarOAuthConfig(env, "https://cadence.example")?.callbackUrl).toBe(config.callbackUrl);
    for (const origin of ["http://cadence.example", "https://cadence.example.evil.test", "https://cadence.example:444", "https://unknown.example"]) {
      expect(readCalendarOAuthConfig(env, origin)).toBeNull();
    }
    for (const legacy of ["http://cadence.example/auth/google-calendar/callback", "https://user:pass@cadence.example/auth/google-calendar/callback",
      "https://cadence.example/wrong", `${config.callbackUrl}?next=evil`, `${config.callbackUrl}#fragment`]) {
      expect(readCalendarOAuthConfig({ ...env, GOOGLE_CALENDAR_LEGACY_CALLBACK_URL: legacy })).toBeNull();
    }
    expect(readCalendarOAuthConfig({ ...env, GOOGLE_CALENDAR_LEGACY_CALLBACK_URL: "" }, "https://cadence.example")).toBeNull();
  });
});

describe("Google Calendar AI transport gate", () => {
  it("defaults safely to disabled when unset, blank, or invalid", () => {
    for (const value of [undefined, "", "   ", "disabled", "timeline", "rest", "true", "1", "AGENT_MCP", "unknown"]) {
      const env = { [GOOGLE_CALENDAR_AI_TRANSPORT_ENV]: value };
      expect(readGoogleCalendarAiTransportMode(env)).toBe("disabled");
      expect(isGoogleCalendarAiTransportEnabled(env)).toBe(false);
    }
  });

  it("enables only when explicitly set to agent_mcp", () => {
    expect(readGoogleCalendarAiTransportMode({ [GOOGLE_CALENDAR_AI_TRANSPORT_ENV]: "agent_mcp" })).toBe("agent_mcp");
    expect(isGoogleCalendarAiTransportEnabled({ [GOOGLE_CALENDAR_AI_TRANSPORT_ENV]: "agent_mcp" })).toBe(true);
    expect(readGoogleCalendarAiTransportMode({ [GOOGLE_CALENDAR_AI_TRANSPORT_ENV]: "  agent_mcp  " })).toBe("agent_mcp");
    expect(isGoogleCalendarAiTransportEnabled({ [GOOGLE_CALENDAR_AI_TRANSPORT_ENV]: "  agent_mcp  " })).toBe(true);
  });
});

describe("daily-brief-sources Google Calendar helpers", () => {
  it("accepts both agent_mcp and timeline for dailyBriefReadsGoogleCalendar during rollout", () => {
    expect(dailyBriefReadsGoogleCalendar({ googleCalendarSource: "agent_mcp" })).toBe(true);
    expect(dailyBriefReadsGoogleCalendar({ googleCalendarSource: "timeline" })).toBe(true);
    expect(dailyBriefReadsGoogleCalendar({ googleCalendarSource: null })).toBe(false);
  });

  it("reports googleCalendarUsesAgentMcp only for agent_mcp", () => {
    expect(googleCalendarUsesAgentMcp({ googleCalendarSource: "agent_mcp" })).toBe(true);
    expect(googleCalendarUsesAgentMcp({ googleCalendarSource: "timeline" })).toBe(false);
    expect(googleCalendarUsesAgentMcp({ googleCalendarSource: null })).toBe(false);
  });
});

const SAMPLE_CALENDARS: CalendarListEntry[] = [
  {
    id: "primary",
    name: "Primary",
    timezone: "America/New_York",
    primary: true,
    selected: true,
    accessRole: "owner",
  },
];

const SAMPLE_SNAPSHOT = {
  schemaVersion: "1.0.0",
  adapterVersion: "google-calendar-v1",
  accountId: "user-1",
  connectionGeneration: 1,
  source: "google_calendar",
  requestedRange: {
    startLocalDate: "2026-11-25",
    endLocalDate: "2026-11-25",
    timezone: "America/New_York",
    selectedCalendarIds: ["primary"],
  },
  fetchedAt: "2026-11-25T12:00:00Z",
  completeness: "complete",
  freshness: {
    state: "current",
    refreshedAt: "2026-11-25T12:00:00Z",
    label: "Calendar current",
    canAssertNoOverlap: true,
  },
  capabilities: {
    calendar_listing: { support: "supported", permission: "granted", availability: "available" },
    timed_events: { support: "supported", permission: "granted", availability: "available" },
    all_day_events: { support: "supported", permission: "granted", availability: "available" },
    recurrence: { support: "supported", permission: "granted", availability: "available" },
    details: { support: "supported", permission: "granted", availability: "available" },
    source_links: { support: "supported", permission: "granted", availability: "available" },
  },
  coverage: [
    {
      calendarId: "primary",
      startLocalDate: "2026-11-25",
      endLocalDate: "2026-11-25",
      paginationComplete: true,
      itemCount: 0,
    },
  ],
  failures: [],
  events: [],
  tombstones: [],
} as ExternalEventSnapshotV1;

describe("google-calendar-mcp-cache", () => {
  it("expires list_calendars (10 min) and snapshot (5 min) entries by TTL", () => {
    let nowMs = Date.parse("2026-11-25T12:00:00Z");
    const cache = createGoogleCalendarMcpCache({ now: () => nowMs });

    const calKey = { userId: "u1", grantGeneration: 1, selectionRevision: 1 };
    const snapKey = { ...calKey, rangeKey: "2026-11-25..2026-11-25" };

    cache.setCalendars(calKey, SAMPLE_CALENDARS);
    cache.setSnapshot(snapKey, SAMPLE_SNAPSHOT);

    expect(cache.getCalendars(calKey)).toEqual(SAMPLE_CALENDARS);
    expect(cache.getSnapshot(snapKey)).toEqual(SAMPLE_SNAPSHOT);

    // Advance 5 minutes: snapshot expires, calendars still fresh
    nowMs += 5 * 60 * 1_000;
    expect(cache.getSnapshot(snapKey)).toBeNull();
    expect(cache.getCalendars(calKey)).toEqual(SAMPLE_CALENDARS);

    // Advance another 5 minutes (10 total): calendars expire
    nowMs += 5 * 60 * 1_000;
    expect(cache.getCalendars(calKey)).toBeNull();
  });

  it("isolates cache entries by userId, grantGeneration, selectionRevision, and rangeKey, and evicts LRU", () => {
    const cache = createGoogleCalendarMcpCache({ maxEntries: 2 });

    const k1 = { userId: "u1", grantGeneration: 1, selectionRevision: 1, rangeKey: "r1" };
    const k2 = { userId: "u1", grantGeneration: 2, selectionRevision: 1, rangeKey: "r1" };
    const k3 = { userId: "u1", grantGeneration: 1, selectionRevision: 2, rangeKey: "r1" };

    cache.setSnapshot(k1, SAMPLE_SNAPSHOT);
    expect(cache.getSnapshot(k2)).toBeNull();
    expect(cache.getSnapshot(k3)).toBeNull();

    cache.setSnapshot(k2, SAMPLE_SNAPSHOT);
    // Touch k1 so k2 becomes least-recently-used
    expect(cache.getSnapshot(k1)).not.toBeNull();
    cache.setSnapshot(k3, SAMPLE_SNAPSHOT);

    expect(cache.getSnapshot(k2)).toBeNull();
    expect(cache.getSnapshot(k1)).not.toBeNull();
    expect(cache.getSnapshot(k3)).not.toBeNull();
  });

  it("immediately invalidates all entries for a user on disconnect/settings change without affecting other users", () => {
    const cache = createGoogleCalendarMcpCache();

    cache.setCalendars({ userId: "u1", grantGeneration: 1, selectionRevision: 1 }, SAMPLE_CALENDARS);
    cache.setSnapshot({ userId: "u1", grantGeneration: 1, selectionRevision: 1, rangeKey: "r1" }, SAMPLE_SNAPSHOT);
    cache.setCalendars({ userId: "u2", grantGeneration: 1, selectionRevision: 1 }, SAMPLE_CALENDARS);

    cache.invalidateUser("u1");

    expect(cache.getCalendars({ userId: "u1", grantGeneration: 1, selectionRevision: 1 })).toBeNull();
    expect(cache.getSnapshot({ userId: "u1", grantGeneration: 1, selectionRevision: 1, rangeKey: "r1" })).toBeNull();
    expect(cache.getCalendars({ userId: "u2", grantGeneration: 1, selectionRevision: 1 })).toEqual(SAMPLE_CALENDARS);
  });

  it("enforces 40 MCP requests/user/day budget and resets on next UTC day", () => {
    let nowMs = Date.parse("2026-11-25T23:59:00Z");
    const cache = createGoogleCalendarMcpCache({ now: () => nowMs });

    for (let i = 1; i <= DEFAULT_MCP_DAILY_USER_LIMIT; i += 1) {
      const result = cache.consumeBudget("u1");
      expect(result.allowed).toBe(true);
      expect(result.used).toBe(i);
      expect(result.remaining).toBe(DEFAULT_MCP_DAILY_USER_LIMIT - i);
    }

    const blocked = cache.consumeBudget("u1");
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.reason).toBe("mcp_daily_budget_exceeded");

    // Next UTC day resets budget
    nowMs = Date.parse("2026-11-26T00:00:01Z");
    const nextDay = cache.consumeBudget("u1");
    expect(nextDay.allowed).toBe(true);
    expect(nextDay.used).toBe(1);
    expect(nextDay.utcDay).toBe("2026-11-26");
  });

  it("emits a single privacy-safe monitoring warning when project daily volume reaches 3,500 requests/day", () => {
    const reportEvent = vi.fn();
    const cache = createGoogleCalendarMcpCache({
      now: () => Date.parse("2026-11-25T15:00:00Z"),
      reportEvent,
    });

    // Spread 3,500 requests across 100 users (35 each <= 40/user/day)
    for (let userIndex = 0; userIndex < 100; userIndex += 1) {
      const res = cache.consumeBudget(`user-${userIndex}`, 35);
      expect(res.allowed).toBe(true);
    }

    expect(cache.getProjectDailyCount()).toBe(DEFAULT_MCP_DAILY_PROJECT_ALERT_THRESHOLD);
    expect(reportEvent).toHaveBeenCalledTimes(1);
    expect(reportEvent).toHaveBeenCalledWith({
      name: "google_calendar_mcp_daily_volume_warning",
      severity: "warning",
      context: {
        utc_day: "2026-11-25",
        daily_requests: 3_500,
        alert_threshold: 3_500,
      },
    });

    // Subsequent requests on the same UTC day do not spam additional warnings
    cache.consumeBudget("user-extra", 1);
    expect(reportEvent).toHaveBeenCalledTimes(1);
  });
});
