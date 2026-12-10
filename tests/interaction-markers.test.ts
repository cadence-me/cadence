import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createContext, runCodegen } from "../scripts/codegen.mjs";
import { generator } from "../scripts/codegen/interaction-markers.generator.mjs";
import {
  describeLockDrift,
  diskReader,
  importGraph,
  inspectDesktopReach,
  inspectSourceLinks,
  legacyMarkerMatches,
  LOCK_PATH,
  lockLines,
  markerTotal,
  parseLock,
  renderLock,
  scanSource,
  scanSources,
  SOURCE_EXTENSIONS,
  SOURCE_ROOTS,
  type ScannedFile,
} from "../scripts/lib/interaction-markers.mjs";

/** scripts/lib/interaction-markers.mjs and the interaction-markers generator: the scan, the lock and the source rules. */
const repoRoot = path.resolve(import.meta.dirname, "..");
const labels = (file: string, text: string) => scanSource(file, text).controls.map((control) => control.label);

function interaction(id: string, implementation: string[], desktop: string[] = []) {
  return {
    id,
    implementation,
    platforms: { desktop: desktop.length > 0 ? { implementation: desktop } : { applicability: "not_applicable" } },
  };
}

describe("interaction marker scan", () => {
  it("finds the same markers as the schema 1.4.0 regular expression in every scanned file", () => {
    const reader = diskReader(repoRoot);
    const candidates = SOURCE_ROOTS.flatMap((root) => reader.list(root)).filter((file) => SOURCE_EXTENSIONS.test(file));
    const { files } = scanSources(reader);
    const scanned = new Map(files.map((file) => [file.path, markerTotal(file.controls.map((control) => control.label))]));
    const byRegex = new Map(
      candidates
        .map((file) => [file, legacyMarkerMatches(reader.read(file)).length] as const)
        .filter(([, count]) => count > 0),
    );
    expect(files.length).toBeGreaterThan(100);
    expect(Object.fromEntries(scanned)).toEqual(Object.fromEntries(byRegex));
  });

  it("describes each control by element and counted handlers", () => {
    const text = `
      export function Panel() {
        // <button onClick={nothing}> in a comment is not a control.
        const note = "<a href='/x'>";
        return (
          <form onSubmit={save}>
            <input name="title" />
            <button type="button" onClick={() => undefined} onKeyDown={key}>Clear</button>
            <ActionLink onClick={go}>Go</ActionLink>
            <Wrapped label="no counted handler" />
            <div onBlur={leave} />
          </form>
        );
      }`;
    expect(labels("components/Panel.tsx", text)).toEqual(["form[onSubmit]", "input", "button[onClick,onKeyDown]", "ActionLink[onClick]"]);
    // The syntax tree skips the comment and the string; the old expression counted them (no such match exists in the product today).
    expect(markerTotal(labels("components/Panel.tsx", text))).toBe(7);
    expect(legacyMarkerMatches(text)).toHaveLength(10);
    expect(labels("public/sw.js", `self.addEventListener("notificationclick", (event) => event.notification.close());`)).toEqual([
      "self.addEventListener[notificationclick]",
    ]);
    expect(labels("apps/marketing/src/pages/x.astro", `<a href="/">Home</a><summary>More</summary>`)).toEqual(["a", "summary"]);
  });

  it("reads data-interaction from the control itself and rejects it elsewhere", () => {
    const ok = scanSource("components/A.tsx", `const a = <button data-interaction="INT-EXPORT-009" onClick={go}>Go</button>;`);
    expect(ok).toEqual({ controls: [{ label: "button[onClick]", ids: ["INT-EXPORT-009"] }], problems: [] });
    expect(scanSource("components/A.tsx", `const a = <div data-interaction="INT-EXPORT-009"><button>Go</button></div>;`).problems[0]).toContain(
      "has data-interaction but no interaction marker",
    );
    expect(scanSource("components/A.tsx", `const a = <button data-interaction={id}>Go</button>;`).problems[0]).toContain("has an invalid data-interaction");
    expect(scanSource("components/A.tsx", `const a = <button data-interaction="export">Go</button>;`).problems[0]).toContain("has an invalid data-interaction");
    expect(scanSource("apps/marketing/src/A.astro", `<a data-interaction="INT-EXPORT-009" href="/">x</a>`).problems[0]).toContain("an Astro template is scanned as text");
  });
});

