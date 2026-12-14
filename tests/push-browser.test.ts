import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getBrowserPushSupport, readCurrentBrowserPushEndpoint, readBrowserPushSubscriptionStatus, registerBrowserPushSubscription,
  requestNotificationPermission, urlBase64ToUint8Array,
} from "../lib/push/browser";

const GLOBALS = ["Notification", "navigator", "window", "fetch"] as const;
const originals = Object.fromEntries(GLOBALS.map((name) => [name, globalThis[name]]));
const defineGlobal = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });
const ENDPOINT = "https://push.example.com/subscription";
const PRIOR = "https://push.example.com/prior-account";
const REISSUED = "https://push.example.com/reissued-endpoint";

/** A PushSubscription double whose keys are `<prefix>public-key` / `<prefix>auth-key`. */
const subscription = (endpoint: string, prefix = "", unsubscribe = vi.fn()) => ({
  endpoint, unsubscribe, toJSON: () => ({ endpoint, keys: { p256dh: `${prefix}public-key`, auth: `${prefix}auth-key` } }),
});
/** The ownership check (PUT) answers `saved`; the save (POST) answers `post`. */
const ownershipFetch = (saved: boolean, post: Record<string, unknown> = { ok: true }) => vi.fn(async (_url: string, init?: RequestInit) =>
  init?.method === "PUT" ? { ok: true, json: vi.fn().mockResolvedValue({ ok: true, saved }) } : post);

function mockSupportedBrowser(input: {
  permission: NotificationPermission;
  getRegistration: () => Promise<unknown>;
  register?: (url: string) => Promise<unknown>;
  ready?: Promise<unknown>;
}) {
  defineGlobal("Notification", { permission: input.permission });
  defineGlobal("window", { Notification: {}, PushManager: function PushManager() {} });
  defineGlobal("navigator", { serviceWorker: { getRegistration: input.getRegistration, register: input.register, ready: input.ready } });
}
/** A granted browser whose registered service worker is ready with `pushManager`. */
const mockReadyBrowser = (pushManager: unknown, fetch: unknown, register = vi.fn().mockResolvedValue({})) => {
  mockSupportedBrowser({ permission: "granted", getRegistration: vi.fn(), register, ready: Promise.resolve({ pushManager }) });
  defineGlobal("fetch", fetch);
};
/** A granted browser whose existing registration holds `subscription`. */
const mockRegisteredBrowser = (current: unknown, fetch?: unknown) => {
  const getSubscription = vi.fn().mockResolvedValue(current);
  const getRegistration = vi.fn().mockResolvedValue({ pushManager: { getSubscription } });
  mockSupportedBrowser({ permission: "granted", getRegistration });
  if (fetch) defineGlobal("fetch", fetch);
  return { getRegistration, getSubscription };
};

