import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Ticket 407: rust-toolchain.toml pins the Rust toolchain every Cadence crate builds with.
// The macOS CI job and the Linux build image pin it too; all of them must name the same
// version, or a local build and CI would compile with different compilers.
const read = (file: string) => readFileSync(file, "utf8");

describe("Rust toolchain pin", () => {
  const pinned = /^channel = "([^"]+)"$/mu.exec(read("rust-toolchain.toml"))?.[1];

  it("pins an exact release, not a moving channel", () => {
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/u);
  });

  it("matches the macOS CI job, the Linux build image and its tag", () => {
    const workflow = read(".github/workflows/desktop-native.yml");
    expect(/CADENCE_RUST_TOOLCHAIN: "([^"]+)"/u.exec(workflow)?.[1]).toBe(pinned);
    const dockerfile = read("scripts/desktop-cargo.Dockerfile");
    expect(/rustup toolchain install (\S+)/u.exec(dockerfile)?.[1]).toBe(pinned);
    expect(/rustup default (\S+)/u.exec(dockerfile)?.[1]).toBe(pinned);
    const image = /export const IMAGE = "([^"]+)";/u.exec(read("scripts/desktop-cargo.mjs"))?.[1];
    expect(image?.split(":").at(-1)).toBe(pinned);
  });

  it("requires no target or component the Linux image lacks", () => {
    const file = read("rust-toolchain.toml");
    expect(file).not.toMatch(/^\s*(targets|components)\s*=/mu);
  });
});
