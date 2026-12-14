/**
 * Native-BigInt stand-in for the `jsbi` package, used only through a bundler alias (Ticket 401).
 *
 * `@js-temporal/polyfill` 0.5.1 does all epoch-nanosecond arithmetic through JSBI, a BigInt
 * emulation in plain JavaScript. Its README recommends rewriting JSBI calls to native BigInt
 * operators (babel-plugin-transform-jsbi-to-bigint) wherever native BigInt exists. The polyfill
 * ships prebuilt and imports `jsbi` as an external module, so aliasing `jsbi` to this module
 * gives the same rewrite without a Babel pass: every call becomes the native operator, and
 * results are identical because JSBI implements the same arbitrary-precision integer semantics.
 *
 * Wired in `next.config.ts` (Turbopack `resolveAlias`), `apps/desktop/vite.config.ts` and
 * `vitest.config.ts`. `tests/temporal-native-bigint.test.ts` fails if the polyfill still runs on JSBI
 * or calls a JSBI method this module lacks. Core code never imports this file.
 */

type Integer = bigint;

function toBigInt(value: unknown): Integer {
  return BigInt(value as string | number | bigint | boolean);
}
function toNumber(value: Integer): number {
  return Number(value);
}
function add(left: Integer, right: Integer): Integer {
  return left + right;
}
function subtract(left: Integer, right: Integer): Integer {
  return left - right;
}
function multiply(left: Integer, right: Integer): Integer {
  return left * right;
}
/** Truncates toward zero, like JSBI.divide and the native operator. */
function divide(left: Integer, right: Integer): Integer {
  return left / right;
}
/** Takes the dividend's sign, like JSBI.remainder and the native operator. */
function remainder(left: Integer, right: Integer): Integer {
  return left % right;
}
function exponentiate(base: Integer, exponent: Integer): Integer {
  return base ** exponent;
}
function unaryMinus(value: Integer): Integer {
  return -value;
}
function equal(left: Integer, right: Integer): boolean {
  return left === right;
}
function notEqual(left: Integer, right: Integer): boolean {
  return left !== right;
}
function lessThan(left: Integer, right: Integer): boolean {
  return left < right;
}
function lessThanOrEqual(left: Integer, right: Integer): boolean {
  return left <= right;
}
function greaterThan(left: Integer, right: Integer): boolean {
  return left > right;
}
function greaterThanOrEqual(left: Integer, right: Integer): boolean {
  return left >= right;
}

const NativeJSBI = {
  BigInt: toBigInt,
  toNumber,
  add,
  subtract,
  multiply,
  divide,
  remainder,
  exponentiate,
  unaryMinus,
  equal,
  notEqual,
  lessThan,
  lessThanOrEqual,
  greaterThan,
  greaterThanOrEqual,
};

/** Marks the stand-in so a test can tell which `jsbi` a build resolved. */
export const nativeBigIntJsbi = true;

export {
  toBigInt as BigInt,
  toNumber,
  add,
  subtract,
  multiply,
  divide,
  remainder,
  exponentiate,
  unaryMinus,
  equal,
  notEqual,
  lessThan,
  lessThanOrEqual,
  greaterThan,
  greaterThanOrEqual,
};
export default NativeJSBI;
