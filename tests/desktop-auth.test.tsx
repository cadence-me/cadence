import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { readFileSync } from "node:fs";
import type { Session } from "@supabase/supabase-js";
import { accountStateFromSession, cancelDesktopAccountLink, createKeychainStorage, DESKTOP_AUTH_CALLBACK, DesktopAuth, DesktopGoogleLinkError, desktopAuthRedirect, disconnectDesktopAccount, parseDesktopAuthCallback, readDesktopAuthConfig, reconnectDesktopAccount, type DesktopAccountState, type DesktopGoogleLinkEvent } from "../apps/desktop/src/account/auth";
import { localErrorMessage } from "../apps/desktop/src/local-actions";
import { AccountPanel } from "../apps/desktop/src/account/account-panel";

// A Keychain stand-in that accepts only the item names the native layer stores and counts reads.
const native = vi.hoisted(() => ({
  items: new Map<string, string>(),
  names: [] as string[],
  opened: [] as string[],
  reads: 0,
  metadata: null as { hostedUserId: string } | null,
  deepLinkListener: null as ((urls: string[]) => void) | null,
}));
vi.mock("@tauri-apps/plugin-deep-link", () => ({
  getCurrent: vi.fn(async () => []),
  onOpenUrl: vi.fn(async (listener: (urls: string[]) => void) => {
    native.deepLinkListener = listener;
    return () => { native.deepLinkListener = null; };
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(async (command: string, args: { name?: string; value?: string; url?: string; hostedUserId?: string }) => {
    if (command === "auth_open_url") { native.opened.push(args.url!); return; }
    if (command === "auth_account_metadata") return native.metadata;
    if (command === "auth_record_account_metadata") { native.metadata = { hostedUserId: args.hostedUserId! }; return; }
    if (command === "calendar_cache_clear" || command === "connector_cache_clear") return;
    if (!["supabase-session", "supabase-pkce", "pending-state", "pending-calendar-state", "pending-ai-calendar-state", "pending-calendar-agent-state", "pending-outlook-calendar-attempt"].includes(args.name ?? "")) {
      throw new Error("Unexpected secure key");
    }
    native.names.push(args.name!);
    if (command === "auth_secret_get") { native.reads++; return native.items.get(args.name!) ?? null; }
    if (command === "auth_secret_set") { native.items.set(args.name!, args.value!); return; }
    if (command === "auth_secret_remove") { native.items.delete(args.name!); return; }
    throw new Error("Unexpected native command");
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  native.items.clear();
  native.names = [];
  native.opened = [];
  native.reads = 0;
  native.metadata = null;
  native.deepLinkListener = null;
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const newAuth = () => new DesktopAuth({ url: "https://example.invalid", key: "synthetic-public-key" }, () => {});

describe("desktop authentication", () => {
  it("reads the account name from session metadata with safe fallbacks", () => {
    for (const [metadata, name] of [
      [{ full_name: " Cadence User ", name: "Other" }, "Cadence User"],
      [{ full_name: " ", name: " Display Name " }, "Display Name"],
      [{ full_name: 42, name: {} }, null],
      [{}, null],
    ] as const) {
      const session = { user: { id: "hosted", email: "owner@example.test", user_metadata: metadata } } as unknown as Session;
      expect(accountStateFromSession(session)).toEqual({ status: "linked", userId: "hosted", email: "owner@example.test", name });
    }
    expect(accountStateFromSession(null)).toEqual({ status: "local" });
  });

  it("preserves sanitized native command errors", () => {
    expect(localErrorMessage("macOS Keychain did not save the authentication session.")).toBe("macOS Keychain did not save the authentication session.");
  });
  it("shows the message of a plain-object Supabase error", () => {
    expect(localErrorMessage({ message: "canceling statement due to statement timeout", code: "57014", details: null, hint: null }))
      .toBe("canceling statement due to statement timeout");
    expect(localErrorMessage({ message: "  ", code: "57014" })).toBe("Unable to save the local change. Try again.");
    expect(localErrorMessage({ code: "57014" })).toBe("Unable to save the local change. Try again.");
    expect(localErrorMessage(null)).toBe("Unable to save the local change. Try again.");
  });
  it("uses the official Tauri deep-link plugin for only the cadence scheme", () => {
    const config = JSON.parse(readFileSync("apps/desktop/src-tauri/tauri.conf.json", "utf8"));
    expect(config.plugins["deep-link"].desktop.schemes).toEqual(["cadence"]);
  });

  it("accepts the exact current callback once its state matches", () => {
    expect(parseDesktopAuthCallback(`${DESKTOP_AUTH_CALLBACK}?code=one-time&state=expected`, "expected", 20_000, 10_000))
      .toEqual({ code: "one-time" });
  });

  it("places the unmodified state in Supabase's redirectTo value", () => {
    expect(desktopAuthRedirect("state with / punctuation"))
      .toBe("cadence://auth/callback?state=state%20with%20%2F%20punctuation");
  });

  it.each([
    [`${DESKTOP_AUTH_CALLBACK}?code=value&state=wrong`, "wrong state"],
    [`${DESKTOP_AUTH_CALLBACK}?error=access_denied&state=expected`, "cancelled or denied"],
    ["cadence://unknown/callback?code=value&state=expected", "unknown authentication callback"],
  ])("rejects unsafe callback %s", (value, message) => {
    expect(parseDesktopAuthCallback(value, "expected", 20_000, 10_000)).toEqual({ error: expect.stringContaining(message) });
  });

  it("rejects a callback after the five-minute PKCE lifetime", () => {
    expect(parseDesktopAuthCallback(`${DESKTOP_AUTH_CALLBACK}?code=value&state=expected`, "expected", 310_001, 10_000))
      .toEqual({ error: "This sign-in request expired. Start again." });
  });

  it.each([
    `${DESKTOP_AUTH_CALLBACK}?code=value`,
    `${DESKTOP_AUTH_CALLBACK}?code=value#state=expected`,
  ])("rejects missing query state in %s", (value) => {
    expect(parseDesktopAuthCallback(value, "expected", 20_000, 10_000))
      .toEqual({ error: "Cadence rejected an authentication callback with the wrong state." });
  });

  it("accepts only public HTTPS runtime configuration", () => {
    expect(readDesktopAuthConfig({ VITE_SUPABASE_URL: "https://example.supabase.co/", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" }))
      .toEqual({ url: "https://example.supabase.co", key: "sb_publishable_test" });
    expect(readDesktopAuthConfig({ VITE_SUPABASE_URL: "http://example.test", VITE_SUPABASE_PUBLISHABLE_KEY: "key" })).toBeNull();
    expect(readDesktopAuthConfig({ VITE_SUPABASE_URL: "https://example.test" })).toBeNull();
  });

  it("refuses unexpected Supabase storage keys instead of collapsing them", () => {
    const storage = createKeychainStorage();
    expect(() => storage.getItem("unexpected-auth-key")).toThrow("unknown secure storage key");
  });

  it("keeps local mode visible and hands a successful session to the next step", () => {
    const local = renderToStaticMarkup(<AccountPanel state={{ status: "local" }} configured connected={false} busy={false} onSignIn={() => {}} onCancel={() => {}} />);
    expect(local).toContain("Tracking works without an account");
    const linked = renderToStaticMarkup(<AccountPanel state={{ status: "linked", userId: "hosted", email: "owner@example.test" }} configured connected={false} busy={false} onSignIn={() => {}} onCancel={() => {}} />);
    expect(linked).toContain("Your local data has not been uploaded or replaced");
  });

  it("offers each enabled method and the code entry without naming Google as the account (Ticket 336)", () => {
    const methods = { methods: [{ id: "google", label: "Continue with Google" }, { id: "apple", label: "Continue with Apple" }, { id: "email", label: "Continue with email" }] as const, emailCodeLength: 6 };
    const local = renderToStaticMarkup(<AccountPanel state={{ status: "local" }} methods={methods} configured connected={false} busy={false} onSignIn={() => {}} onCancel={() => {}} />);
    expect(local).toContain("Continue with Apple");
    expect(local).toContain("Continue with email");
    expect(local).not.toContain("Sign in with Google");
    const code = renderToStaticMarkup(<AccountPanel state={{ status: "code", email: "owner@example.test", error: "That code did not work." }} methods={methods} configured connected={false} busy={false} onSignIn={() => {}} onCancel={() => {}} />);
    expect(code).toContain("owner@example.test");
    expect(code).toContain("one-time-code");
    expect(code).toContain("That code did not work.");
    expect(code).not.toContain("Continue with");
    const linked = renderToStaticMarkup(<AccountPanel state={{ status: "linked", userId: "hosted", email: null }} configured connected busy={false} onSignIn={() => {}} onCancel={() => {}} />);
    expect(linked).toContain("Signed in.");
    expect(linked).not.toContain("Google");
  });

  it("shows the account working-copy contract only after the baseline is connected", () => {
    const html = renderToStaticMarkup(<AccountPanel state={{ status: "error", message: "Session revoked." }} configured connected busy={false} onSignIn={() => {}} onCancel={() => {}} />);
    expect(html).toContain("This Mac is linked to your Cadence account.");
    expect(html).toContain("offline working copy");
    expect(html).not.toContain("No cloud account");
  });

  it("clears only the local session before starting account reconnection", async () => {
    const order: string[] = [];
    await reconnectDesktopAccount(async () => { order.push("local-session"); }, async () => { order.push("oauth"); });
    expect(order).toEqual(["local-session", "oauth"]);
  });

  it("removes secrets before mutating native account state", async () => {
    const order: string[] = [];
    await disconnectDesktopAccount("remove", async () => { order.push("secrets"); }, async () => { order.push("pending"); }, async (command) => {
      order.push(command); return { backupPath: "/backup", path: "/live" };
    });
    expect(order).toEqual(["secrets", "pending", "disconnect_remove_account_data"]);
    await expect(disconnectDesktopAccount("keep", async () => { throw new Error("Keychain failed"); }, async () => undefined, async () => {
      throw new Error("native command must not run");
    })).rejects.toThrow("Keychain failed");
  });

  it("disconnects ChatGPT before the Cadence account, including an unconfirmed provider revocation", async () => {
    const order: string[] = [];
    const nativeCommand = async (command: string) => { order.push(command); return { backupPath: null, path: "/live" }; };
    await disconnectDesktopAccount("keep", async () => { order.push("secrets"); }, async () => { order.push("pending"); }, nativeCommand,
      async () => { order.push("chatgpt"); return { outcome: "revocationFailed" }; });
    expect(order).toEqual(["chatgpt", "secrets", "pending", "disconnect_keep_local_copy"]);
    order.length = 0;
    await expect(disconnectDesktopAccount("keep", async () => { order.push("secrets"); }, async () => undefined, nativeCommand,
      async () => { throw new Error("macOS Keychain could not save the ChatGPT connection."); }))
      .rejects.toThrow("macOS Keychain could not save the ChatGPT connection.");
    expect(order).toEqual([]);
    // DesktopAuth calls the Rust command, which revokes, then clears only the session item.
    const source = readFileSync("apps/desktop/src/account/auth.ts", "utf8");
    expect(source).toContain('() => invoke("chatgpt_disconnect")');
  });

  it("clears ChatGPT before cancelling an unfinished account link and blocks account switching on storage failure", async () => {
    const order: string[] = [];
    const clearSecrets = async () => { order.push("secrets"); };
    const clearMetadata = async () => { order.push("metadata"); };
    await cancelDesktopAccountLink(clearSecrets, clearMetadata, async () => { order.push("chatgpt"); });
    expect(order).toEqual(["chatgpt", "secrets", "metadata"]);
    order.length = 0;
    await expect(cancelDesktopAccountLink(clearSecrets, clearMetadata, async () => { throw new Error("Keychain unavailable"); }))
      .rejects.toThrow("Keychain unavailable");
    expect(order).toEqual([]);
  });
});

describe("desktop auth PKCE storage", () => {
  it("starts Google sign-in and exchanges the code with Supabase Auth's per-flow PKCE storage", async () => {
    const exchanged: { code_verifier?: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toContain("/auth/v1/token?grant_type=pkce");
      exchanged.push(JSON.parse(String(init?.body)));
      return json({ error: "invalid_grant", error_description: "synthetic" }, 400);
    }));
    const auth = newAuth();
    try {
      await auth.begin();
      expect(native.opened).toHaveLength(1);
      const authorize = new URL(native.opened[0]);
      expect(authorize.pathname).toBe("/auth/v1/authorize");
      expect(authorize.searchParams.get("redirect_to")).toMatch(/^cadence:\/\/auth\/callback\?state=/);
      // The fixed verifier stays in the Keychain; the per-flow slot and index never reach it.
      const verifier = JSON.parse(native.items.get("supabase-pkce")!);
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      expect(authorize.searchParams.get("code_challenge")).toBe(challenge);
      expect(new Set(native.names)).toEqual(new Set(["supabase-session", "supabase-pkce", "pending-state"]));

      await auth.accountClient().auth.exchangeCodeForSession("synthetic-code");
      expect(exchanged).toEqual([expect.objectContaining({ auth_code: "synthetic-code", code_verifier: verifier })]);
      expect(native.items.has("supabase-pkce")).toBe(false);
    } finally {
      await auth.dispose();
    }
  });
});

describe("desktop auth idle", () => {
  it("does no idle Keychain polling and refreshes an expired token before an actual account request", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-14T12:00:00Z"));
    const session = {
      access_token: "synthetic-old-token", refresh_token: "synthetic-refresh",
      expires_at: Date.now() / 1000 + 3600, expires_in: 3600, token_type: "bearer",
      user: { id: "synthetic-user", aud: "authenticated" },
    };
    native.items.set("supabase-session", JSON.stringify(session));
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push(url);
      if (url.includes("/auth/v1/token")) return json({ ...session, access_token: "synthetic-fresh-token", expires_at: Date.now() / 1000 + 3600 });
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic-fresh-token");
      return json([]);
    }));
    const auth = newAuth();
    try {
      await auth.accountClient().auth.getSession();
      const reads = native.reads;
      await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
      expect(native.reads).toBe(reads);
      expect(requests).toEqual([]);
      const response = await auth.accountClient().rpc("synthetic_snapshot");
      expect(response.error).toBeNull();
      expect(requests).toHaveLength(2);
      expect(requests[0]).toContain("/auth/v1/token");
      expect(requests[1]).toContain("/rest/v1/rpc/synthetic_snapshot");
    } finally {
      await auth.dispose();
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

function fakeJwt(signedInSecondsAgo: number, userId = "apple-user"): string {
  const payload = {
    sub: userId,
    amr: [{ method: "oauth", timestamp: Math.floor(Date.now() / 1000) - signedInSecondsAgo }],
  };
  return `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.c2ln`;
}

function seedLinkedSession(input: { signedInSecondsAgo?: number; userId?: string } = {}) {
  const userId = input.userId ?? "apple-user";
  const session = {
    access_token: fakeJwt(input.signedInSecondsAgo ?? 60, userId),
    refresh_token: "synthetic-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: "bearer",
    user: { id: userId, aud: "authenticated", email: "person@privaterelay.appleid.com", identities: [{ provider: "apple" }] },
  };
  native.items.set("supabase-session", JSON.stringify(session));
  native.metadata = { hostedUserId: userId };
  return session;
}

describe("desktop add Google sign-in for Calendar (Ticket 417)", () => {
  it("preserves error_code when parsing a callback error", () => {
    expect(
      parseDesktopAuthCallback(
        `${DESKTOP_AUTH_CALLBACK}?state=expected&error=server_error&error_code=identity_already_exists`,
        "expected",
        20_000,
        10_000,
      ),
    ).toEqual({ error: "Sign-in did not complete.", errorCode: "identity_already_exists" });
  });

  it("starts same-account re-authentication preserving local account metadata when sign-in is over 15 minutes old", async () => {
    seedLinkedSession({ signedInSecondsAgo: 16 * 60 });
    const states: DesktopAccountState[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async () => json({}));
    vi.stubGlobal("fetch", fetchSpy);
    const auth = new DesktopAuth({ url: "https://example.invalid", key: "synthetic-public-key" }, (state) => states.push(state));
    try {
      await expect(auth.beginLinkGoogle("standard")).rejects.toMatchObject({
        name: "DesktopGoogleLinkError",
        code: "reauth_required",
      });
      expect(fetchSpy.mock.calls.map(([input]) => String(input))).toEqual([
        "https://example.invalid/auth/v1/logout?scope=local",
      ]);
      expect(native.opened).toEqual([]);
      // Clears only the local session so AccountPanel shows sign-in methods while preserving the Mac link.
      expect(native.items.has("supabase-session")).toBe(false);
      expect(native.metadata).toEqual({ hostedUserId: "apple-user" });
      expect(states.at(-1)).toEqual({
        status: "error",
        message: "Sign in again before adding Google. Cadence asks when the last sign-in was more than 15 minutes ago.",
      });

      // The person can now immediately start re-authentication through Apple without disconnecting.
      await auth.begin("apple");
      expect(native.opened).toHaveLength(1);
      expect(new URL(native.opened[0]!).searchParams.get("provider")).toBe("apple");
      expect(states.at(-1)).toEqual({ status: "waiting", method: "apple" });
    } finally {
      await auth.dispose();
    }
  });

  it("rejects linking Google with already_added when the account already has a Google identity", async () => {
    const session = seedLinkedSession();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/auth/v1/user")) {
        return json({ ...session.user, identities: [{ provider: "apple" }, { provider: "google" }] });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }));
    const auth = newAuth();
    try {
      await expect(auth.beginLinkGoogle("standard")).rejects.toBeInstanceOf(DesktopGoogleLinkError);
      await expect(auth.beginLinkGoogle("standard")).rejects.toMatchObject({ code: "already_added" });
      expect(native.opened).toEqual([]);
    } finally {
      await auth.dispose();
    }
  });

  it("links Google via PKCE, completes the callback, keeps the linked session, and notifies Calendar", async () => {
    const session = seedLinkedSession();
    const states: DesktopAccountState[] = [];
    const events: DesktopGoogleLinkEvent[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/v1/user")) return json(session.user);
      if (url.includes("/auth/v1/user/identities/authorize")) {
        return json({ url: "https://accounts.google.example/link?redirect=ok" });
      }
      if (url.includes("/auth/v1/token?grant_type=pkce")) {
        return json({
          ...session,
          user: { ...session.user, identities: [{ provider: "apple" }, { provider: "google" }] },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    const auth = new DesktopAuth({ url: "https://example.invalid", key: "synthetic-public-key" }, (state) => states.push(state));
    const unsub = auth.onGoogleLinkResult((event) => events.push(event));
    const stop = await auth.initialize();
    try {
      await auth.beginLinkGoogle("ai");
      expect(native.opened).toEqual(["https://accounts.google.example/link?redirect=ok"]);
      const pendingState = JSON.parse(native.items.get("pending-state")!) as { state: string; purpose: string; linkTarget: string };
      expect(pendingState.purpose).toBe("link_google");
      expect(pendingState.linkTarget).toBe("ai");

      native.deepLinkListener!([`${DESKTOP_AUTH_CALLBACK}?state=${encodeURIComponent(pendingState.state)}&code=google-link-code`]);
      await vi.waitFor(() => expect(events).toEqual([{ accountId: "apple-user", target: "ai", result: "added" }]));
      expect(states.at(-1)).toMatchObject({ status: "linked", userId: "apple-user" });
      expect(native.items.has("pending-state")).toBe(false);
    } finally {
      unsub();
      stop();
      await auth.dispose();
    }
  });

  it.each([
    ["identity_already_exists", "taken"],
    ["access_denied", "add_failed"],
  ] as const)("keeps the linked session intact when the link callback returns %s", async (errorCode, expected) => {
    const session = seedLinkedSession();
    const states: DesktopAccountState[] = [];
    const events: DesktopGoogleLinkEvent[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/v1/user")) return json(session.user);
      if (url.includes("/auth/v1/user/identities/authorize")) {
        return json({ url: "https://accounts.google.example/link" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    const auth = new DesktopAuth({ url: "https://example.invalid", key: "synthetic-public-key" }, (state) => states.push(state));
    const unsub = auth.onGoogleLinkResult((event) => events.push(event));
    const stop = await auth.initialize();
    try {
      await auth.beginLinkGoogle("standard");
      const pendingState = JSON.parse(native.items.get("pending-state")!) as { state: string };
      native.deepLinkListener!([`${DESKTOP_AUTH_CALLBACK}?state=${encodeURIComponent(pendingState.state)}&error=server_error&error_code=${errorCode}`]);
      await vi.waitFor(() => expect(events).toEqual([{ accountId: "apple-user", target: "standard", result: expected }]));
      expect(states.at(-1)).toMatchObject({ status: "linked", userId: "apple-user" });
      expect(native.items.has("supabase-session")).toBe(true);
    } finally {
      unsub();
      stop();
      await auth.dispose();
    }
  });

  it("clears the local session if code exchange ever returns a different user", async () => {
    const session = seedLinkedSession();
    const states: DesktopAccountState[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/v1/user")) return json(session.user);
      if (url.includes("/auth/v1/user/identities/authorize")) {
        return json({ url: "https://accounts.google.example/link" });
      }
      if (url.includes("/auth/v1/token?grant_type=pkce")) {
        return json({
          ...session,
          user: { ...session.user, id: "other-user" },
        });
      }
      return json({});
    }));
    const auth = new DesktopAuth({ url: "https://example.invalid", key: "synthetic-public-key" }, (state) => states.push(state));
    const stop = await auth.initialize();
    try {
      await auth.beginLinkGoogle("standard");
      const pendingState = JSON.parse(native.items.get("pending-state")!) as { state: string };
      native.deepLinkListener!([`${DESKTOP_AUTH_CALLBACK}?state=${encodeURIComponent(pendingState.state)}&code=wrong-user-code`]);
      await vi.waitFor(() => expect(states.at(-1)).toMatchObject({ status: "error", message: expect.stringContaining("Disconnect the current account") }));
      expect(native.items.has("supabase-session")).toBe(false);
    } finally {
      stop();
      await auth.dispose();
    }
  });
});
