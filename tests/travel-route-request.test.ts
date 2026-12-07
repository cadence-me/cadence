import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authenticate: vi.fn() }));
vi.mock("@/lib/services/google-calendar-request", () => ({
  calendarPreflight: vi.fn(),
  authenticateCalendarRequest: mocks.authenticate,
  calendarResponse: (_request: Request, body: unknown, status = 200) => Response.json(body, { status }),
}));

import { GET, POST } from "@/app/api/travel/routes/route";
import { projectTravelRouteDisplay } from "@/lib/services/travel-display.service";
import { parseTravelRouteRefreshRequest } from "@/lib/services/travel-route-request";

describe("travel route request", () => {
  it("bounds raw client input before source reads", () => {
    expect(parseTravelRouteRefreshRequest({ startLocalDate: "2026-09-22", endLocalDate: "2026-09-23", device: null })).toMatchObject({ corrections: [] });
    expect(() => parseTravelRouteRefreshRequest({ startLocalDate: "2026-09-22", endLocalDate: "2026-09-25", device: null })).toThrow("range");
    expect(() => parseTravelRouteRefreshRequest({ startLocalDate: "2026-09-22", endLocalDate: "2026-09-22", device: { latitude: 91, longitude: 0, accuracyMeters: 1, sampledAt: "2026-09-22T00:00:00Z" } })).toThrow("sample");
  });
});


describe("travel route corrections (decision D12)", () => {
  const day = { startLocalDate: "2026-11-05", endLocalDate: "2026-11-05" };
  it("accepts a destination for one event revision and asks no attendance", () => {
    const corrections = [{ eventId: "event-1", revision: "r1", locationText: "12 Harbor Street" }];
    expect(parseTravelRouteRefreshRequest({ ...day, corrections }).corrections).toEqual(corrections);
    expect(parseTravelRouteRefreshRequest({ ...day, corrections: [{ ...corrections[0], attendance: "remote" }] }).corrections).toEqual(corrections);
  });

  it("skips an older Mac build's attendance-only correction, so the refresh still runs", () => {
    const legacy = [
      { eventId: "event-1", revision: "r1", attendance: "physical", locationText: null },
      { eventId: "event-2", revision: "r2", attendance: "remote", locationText: null },
      { eventId: "event-3", revision: "r3", attendance: "physical", locationText: "12 Harbor Street" },
    ];
    expect(parseTravelRouteRefreshRequest({ ...day, corrections: legacy }).corrections).toEqual([
      { eventId: "event-3", revision: "r3", locationText: "12 Harbor Street" },
    ]);
  });

  it("rejects a correction with an empty, missing or oversized destination", () => {
    for (const locationText of ["", undefined, "x".repeat(513)]) {
      expect(() => parseTravelRouteRefreshRequest({ ...day, corrections: [{ eventId: "event-1", revision: "r1", locationText }] })).toThrow("Travel correction");
    }
  });
});

describe("travel route scope", () => {
  const day = { startLocalDate: "2026-10-18", endLocalDate: "2026-10-18" };
  it("defaults older clients to Timeline scope and validates whole-day requests", () => {
    expect(parseTravelRouteRefreshRequest(day).scope).toBe("timeline");
    expect(parseTravelRouteRefreshRequest({ ...day, scope: "day" }).scope).toBe("day");
    expect(() => parseTravelRouteRefreshRequest({ ...day, scope: "unlimited" })).toThrow();
  });
});

describe("tomorrow's first trip scope (Ticket 282)", () => {
  const day = { startLocalDate: "2026-11-07", endLocalDate: "2026-11-07", scope: "first_trip" };
  it("accepts one day and drops any device position", () => {
    const device = { latitude: 40, longitude: -74, accuracyMeters: 10, sampledAt: "2026-11-06T22:00:00Z" };
    expect(parseTravelRouteRefreshRequest({ ...day, device })).toEqual({ ...day, device: null, corrections: [] });
  });

  it("rejects two days, named trips or corrections", () => {
    expect(() => parseTravelRouteRefreshRequest({ ...day, endLocalDate: "2026-11-08" })).toThrow();
    expect(() => parseTravelRouteRefreshRequest({ ...day, trips: [{ role: "outbound", originRef: null, destinationRef: "a" }] })).toThrow();
    expect(() => parseTravelRouteRefreshRequest({ ...day, corrections: [{ eventId: "e", revision: "r", locationText: "1 Main St" }] })).toThrow();
  });
});

describe("travel route trips (Ticket 267)", () => {
  const day = { startLocalDate: "2026-11-05", endLocalDate: "2026-11-05", scope: "day" };
  it("accepts named trips and leaves them out for older clients", () => {
    expect(parseTravelRouteRefreshRequest(day)).not.toHaveProperty("trips");
    const trips = [{ role: "onward", originRef: "a", destinationRef: "b" }, { role: "return", originRef: "b", destinationRef: null }];
    expect(parseTravelRouteRefreshRequest({ ...day, trips }).trips).toEqual(trips);
  });

  it("rejects malformed or unbounded trips", () => {
    for (const trips of [[], "a", [{ role: "outbound", originRef: null, destinationRef: null }], [{ role: "return", originRef: null, destinationRef: null }],
      [{ role: "sideways", originRef: null, destinationRef: "b" }], [{ role: "outbound", originRef: null, destinationRef: "x".repeat(257) }],
      Array.from({ length: 11 }, (_, index) => ({ role: "outbound", originRef: null, destinationRef: `s${index}` }))]) {
      expect(() => parseTravelRouteRefreshRequest({ ...day, trips }), JSON.stringify(trips).slice(0, 60)).toThrow("Travel trip");
    }
  });
});

