// Finds the interaction markers in the product's source and states the rules
// that tie them to interaction-registry.json. scripts/check-interactions.mjs
// (the check) and scripts/codegen/interaction-markers.generator.mjs (the
// writer of interaction-markers.lock.json) both use this module, so they
// cannot disagree about what a marker is.
//
// A marker is a counted element (<button>, <a>, <Link>, <form>, <input>,
// <select>, <textarea>, <summary>), a counted handler attribute (onClick and
// the others in COUNTED_HANDLERS), or the service worker's notificationclick
// listener. The marker set is the one schema 1.4.0 counted with a regular
// expression; tests/interaction-markers.test.ts holds the two equal.
//
// A control is one element with its counted handlers, written as a label:
// "button[onClick]" (2 markers), "input" (1), "ActionLink[onClick]" (1: the
// handler; a component is not a counted element).
//
// A control may name its interaction in source (opt-in):
//
//   <button type="button" data-interaction="INT-EXPORT-009" onClick={copy}>
//
// The attribute sits on the control itself; it is not inherited from an
// ancestor. The check verifies that the id exists and that the interaction
// cites the file. A file opts in as a whole: once one control names its
// interaction, every control in the file must, so a new control there cannot
// pass without naming an interaction (regenerating the lock does not help).
// A named control keeps its lock line, with the ids after "@"
// ("button[onClick]@INT-EXPORT-009"), so removing it or changing its kind or
// its id still changes the lock.
//
// The desktop parity witness also lives here: an implemented desktop record
// must cite apps/desktop files whose imports reach the interaction's control
// (inspectDesktopReach), unless desktop_import_exceptions names it.
import fs from "node:fs";
import path from "node:path";

import ts from "typescript";

export const LOCK_PATH = "interaction-markers.lock.json";
/** Scanned when present, in this order. */
export const SOURCE_ROOTS = ["app", "components", "apps/marketing/src", "public", "apps/desktop/src", "packages/mcp-views/src"];
export const SOURCE_EXTENSIONS = /\.(?:tsx|astro|js)$/;
export const COUNTED_TAGS = ["Link", "a", "button", "form", "input", "select", "textarea", "summary"];
export const COUNTED_HANDLERS = ["onClick", "onSubmit", "onChange", "onKeyDown", "onMouseDown", "onPointerDown", "onTouchStart", "onTouchMove", "onTouchEnd", "onToggle"];
export const ID_ATTRIBUTE = "data-interaction";
export const INTERACTION_ID = /^INT-[A-Z]+-\d{3}$/;
const LISTENER_LABEL = "self.addEventListener[notificationclick]";
/** An Astro handler match: the text scan cannot attach it to its element. */
const UNATTACHED = "?";
const TIED_ID_LIMIT = 12;

const tags = new Set(COUNTED_TAGS);
const handlers = new Set(COUNTED_HANDLERS);
const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * The marker definition of schema 1.4.0: every match of this expression in a
 * file's text. The Astro templates still use it (no Astro parser is installed
 * here); for .tsx and .js the syntax-tree scan must find the same number.
 */
