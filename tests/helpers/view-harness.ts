// Runs a SHIPPED view bundle (lib/mcp/apps/*-view-html.ts) in a jsdom window with no network: jsdom loads no subresource, and every network API is replaced by a
// recorder. The mock host stands where an AI client's frame would be.
import { Script } from "node:vm";

import { JSDOM } from "jsdom";

import { DAY_VIEW_V2_HTML } from "@/lib/mcp/apps/day-v2-view-html";
import { DAY_VIEW_HTML } from "@/lib/mcp/apps/day-view-html";
import type { FixtureDay } from "@/packages/mcp-views/src/fixtures";
import { createMockHost, type MockHost, type MockHostOptions } from "@/packages/mcp-views/src/mock-host";
import { createDayServer, createDayV2Server, type MockDayServer, type MockDayV2Server } from "@/packages/mcp-views/src/mock-servers";

export type MountedView = Readonly<{
  window: JSDOM["window"];
  document: Document;
  host: MockHost;
  /** Every network attempt the view made. Must stay empty. */
  network: readonly string[];
  errors: readonly string[];
  main(): HTMLElement;
  row(title: string): HTMLElement;
  click(element: Element | null | undefined): Promise<void>;
  type(textarea: HTMLTextAreaElement, text: string): Promise<void>;
  settle(): Promise<void>;
  waitFor(check: () => boolean, label: string): Promise<void>;
  toolCalls(name?: string): { name: string; arguments: Record<string, unknown>; outcome: string }[];
  modelContext(): string[];
  close(): void;
}>;

const INLINE_MODULE = /<script type="module"[^>]*>([\s\S]*?)<\/script>/;

export function inlineScript(html: string): string {
  const match = INLINE_MODULE.exec(html);
  if (!match) throw new Error("The view bundle has no inline module script.");
  return match[1]!;
}

const SHORT_TIMER_MS = 50;

// Parse and compile each bundle once per test file, not once per mount.
const compiled = new Map<string, Script>();
function compiledScript(html: string): Script {
  const script = compiled.get(html) ?? new Script(inlineScript(html), { filename: "view-bundle.js" });
  compiled.set(html, script);
  return script;
}

export type MountOptions = Omit<MockHostOptions, "post">;

export type MountedDayView = Omit<MountedView, "host"> & Readonly<{ host: MockHost & Pick<MockDayServer, "day" | "changeNoteElsewhere"> }>;

export async function mountDayView({ day, ...options }: Omit<MountOptions, "server"> & { day: FixtureDay }): Promise<MountedDayView> {
  const server = createDayServer(day);
  const view = await mountView(DAY_VIEW_HTML, { ...options, server });
  return { ...view, host: { ...view.host, day: server.day, changeNoteElsewhere: server.changeNoteElsewhere } };
}

export type MountedDayV2View = Omit<MountedView, "host"> & Readonly<{ host: MockHost & MockDayV2Server }>;

export async function mountDayV2View({ day, freeTimes, ...options }: Omit<MountOptions, "server"> & { day: FixtureDay; freeTimes?: readonly string[] }): Promise<MountedDayV2View> {
  const server = createDayV2Server(day, freeTimes);
  const view = await mountView(DAY_VIEW_V2_HTML, { ...options, server });
  return { ...view, host: { ...server, ...view.host } };
}

