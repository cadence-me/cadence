// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/layout/AppShell";
import {
  SIDEBAR_HOVER_DISMISS_DELAY_MS, SIDEBAR_STORAGE_KEY, createInitialSidebarState, deriveSidebarVisualState, parseSidebarDockPreference,
  readStoredSidebarPreference, reduceSidebarState, serializeSidebarDockPreference, writeStoredSidebarPreference,
} from "@/components/layout/sidebar-state";
import { DesktopApp } from "@/apps/desktop/src/desktop-app";
import { CHAT_FIXTURE_CONVERSATIONS } from "@/app/design-system/chat-fixtures";
import { createDomMount, type DomMount } from "./helpers/dom-test-harness";

vi.mock("next/navigation", () => ({ usePathname: () => "/timeline", useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: ComponentProps<"a">) => <a href={href} {...rest}>{children}</a> }));
// This DOM test needs no Next image loader or network requests.
// eslint-disable-next-line @next/next/no-img-element
vi.mock("next/image", () => ({ default: (props: ComponentProps<"img">) => <img {...props} alt={props.alt ?? ""} /> }));

let view: DomMount;

beforeEach(() => {
  window.localStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  view = createDomMount();
});

afterEach(async () => {
  vi.useRealTimers();
  await view.unmount();
  document.body.style.overflow = "";
  vi.restoreAllMocks();
});

const run = (fn: () => void) => act(async () => { fn(); });
const getDesktopAside = () => view.container.querySelector<HTMLElement>('aside[aria-label="Desktop navigation"]')!;
const getMain = () => view.container.querySelector<HTMLElement>("main")!;
const getExpandTrigger = () => getDesktopAside().querySelector<HTMLButtonElement>('button[aria-label="Expand navigation"]');
const getCollapseToggle = () => getDesktopAside().querySelector<HTMLButtonElement>('button[aria-label="Collapse navigation"]');
const stored = () => window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
const pressEscape = () => run(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
const dispatchMouseEnter = (target: HTMLElement) => target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true }));
const dispatchMouseLeave = (target: HTMLElement, relatedTarget: EventTarget | null = document.body) =>
  target.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, cancelable: true, relatedTarget }));
const expectClasses = (element: HTMLElement, ...classes: string[]) => { for (const text of classes) expect(element.className).toContain(text); };

const renderShell = (children: ReactNode = <p>Page</p>, props: Partial<ComponentProps<typeof AppShell>> = {}) =>
  view.render(<AppShell defaultDesktopSidebarOpen={false} chatRecentsLoader={async () => CHAT_FIXTURE_CONVERSATIONS} {...props}>{children}</AppShell>);
const renderDesktop = (onNavigate = vi.fn()) => view.render(
  <DesktopApp activeScreen="timeline" availableScreens={["timeline", "behaviors", "export", "settings"]} onNavigate={onNavigate}>
    <p>Desktop content</p>
  </DesktopApp>,
);

describe("sidebar state model", () => {
  it("separates persistent docking preference from transient hover overlay state", () => {
    const expectState = (state: ReturnType<typeof createInitialSidebarState>, preference: string, isHoverOpen: boolean, visual: string) => {
      expect(state.preference).toBe(preference);
      expect(state.isHoverOpen).toBe(isHoverOpen);
      expect(deriveSidebarVisualState(state)).toBe(visual);
    };
    let state = createInitialSidebarState("collapsed");
    expect(deriveSidebarVisualState(state)).toBe("collapsed");
    state = reduceSidebarState(state, { type: "hover_trigger_enter" });
    expectState(state, "collapsed", true, "overlay");
    state = reduceSidebarState(state, { type: "hover_dismiss" });
    expectState(state, "collapsed", false, "collapsed");
    state = reduceSidebarState(state, { type: "hover_trigger_enter" });
    state = reduceSidebarState(state, { type: "toggle_dock" });
    expectState(state, "docked", false, "docked");
    state = reduceSidebarState(state, { type: "toggle_dock" });
    expect(state.preference).toBe("collapsed");
    expect(deriveSidebarVisualState(state)).toBe("collapsed");
  });

  it("suppresses immediate re-open after Escape dismissal until pointer leaves", () => {
    let state = reduceSidebarState(createInitialSidebarState("collapsed"), { type: "hover_trigger_enter" });
    expect(deriveSidebarVisualState(state)).toBe("overlay");
    state = reduceSidebarState(state, { type: "dismiss_overlay", suppressHover: true });
    expect(deriveSidebarVisualState(state)).toBe("collapsed");
    expect(state.hoverSuppressed).toBe(true);
    // Hovering again before leaving remains suppressed.
    state = reduceSidebarState(state, { type: "hover_trigger_enter" });
    expect(deriveSidebarVisualState(state)).toBe("collapsed");
    // Once pointer leaves the region, subsequent hover opens overlay again.
    state = reduceSidebarState(state, { type: "pointer_left_region" });
    state = reduceSidebarState(state, { type: "hover_trigger_enter" });
    expect(deriveSidebarVisualState(state)).toBe("overlay");
  });

  it.each([
    ["true", "docked"], ["docked", "docked"], ["false", "collapsed"], ["collapsed", "collapsed"], ["invalid", null], [null, null],
  ] as const)("parses stored docking preference %s as %s", (raw, parsed) => {
    expect(parseSidebarDockPreference(raw)).toBe(parsed);
  });

  it("serializes docking preferences cleanly", () => {
    expect(serializeSidebarDockPreference("docked")).toBe("true");
    expect(serializeSidebarDockPreference("collapsed")).toBe("false");
  });

  it("handles SecurityError when reading the window.localStorage getter itself throws", async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Storage access denied", "SecurityError"); } });
    try {
      expect(readStoredSidebarPreference()).toBeNull();
      expect(() => writeStoredSidebarPreference("collapsed")).not.toThrow();
      await renderDesktop();
      expect(getDesktopAside().dataset.sidebarState).toBe("docked");
      await run(() => getCollapseToggle()!.click());
      expect(getDesktopAside().dataset.sidebarState).toBe("collapsed");
    } finally {
      if (originalDescriptor) Object.defineProperty(window, "localStorage", originalDescriptor);
    }
  });
});

