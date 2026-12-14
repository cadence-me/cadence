// Shared jsdom mount for React component tests: act environment flag, one container and
// root per mount, and opt-in stubs for browser APIs jsdom lacks (ResizeObserver, <dialog>
// showModal/close, popovers). Every stub is restored by the returned `restore()`.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export type DomStubOptions = { resizeObserver?: boolean; dialog?: boolean; popover?: boolean };

/** Installs the requested browser-API stubs and returns a function that restores the originals. */
export function installDomStubs(options: DomStubOptions = {}): () => void {
  const restores: (() => void)[] = [];
  const patch = (target: object, key: string, value: unknown) => {
    const had = Object.prototype.hasOwnProperty.call(target, key);
    const previous = (target as Record<string, unknown>)[key];
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restores.push(() => {
      if (had) Object.defineProperty(target, key, { configurable: true, writable: true, value: previous });
      else delete (target as Record<string, unknown>)[key];
    });
  };
  if (options.resizeObserver) {
    patch(globalThis, "ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  }
  if (options.dialog) {
    patch(HTMLDialogElement.prototype, "showModal", function (this: HTMLDialogElement) { this.setAttribute("open", ""); });
    patch(HTMLDialogElement.prototype, "show", function (this: HTMLDialogElement) { this.setAttribute("open", ""); });
    patch(HTMLDialogElement.prototype, "close", function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    });
  }
  if (options.popover) {
    patch(HTMLElement.prototype, "showPopover", function (this: HTMLElement) { this.setAttribute("data-popover-open", ""); });
    patch(HTMLElement.prototype, "hidePopover", function (this: HTMLElement) { this.removeAttribute("data-popover-open"); });
    patch(HTMLElement.prototype, "togglePopover", function (this: HTMLElement) { this.toggleAttribute("data-popover-open"); });
  }
  return () => { while (restores.length) restores.pop()!(); };
}

export type DomMount = {
  container: HTMLDivElement;
  root: Root;
  render(node: ReactNode): Promise<void>;
  unmount(): Promise<void>;
};

/** Creates a container in document.body and a React root; `render` and `unmount` run inside act. */
export function createDomMount(wrap: (node: ReactNode) => ReactNode = (node) => node): DomMount {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  return {
    container,
    root,
    render: (node) => act(async () => root.render(wrap(node))),
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

/** Mounts `node` and returns the mount; the shortest path for one-shot renders. */
export async function mount(node: ReactNode, wrap?: (node: ReactNode) => ReactNode): Promise<DomMount> {
  const view = createDomMount(wrap);
  await view.render(node);
  return view;
}

const matches = (text: string | null | undefined, label: string | RegExp) =>
  typeof label === "string" ? text?.trim() === label : label.test(text ?? "");

/** Finds a button by its trimmed text, or by aria-label when no text matches. */
export function findButton(container: ParentNode, label: string | RegExp): HTMLButtonElement | undefined {
  const buttons = [...container.querySelectorAll("button")];
  return buttons.find((item) => matches(item.textContent, label)) ?? buttons.find((item) => matches(item.getAttribute("aria-label"), label));
}

export async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("click: element not found");
  await act(async () => { (element as HTMLElement).click(); });
}

export async function clickButton(container: ParentNode, label: string | RegExp): Promise<void> {
  const found = findButton(container, label);
  if (!found) throw new Error(`clickButton: no button "${String(label)}"`);
  await click(found);
}

/** Sets a controlled input/textarea/select value the way React observes it, then fires input + change. */
export function setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Flushes pending microtasks and React updates. */
export const flush = () => act(async () => { await Promise.resolve(); });