export async function mountView(html: string, options: MountOptions): Promise<MountedView> {
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, url: "https://view.invalid/" });
  const window = dom.window;
  const network: string[] = [];
  const errors: string[] = [];
  window.addEventListener("error", (event: ErrorEvent) => errors.push(String(event.message)));
  window.addEventListener("unhandledrejection", (event: Event) => errors.push(String((event as PromiseRejectionEvent).reason)));

  const blocked = (kind: string) => function recorder(this: unknown, ...args: unknown[]) {
    network.push(`${kind} ${String(args[0] ?? "")}`);
    throw new Error(`${kind} is blocked in the view`);
  };
  const globals = window as unknown as Record<string, unknown>;
  globals.fetch = (...args: unknown[]) => {
    network.push(`fetch ${String(args[0])}`);
    return Promise.reject(new Error("fetch is blocked in the view"));
  };
  for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "Image"]) globals[name] = blocked(name);
  Object.defineProperty(window.navigator, "sendBeacon", { value: blocked("sendBeacon"), configurable: true });
  globals.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globals.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  // Track the window's short timers (React's scheduler and the host's message hops) so `settle`
  // returns as soon as the view is idle instead of sleeping a fixed time. Longer timers, such as
  // a rate limit's wait, are left alone: a settled view may still hold them.
  const pending = new Set<number>();
  const realSetTimeout = window.setTimeout.bind(window);
  const realClearTimeout = window.clearTimeout.bind(window);
  globals.setTimeout = (callback: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    if (ms > SHORT_TIMER_MS) return realSetTimeout(callback, ms, ...args);
    const id: number = realSetTimeout(() => {
      pending.delete(id);
      callback(...args);
    }, ms);
    pending.add(id);
    return id;
  };
  globals.clearTimeout = (id: number) => {
    pending.delete(id);
    realClearTimeout(id);
  };
  // Preact runs effects after a paint: a frame here is the next timer turn, not jsdom's 16ms clock.
  globals.requestAnimationFrame = (callback: (time: number) => void) => (globals.setTimeout as typeof window.setTimeout)(() => callback(window.performance.now()), 0);
  globals.cancelAnimationFrame = globals.clearTimeout;

  // The host frame: the view posts to `window.parent`, and accepts only messages whose source is that parent.
  const parent = { postMessage: (message: unknown) => { window.setTimeout(() => host.receive(message), 0); } };
  Object.defineProperty(window, "parent", { value: parent, configurable: true });
  const host: MockHost = createMockHost({
    ...options,
    post(message) {
      const event = new window.MessageEvent("message", { data: message, origin: "https://host.invalid" });
      Object.defineProperty(event, "source", { value: parent });
      window.dispatchEvent(event);
    },
  });

  compiledScript(html).runInContext(dom.getInternalVMContext());

  const timedOut = (label: string) => new Error(`Timed out waiting for ${label}. Errors: ${errors.join(" | ") || "none"}`);
  // Idle means no short timer pending across two consecutive event-loop turns.
  const settle = async () => {
    const started = Date.now();
    for (let quiet = 0; quiet < 2; quiet = pending.size === 0 ? quiet + 1 : 0) {
      if (Date.now() - started > 4000) throw timedOut("the view to settle");
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const waitFor = async (check: () => boolean, label: string) => {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > 4000) throw timedOut(label);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  };
  const main = () => window.document.querySelector("main") as HTMLElement;

  await waitFor(() => Boolean(main()), "the view to render");
  await settle();

  return {
    window,
    document: window.document,
    host,
    network,
    errors,
    main,
    row(title) {
      const rows = [...window.document.querySelectorAll<HTMLElement>("li[data-occurrence], li[data-group]")];
      const found = rows.find((row) => row.querySelector(".title")?.textContent === title);
      if (!found) throw new Error(`No row titled ${title}`);
      return found;
    },
    async click(element) {
      if (!element) throw new Error("Nothing to click");
      (element as HTMLElement).click();
      await settle();
    },
    async type(textarea, text) {
      textarea.value = text;
      textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
      await settle();
    },
    settle,
    waitFor,
    toolCalls(name) {
      return host.log.flatMap((entry) => (entry.kind === "tool" && (!name || entry.name === name) ? [{ name: entry.name, arguments: entry.arguments, outcome: entry.outcome }] : []));
    },
    modelContext() {
      return host.log.flatMap((entry) => (entry.kind === "model-context" ? [entry.text] : []));
    },
    close() {
      window.close();
    },
  };
}
