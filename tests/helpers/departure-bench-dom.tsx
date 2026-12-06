// Shared jsdom setup for the DepartureStatesBench tests: browser-API stubs, a fixed layout box,
// one container and React root per test, and the bench clock slider.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import { RefreshProvider } from "@cadence/ui/runtime";
import { DepartureStatesBench } from "@/app/design-system/DepartureStatesBench";

export type DepartureBenchDom = { readonly container: HTMLDivElement; readonly root: Root; remount(): Promise<void> };

/** Registers beforeEach/afterEach hooks and returns live accessors for the current mount. */
export function setupDepartureBenchDom(): DepartureBenchDom {
  let container!: HTMLDivElement;
  let root!: Root;
  const originalDialog = Object.fromEntries(["showModal", "close"].map((name) => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
  const originalPopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "showPopover");

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const isSection = this === this.closest("section");
      const isTime = this.tagName === "TIME";
      const top = isSection ? 0 : isTime ? 96 : 60;
      const height = isSection ? 260 : isTime ? 20 : 48;
      return { top, bottom: top + height, left: 160, right: 760, width: isTime ? 64 : 600, height, x: 160, y: top, toJSON() {} };
    });
    Object.defineProperty(HTMLElement.prototype, "showPopover", { configurable: true, value() { this.setAttribute("data-test-popover-open", "true"); } });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const [name, descriptor] of Object.entries(originalDialog)) {
      if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
    }
    if (originalPopover) Object.defineProperty(HTMLElement.prototype, "showPopover", originalPopover);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
  });

  return {
    get container() { return container; },
    get root() { return root; },
    /** Unmounts the bench and gives the same container a fresh root. */
    async remount() { await act(() => root.unmount()); root = createRoot(container); },
  };
}

/** Mounts the bench inside a RefreshProvider, optionally at a preset. */
export async function renderDepartureBench(root: Root, stateId?: string): Promise<void> {
  await act(() => root.render(<RefreshProvider onRefresh={() => {}}><DepartureStatesBench initialStateId={stateId} /></RefreshProvider>));
}

/** Moves the bench clock slider to a minute of the day, as the person dragging it would. */
export async function moveBenchClock(container: ParentNode, minutes: number): Promise<void> {
  const slider = container.querySelector<HTMLInputElement>("#departure-bench-clock")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(slider, String(minutes)); slider.dispatchEvent(new Event("input", { bubbles: true })); });
}

/**
 * The step before, at and after every boundary within `[from, to]`, plus the ends and any extras,
 * sorted and unique. `step` is the grid the expectations are written for (1 for minute-exact ones).
 */
export function boundaryMinutes(from: number, to: number, boundaries: readonly number[], extra: readonly number[] = [], step = 1): number[] {
  const steps = new Set<number>([from, to, ...extra]);
  for (const boundary of boundaries) for (const m of [boundary - step, boundary, boundary + step]) if (m >= from && m <= to) steps.add(m);
  return [...steps].sort((a, b) => a - b);
}