export function legacyMarkerMatches(content) {
  return (
    content.match(
      /<(?:Link|a|button|form|input|select|textarea|summary)\b|\bon(?:Click|Submit|Change|KeyDown|MouseDown|PointerDown|TouchStart|TouchMove|TouchEnd|Toggle)=|\bself\.addEventListener\(\s*["']notificationclick["']/g,
    ) ?? []
  );
}

/** Markers in one control label: 1 for a counted element plus 1 per handler or listener in brackets. Ids after "@" do not count. */
export function markersInLabel(label) {
  const named = label.indexOf("@");
  if (named !== -1) label = label.slice(0, named);
  const open = label.indexOf("[");
  const tag = open === -1 ? label : label.slice(0, open);
  const attached = open === -1 ? 0 : label.slice(open + 1, -1).split(",").length;
  return (tags.has(tag) ? 1 : 0) + attached;
}

export const markerTotal = (labels) => labels.reduce((total, label) => total + markersInLabel(label), 0);

function controlLabel(tag, attached) {
  return attached.length === 0 ? tag : `${tag}[${[...attached].sort().join(",")}]`;
}

/** An Astro template: one control per text match. A handler is not attached to its element. */
function scanAstro(file, content) {
  const controls = legacyMarkerMatches(content).map((match) => {
    if (match.startsWith("<")) return { label: match.slice(1), ids: [] };
    if (match.startsWith("self.")) return { label: LISTENER_LABEL, ids: [] };
    return { label: controlLabel(UNATTACHED, [match.slice(0, -1)]), ids: [] };
  });
  const problems = content.includes(ID_ATTRIBUTE)
    ? [`${file} uses ${ID_ATTRIBUTE}. Rule: an Astro template is scanned as text, so the check cannot tie an id to a control there. Fix: remove the attribute; the lock lists this file's controls.`]
    : [];
  return { controls, problems };
}

/** A .tsx or .js file: one control per JSX element that is counted or carries a counted handler, in source order. */
function scanScript(file, content) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, false, kind);
  const controls = [];
  const problems = [];
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      const attached = [];
      let ids = null;
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute)) continue;
        const name = attribute.name.getText(source);
        if (handlers.has(name) && attribute.initializer) attached.push(name);
        if (name !== ID_ATTRIBUTE) continue;
        const value = attribute.initializer && ts.isStringLiteral(attribute.initializer) ? attribute.initializer.text.trim() : "";
        ids = value === "" ? [] : value.split(/\s+/);
        if (ids.length === 0 || ids.some((id) => !INTERACTION_ID.test(id)) || new Set(ids).size !== ids.length) {
          problems.push(`${file} <${tag}> has an invalid ${ID_ATTRIBUTE}. Rule: the value is a string literal of one or more different INT-<DOMAIN>-NNN ids separated by spaces, so the check can read it. Fix: write ${ID_ATTRIBUTE}="INT-EXAMPLE-001".`);
          ids = [];
        }
      }
      const markers = (tags.has(tag) ? 1 : 0) + attached.length;
      if (markers > 0) controls.push({ label: controlLabel(tag, attached), ids: ids ?? [] });
      else if (ids !== null) {
        problems.push(`${file} <${tag}> has ${ID_ATTRIBUTE} but no interaction marker. Rule: the id sits on the control itself (a counted element, or the element that carries the counted handler); it is not inherited. Fix: move the attribute to the control or remove it.`);
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "self" &&
      node.expression.name.text === "addEventListener" &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === "notificationclick"
    ) {
      controls.push({ label: LISTENER_LABEL, ids: [] });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const unnamed = controls.filter((control) => control.ids.length === 0);
  if (unnamed.length > 0 && unnamed.length < controls.length) {
    problems.push(
      `${file} names its interaction in source on ${controls.length - unnamed.length} of ${controls.length} controls. Rule: a file that uses ${ID_ATTRIBUTE} names the interaction on every control, so a new control there cannot pass without one. Fix: add ${ID_ATTRIBUTE}="INT-..." to ${unnamed.map((control) => control.label).join(", ")}, or remove the attribute from every control in the file.`,
    );
  }
  return { controls, problems };
}

/** The controls of one source file: { controls: [{ label, ids }], problems: string[] }. Pure. */
export function scanSource(file, content) {
  return file.endsWith(".astro") ? scanAstro(file, content) : scanScript(file, content);
}

/** { read, list, isFile } over a directory on disk, in the shape scanSources and importGraph take (codegen's ctx has read and list). */
export function diskReader(root) {
  const list = (relDir) => {
    const directory = path.join(root, relDir);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const child = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : list(child);
      return [child];
    });
  };
  const isFile = (relPath) => {
    try {
      return fs.statSync(path.join(root, relPath)).isFile();
    } catch {
      return false;
    }
  };
  return { list, isFile, read: (relPath) => fs.readFileSync(path.join(root, relPath), "utf8") };
}

