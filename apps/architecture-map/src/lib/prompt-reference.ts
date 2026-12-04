import type { ArchitectureMapData, CoupledEditRule, PinnedItem } from "../types";

export function buildPromptReferenceSnippet(
  data: ArchitectureMapData,
  pinned: PinnedItem[],
): string {
  if (pinned.length === 0) {
    return "Pin any blocks, internal modules, or flows to assemble a prompt reference snippet with verified paths and coupled-edit checks.";
  }

  const blockById = new Map(data.blocks.map((b) => [b.id, b]));
  const userFlowById = new Map([...data.userFlows, ...data.journeys].map((f) => [f.id, f]));
  const systemFlowById = new Map(data.systemFlows.map((f) => [f.id, f]));

  const lines: string[] = [
    "## Cadence Architecture Reference",
    "",
    "Source: `architecture-map.json` (handles are stable kebab-case IDs).",
    "",
  ];

  const coupledRules: { owner: string; rule: CoupledEditRule }[] = [];
  const requiredChecks = new Set<string>();

  const pinnedBlocks = pinned.filter((p): p is Extract<PinnedItem, { kind: "block" }> => p.kind === "block");
  if (pinnedBlocks.length > 0) {
    lines.push("### System blocks");
    for (const item of pinnedBlocks) {
      const block = blockById.get(item.id);
      if (!block) continue;
      lines.push(`- **${block.title}** (\`${block.id}\` · \`${block.codeName}\`): ${block.role}`);
      lines.push(`  - Key paths: ${block.evidencePaths.slice(0, 6).map((p) => `\`${p}\``).join(", ")}`);
      for (const rule of block.coupledEdits) {
        coupledRules.push({ owner: block.id, rule });
        for (const chk of rule.checks) requiredChecks.add(chk);
      }
    }
    lines.push("");
  }

  const pinnedModules = pinned.filter((p): p is Extract<PinnedItem, { kind: "module" }> => p.kind === "module");
  if (pinnedModules.length > 0) {
    lines.push("### Internal modules (Altitude 2)");
    for (const item of pinnedModules) {
      const parent = data.internals[item.parentBlockId];
      const mod = parent?.nodes.find((n) => n.id === item.id);
      if (!mod) continue;
      lines.push(`- **${mod.title}** (\`${mod.id}\` · \`${mod.codeName}\`): ${mod.role}`);
      lines.push(`  - Files (${mod.fileCount}): ${mod.files.slice(0, 6).map((p) => `\`${p}\``).join(", ")}`);
      if (mod.interactionIds.length > 0) {
        lines.push(`  - Interactions: ${mod.interactionIds.slice(0, 8).map((id) => `\`${id}\``).join(", ")}`);
      }
      const parentBlock = blockById.get(item.parentBlockId);
      for (const rule of parentBlock?.coupledEdits ?? []) {
        coupledRules.push({ owner: parentBlock!.id, rule });
        for (const chk of rule.checks) requiredChecks.add(chk);
      }
    }
    lines.push("");
  }

  const pinnedFlows = pinned.filter((p): p is Extract<PinnedItem, { kind: "flow" }> => p.kind === "flow");
  if (pinnedFlows.length > 0) {
    lines.push("### Flows");
    for (const item of pinnedFlows) {
      if (item.category === "user") {
        const flow = userFlowById.get(item.id);
        if (!flow) continue;
        lines.push(`- **User flow — ${flow.title}** (\`${flow.id}\`): ${flow.subtitle}`);
        lines.push(`  - Path: ${flow.steps.map((s) => `\`${s.blockId}\``).join(" → ")}`);
        if (flow.interactionIds.length > 0) {
          lines.push(`  - Handles: ${flow.interactionIds.slice(0, 10).map((id) => `\`${id}\``).join(", ")}`);
        }
      } else {
        const flow = systemFlowById.get(item.id);
        if (!flow) continue;
        lines.push(`- **Behind-the-scenes flow — ${flow.title}** (\`${flow.id}\`): ${flow.subtitle}`);
        lines.push(`  - Path: ${flow.steps.map((s) => `\`${s.blockId}\``).join(" → ")}`);
      }
    }
    lines.push("");
  }

  if (coupledRules.length > 0) {
    const seenRuleKeys = new Set<string>();
    lines.push("### Blast radius & coupled edits");
    for (const { owner, rule } of coupledRules) {
      const key = `${owner}:${rule.trigger}`;
      if (seenRuleKeys.has(key)) continue;
      seenRuleKeys.add(key);
      lines.push(
        `- \`${owner}\` — ${rule.trigger}: also check ${rule.mustAlsoUpdate.map((p) => `\`${p}\``).join(", ")}`,
      );
    }
    if (requiredChecks.size > 0) {
      lines.push(`- Required checks: ${[...requiredChecks].sort().map((c) => `\`${c}\``).join(", ")}`);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}
