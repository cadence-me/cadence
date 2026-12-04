import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  generateArchitectureMap,
  validateArchitectureMap,
} from "../scripts/build-architecture-map.mjs";
import { computeElkLayeredLayout } from "../apps/architecture-map/src/lib/elk-layout";
import { buildPromptReferenceSnippet } from "../apps/architecture-map/src/lib/prompt-reference";
import type { ArchitectureMapData } from "../apps/architecture-map/src/types";

const ROOT = path.resolve(__dirname, "..");

describe("architecture map generator and validator", () => {
  const generated = generateArchitectureMap(ROOT) as unknown as ArchitectureMapData;

  it("validates cleanly with zero missing paths and deterministic output", () => {
    const check = validateArchitectureMap(generated, ROOT);
    expect(check.errors).toEqual([]);
    expect(check.ok).toBe(true);

    const secondPass = generateArchitectureMap(ROOT);
    expect(JSON.stringify(secondPass)).toBe(JSON.stringify(generated));
  });

  it("matches the committed canonical architecture-map.json", () => {
    const committed = JSON.parse(
      readFileSync(path.join(ROOT, "architecture-map.json"), "utf8"),
    );
    expect(validateArchitectureMap(committed, ROOT)).toEqual({ ok: true, errors: [] });
    expect(committed.metrics).toEqual(generated.metrics);
  });

  it("defines the 5 plain-English architectural layers and 4 internal layers", () => {
    expect(generated.layers.map((l) => l.title)).toEqual([
      "Where you use it",
      "What you can do",
      "The rules & brain",
      "Sync & outside connections",
      "Where data lives",
    ]);
    expect(generated.internalLayers.map((l) => l.id)).toEqual([
      "ui",
      "bridge",
      "rules",
      "data",
    ]);
  });

  it("indexes 100% of interaction-registry.json features and INT-* interactions", () => {
    const registry = JSON.parse(
      readFileSync(path.join(ROOT, "interaction-registry.json"), "utf8"),
    ) as {
      features: Array<{ id: string }>;
      interactions: Array<{ id: string }>;
    };

    expect(generated.userFlows.length).toBe(registry.features.length);
    expect(Object.keys(generated.interactionsById).length).toBe(registry.interactions.length);
    expect(generated.journeys.length).toBeGreaterThanOrEqual(25);
    expect(generated.systemFlows.length).toBeGreaterThanOrEqual(5);

    for (const interaction of registry.interactions) {
      expect(generated.interactionsById[interaction.id]).toBeDefined();
    }
  });

  it("enforces explicit parallel outbound/inbound lanes for every bidirectional connection", () => {
    const groups = new Map<string, typeof generated.edges>();
    for (const edge of generated.edges) {
      if (!edge.bidirectionalGroup) continue;
      if (!groups.has(edge.bidirectionalGroup)) groups.set(edge.bidirectionalGroup, []);
      groups.get(edge.bidirectionalGroup)!.push(edge);
    }

    expect(groups.size).toBeGreaterThanOrEqual(5);
    for (const [, edges] of groups) {
      expect(edges.length).toBe(2);
      const [a, b] = edges;
      expect(new Set([a.lane, b.lane])).toEqual(new Set(["outbound", "inbound"]));
      expect(a.source).toBe(b.target);
      expect(a.target).toBe(b.source);
    }

    // Mutating a bidirectional group to drop one lane must fail validation.
    const broken = structuredClone(generated);
    broken.edges = broken.edges.filter((e) => e.id !== "sync-to-desktop-in");
    const brokenCheck = validateArchitectureMap(broken, ROOT);
    expect(brokenCheck.ok).toBe(false);
    expect(brokenCheck.errors.some((e) => e.includes('bidirectionalGroup "mac-sync"'))).toBe(true);
  });

  it("fails validation when a cited path does not exist", () => {
    const broken = structuredClone(generated);
    broken.blocks[0].evidencePaths.push("does/not/exist/ghost-file.ts");
    const check = validateArchitectureMap(broken, ROOT);
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => e.includes("ghost-file.ts"))).toBe(true);
  });

  it("computes collision-free ELK orthogonal layouts across Altitudes 0, 1, and 2", async () => {
    const assertNoNodeOverlap = (
      positions: Record<string, { x: number; y: number; width: number; height: number }>,
    ) => {
      const entries = Object.entries(positions);
      for (let i = 0; i < entries.length; i += 1) {
        const [idA, a] = entries[i];
        for (let j = i + 1; j < entries.length; j += 1) {
          const [idB, b] = entries[j];
          const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
          const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
          expect(overlapX && overlapY, `Nodes ${idA} and ${idB} overlap`).toBe(false);
        }
      }
    };

    // Altitude 0
    const alt0 = await computeElkLayeredLayout(
      generated.context.nodes.map((n) => ({ id: n.id, layer: n.layer, width: 240, height: 96 })),
      generated.context.edges,
      generated.contextLayers,
    );
    assertNoNodeOverlap(alt0.nodes);
    expect(Object.keys(alt0.edges).length).toBe(generated.context.edges.length);

    // Altitude 1
    const alt1 = await computeElkLayeredLayout(
      generated.blocks.map((b) => ({ id: b.id, layer: b.layer, width: 256, height: 108 })),
      generated.edges,
      generated.layers,
    );
    assertNoNodeOverlap(alt1.nodes);
    expect(alt1.bands.length).toBe(5);
    for (const edge of generated.edges) {
      expect(alt1.edges[edge.id]?.svgPath.startsWith("M ")).toBe(true);
    }

    // Altitude 2 (spot-check key multi-layer blocks)
    for (const blockId of ["timeline-and-marks", "account-sync", "server-services"]) {
      const internal = generated.internals[blockId];
      const alt2 = await computeElkLayeredLayout(
        internal.nodes.map((n) => ({ id: n.id, layer: n.layer, width: 260, height: 108 })),
        internal.edges,
        generated.internalLayers,
      );
      assertNoNodeOverlap(alt2.nodes);
      expect(Object.keys(alt2.edges).length).toBe(internal.edges.length);
    }
  });

  it("formats a clean Prompt Reference Pinboard snippet with handles, paths, and blast radius checks", () => {
    const snippet = buildPromptReferenceSnippet(generated, [
      {
        kind: "block",
        id: "account-sync",
        title: "Mac ↔ cloud sync",
        codeName: "account-sync.resolver (Contract v13) + sync-engine",
      },
      {
        kind: "flow",
        category: "system",
        id: "sys-offline-mac-sync",
        title: "Offline Mac ↔ cloud sync",
      },
    ]);

    expect(snippet).toContain("`account-sync`");
    expect(snippet).toContain("packages/core/src/resolvers/account-sync.resolver.ts");
    expect(snippet).toContain("Blast radius & coupled edits");
    expect(snippet).toContain("npm run agents:check");
    expect(snippet).toContain("`sys-offline-mac-sync`");
  });
});