/**
 * Scans every root. Returns { files: [{ path, controls }], problems }, sorted by
 * path, holding only the files that have at least one control.
 */
export function scanSources({ read, list }) {
  const files = [];
  const problems = [];
  const candidates = SOURCE_ROOTS.flatMap((root) => list(root)).filter((file) => SOURCE_EXTENSIONS.test(file));
  for (const file of [...new Set(candidates)].sort(compare)) {
    const scanned = scanSource(file, read(file) ?? "");
    problems.push(...scanned.problems);
    if (scanned.controls.length > 0) files.push({ path: file, controls: scanned.controls });
  }
  return { files, problems };
}

/** "button[onClick]", or "button[onClick]@INT-EXPORT-009" for a control that names its interaction in source. */
const lockLabel = (control) => (control.ids.length === 0 ? control.label : `${control.label}@${[...control.ids].sort(compare).join(",")}`);

/**
 * The lock's lines for a scan: "<path> <label>" for each control. Sorted by
 * path, then label, so moving a control inside a file changes nothing and
 * adding one adds one line.
 */
export function lockLines(files) {
  return files
    .flatMap((file) => file.controls.map((control) => [file.path, lockLabel(control)]))
    .sort(([pathA, labelA], [pathB, labelB]) => compare(pathA, pathB) || compare(labelA, labelB))
    .map(([file, label]) => `${file} ${label}`);
}

export const LOCK_HEADER =
  "Generated by `npm run codegen` from the interaction markers in app, components, apps/marketing/src, public, apps/desktop/src and packages/mcp-views/src (scripts/lib/interaction-markers.mjs). Do not edit. One line per control: \"<file> <element>[<counted handlers>]\", with \"@<ids>\" when the control names its interaction in source. A blank line separates files, so two branches that add controls to neighbouring files merge without a conflict. scripts/check-interactions.mjs fails when this file differs from the source.";

/**
 * The text of interaction-markers.lock.json for a scan: JSON with a fixed
 * two-space indent and an empty line between files. The empty line keeps a
 * change to one file's lines away from the next file's lines, so Git merges
 * them without a conflict.
 */
export function renderLock(files) {
  const lines = lockLines(files);
  const body = lines.map((line, index) => {
    const text = `    ${JSON.stringify(line)}${index === lines.length - 1 ? "" : ","}`;
    const previous = lines[index - 1];
    return previous !== undefined && previous.slice(0, previous.lastIndexOf(" ")) !== line.slice(0, line.lastIndexOf(" ")) ? `\n${text}` : text;
  });
  const markers = lines.length === 0 ? "[]" : `[\n${body.join("\n")}\n  ]`;
  return `{\n  "generatedFrom": ${JSON.stringify(LOCK_HEADER)},\n  "markers": ${markers}\n}\n`;
}

/** Parses lock text into Map<path, label[]>; null when the text is not a lock. */
export function parseLock(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(value?.markers) || value.markers.some((line) => typeof line !== "string" || !line.includes(" "))) return null;
  const byFile = new Map();
  for (const line of value.markers) {
    const split = line.lastIndexOf(" ");
    const file = line.slice(0, split);
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(line.slice(split + 1));
  }
  return byFile;
}

/** "a x2, b" for the labels in `left` that `right` lacks, as multisets; "none" when there are none. */
function surplus(left, right) {
  const counts = new Map();
  for (const label of left) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const label of right) counts.set(label, (counts.get(label) ?? 0) - 1);
  const extra = [...counts].filter(([, count]) => count > 0).sort(([a], [b]) => compare(a, b));
  return extra.length === 0 ? "none" : extra.map(([label, count]) => (count > 1 ? `${label} x${count}` : label)).join(", ");
}