describe("interaction-markers generator", () => {
  it("keeps the committed lock fresh", async () => {
    const result = await runCodegen({ root: repoRoot, check: true, only: "interaction-markers" });
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
  });

  it("writes one sorted line per control, excluded files included, with an empty line between files", async () => {
    const { outputs } = await generator.generate(createContext({ root: repoRoot, check: true }));
    expect(outputs).toHaveLength(1);
    expect(outputs[0].path).toBe(LOCK_PATH);
    const value = JSON.parse(outputs[0].content) as { generatedFrom: string; markers: string[] };
    expect(value.generatedFrom).toMatch(/^Generated by `npm run codegen` from .* Do not edit\./);
    expect(value.markers).toEqual([...value.markers].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(value.markers).toContain("apps/desktop/src/settings-bench.tsx input[onChange]");
    expect(outputs[0].content.endsWith("}\n")).toBe(true);
    // An empty line between files: a change to one file's lines stays one unchanged line away from the next file's, so Git merges both.
    const lines = renderLock([
      { path: "components/A.tsx", controls: [{ label: "input", ids: [] }, { label: "a", ids: [] }] },
      { path: "components/B.tsx", controls: [{ label: "button", ids: [] }] },
    ]).split("\n");
    expect(lines.slice(2)).toEqual(['  "markers": [', '    "components/A.tsx a",', '    "components/A.tsx input",', "", '    "components/B.tsx button"', "  ]", "}", ""]);
    expect(renderLock([])).toBe(`{\n  "generatedFrom": ${JSON.stringify(value.generatedFrom)},\n  "markers": []\n}\n`);
  });

  it("keeps a line with its ids for each named control, and a new unnamed control in a named file fails even after regeneration", async () => {
    const file = "components/export/Copy.tsx";
    const annotated = `const a = (<><button data-interaction="INT-EXPORT-009" onClick={copy}>Copy</button><a data-interaction="INT-EXPORT-009" href="/">Help</a></>);`;
    const before = scanSource(file, annotated);
    expect(before.problems).toEqual([]);
    expect(lockLines([{ path: file, controls: before.controls }])).toEqual([`${file} a@INT-EXPORT-009`, `${file} button[onClick]@INT-EXPORT-009`]);
    const lock = parseLock(renderLock([{ path: file, controls: before.controls }]))!;
    const driftTo = (text: string) =>
      describeLockDrift({ lock, files: [{ path: file, controls: scanSource(file, text).controls }], interactions: [interaction("INT-EXPORT-009", [file])], exclusions: [] });

    const unnamed = scanSource(file, annotated.replace("</>", `<button type="button" onClick={clear}>Clear</button></>`));
    expect(unnamed.problems).toEqual([expect.stringContaining(`${file} names its interaction in source on 2 of 3 controls. Rule:`)]);
    expect(driftTo(annotated.replace("</>", `<button type="button" onClick={clear}>Clear</button></>`))[0]).toContain(
      `${file} interaction marker count changed: lock=3, source=5. Added: button[onClick]. Removed: none.`,
    );
    // Removing a named control, changing its kind, or changing its id still changes the lock.
    expect(driftTo(`const a = (<><a data-interaction="INT-EXPORT-009" href="/">Help</a></>);`)[0]).toContain(
      "lock=3, source=1. Added: none. Removed: button[onClick]@INT-EXPORT-009.",
    );
    expect(driftTo(annotated.replace("<a data-interaction", "<summary data-interaction").replace("</a>", "</summary>"))[0]).toContain(
      "changed with the same count (3). Added: summary@INT-EXPORT-009. Removed: a@INT-EXPORT-009.",
    );
    expect(driftTo(annotated.replace('<a data-interaction="INT-EXPORT-009"', '<a data-interaction="INT-EXPORT-010"'))[0]).toContain(
      "Added: a@INT-EXPORT-010. Removed: a@INT-EXPORT-009.",
    );

    // The generator's verify() reports the same problem, so "npm run codegen" refuses to write a lock for it.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-interaction-markers-"));
    try {
      fs.mkdirSync(path.join(root, "components/export"), { recursive: true });
      fs.writeFileSync(path.join(root, file), annotated.replace("</>", `<button type="button" onClick={clear}>Clear</button></>`));
      const result = await runCodegen({ root, check: false, git: null, generators: [generator] });
      expect(result.exitCode).toBe(1);
      expect(result.written).toEqual([]);
      expect(result.stderr).toContain("names its interaction in source on 2 of 3 controls");

      const named = scanSource(file, annotated.replace("</>", `<button type="button" data-interaction="INT-EXPORT-009" onClick={clear}>Clear</button></>`));
      expect(named.problems).toEqual([]);
      expect(lockLines([{ path: file, controls: named.controls }])).toHaveLength(3);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("interaction-markers generator messages", () => {
  it("names the tied interactions when codegen finds the lock stale or rewrites it", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-interaction-markers-"));
    try {
      const write = (file: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
      };
      write("components/A.tsx", `const a = <button type="button" onClick={go}>Go</button>;`);
      write("interaction-registry.json", JSON.stringify({ interactions: [interaction("INT-A-001", ["components/A.tsx"])], source_exclusions: [] }));
      write(LOCK_PATH, renderLock([{ path: "components/A.tsx", controls: [] }]));
      const checked = await runCodegen({ root, check: true, git: null, generators: [generator] });
      expect(checked.exitCode).toBe(1);
      expect(checked.stderr).toContain("  components/A.tsx interaction marker count changed: lock=0, source=2. Added: button[onClick]. Removed: none. Interactions tied to this file: INT-A-001.");
      expect(checked.stderr).toContain(`then run "npm run codegen" and commit ${LOCK_PATH}.`);
      const written = await runCodegen({ root, git: null, generators: [generator] });
      expect(written.written).toEqual([LOCK_PATH]);
      expect(written.stdout).toContain("Interactions tied to this file: INT-A-001.");
      expect(written.stdout).toContain(`then commit ${LOCK_PATH}, which "npm run codegen" just rewrote.`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("interaction marker lock drift", () => {
  const before: ScannedFile[] = [
    { path: "components/A.tsx", controls: [{ label: "button[onClick]", ids: [] }, { label: "input", ids: [] }] },
    { path: "app/design-system/Bench.tsx", controls: [{ label: "button", ids: [] }] },
  ];
  const interactions = [interaction("INT-A-001", ["components/A.tsx"]), interaction("INT-A-002", ["components/A.tsx#Save"])];

  it("passes when the lock equals the scan, in any line order", () => {
    const lock = parseLock(JSON.stringify({ markers: [...lockLines(before)].reverse() }))!;
    expect(describeLockDrift({ lock, files: before, interactions, exclusions: [] })).toEqual([]);
  });

  it("names the added control, the tied interactions and the fix", () => {
    const after = structuredClone(before);
    after[0].controls.push({ label: "button[onClick]", ids: [] });
    const [message] = describeLockDrift({ lock: parseLock(renderLock(before))!, files: after, interactions, exclusions: [] });
    expect(message).toBe(
      `components/A.tsx interaction marker count changed: lock=3, source=5. Added: button[onClick]. Removed: none. Interactions tied to this file: INT-A-001, INT-A-002. A control was added or removed: review those entries' text (name, triggers, effects, platforms), not only the lock, then run "npm run codegen" and commit ${LOCK_PATH}.`,
    );
  });

  it("catches a swap of control kind that keeps the count", () => {
    const after = structuredClone(before);
    after[0].controls[1] = { label: "select", ids: [] };
    const [message] = describeLockDrift({ lock: parseLock(renderLock(before))!, files: after, interactions, exclusions: [] });
    expect(message).toContain("components/A.tsx interaction markers changed with the same count (3). Added: select. Removed: input.");
  });

  it("says that an excluded file needs no text review", () => {
    const after = structuredClone(before);
    after[1].controls.push({ label: "a", ids: [] });
    const [message] = describeLockDrift({
      lock: parseLock(renderLock(before))!,
      files: after,
      interactions,
      exclusions: [{ path: "app/design-system/Bench.tsx", reason: "Bench." }],
    });
    expect(message).toContain("This file is listed in source_exclusions, so no interaction text needs a review.");
  });

  it("reports a file the lock does not know and a file that lost every control", () => {
    const after: ScannedFile[] = [before[0], { path: "components/New.tsx", controls: [{ label: "a", ids: [] }] }];
    const messages = describeLockDrift({ lock: parseLock(renderLock(before))!, files: after, interactions, exclusions: [] });
    expect(messages.map((message) => message.split(" interaction")[0])).toEqual(["app/design-system/Bench.tsx", "components/New.tsx"]);
    expect(messages[1]).toContain("No interaction ids are tied to this file.");
  });

  it("says when a cited file enters the lock or leaves it", () => {
    const entering: ScannedFile[] = [...before, { path: "components/Page.tsx", controls: [{ label: "button[onClick]", ids: [] }] }];
    const tied = [...interactions, interaction("INT-P-001", ["components/Page.tsx"])];
    const [entered] = describeLockDrift({ lock: parseLock(renderLock(before))!, files: entering, interactions: tied, exclusions: [] });
    expect(entered).toContain("Interactions tied to this file: INT-P-001. This file had no control in the lock: it counts as cataloged only because those interactions cite it.");
    const [left] = describeLockDrift({ lock: parseLock(renderLock(entering))!, files: before, interactions: tied, exclusions: [] });
    expect(left).toContain("lock=2, source=0. Added: none. Removed: button[onClick].");
    expect(left).toContain("This file no longer holds a control: remove it from those interactions' implementation lists unless it still renders them.");
  });

  it("rejects text that is not a lock", () => {
    expect(parseLock("{")).toBeNull();
    expect(parseLock(JSON.stringify({ markers: [1] }))).toBeNull();
    expect(parseLock(JSON.stringify({ count: 3 }))).toBeNull();
  });
});

describe("interaction source links", () => {
  const files: ScannedFile[] = [
    { path: "components/A.tsx", controls: [{ label: "button[onClick]", ids: [] }] },
    { path: "app/design-system/Bench.tsx", controls: [{ label: "button", ids: [] }] },
  ];
  const exclusions = [{ path: "app/design-system/Bench.tsx", reason: "Developer bench." }];
  const interactions = [interaction("INT-A-001", ["components/A.tsx", "lib/a.ts"])];
  const inspect = (overrides: Partial<Parameters<typeof inspectSourceLinks>[0]>) =>
    inspectSourceLinks({ files, exclusions, interactions, ...overrides });

  it("passes when every interactive file is cited or excluded", () => {
    expect(inspect({})).toEqual([]);
  });

  it("G1: fails for a scanned file that is neither cited nor excluded", () => {
    const failures = inspect({ files: [...files, { path: "components/B.tsx", controls: [{ label: "a", ids: [] }] }] });
    expect(failures).toEqual([expect.stringContaining("Interactive source is not cataloged: components/B.tsx. Rule:")]);
  });

  it("G2: fails for an exclusion whose file has no control or is gone, or that lacks a reason", () => {
    const failures = inspect({ exclusions: [...exclusions, { path: "app/design-system/Gone.tsx", reason: "Old bench." }, { path: "components/A.tsx", reason: "" }] });
    expect(failures).toContainEqual(expect.stringContaining("source_exclusions path no longer contains a recognized interaction marker: app/design-system/Gone.tsx."));
    expect(failures).toContainEqual(expect.stringContaining("components/A.tsx exclusion needs a reason."));
    expect(inspect({ exclusions: [...exclusions, ...exclusions] })).toContainEqual(expect.stringContaining("Duplicate source_exclusions path"));
    expect(inspect({ exclusions: [{ ...exclusions[0], interaction_ids: [] }] })).toContainEqual(expect.stringContaining("must have exactly path and reason"));
  });

  it("G4: fails when an interaction cites an excluded file", () => {
    const failures = inspect({ interactions: [interaction("INT-A-001", ["components/A.tsx"], ["app/design-system/Bench.tsx"])] });
    expect(failures).toEqual([expect.stringContaining("app/design-system/Bench.tsx is excluded and must not be cited by an interaction: INT-A-001.")]);
  });

  it("G5: fails for an interaction that cites no cataloged interactive file", () => {
    const failures = inspect({ interactions: [...interactions, interaction("INT-A-002", ["lib/navigation.ts"]), interaction("INT-A-003", ["app/design-system/Bench.tsx"])] });
    expect(failures).toContainEqual(expect.stringContaining("INT-A-002 cites no interactive source."));
    expect(failures).toContainEqual(expect.stringContaining("INT-A-003 cites no interactive source."));
  });

  it("checks data-interaction ids against the registry in both directions", () => {
    const named = (ids: string[], file = "components/A.tsx"): ScannedFile[] => [{ path: file, controls: [{ label: "button[onClick]", ids }] }, files[1]];
    expect(inspect({ files: named(["INT-A-001"]) })).toEqual([]);
    expect(inspect({ files: named(["INT-A-999"]) })).toEqual([expect.stringContaining("components/A.tsx names unknown interaction INT-A-999")]);
    const notCiting = inspect({ files: named(["INT-B-001"]), interactions: [...interactions, interaction("INT-B-001", ["components/C.tsx"])] });
    expect(notCiting).toContainEqual(expect.stringContaining("components/A.tsx names INT-B-001 in data-interaction, but INT-B-001 does not cite this file."));
    const excludedNamed = inspect({ files: [files[0], { path: "app/design-system/Bench.tsx", controls: [{ label: "button", ids: ["INT-A-001"] }] }] });
    expect(excludedNamed).toContainEqual(expect.stringContaining("app/design-system/Bench.tsx is excluded and must not use data-interaction."));
  });
});

describe("desktop import witness", () => {
  const files: ScannedFile[] = [
    { path: "components/A.tsx", controls: [{ label: "button[onClick]", ids: [] }] },
    { path: "components/B.tsx", controls: [{ label: "input", ids: [] }] },
    { path: "apps/desktop/src/a-screen.tsx", controls: [{ label: "button", ids: [] }] },
    { path: "apps/desktop/src/b-screen.tsx", controls: [{ label: "button", ids: [] }] },
  ];
  // a-screen imports A through a plain module; b-screen imports B.
  const graph = importGraph({
    isFile: (file) => ["components/A.tsx", "components/B.tsx", "lib/a.ts", "apps/desktop/src/a-screen.tsx", "apps/desktop/src/b-screen.tsx"].includes(file),
    read: (file) =>
      ({
        "apps/desktop/src/a-screen.tsx": `import { a } from "@/lib/a";\nimport type { X } from "@cadence/core/types/x";`,
        "lib/a.ts": `export { A } from "../components/A";`,
        "apps/desktop/src/b-screen.tsx": `const B = () => import("@/components/B");`,
      })[file] ?? "",
  });
  const desktopImplemented = (id: string, implementation: string[], desktop: string[]) => ({
    id,
    implementation,
    platforms: { desktop: { applicability: "applicable", status: "implemented", implementation: desktop } },
  });
  const inspect = (interactions: unknown[], exceptions: unknown[] = []) => inspectDesktopReach({ interactions, files, exclusions: [], exceptions, graph });

  it("follows relative, @/ and dynamic imports", () => {
    expect([...graph.reach("apps/desktop/src/a-screen.tsx")].sort()).toEqual(["apps/desktop/src/a-screen.tsx", "components/A.tsx", "lib/a.ts"]);
    expect(graph.reach("apps/desktop/src/b-screen.tsx").has("components/B.tsx")).toBe(true);
  });

  it("passes when a cited desktop file imports the control", () => {
    expect(inspect([desktopImplemented("INT-A-001", ["components/A.tsx"], ["apps/desktop/src/a-screen.tsx", "components/A.tsx"])])).toEqual([]);
  });

  it("fails for a desktop record that cites an unrelated desktop screen, or a shared file the Mac does not import", () => {
    const [crossWired] = inspect([desktopImplemented("INT-A-001", ["components/A.tsx"], ["apps/desktop/src/b-screen.tsx"])]);
    expect(crossWired).toContain("INT-A-001 desktop needs its cited apps/desktop files (apps/desktop/src/b-screen.tsx) to reach the control: they import none of the top-level implementation's interactive files (components/A.tsx). Rule:");
    const [unreached] = inspect([desktopImplemented("INT-A-001", ["components/A.tsx"], ["apps/desktop/src/a-screen.tsx", "components/B.tsx"])]);
    expect(unreached).toContain("they do not import the desktop record's shared files components/B.tsx.");
  });

  it("holds an excepted record to its accepted desktop files, and fails an exception that is stale, unknown or incomplete", () => {
    const unreached = desktopImplemented("INT-A-001", ["components/A.tsx"], ["apps/desktop/src/b-screen.tsx"]);
    const accepted = { id: "INT-A-001", desktop_files: ["apps/desktop/src/b-screen.tsx"], reason: "Owner decision pending." };
    expect(inspect([unreached], [accepted])).toEqual([]);
    // Citing another desktop screen still fails: the exception keeps the old two-place agreement.
    const moved = desktopImplemented("INT-A-001", ["components/B.tsx"], ["apps/desktop/src/a-screen.tsx"]);
    expect(inspect([moved], [accepted])).toEqual([
      expect.stringContaining("INT-A-001 desktop cites apps/desktop/src/a-screen.tsx, but its desktop_import_exceptions entry accepts apps/desktop/src/b-screen.tsx."),
    ]);
    const fine = desktopImplemented("INT-A-001", ["components/A.tsx"], ["apps/desktop/src/a-screen.tsx"]);
    expect(inspect([fine], [{ ...accepted, desktop_files: ["apps/desktop/src/a-screen.tsx"] }])).toEqual([
      expect.stringContaining("INT-A-001 is in desktop_import_exceptions, but the Mac's imports now reach its control."),
    ]);
    expect(inspect([fine], [{ ...accepted, id: "INT-B-001" }])).toEqual([expect.stringContaining("INT-B-001 is in desktop_import_exceptions, but it is not an interaction implemented on desktop.")]);
    expect(inspect([unreached], [{ ...accepted, reason: "" }])).toEqual([expect.stringContaining("INT-A-001 desktop import exception needs a reason.")]);
    expect(inspect([unreached], [{ id: "INT-A-001", reason: "No files." }])).toContainEqual(expect.stringContaining("INT-A-001 desktop import exception needs desktop_files"));
  });
});

describe("registry after schema 1.5.0", () => {
  it("has no source_inventory and keeps its byte layout", () => {
    const text = fs.readFileSync(path.join(repoRoot, "interaction-registry.json"), "utf8");
    const registry = JSON.parse(text) as Record<string, unknown>;
    expect(registry.source_inventory).toBeUndefined();
    expect(Array.isArray(registry.source_exclusions)).toBe(true);
    expect(`${JSON.stringify(registry, null, 2)}\n`).toBe(text);
  });
});
