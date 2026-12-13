import type { Cancellation, ClockPort } from "./ports";

/** A cancellation the runtime controls. */
export function createCancellation(): { token: Cancellation; cancel(): void } {
  let cancelled = false;
  const listeners = new Set<() => void>();
  const token: Cancellation = {
    get cancelled() { return cancelled; },
    onCancel(listener) {
      if (cancelled) { listener(); return () => undefined; }
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return { token, cancel() {
    if (cancelled) return;
    cancelled = true;
    for (const listener of [...listeners]) listener();
    listeners.clear();
  } };
}

/**
 * Runs `operation` under a deadline: past `limitMs` the cancellation fires and the promise
 * rejects with `message`, whatever the operation does afterwards.
 */
export function withDeadline<T>(clock: ClockPort, limitMs: number, message: string, operation: (cancellation: Cancellation) => Promise<T>): Promise<T> {
  const { token, cancel } = createCancellation();
  const running = operation(token);
  return new Promise((resolve, reject) => {
    const timer = clock.setTimer(limitMs, () => { cancel(); reject(new Error(message)); });
    running.then(resolve, reject).finally(() => clock.clearTimer(timer));
  });
}