/** Map<file, Set<id>> from interactions[].implementation and interactions[].platforms.*.implementation. */
export function interactionIdsByFile(interactions) {
  const byFile = new Map();
  for (const interaction of interactions) {
    if (typeof interaction?.id !== "string") continue;
    const records = interaction.platforms && typeof interaction.platforms === "object" ? Object.values(interaction.platforms) : [];
    const references = [interaction.implementation, ...records.map((record) => record?.implementation)].flatMap((list) => (Array.isArray(list) ? list : []));
    for (const reference of references) {
      if (typeof reference !== "string") continue;
      const file = reference.split("#")[0];
      if (!byFile.has(file)) byFile.set(file, new Set());
      byFile.get(file).add(interaction.id);
    }
  }
  return byFile;
}

function tiedSentence(file, idsByFile, excluded, { entered, left }) {
  if (excluded.has(file)) return "This file is listed in source_exclusions, so no interaction text needs a review.";
  const ids = [...(idsByFile.get(file) ?? [])].sort(compare);
  if (ids.length === 0) return "No interaction ids are tied to this file.";
  const more = ids.length > TIED_ID_LIMIT ? ` and ${ids.length - TIED_ID_LIMIT} more` : "";
  const tied = `Interactions tied to this file: ${ids.slice(0, TIED_ID_LIMIT).join(", ")}${more}.`;
  // A file that enters the lock is cataloged only by the citations above; one that leaves it may leave stale citations.
  if (entered) return `${tied} This file had no control in the lock: it counts as cataloged only because those interactions cite it. Confirm that its controls belong to them, or list the file in source_exclusions.`;
  if (left) return `${tied} This file no longer holds a control: remove it from those interactions' implementation lists unless it still renders them.`;
  return tied;
}

/**
 * Compares the committed lock (parseLock's result) with a fresh scan. One
 * message per file whose controls differ: what was added and removed,
 * the interactions tied to the file, and the fix.
 */
export function describeLockDrift({ lock, files, interactions, exclusions, lockPath = LOCK_PATH, afterReview = `run "npm run codegen" and commit ${lockPath}` }) {
  const idsByFile = interactionIdsByFile(interactions);
  const excluded = new Set(exclusions.map((exclusion) => exclusion?.path));
  const fresh = parseLock(renderLock(files));
  const messages = [];
  for (const file of [...new Set([...lock.keys(), ...fresh.keys()])].sort(compare)) {
    const before = [...(lock.get(file) ?? [])].sort(compare);
    const after = fresh.get(file) ?? [];
    if (before.length === after.length && before.every((label, index) => label === after[index])) continue;
    const added = surplus(after, before);
    const removed = surplus(before, after);
    const change =
      markerTotal(before) === markerTotal(after)
        ? `${file} interaction markers changed with the same count (${markerTotal(after)}). Added: ${added}. Removed: ${removed}.`
        : `${file} interaction marker count changed: lock=${markerTotal(before)}, source=${markerTotal(after)}. Added: ${added}. Removed: ${removed}.`;
    const entered = before.length === 0;
    const left = after.length === 0;
    messages.push(
      `${change} ${tiedSentence(file, idsByFile, excluded, { entered, left })} A control was added or removed: review those entries' text (name, triggers, effects, platforms), not only the lock, then ${afterReview}.`,
    );
  }
  return messages;
}

/**
 * The rules between the scan, the registry's source_exclusions and its
 * interactions. Returns failures; each states the rule and the fix. Pure.
 */
