import fs from "node:fs";
import path from "node:path";
import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import NativeJSBI, { nativeBigIntJsbi } from "../packages/core/src/temporal-native-bigint";

// Ticket 401: the polyfill must run on native BigInt (the `jsbi` alias in vitest.config.ts,
// next.config.ts and apps/desktop/vite.config.ts), not on the JSBI emulation.
const getSlots = (globalThis as Record<symbol, unknown>)[Symbol.for("@@Temporal__GetSlots")] as (
  value: unknown,
) => Record<string, unknown>;

describe("Temporal polyfill on native BigInt", () => {
  it("stores epoch nanoseconds as a native bigint, not a JSBI object", () => {
    const instant = Temporal.Instant.fromEpochMilliseconds(1_765_000_000_123);
    const slot = getSlots(instant)["slot-epochNanoSeconds"];
    expect(nativeBigIntJsbi).toBe(true);
    expect(typeof slot).toBe("bigint");
    expect(slot).toBe(BigInt("1765000000123000000"));
  });

  it("provides every JSBI method the installed polyfill calls", () => {
    const libDirectory = path.join(process.cwd(), "node_modules/@js-temporal/polyfill/lib");
    const used = new Set<string>();
    for (const file of fs.readdirSync(libDirectory).filter((name) => name.endsWith(".ts"))) {
      for (const match of fs.readFileSync(path.join(libDirectory, file), "utf8").matchAll(/\bJSBI\.([A-Za-z]+)\b/g)) {
        used.add(match[1]!);
      }
    }
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((name) => typeof (NativeJSBI as Record<string, unknown>)[name] !== "function").sort()).toEqual([]);
  });

  it("matches JSBI semantics for the operations Temporal uses", () => {
    expect(NativeJSBI.divide(-BigInt("7"), BigInt("2"))).toBe(-BigInt("3"));
    expect(NativeJSBI.remainder(-BigInt("7"), BigInt("2"))).toBe(-BigInt("1"));
    expect(NativeJSBI.BigInt("9007199254740991999999999")).toBe(BigInt("9007199254740991999999999"));
    expect(() => NativeJSBI.BigInt(1.5)).toThrow(RangeError);
    expect(NativeJSBI.toNumber(BigInt("86400000000000"))).toBe(86_400_000_000_000);
  });

  it("keeps Temporal results across a DST change and rounding", () => {
    const start = Temporal.ZonedDateTime.from("2026-03-08T01:30:00-08:00[America/Los_Angeles]");
    expect(start.add({ hours: 1 }).toString()).toBe("2026-03-08T03:30:00-07:00[America/Los_Angeles]");
    expect(start.add({ days: 1 }).toString()).toBe("2026-03-09T01:30:00-07:00[America/Los_Angeles]");
    expect(Temporal.Instant.from("2026-12-10T10:15:29.999999999Z").round({ smallestUnit: "minute" }).toString())
      .toBe("2026-12-10T10:15:00Z");
    expect(Temporal.Instant.from("1969-12-31T23:59:59.5Z").epochMilliseconds).toBe(-500);
    expect(start.until(start.add({ days: 1 }), { largestUnit: "hours" }).toString()).toBe("PT23H");
  });
});