describe("dockable hover-to-reveal sidebar in AppShell", () => {
  it("expands into non-modal overlay on trigger hover and dismisses after a short delay on pointer leave", async () => {
    vi.useFakeTimers();
    await renderShell(<button type="button">Main action</button>);
    const [aside, main, trigger] = [getDesktopAside(), getMain(), getExpandTrigger()!];

    expect(aside.dataset.sidebarState).toBe("collapsed");
    expect(aside.dataset.sidebarPreference).toBe("collapsed");
    expectClasses(aside, "w-16", "duration-[180ms]", "motion-reduce:transition-none");
    expect(main.className).toContain("lg:pl-16");
    expect(main.dataset.sidebarLayout).toBe("collapsed");

    // Hovering the collapsed trigger temporarily opens overlay mode.
    await run(() => dispatchMouseEnter(trigger));
    expect(aside.dataset.sidebarState).toBe("overlay");
    expect(aside.dataset.sidebarPreference).toBe("collapsed");
    expectClasses(aside, "w-64", "shadow-lg");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-pressed")).toBe("false");

    // Overlay must be non-modal: no dialog role, no focus trap, no body scroll lock, no storage write.
    expect(aside.getAttribute("role")).toBeNull();
    expect(aside.getAttribute("aria-modal")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(stored()).toBeNull();

    // Main content layout MUST NOT shift during overlay expansion.
    expect(main.className).toContain("lg:pl-16");
    expect(main.className).not.toContain("lg:pl-64");
    expect(main.dataset.sidebarLayout).toBe("collapsed");

    // Moving pointer outside triggers short dismissal delay (stays open during grace window).
    await run(() => dispatchMouseLeave(aside, main));
    await run(() => vi.advanceTimersByTime(SIDEBAR_HOVER_DISMISS_DELAY_MS - 30));
    expect(aside.dataset.sidebarState).toBe("overlay");

    // Once the dismissal delay elapses, overlay returns to collapsed.
    await run(() => vi.advanceTimersByTime(40));
    expect(aside.dataset.sidebarState).toBe("collapsed");
    expectClasses(aside, "w-16", "shadow-none");
    expect(stored()).toBeNull();
  });

  it("prevents flickering when the pointer moves between the trigger and the sidebar or briefly grazes outside", async () => {
    vi.useFakeTimers();
    await renderShell();
    const [aside, trigger] = [getDesktopAside(), getExpandTrigger()!];
    const navLink = aside.querySelector<HTMLAnchorElement>('a[href="/behaviors"]')!;

    await run(() => dispatchMouseEnter(trigger));
    expect(aside.dataset.sidebarState).toBe("overlay");

    // Moving from trigger into sidebar nav item keeps overlay continuously open.
    await run(() => {
      dispatchMouseLeave(trigger, navLink);
      dispatchMouseEnter(navLink);
      vi.advanceTimersByTime(SIDEBAR_HOVER_DISMISS_DELAY_MS * 2);
    });
    expect(aside.dataset.sidebarState).toBe("overlay");

    // Moving from trigger with null relatedTarget (e.g. a narrow gap) into sidebar cancels dismissal.
    await run(() => {
      dispatchMouseLeave(trigger, null);
      vi.advanceTimersByTime(50);
      dispatchMouseEnter(aside);
      vi.advanceTimersByTime(SIDEBAR_HOVER_DISMISS_DELAY_MS * 2);
    });
    expect(aside.dataset.sidebarState).toBe("overlay");

    // Briefly leaving sidebar and re-entering trigger before the delay expires cancels dismissal.
    await run(() => {
      dispatchMouseLeave(aside, document.body);
      vi.advanceTimersByTime(SIDEBAR_HOVER_DISMISS_DELAY_MS - 40);
      dispatchMouseEnter(trigger);
      vi.advanceTimersByTime(SIDEBAR_HOVER_DISMISS_DELAY_MS * 2);
    });
    expect(aside.dataset.sidebarState).toBe("overlay");
  });

  it("docks on trigger click, reserves layout space, collapses on second toggle click, and persists preference", async () => {
    vi.useFakeTimers();
    await renderShell();
    const [aside, main, trigger] = [getDesktopAside(), getMain(), getExpandTrigger()!];

    // Hover to reveal overlay, then click the same trigger to dock.
    await run(() => dispatchMouseEnter(trigger));
    expect(aside.dataset.sidebarState).toBe("overlay");
    expect(main.className).toContain("lg:pl-16");

    await run(() => trigger.click());
    expect(aside.dataset.sidebarState).toBe("docked");
    expect(aside.dataset.sidebarPreference).toBe("docked");
    expectClasses(aside, "w-64", "shadow-none");
    expect(main.className).toContain("lg:pl-64");
    expect(main.dataset.sidebarLayout).toBe("docked");
    expect(stored()).toBe("true");

    // Moving pointer outside a docked sidebar does NOT collapse it.
    await run(() => {
      dispatchMouseLeave(aside, main);
      vi.advanceTimersByTime(SIDEBAR_HOVER_DISMISS_DELAY_MS * 3);
    });
    expect(aside.dataset.sidebarState).toBe("docked");

    // Clicking toggle again collapses it and persists "false".
    const collapseButton = getCollapseToggle()!;
    expect(collapseButton.getAttribute("aria-pressed")).toBe("true");
    await run(() => collapseButton.click());
    expect(aside.dataset.sidebarState).toBe("collapsed");
    expect(aside.dataset.sidebarPreference).toBe("collapsed");
    expect(main.className).toContain("lg:pl-16");
    expect(main.dataset.sidebarLayout).toBe("collapsed");
    expect(stored()).toBe("false");

    // Remounting restores the persisted collapsed preference.
    await view.unmount();
    view = createDomMount();
    await view.render(<AppShell chatRecentsLoader={async () => CHAT_FIXTURE_CONVERSATIONS}><p>Page</p></AppShell>);
    await run(() => vi.runAllTimers());
    expect(getDesktopAside().dataset.sidebarState).toBe("collapsed");
    expect(getDesktopAside().dataset.sidebarPreference).toBe("collapsed");
    expect(getMain().className).toContain("lg:pl-16");

    // Blocked storage still permits docking and collapsing for the current session.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage denied"); });
    await run(() => getExpandTrigger()!.click());
    expect(getDesktopAside().dataset.sidebarState).toBe("docked");
    expect(getMain().className).toContain("lg:pl-64");
  });

  it("supports keyboard toggling, Escape dismissal without focus trapping, and focus restoration", async () => {
    vi.useFakeTimers();
    await renderShell(<button type="button">Main button</button>);
    const aside = getDesktopAside();
    const mainButton = view.container.querySelector<HTMLButtonElement>("main button")!;

    // Hover to open overlay, focus a link inside overlay, then press Escape.
    await run(() => dispatchMouseEnter(getExpandTrigger()!));
    expect(aside.dataset.sidebarState).toBe("overlay");
    const behaviorsLink = aside.querySelector<HTMLAnchorElement>('a[href="/behaviors"]')!;
    behaviorsLink.focus();
    expect(document.activeElement).toBe(behaviorsLink);

    // Non-modal: focus can move freely to main content without any trap.
    mainButton.focus();
    expect(document.activeElement).toBe(mainButton);
    expect(aside.dataset.sidebarState).toBe("overlay");

    // Escape while focus is in main dismisses overlay WITHOUT stealing focus from main.
    await pressEscape();
    expect(aside.dataset.sidebarState).toBe("collapsed");
    expect(document.activeElement).toBe(mainButton);

    // Pointer leaving clears post-Escape hover suppression; re-hovering re-opens overlay.
    await run(() => {
      dispatchMouseLeave(aside, mainButton);
      dispatchMouseEnter(getExpandTrigger()!);
    });
    expect(aside.dataset.sidebarState).toBe("overlay");

    // Escape while focus is inside overlay dismisses overlay and restores focus to the collapsed trigger.
    const overlayBrandLink = aside.querySelector<HTMLAnchorElement>('a[aria-label="Open Timeline"]')!;
    overlayBrandLink.focus();
    expect(document.activeElement).toBe(overlayBrandLink);
    await pressEscape();
    expect(aside.dataset.sidebarState).toBe("collapsed");
    expect(document.activeElement).toBe(getExpandTrigger());

    // Keyboard activation of the focused toggle preserves focus on the opposite toggle button.
    await run(() => getExpandTrigger()!.click());
    expect(aside.dataset.sidebarState).toBe("docked");
    expect(document.activeElement).toBe(getCollapseToggle());
    await run(() => getCollapseToggle()!.click());
    expect(aside.dataset.sidebarState).toBe("collapsed");
    expect(document.activeElement).toBe(getExpandTrigger());
  });

  it("preserves sidebar scroll position and navigation state across collapsed, overlay, and docked transitions", async () => {
    vi.useFakeTimers();
    await renderShell(undefined, { defaultChatRecentsOpen: true });
    const aside = getDesktopAside();
    const nav = aside.querySelector<HTMLElement>('nav[aria-label="Primary"]')!;
    nav.scrollTop = 140;
    const recentsExpanded = () => aside.querySelector<HTMLButtonElement>('button[aria-controls="chat-nav-recents"]')!.getAttribute("aria-expanded");
    const expectStateKeepsNav = (state: string) => {
      expect(aside.dataset.sidebarState).toBe(state);
      expect(aside.querySelector('nav[aria-label="Primary"]')).toBe(nav);
      expect(nav.scrollTop).toBe(140);
    };

    // Collapsed -> Overlay
    await run(() => dispatchMouseEnter(getExpandTrigger()!));
    expectStateKeepsNav("overlay");

    // Toggle chat recents closed inside overlay and verify state survives docking and collapsing.
    expect(recentsExpanded()).toBe("true");
    await run(() => aside.querySelector<HTMLButtonElement>('button[aria-controls="chat-nav-recents"]')!.click());
    expect(recentsExpanded()).toBe("false");

    // Overlay -> Docked
    await run(() => getExpandTrigger()!.click());
    expectStateKeepsNav("docked");
    expect(recentsExpanded()).toBe("false");

    // Docked -> Collapsed -> Overlay
    await run(() => getCollapseToggle()!.click());
    expectStateKeepsNav("collapsed");
    await run(() => dispatchMouseEnter(getExpandTrigger()!));
    expectStateKeepsNav("overlay");
    expect(recentsExpanded()).toBe("false");
  });

  it("ignores touch pointer enters so hover overlay does not stick on touch devices", async () => {
    await renderShell();
    // jsdom may not define PointerEvent globally, so construct a MouseEvent with pointerType.
    const touchEnter = new MouseEvent("pointerover", { bubbles: true });
    Object.defineProperty(touchEnter, "pointerType", { value: "touch" });
    await run(() => getExpandTrigger()!.dispatchEvent(touchEnter));
    expect(getDesktopAside().dataset.sidebarState).toBe("collapsed");
  });
});

describe("dockable hover-to-reveal sidebar in DesktopApp", () => {
  it("reuses the same overlay, docking, layout-stability, and persistence model", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "false");
    const onNavigate = vi.fn();
    await renderDesktop(onNavigate);
    const [aside, main] = [getDesktopAside(), getMain()];
    expect(aside.dataset.sidebarState).toBe("collapsed");
    expect(main.className).toContain("lg:pl-16");

    // Hover trigger -> overlay without shifting desktop main content.
    await run(() => dispatchMouseEnter(getExpandTrigger()!));
    expect(aside.dataset.sidebarState).toBe("overlay");
    expectClasses(aside, "w-64", "shadow-lg");
    expect(main.className).toContain("lg:pl-16");
    expect(main.className).not.toContain("lg:pl-64");
    expect(stored()).toBe("false");

    // Clicking trigger docks and updates localStorage.
    await run(() => getExpandTrigger()!.click());
    expect(aside.dataset.sidebarState).toBe("docked");
    expect(main.className).toContain("lg:pl-64");
    expect(stored()).toBe("true");
    expect(onNavigate).not.toHaveBeenCalled();

    // Collapse again -> hover -> Escape dismisses back to collapsed.
    await run(() => getCollapseToggle()!.click());
    expect(aside.dataset.sidebarState).toBe("collapsed");
    await run(() => dispatchMouseEnter(getExpandTrigger()!));
    expect(aside.dataset.sidebarState).toBe("overlay");
    await pressEscape();
    expect(aside.dataset.sidebarState).toBe("collapsed");
  });
});