export function inspectSourceLinks({ files, exclusions, interactions, registryPath = "interaction-registry.json" }) {
  const failures = [];
  const scanned = new Map(files.map((file) => [file.path, file]));
  const idsByFile = interactionIdsByFile(interactions);
  const knownIds = new Set(interactions.map((interaction) => interaction?.id));
  const excluded = new Set();

  for (const exclusion of exclusions) {
    const file = exclusion?.path;
    if (typeof file !== "string" || file.trim() === "") {
      failures.push(`Every source_exclusions entry in ${registryPath} needs a path. Fix: write { "path": "<file>", "reason": "<why its controls are not user interactions>" }.`);
      continue;
    }
    if (excluded.has(file)) failures.push(`Duplicate source_exclusions path: ${file}. Fix: keep one entry.`);
    excluded.add(file);
    if (typeof exclusion.reason !== "string" || exclusion.reason.trim() === "") {
      failures.push(`${file} exclusion needs a reason. Rule: a file with controls is left out of the catalog only for a stated reason. Fix: add "reason" to its source_exclusions entry.`);
    }
    if (Object.keys(exclusion).some((key) => key !== "path" && key !== "reason")) {
      failures.push(`${file} exclusion must have exactly path and reason. Fix: remove the other keys.`);
    }
    if (!scanned.has(file)) {
      failures.push(`source_exclusions path no longer contains a recognized interaction marker: ${file}. Rule: an exclusion names a file that has controls now. Fix: remove the entry from source_exclusions in ${registryPath}.`);
    }
  }

  for (const file of files) {
    const ids = idsByFile.get(file.path) ?? new Set();
    if (excluded.has(file.path)) {
      if (ids.size > 0) {
        failures.push(`${file.path} is excluded and must not be cited by an interaction: ${[...ids].sort(compare).join(", ")}. Rule: a file is either listed in source_exclusions or cited by interactions, never both. Fix: remove the exclusion, or remove the path from those entries' implementation lists.`);
      }
      if (file.controls.some((control) => control.ids.length > 0)) {
        failures.push(`${file.path} is excluded and must not use ${ID_ATTRIBUTE}. Fix: remove the attribute, or remove the exclusion and cite the file from the interaction.`);
      }
      continue;
    }
    if (ids.size === 0) {
      failures.push(`Interactive source is not cataloged: ${file.path}. Rule: every file with an interaction marker is cited by the implementation list of at least one interaction, or listed in source_exclusions with a reason. Fix: add the path to the implementation of the INT-* entry its controls belong to (a new entry for a new user intent), or add { "path", "reason" } to source_exclusions when it is a developer bench.`);
    }
    for (const id of [...new Set(file.controls.flatMap((control) => control.ids))].sort(compare)) {
      if (!knownIds.has(id)) {
        failures.push(`${file.path} names unknown interaction ${id} in ${ID_ATTRIBUTE}. Rule: an id in source is an entry in ${registryPath}. Fix: correct the id, or add the entry.`);
      } else if (!ids.has(id)) {
        failures.push(`${file.path} names ${id} in ${ID_ATTRIBUTE}, but ${id} does not cite this file. Rule: a control and its interaction point at each other. Fix: add "${file.path}" to the implementation list of ${id}, or correct the id.`);
      }
    }
  }

  const citedBy = new Map();
  for (const [file, ids] of idsByFile) for (const id of ids) citedBy.set(id, [...(citedBy.get(id) ?? []), file]);
  for (const interaction of interactions) {
    if (typeof interaction?.id !== "string") continue;
    if (!(citedBy.get(interaction.id) ?? []).some((file) => scanned.has(file) && !excluded.has(file))) {
      failures.push(`${interaction.id} cites no interactive source. Rule: an interaction's implementation names at least one file that holds a control and is not listed in source_exclusions. Fix: add the file that renders its control to "implementation".`);
    }
  }
  return failures;
}

/** Paths that can witness an implemented platform record: scanned and not excluded. */
export function catalogedSourcePaths(files, exclusions) {
  const excluded = new Set(exclusions.map((exclusion) => exclusion?.path));
  return new Set(files.map((file) => file.path).filter((file) => !excluded.has(file)));
}

const IMPORT_SUFFIXES = ["", ".ts", ".tsx", ".js", ".mjs", ".jsx", "/index.ts", "/index.tsx", "/index.js"];

