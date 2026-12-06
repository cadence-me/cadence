import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

type ClickEvent = { notification: { close: () => void; data?: { url?: string } }; waitUntil: (promise: Promise<unknown>) => void };

const SW_SOURCE = readFileSync("public/push-service-worker.js", "utf8");

async function triggerNotificationClick(url: string, existingClients: unknown[] = []) {
  const listeners = new Map<string, (event: ClickEvent) => void>();
  const matchAll = vi.fn().mockResolvedValue(existingClients);
  const openWindow = vi.fn().mockResolvedValue(undefined);
  vm.runInNewContext(SW_SOURCE, {
    self: {
      addEventListener: (name: string, handler: (event: ClickEvent) => void) => listeners.set(name, handler),
      clients: { matchAll, openWindow },
      location: { origin: "https://cadence.example" },
      registration: { showNotification: vi.fn() },
    },
    URL,
  });
  const waitUntil = vi.fn();
  const close = vi.fn();
  const handler = listeners.get("notificationclick");
  expect(handler).toBeDefined();
  handler!({ notification: { close, data: { url } }, waitUntil });
  const [pending] = waitUntil.mock.calls[0] ?? [];
  expect(pending).toBeInstanceOf(Promise);
  await pending;
  return { close, matchAll, openWindow };
}

describe("push service worker", () => {
  it("navigates an existing Cadence tab to the notification target before focusing it", async () => {
    const focused = vi.fn();
    const navigatedFocus = vi.fn();
    const navigate = vi.fn().mockResolvedValue({ focus: navigatedFocus });
    const { close, matchAll, openWindow } = await triggerNotificationClick("/timeline?from=notification", [
      { url: "https://cadence.example/settings", navigate, focus: focused },
    ]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(matchAll).toHaveBeenCalledWith({ type: "window", includeUncontrolled: true });
    expect(navigate).toHaveBeenCalledWith("https://cadence.example/timeline?from=notification");
    expect(navigatedFocus).toHaveBeenCalledTimes(1);
    expect(focused).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("opens a same-origin window when none exists and falls back to /timeline for cross-origin targets", async () => {
    const sameOrigin = await triggerNotificationClick("/timeline");
    expect(sameOrigin.close).toHaveBeenCalledTimes(1);
    expect(sameOrigin.openWindow).toHaveBeenCalledWith("https://cadence.example/timeline");

    const crossOrigin = await triggerNotificationClick("https://outside.example/private");
    expect(crossOrigin.openWindow).toHaveBeenCalledWith("https://cadence.example/timeline");
  });
});
