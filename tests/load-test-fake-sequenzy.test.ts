import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sendSequenzyReminderEmail } from "@/lib/services/sequenzy.service";
import type { FakeSequenzyServer } from "../scripts/load-test-fake-sequenzy.mjs";

const RUN_ID = "20260729t120000z-abcdef123456";
const API_KEY = "cadence-load-fake-abcdefghijklmnopqrstuvwxyz";
const TEMPLATE_SLUG = "cadence-load-habit-reminder";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const OCCURRENCE_ID = "33333333-3333-4333-8333-333333333333";
const OWNER_MARKER = "cadence-owner-aaaaaaaaaaaaaaaaaaaa";
const SERVER_OPTIONS = { runId: RUN_ID, apiKey: API_KEY, reminderTemplateSlug: TEMPLATE_SLUG };

let fake: typeof import("../scripts/load-test-fake-sequenzy.mjs");
let server: FakeSequenzyServer | undefined;

beforeAll(async () => {
  fake = await import("../scripts/load-test-fake-sequenzy.mjs");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(options: Record<string, unknown> = {}) {
  server = await fake.startFakeSequenzyServer({ ...SERVER_OPTIONS, ...options });
  return server;
}

function payload({ to, ...variables }: Record<string, string> = {}) {
  return {
    to: to ?? `cadence-load-${RUN_ID}-typical_daily-0001@example.invalid`,
    subscriberExternalId: USER_ID,
    slug: TEMPLATE_SLUG,
    variables: {
      BEHAVIOR_ID: "22222222-2222-4222-8222-222222222222",
      BEHAVIOR_TITLE: `${OWNER_MARKER} Synthetic behavior`,
      BEHAVIOR_DESCRIPTION: "",
      OCCURRENCE_ID,
      OCCURRENCE_LOCAL_DATE: "2026-07-29",
      OCCURRENCE_SCHEDULED_FOR: "2026-07-29T13:00:00Z",
      REMINDER_SCHEDULED_SEND_AT: "2026-07-29T12:00:00Z",
      SCHEDULED_TIME: "9:00 AM",
      TIMEZONE: "America/New_York",
      TIMELINE_URL: "http://127.0.0.1:3100/timeline",
      ...variables,
    },
  };
}

async function send(body: unknown, { apiKey = API_KEY, path = "/api/v1/transactional/send" } = {}) {
  const response = await fetch(`${server!.apiUrl}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.status;
}

describe("Ticket 065 local fake Sequenzy", () => {
  it("accepts the existing app adapter without a product-code seam", async () => {
    const server = await start();
    const { to, subscriberExternalId, variables } = payload();
    await expect(
      sendSequenzyReminderEmail(
        { to, subscriberExternalId, variables },
        { config: { apiKey: API_KEY, apiUrl: server.apiUrl, reminderTemplateSlug: TEMPLATE_SLUG } },
      ),
    ).resolves.toEqual({ jobId: "cadence-load-job-1" });
    expect(server.snapshot()).toMatchObject({ accepted: 1, rejected: 0 });
  });

  it("accepts only a signed synthetic reminder and retains aggregate evidence", async () => {
    const server = await start();
    const health = await fetch(`${server.apiUrl}/health`);
    await expect(health.json()).resolves.toEqual({
      ok: true, target_classification: "local", provider: "fake_sequenzy",
    });
    expect(health.status).toBe(200);
    const response = await fetch(`${server.apiUrl}/api/v1/transactional/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    await expect(response.json()).resolves.toMatchObject({ success: true });
    expect(response.status).toBe(202);
    expect(server.apiUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(server.snapshot()).toMatchObject({
      schema_version: "1.0.0", target_classification: "local", provider: "fake_sequenzy",
      requests_total: 1, accepted: 1, rejected: 0, unique_delivery_fingerprints: 1,
      duplicate_send_attempts: 0, web_push_attempts: 0, response_statuses: { "202": 1 },
    });
    const serialized = JSON.stringify(server.snapshot());
    for (const secret of [API_KEY, OWNER_MARKER, USER_ID, OCCURRENCE_ID, "@example.invalid"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("rejects duplicate sends before recording another accepted provider call", async () => {
    const server = await start();
    expect([await send(payload()), await send(payload())]).toEqual([202, 409]);
    expect(server.snapshot()).toMatchObject({
      requests_total: 2, accepted: 1, rejected: 1, unique_delivery_fingerprints: 1,
      duplicate_send_attempts: 1, rejection_reasons: { duplicate_send: 1 },
    });
  });

  it("rejects real recipients, nonlocal links, wrong keys, and Web Push paths", async () => {
    const server = await start();
    expect([
      await send(payload({ to: "person@example.com" })),
      await send(payload({ TIMELINE_URL: "https://cadence.example.com/timeline" })),
      await send(payload(), { apiKey: "wrong-fake-key" }),
      await send(payload(), { path: "/api/v1/push/send" }),
    ]).toEqual([422, 422, 401, 404]);
    expect(server.snapshot()).toMatchObject({
      requests_total: 4, accepted: 0, rejected: 4, web_push_attempts: 1,
      rejection_reasons: { unsafe_payload: 2, unauthorized: 1, web_push_forbidden: 1 },
    });
  });

  it.each([
    [{ host: "0.0.0.0" }, /loopback/],
    [{ maxRequests: 100_000 }, /request ceiling/],
  ])("refuses a nonloopback bind and unbounded request ceilings (%o)", async (options, message) => {
    await expect(fake.startFakeSequenzyServer({ ...SERVER_OPTIONS, ...options })).rejects.toThrow(message);
  });

  it("stops accepting provider calls after its declared request ceiling", async () => {
    const server = await start({ maxRequests: 1 });
    expect(await send(payload())).toBe(202);
    expect(await send(payload({ OCCURRENCE_ID: "44444444-4444-4444-8444-444444444444" }))).toBe(429);
    expect(server.snapshot()).toMatchObject({
      requests_total: 2, accepted: 1, rejected: 1, rejection_reasons: { request_ceiling: 1 },
    });
  });

  it("proves replay idempotence, final delivery status, and no push state", () => {
    const snapshot = {
      schema_version: "1.0.0", target_classification: "local", provider: "fake_sequenzy",
      requests_total: 2, accepted: 2, rejected: 0, unique_delivery_fingerprints: 2,
      duplicate_send_attempts: 0, web_push_attempts: 0, rejection_reasons: {}, response_statuses: { "202": 2 },
    };
    const processed = { checked: 3, claimed: 3, skipped: 0, sent: 2, failed: 1, cancelled: 0 };
    const replay = { checked: 0, claimed: 0, skipped: 0, sent: 0, failed: 0, cancelled: 0 };
    const evidence = (overrides: Record<string, unknown>, cancelled: number) => () =>
      fake.assertFakeSequenzyRunEvidence({
        snapshot: { ...snapshot, ...overrides },
        processResults: [processed, replay],
        replayResult: replay,
        finalDeliveryDelta: { sent: 2, failed: 1, cancelled, processing: 0, duplicateKeys: 0 },
        activePushSubscriptions: 0,
      });
    expect(evidence({}, 3)).not.toThrow();
    expect(evidence({ duplicate_send_attempts: 1 }, 0)).toThrow(/duplicate/);
  });
});
