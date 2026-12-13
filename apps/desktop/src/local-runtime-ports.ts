import { sha256 } from "@cadence/core/hash";
import type { ClockPort, CryptoPort } from "@cadence/local-runtime/ports";

// Ticket 408: Cadence for Mac's clock and crypto ports for the local runtime.

export const macClock = (now: () => string = () => new Date().toISOString()): ClockPort => ({
  now,
  // Read at call time, so a test's fake timers apply.
  setTimer: (delay, callback) => globalThis.setTimeout(callback, delay),
  clearTimer: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
});

export const macCrypto: CryptoPort = {
  randomId: () => crypto.randomUUID(),
  random: () => Math.random(),
  sha256,
};