describe("browser push helpers", () => {
  afterEach(() => {
    for (const name of GLOBALS) {
      if (originals[name] === undefined) Reflect.deleteProperty(globalThis, name);
      else defineGlobal(name, originals[name]);
    }
  });

  it("detects missing public VAPID configuration before browser support checks", () => {
    expect(getBrowserPushSupport(" ")).toEqual({ supported: false, reason: "missing_public_key" });
  });

  it("reports notification support as unavailable outside the browser", () => {
    expect(getBrowserPushSupport("public-key")).toEqual({ supported: false, reason: "notifications_unavailable" });
  });

  it("converts base64url VAPID keys into bytes", () => {
    expect(Array.from(urlBase64ToUint8Array("AQID"))).toEqual([1, 2, 3]);
    expect(Array.from(urlBase64ToUint8Array("_w"))).toEqual([255]);
  });

  it("returns the browser permission result from the request prompt", async () => {
    const requestPermission = vi.fn().mockResolvedValue("default");
    defineGlobal("Notification", { requestPermission });
    await expect(requestNotificationPermission()).resolves.toBe("default");
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("reads a saved browser push subscription without creating a new one", async () => {
    const current = subscription(ENDPOINT);
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({ ok: true, saved: true }) });
    const { getRegistration, getSubscription } = mockRegisteredBrowser(current, fetch);
    await expect(readBrowserPushSubscriptionStatus("public-key")).resolves.toBe("saved");
    expect(getRegistration).toHaveBeenCalledTimes(1);
    expect(getSubscription).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/api/push/subscribe", expect.objectContaining({
      method: "PUT", body: JSON.stringify({ endpoint: ENDPOINT, keys: { p256dh: "public-key", auth: "auth-key" } }),
    }));
    expect(current.unsubscribe).not.toHaveBeenCalled();
  });

  it("reads an existing pre-change subscription endpoint for sign-out", async () => {
    mockRegisteredBrowser({ endpoint: "https://push.example.com/pre-change-device" });
    await expect(readCurrentBrowserPushEndpoint()).resolves.toBe("https://push.example.com/pre-change-device");
  });

  it("revokes a browser subscription that belongs to a different account", async () => {
    const current = subscription(PRIOR, "prior-", vi.fn().mockResolvedValue(true));
    mockRegisteredBrowser(current, vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({ ok: true, saved: false }) }));
    await expect(readBrowserPushSubscriptionStatus("public-key")).resolves.toBe("missing");
    expect(current.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("does not report enabled when persisted ownership cannot be verified", async () => {
    const current = subscription(ENDPOINT);
    mockRegisteredBrowser(current, vi.fn().mockResolvedValue({ ok: false }));
    await expect(readBrowserPushSubscriptionStatus("public-key")).resolves.toBe("missing");
    expect(current.unsubscribe).not.toHaveBeenCalled();
  });

  it("treats granted permission without a current subscription as missing", async () => {
    mockRegisteredBrowser(null);
    await expect(readBrowserPushSubscriptionStatus("public-key")).resolves.toBe("missing");
  });

  it("waits for an active service worker before creating a subscription", async () => {
    const inactiveGetSubscription = vi.fn();
    const register = vi.fn().mockResolvedValue({ pushManager: { getSubscription: inactiveGetSubscription } });
    const getSubscription = vi.fn().mockResolvedValue(null);
    const subscribe = vi.fn().mockResolvedValue({ toJSON: subscription(ENDPOINT).toJSON });
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    mockReadyBrowser({ getSubscription, subscribe }, fetch, register);

    await registerBrowserPushSubscription("AQID");
    expect(register).toHaveBeenCalledWith("/push-service-worker.js");
    expect(inactiveGetSubscription).not.toHaveBeenCalled();
    expect(getSubscription).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) });
    expect(fetch).toHaveBeenCalledWith("/api/push/subscribe", expect.objectContaining({ method: "POST" }));
  });

  it("replaces stale browser state before saving for the current account", async () => {
    const stale = subscription(PRIOR, "prior-", vi.fn().mockResolvedValue(true));
    const fresh = subscription("https://push.example.com/current-account", "current-");
    const subscribe = vi.fn().mockResolvedValue(fresh);
    const fetch = ownershipFetch(false);
    mockReadyBrowser({ getSubscription: vi.fn().mockResolvedValue(stale), subscribe }, fetch);

    await registerBrowserPushSubscription("AQID");
    expect(stale.unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenLastCalledWith("/api/push/subscribe", expect.objectContaining({ method: "POST", body: JSON.stringify(fresh.toJSON()) }));
    expect(fresh.unsubscribe).not.toHaveBeenCalled();
  });

  it("stops safely when the previous account subscription cannot be removed", async () => {
    const subscribe = vi.fn();
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({ ok: true, saved: false }) });
    mockReadyBrowser({ getSubscription: vi.fn().mockResolvedValue(subscription(PRIOR, "prior-", vi.fn().mockResolvedValue(false))), subscribe }, fetch);

    await expect(registerBrowserPushSubscription("AQID")).rejects.toThrow("Browser notification setup could not replace the previous account subscription.");
    expect(subscribe).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["removes a fresh subscription when a reissued endpoint collides with the prior active owner", { ok: false, status: 500 }, "fresh-"],
    ["lets a second account reuse an endpoint after sign-out deactivates the prior row", { ok: true }, "current-"],
  ] as const)("%s", async (_name, post, prefix) => {
    const prior = subscription(REISSUED, "prior-", vi.fn().mockResolvedValue(true));
    const fresh = subscription(REISSUED, prefix, post.ok ? vi.fn() : vi.fn().mockResolvedValue(true));
    const fetch = ownershipFetch(false, post);
    mockReadyBrowser({ getSubscription: vi.fn().mockResolvedValue(prior), subscribe: vi.fn().mockResolvedValue(fresh) }, fetch);

    if (post.ok) {
      await expect(registerBrowserPushSubscription("AQID")).resolves.toBeUndefined();
      expect(prior.unsubscribe).toHaveBeenCalledOnce();
      expect(fresh.unsubscribe).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenLastCalledWith("/api/push/subscribe", expect.objectContaining({ method: "POST" }));
    } else {
      await expect(registerBrowserPushSubscription("AQID")).rejects.toThrow("Browser notification setup could not be saved.");
      expect(prior.unsubscribe).toHaveBeenCalledTimes(1);
      expect(fresh.unsubscribe).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });

  it("removes a newly created browser subscription when persistence fails", async () => {
    const created = subscription(ENDPOINT, "", vi.fn().mockResolvedValue(true));
    mockReadyBrowser({ getSubscription: vi.fn().mockResolvedValue(null), subscribe: vi.fn().mockResolvedValue(created) }, vi.fn().mockResolvedValue({ ok: false }));
    await expect(registerBrowserPushSubscription("AQID")).rejects.toThrow("Browser notification setup could not be saved.");
    expect(created.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