describe("travel routes route", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

  it("rejects before it reads request locations when clearance is disabled", async () => {
    mocks.authenticate.mockResolvedValue({ user: { id: "owner" } });
    const response = await POST(new Request("http://localhost/api/travel/routes", { method: "POST", body: "ignored" }));
    await expect(response.json()).resolves.toMatchObject({ error: "provider_clearance_required", accountId: "owner" });
    expect(response.status).toBe(503);
  });

  it("requires the runtime Vercel OIDC header for hosted configuration", async () => {
    mocks.authenticate.mockResolvedValue({ user: { id: "owner" } });
    const env = {
      CADENCE_TRAVEL_PROVIDER_CLEARANCE: "approved",
      CADENCE_TRAVEL_GOOGLE_AUTH_MODE: "workload_identity",
      GOOGLE_CLOUD_PROJECT_ID: "habit-tracker-498717",
      GOOGLE_CLOUD_WORKLOAD_IDENTITY_PROVIDER: "//iam.googleapis.com/projects/646154863146/locations/global/workloadIdentityPools/vercel-cadence/providers/cadence-production",
      GOOGLE_CLOUD_TRAVEL_SERVICE_ACCOUNT_EMAIL: "cadence-travel@habit-tracker-498717.iam.gserviceaccount.com",
      CADENCE_TRAVEL_VERCEL_OIDC_ISSUER: "https://oidc.vercel.com/emis-projects-4c886aeb",
      CADENCE_TRAVEL_VERCEL_OIDC_AUDIENCE: "https://vercel.com/emis-projects-4c886aeb",
      CADENCE_TRAVEL_VERCEL_OIDC_SUBJECT: "owner:emis-projects-4c886aeb:project:cadence:environment:production",
      CADENCE_TRAVEL_VERCEL_OIDC_OWNER_ID: "team_BxWfRYU1gqrl6Ba6t7Vm3wp1",
      CADENCE_TRAVEL_VERCEL_OIDC_PROJECT_ID: "prj_9tZKRXZ6IdT56ZLKVSmoJH5AAYhs",
      CADENCE_TRAVEL_VERCEL_OIDC_ENVIRONMENT: "production",
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const missing = await GET(new Request("http://localhost/api/travel/routes"));
    await expect(missing.json()).resolves.toMatchObject({ configured: false });
    const present = await GET(new Request("http://localhost/api/travel/routes", { headers: { "x-vercel-oidc-token": "request-token" } }));
    await expect(present.json()).resolves.toMatchObject({ configured: true });
  });
});

describe("travel route display projection", () => {
  const leg = (durationSeconds: number, arrivalAt: string, warnings: string[]) => ({
    state: "current" as const, reason: null,
    estimate: { durationSeconds, departureAt: "2026-09-22T12:00:00Z", arrivalAt, warnings, fallback: false, attribution: "Google Maps", observedAt: "2026-09-22T12:00:00Z", expiresAt: "2026-09-22T12:05:00Z" },
    leg: {
      id: "leg", role: "outbound" as const, journeyRef: "journey", originCommitmentRef: null, destinationCommitmentRef: "event", mode: "walking" as const, readyAt: "2026-09-22T12:00:00Z",
      provenance: { originRef: "device", originSource: "device" as const, originRevision: "one", destinationRef: "event", destinationSource: "calendar" as const, destinationRevision: "two", grantRevision: "three" },
    },
  });
  const released = { version: "1.0" as const, journeyRef: "journey", segments: [], occupiedSpans: [], collisions: [], completeTrip: false, finalAvailabilityAt: null };

  it("removes route request coordinates and place IDs", () => {
    const result = projectTravelRouteDisplay({ ...released, modelProjection: null, legs: [leg(60, "2026-09-22T12:01:00Z", [])] });
    expect(JSON.stringify(result)).not.toContain("latitude");
    expect(JSON.stringify(result)).not.toContain("placeId");
  });

  it("adds only new fields, so a released Mac build reads the response unchanged", () => {
    const late = leg(1800, "2026-09-22T12:30:00Z", ["Estimated arrival is after the planned arrival time."]);
    const unknownLegs = [{ role: "return" as const, originCommitmentRef: "event", destinationCommitmentRef: null, reason: "return_base_missing" as const }];
    const result = projectTravelRouteDisplay({ ...released, modelProjection: null, unknownLegs, legs: [{ ...late, late: true }] });
    expect(result).toEqual({ ...released, unknownLegs, legs: [{ ...late, late: true }] });
    // Every field the released client reads keeps its shape and meaning; the state set is unchanged.
    expect(result.version).toBe("1.0");
    expect(result.legs[0]).toMatchObject(late);
    expect(projectTravelRouteDisplay({ ...released, modelProjection: null, legs: [] }).unknownLegs).toEqual([]);
  });
});