/**
 * The repository's static import graph, read lazily from { read, isFile }.
 * It resolves relative specifiers, "@/" (the repository root, as in
 * apps/desktop/tsconfig.json and vite.config.ts) and "@cadence/<package>/..."
 * (packages/<package>/src or packages/<package>); bare package names are not
 * followed. Dynamic import() and type-only imports count as imports.
 */
export function importGraph({ read, isFile }) {
  const importsOf = new Map();
  const reached = new Map();
  const files = new Map();
  const known = (file) => {
    if (!files.has(file)) files.set(file, isFile(file));
    return files.get(file);
  };
  const resolve = (from, specifier) => {
    let bases;
    if (specifier.startsWith("@/")) bases = [specifier.slice(2)];
    else if (specifier.startsWith(".")) bases = [path.posix.join(path.posix.dirname(from), specifier)];
    else if (specifier.startsWith("@cadence/")) {
      const [, name, rest = ""] = specifier.match(/^@cadence\/([^/]+)\/?(.*)$/) ?? [];
      if (!name) return null;
      bases = [`packages/${name}/src/${rest}`, `packages/${name}/${rest}`].map((base) => base.replace(/\/$/, ""));
    } else return null;
    for (const base of bases) for (const suffix of IMPORT_SUFFIXES) if (known(base + suffix)) return base + suffix;
    return null;
  };
  const imports = (file) => {
    if (!importsOf.has(file)) {
      let found = [];
      try {
        found = ts.preProcessFile(read(file) ?? "", true, true).importedFiles.map((entry) => resolve(file, entry.fileName)).filter(Boolean);
      } catch {
        found = [];
      }
      importsOf.set(file, found);
    }
    return importsOf.get(file);
  };
  /** Every file `start` imports, directly or through other files, and `start` itself. */
  const reach = (start) => {
    if (!reached.has(start)) {
      const seen = new Set([start]);
      const queue = [start];
      while (queue.length > 0) {
        for (const next of imports(queue.pop())) {
          if (seen.has(next)) continue;
          seen.add(next);
          queue.push(next);
        }
      }
      reached.set(start, seen);
    }
    return reached.get(start);
  };
  return { reach };
}

/**
 * The desktop parity witness. An implemented desktop record cites
 * apps/desktop files; through their imports the Mac must reach (a) at least
 * one interactive file that the interaction's top-level implementation cites
 * and (b) every interactive file outside apps/desktop that the desktop record
 * cites. "Interactive" means scanned and not in source_exclusions. The
 * top-level list and the import graph are written independently of the
 * desktop record, so citing an unrelated desktop screen fails.
 * desktop_import_exceptions ({ id, desktop_files, reason }) lists the records
 * the owner accepts without this witness. For those, the witness is the old
 * two-place agreement: the record's apps/desktop citations must equal
 * desktop_files, so citing another desktop screen still fails. An exception
 * that is no longer needed fails.
 */
