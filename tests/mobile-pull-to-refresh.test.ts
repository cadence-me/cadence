import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  beginPullToRefresh,
  claimPullToRefreshRequest,
  continuePullToRefresh,
  IDLE_PULL_TO_REFRESH_STATE,
  PULL_TO_REFRESH_THRESHOLD,
  pullToRefreshOffset,
  TIMELINE_RELOAD_GAP,
  releasePullToRefresh,
} from "@/components/timeline/mobile-pull-to-refresh";
import { continueDesktopWheelReload, IDLE_DESKTOP_WHEEL_RELOAD_STATE } from "@/lib/ui/timeline-wheel-reload";

const pullInput = (overrides: Partial<Parameters<typeof beginPullToRefresh>[0]> = {}) => ({
  isMobile: true, isAtScrollTop: true, isModalOpen: false, startedOnInteractiveElement: false, x: 120, y: 20, ...overrides,
});
const topMobilePull = () => beginPullToRefresh(pullInput());

describe("mobile Timeline pull-to-refresh", () => {
  it("requests exactly one refresh after a top-edge downward pull crosses the threshold", () => {
    const pulling = continuePullToRefresh(topMobilePull(), { x: 123, y: 20 + PULL_TO_REFRESH_THRESHOLD });
    const first = claimPullToRefreshRequest(pulling, false);
    expect(first).toEqual({ shouldRefresh: true, isRefreshInFlight: true });
    expect(claimPullToRefreshRequest(pulling, first.isRefreshInFlight)).toEqual({ shouldRefresh: false, isRefreshInFlight: true });
    expect(releasePullToRefresh(IDLE_PULL_TO_REFRESH_STATE)).toEqual({ shouldRefresh: false });
  });

  it.each([
    ["a short pull", () => continuePullToRefresh(topMobilePull(), { x: 120, y: 64 })],
    ["a horizontal drag", () => continuePullToRefresh(topMobilePull(), { x: 180, y: 25 })],
    ["a pull that began below the top", () => beginPullToRefresh(pullInput({ isAtScrollTop: false }))],
    ["a pull on an interactive control", () => beginPullToRefresh(pullInput({ startedOnInteractiveElement: true }))],
    ["a pull while a modal is open", () => beginPullToRefresh(pullInput({ isModalOpen: true }))],
    ["a desktop drag", () => beginPullToRefresh(pullInput({ isMobile: false }))],
  ])("does not refresh for %s", (_label, createState) => {
    expect(releasePullToRefresh(createState())).toEqual({ shouldRefresh: false });
  });

  it("resets after cancel and allows a summary-originated pull without turning a tap into a refresh", () => {
    const summaryStart = topMobilePull();
    expect(releasePullToRefresh(summaryStart)).toEqual({ shouldRefresh: false });
    const pulling = continuePullToRefresh(summaryStart, { x: 120, y: 20 + PULL_TO_REFRESH_THRESHOLD });
    expect(releasePullToRefresh(pulling)).toEqual({ shouldRefresh: true });
    expect(claimPullToRefreshRequest(pulling, false)).toEqual({ shouldRefresh: true, isRefreshInFlight: true });
    expect(releasePullToRefresh(IDLE_PULL_TO_REFRESH_STATE)).toEqual({ shouldRefresh: false });
  });

  it("moves the page with growing resistance and meets the open gap near the threshold", () => {
    expect(pullToRefreshOffset(8)).toBe(0);
    const steps = [20, 60, 100, 200, 400].map(pullToRefreshOffset);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(steps[4]).toBeLessThan(140);
    expect(Math.abs(pullToRefreshOffset(PULL_TO_REFRESH_THRESHOLD) - TIMELINE_RELOAD_GAP)).toBeLessThan(8);
  });

  it("does not refresh when a long pull returns to its start", () => {
    const long = continuePullToRefresh(topMobilePull(), { x: 120, y: 220 });
    expect(releasePullToRefresh(continuePullToRefresh(long, { x: 120, y: 24 }))).toEqual({ shouldRefresh: false });
  });

  it("registers non-passive touchmove and wheel listeners so preventDefault is honored", () => {
    const component = fs.readFileSync(path.join(process.cwd(), "components/timeline/MobileTimelinePullToRefresh.tsx"), "utf8");
    const wheelReload = fs.readFileSync(path.join(process.cwd(), "lib/ui/timeline-wheel-reload.ts"), "utf8");
    expect(component).toContain('addEventListener("touchmove", handleTouchMove, { passive: false })');
    expect(component).not.toContain("onTouchMove={handleTouchMove}");
    expect(wheelReload).toContain('addEventListener("wheel", handleWheel, { passive: false })');
  });
});

describe("desktop Timeline wheel reload", () => {
  const input = { deltaX: 0, deltaY: -24, deltaMode: 0, now: 100, isAtScrollTop: true, isModalOpen: false, isNestedScroll: false, isInteractive: false, isLocked: false };

  it("accumulates a top-edge upward trackpad gesture and accepts a mouse-wheel step", () => {
    const first = continueDesktopWheelReload(IDLE_DESKTOP_WHEEL_RELOAD_STATE, input);
    expect(first.shouldReload).toBe(false);
    expect(continueDesktopWheelReload(first.state, { ...input, now: 180 })).toEqual(expect.objectContaining({ shouldReload: true }));
    expect(continueDesktopWheelReload(IDLE_DESKTOP_WHEEL_RELOAD_STATE, { ...input, deltaY: -3, deltaMode: 1 }).shouldReload).toBe(true);
  });

  it.each([
    ["normal page scrolling", { isAtScrollTop: false }],
    ["an open dialog", { isModalOpen: true }],
    ["a nested scroller", { isNestedScroll: true }],
    ["an interactive control", { isInteractive: true }],
    ["an in-flight reload", { isLocked: true }],
    ["a downward wheel", { deltaY: 24 }],
    ["a horizontal gesture", { deltaX: 24, deltaY: -20 }],
  ])("ignores %s", (_label, override) => {
    expect(continueDesktopWheelReload(IDLE_DESKTOP_WHEEL_RELOAD_STATE, { ...input, ...override }).shouldReload).toBe(false);
  });

  it("does not combine separate wheel gestures", () => {
    const first = continueDesktopWheelReload(IDLE_DESKTOP_WHEEL_RELOAD_STATE, input);
    const later = continueDesktopWheelReload(first.state, { ...input, now: 500 });
    expect(later.shouldReload).toBe(false);
    expect(later.state.distance).toBe(24);
  });
});
