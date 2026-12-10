import type { User } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Ticket 404, audit item 4: can a person who signs in with Apple or email, and has no
// Google identity, connect Google Calendar today? `same_account_required` predates D31;
// Ticket 335 (D31.5) routed that case through adding Google as a sign-in method.
// Answer proved here: on the web, yes (Connect adds Google first, while
// CADENCE_SIGN_IN_LINKING is on); on the Mac, not directly (the view says
// `add_on_web` and a desktop connect is refused before any provider step).

const repo = vi.hoisted(() => ({
  beginCalendarAttempt: vi.fn(),
  consumeCalendarAttempt: vi.fn(),
  readCalendarCallbackUser: vi.fn(),
  installCalendarCredential: vi.fn(),
  readCalendarConnection: vi.fn(),
  readCalendarCredential: vi.fn(),
  removeCalendarCredential: vi.fn(),
}));
vi.mock("@/lib/db/google-calendar.repo", () => repo);
const signInMethods = vi.hoisted(() => ({ startAddSignInMethod: vi.fn(), endSessionForRecentSignIn: vi.fn() }));
vi.mock("@/lib/services/sign-in-methods.service", () => signInMethods);

import {
  calendarGoogleSignIn,
  getCalendarConnection,
  startCalendarConnection,
  type CalendarCaller,
} from "@/lib/services/google-calendar.service";
import { calendarGoogleSubject, CalendarConnectionError } from "@/lib/services/google-calendar-oauth";

const appleOnly = { id: "owner", identities: [{ provider: "apple", identity_data: { sub: "apple-sub" } }] } as unknown as User;
const emailOnly = { id: "owner", identities: [{ provider: "email", identity_data: { sub: "owner" } }] } as unknown as User;
const withGoogle = {
  id: "owner",
  identities: [
    { provider: "apple", identity_data: { sub: "apple-sub" } },
    { provider: "google", identity_data: { sub: "google-sub" } },
  ],
} as unknown as User;

const caller = (user: User, via: "cookie" | "bearer"): CalendarCaller => ({ client: {} as CalendarCaller["client"], user, via });

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("GOOGLE_CALENDAR_CLIENT_ID", "client");
  vi.stubEnv("GOOGLE_CALENDAR_CLIENT_SECRET", "secret");
  vi.stubEnv("GOOGLE_CALENDAR_CALLBACK_URL", "https://cadence.example/auth/google-calendar/callback");
  vi.stubEnv("GOOGLE_CALENDAR_LEGACY_CALLBACK_URL", "");
  vi.stubEnv("GOOGLE_CALENDAR_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64"));
  vi.stubEnv("GOOGLE_CALENDAR_KEY_ID", "v1");
  vi.stubEnv("CADENCE_SIGN_IN_LINKING", "on");
  repo.readCalendarConnection.mockResolvedValue(null);
});

describe("Calendar for an account with no Google identity (D31.5)", () => {
  it.each([["Apple", appleOnly], ["email", emailOnly]])("web: a %s account is offered Connect, which adds Google first", async (_name, user) => {
    expect(calendarGoogleSignIn(caller(user, "cookie"))).toBe("add");
    expect(await getCalendarConnection(caller(user, "cookie"))).toMatchObject({ status: "disconnected", googleSignIn: "add" });

    signInMethods.startAddSignInMethod.mockResolvedValue({ kind: "redirect", url: "https://supabase.example/link" });
    await expect(startCalendarConnection(caller(user, "cookie"), "web", "", "https://cadence.example")).resolves.toEqual({ url: "https://supabase.example/link" });
    expect(signInMethods.startAddSignInMethod).toHaveBeenCalledWith(expect.objectContaining({ methodId: "google" }));
    expect(repo.beginCalendarAttempt).not.toHaveBeenCalled();
  });

  it.each([["Apple", appleOnly], ["email", emailOnly]])("Mac: a %s account is told to add Google on the web, and a desktop connect is refused", async (_name, user) => {
    expect(calendarGoogleSignIn(caller(user, "bearer"))).toBe("add_on_web");
    expect(await getCalendarConnection(caller(user, "bearer"))).toMatchObject({ googleSignIn: "add_on_web" });

    const error = await startCalendarConnection(caller(user, "bearer"), "desktop", "c".repeat(43)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CalendarConnectionError);
    expect((error as CalendarConnectionError).code).toBe("same_account_required");
    expect(signInMethods.startAddSignInMethod).not.toHaveBeenCalled();
    expect(repo.beginCalendarAttempt).not.toHaveBeenCalled();
  });

  it("with linking off, neither surface can connect and the view says so plainly", async () => {
    vi.stubEnv("CADENCE_SIGN_IN_LINKING", "");
    expect(calendarGoogleSignIn(caller(appleOnly, "cookie"))).toBe("unavailable");
    expect(calendarGoogleSignIn(caller(appleOnly, "bearer"))).toBe("unavailable");
    await expect(startCalendarConnection(caller(appleOnly, "cookie"), "web", "", "https://cadence.example")).rejects.toMatchObject({ code: "same_account_required" });
  });

  it("once Google is a sign-in method, an Apple account connects on web and on the Mac", async () => {
    expect(calendarGoogleSubject(withGoogle)).toBe("google-sub");
    expect(calendarGoogleSignIn(caller(withGoogle, "bearer"))).toBeUndefined();
    repo.beginCalendarAttempt.mockResolvedValue(undefined);
    const { url } = await startCalendarConnection(caller(withGoogle, "bearer"), "desktop", "c".repeat(43));
    expect(new URL(url).searchParams.get("login_hint")).toBe("google-sub");
    expect(repo.beginCalendarAttempt).toHaveBeenCalledWith(expect.objectContaining({ googleSubject: "google-sub", target: "desktop" }));
  });
});