export function inspectDesktopReach({ interactions, files, exclusions, exceptions, graph, registryPath = "interaction-registry.json" }) {
  const failures = [];
  const interactive = catalogedSourcePaths(files, exclusions);
  const fileOf = (reference) => (typeof reference === "string" ? reference.split("#")[0] : "");
  const excepted = new Map();
  for (const exception of exceptions) {
    const id = exception?.id;
    if (typeof id !== "string" || !INTERACTION_ID.test(id)) {
      failures.push(`Every desktop_import_exceptions entry in ${registryPath} needs an interaction id. Fix: write { "id": "INT-...", "desktop_files": ["apps/desktop/..."], "reason": "<why the Mac's imports do not show this interaction>" }.`);
      continue;
    }
    if (excepted.has(id)) failures.push(`Duplicate desktop_import_exceptions id: ${id}. Fix: keep one entry.`);
    const desktopFiles = Array.isArray(exception.desktop_files) ? exception.desktop_files : [];
    excepted.set(id, { used: false, desktopFiles: [...new Set(desktopFiles)].sort(compare) });
    if (desktopFiles.length === 0 || desktopFiles.some((file) => typeof file !== "string" || !file.startsWith("apps/desktop/"))) {
      failures.push(`${id} desktop import exception needs desktop_files: the apps/desktop files its desktop record cites. Rule: an excepted claim is held to the files the owner accepted. Fix: list them in "desktop_files".`);
    }
    if (typeof exception.reason !== "string" || exception.reason.trim() === "") {
      failures.push(`${id} desktop import exception needs a reason. Rule: a desktop claim goes without its import witness only for a stated reason. Fix: add "reason" to its desktop_import_exceptions entry.`);
    }
    if (Object.keys(exception).some((key) => !["id", "desktop_files", "reason"].includes(key))) {
      failures.push(`${id} desktop import exception must have exactly id, desktop_files and reason. Fix: remove the other keys.`);
    }
  }
  for (const interaction of interactions) {
    const desktop = interaction?.platforms?.desktop;
    if (typeof interaction?.id !== "string" || desktop?.status !== "implemented" || !Array.isArray(desktop.implementation)) continue;
    const starts = desktop.implementation.map(fileOf).filter((file) => file.startsWith("apps/desktop/"));
    if (starts.length === 0) continue; // "needs a desktop implementation reference" reports it.
    const reached = new Set(starts.flatMap((file) => [...graph.reach(file)]));
    const topLevel = [...new Set((Array.isArray(interaction.implementation) ? interaction.implementation : []).map(fileOf))].filter((file) => interactive.has(file));
    const shared = [...new Set(desktop.implementation.map(fileOf))].filter((file) => !file.startsWith("apps/desktop/") && interactive.has(file));
    const gaps = [];
    if (!topLevel.some((file) => reached.has(file))) {
      gaps.push(topLevel.length === 0 ? "its top-level implementation cites no interactive file" : `they import none of the top-level implementation's interactive files (${topLevel.join(", ")})`);
    }
    const unreached = shared.filter((file) => !reached.has(file));
    if (unreached.length > 0) gaps.push(`they do not import the desktop record's shared files ${unreached.join(", ")}`);
    const exception = excepted.get(interaction.id);
    if (exception) {
      exception.used = true;
      if (gaps.length === 0) {
        failures.push(`${interaction.id} is in desktop_import_exceptions, but the Mac's imports now reach its control. Fix: remove the entry from desktop_import_exceptions in ${registryPath}.`);
      }
      const cited = [...new Set(starts)].sort(compare);
      if (cited.join("\n") !== exception.desktopFiles.join("\n")) {
        failures.push(`${interaction.id} desktop cites ${cited.join(", ")}, but its desktop_import_exceptions entry accepts ${exception.desktopFiles.join(", ")}. Rule: a claim excepted from the import witness keeps the apps/desktop files the owner accepted. Fix: cite the apps/desktop file whose imports reach the control and remove the exception, or, when the owner accepts the new files, update desktop_files and the reason.`);
      }
      continue;
    }
    if (gaps.length > 0) {
      failures.push(
        `${interaction.id} desktop needs its cited apps/desktop files (${starts.join(", ")}) to reach the control: ${gaps.join("; ")}. Rule: an implemented desktop record cites the apps/desktop files whose imports, direct or through other files, reach the interaction's control: at least one interactive file of its top-level implementation, and every interactive shared file the desktop record cites. Fix: cite the apps/desktop file that renders the control, correct the implementation lists, or, when the claim is right but the imports cannot show it, add { "id": "${interaction.id}", "desktop_files": [the cited apps/desktop files], "reason": "..." } to desktop_import_exceptions.`,
      );
    }
  }
  for (const [id, { used }] of excepted) {
    if (!used) failures.push(`${id} is in desktop_import_exceptions, but it is not an interaction implemented on desktop. Fix: remove the entry from desktop_import_exceptions in ${registryPath}.`);
  }
  return failures;
}
