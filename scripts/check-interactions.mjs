import { isCliEntry } from "./acceptance/cli-entry.mjs";
import fs from "node:fs";
import path from "node:path";

import {
  catalogedSourcePaths,
  COUNTED_HANDLERS,
  COUNTED_TAGS,
  describeLockDrift,
  diskReader,
  importGraph,
  inspectDesktopReach,
  inspectSourceLinks,
  LOCK_PATH,
  parseLock,
  renderLock,
  scanSources,
} from "./lib/interaction-markers.mjs";

const defaultRegistryPath = "interaction-registry.json";
const schemaPath = "interaction-registry.schema.json";
const journeyPath = "docs/UX_JOURNEY_INVENTORY.md";
const userGuideDirectory = "docs/user-guide";
// The marker definition, pinned: narrowing or widening what counts as a
// control rewrites lock lines, so it also needs this deliberate edit.
const pinnedMarkerTags = "Link a button form input select textarea summary";
const pinnedMarkerHandlers = "onClick onSubmit onChange onKeyDown onMouseDown onPointerDown onTouchStart onTouchMove onTouchEnd onToggle";
const internalQaInteractionIds = new Set(["INT-AUTH-002", "INT-SHELL-007", "INT-SETTINGS-019", "INT-SETTINGS-020", "INT-SETTINGS-021"]);
const platforms = ["web", "desktop", "marketing", "mobile"];

/**
 * Reads the command line into the options checkInteractions takes.
 * --registry and --lock let tests pass a mutated copy; sources are still read
 * from the working directory.
 */
export function parseArguments(arguments_, root = process.cwd()) {
  const pathArgument = (flag, fallback) => {
    const index = arguments_.indexOf(flag);
    return index === -1 ? fallback : path.relative(root, path.resolve(root, arguments_[index + 1] ?? ""));
  };
  const argumentFailures = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if ((argument === "--registry" || argument === "--lock") && arguments_[index + 1]) {
      index += 1;
    } else if (argument !== "--desktop-release") {
      argumentFailures.push(`Unknown or incomplete argument: ${argument}.`);
    }
  }
  return {
    registryPath: pathArgument("--registry", defaultRegistryPath),
    lockPath: pathArgument("--lock", LOCK_PATH),
    desktopRelease: arguments_.includes("--desktop-release"),
    argumentFailures,
  };
}

/**
 * The interaction sources of the working tree at root: the marker scan of every
 * .tsx, .astro and .js file under the source roots (scripts/lib/interaction-markers.mjs)
 * and the import graph, which parses files on first use and keeps them. Both
 * depend only on the source files, never on the registry or lock under check.
 * A caller that runs several checks in one process against an unchanged tree
 * computes this once and passes it as `sources`; after editing a source file,
 * it scans again.
 */
export function scanWorkingTree(root = process.cwd()) {
  const reader = diskReader(root);
  return { scan: scanSources(reader), graph: importGraph(reader) };
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonEmptyStringArray(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(isNonEmptyString) &&
    new Set(value).size === value.length
  );
}

function splitReference(reference) {
  const separatorIndex = reference.indexOf("#");
  if (separatorIndex === -1) {
    return { file: reference, symbol: "" };
  }

  return {
    file: reference.slice(0, separatorIndex),
    symbol: reference.slice(separatorIndex + 1),
  };
}

function handlerSource(content, symbol) {
  const escapedSymbol = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declaration = new RegExp(
    `(?:export\\s+)?(?:async\\s+)?function\\s+${escapedSymbol}\\b`,
  );
  const start = content.search(declaration);

  if (start === -1) return "";

  const remaining = content.slice(start + symbol.length);
  const nextDeclaration = remaining.search(
    /\n(?:export\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\b/,
  );

  return nextDeclaration === -1
    ? content.slice(start)
    : content.slice(start, start + symbol.length + nextDeclaration);
}

function isAutomatedTestReference(relativePath) {
  return /^tests\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relativePath);
}

function isRepositoryCheckReference(relativePath) {
  return /^(?:scripts|apps\/[^/]+\/scripts)\/check-[^/]+\.[cm]?[jt]s$/.test(
    relativePath,
  );
}

function isCoverageEvidenceReference(relativePath) {
  return (
    isAutomatedTestReference(relativePath) ||
    isRepositoryCheckReference(relativePath)
  );
}

function githubHeadingSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

/**
 * Checks interaction-registry.json, the marker lock and the sources. Returns
 * { status, output }: status 0 or 1, and output, the exact text the command
 * prints (to stdout when it passes, to stderr when it fails). registryPath and
 * lockPath are relative to root or absolute. sources defaults to a fresh
 * scanWorkingTree(root).
 */
export function checkInteractions({
  root = process.cwd(),
  registryPath: registryArgument = defaultRegistryPath,
  lockPath: lockArgument = LOCK_PATH,
  desktopRelease = false,
  argumentFailures = [],
  sources,
} = {}) {
  const registryPath = path.relative(root, path.resolve(root, registryArgument));
  const lockPath = path.relative(root, path.resolve(root, lockArgument));
  const failures = [...argumentFailures];
  const mechanicallyCheckedEntries = [];
  const humanReviewEntries = [];

  function assert(condition, message) {
    if (!condition) failures.push(message);
  }

  function absolute(relativePath) {
    return path.join(root, relativePath);
  }

  function exists(relativePath) {
    return fs.existsSync(absolute(relativePath));
  }

  function read(relativePath) {
    return fs.readFileSync(absolute(relativePath), "utf8");
  }

  function readJson(relativePath) {
    try {
      return JSON.parse(read(relativePath));
    } catch (error) {
      failures.push(
        `${relativePath} is not valid JSON: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  function inspectEffectChecks(interaction, sourceReader = read) {
    const issues = [];
    const checkedEffects = new Set();
    const checks = Array.isArray(interaction.effect_checks)
      ? interaction.effect_checks
      : [];

    for (const check of checks) {
      const effect = check?.effect;
      const handler = check?.handler;
      const evidence = check?.evidence;
      const { file, symbol } = splitReference(
        typeof handler === "string" ? handler : "",
      );

      if (!interaction.effects?.includes(effect)) {
        issues.push(`${interaction.id} effect check references undeclared effect ${String(effect)}.`);
        continue;
      }
      if (!interaction.implementation?.includes(handler)) {
        issues.push(`${interaction.id} effect check handler is not an implementation reference: ${String(handler)}.`);
        continue;
      }
      if (!symbol) {
        issues.push(`${interaction.id} effect check must name a handler symbol: ${String(handler)}.`);
        continue;
      }
      if (!isNonEmptyStringArray(evidence)) {
        issues.push(`${interaction.id} effect check for ${effect} needs unique evidence strings.`);
        continue;
      }

      const namedHandlerSource = handlerSource(sourceReader(file), symbol);
      if (!namedHandlerSource) {
        issues.push(`${interaction.id} effect check cannot resolve handler ${handler}.`);
        continue;
      }

      const missingEvidence = evidence.filter(
        (snippet) => !namedHandlerSource.includes(snippet),
      );
      if (missingEvidence.length > 0) {
        issues.push(
          `${interaction.id} recorded ${effect} side effect no longer matches ${handler}; missing evidence: ${missingEvidence.join(
            ", ",
          )}.`,
        );
        continue;
      }

      checkedEffects.add(effect);
    }

    return {
      issues,
      uncheckedEffects: (interaction.effects ?? []).filter(
        (effect) => !checkedEffects.has(effect),
      ),
    };
  }

  function markdownHeadingAnchors(relativePath) {
    const anchors = new Set();
    const slugCounts = new Map();

    for (const match of read(relativePath).matchAll(/^#{1,6}[ \t]+(.+)$/gm)) {
      const heading = match[1].replace(/[ \t]+#+[ \t]*$/, "").trim();
      const baseSlug = githubHeadingSlug(heading);
      const duplicateCount = slugCounts.get(baseSlug) ?? 0;
      slugCounts.set(baseSlug, duplicateCount + 1);
      anchors.add(duplicateCount === 0 ? baseSlug : `${baseSlug}-${duplicateCount}`);
    }

    return anchors;
  }

  function inspectPlatformRecords(interaction) {
    const records = interaction.platforms;
    assert(
      records && typeof records === "object" && !Array.isArray(records),
      `${interaction.id} needs platform applicability and implementation status.`,
    );
    if (!records || typeof records !== "object" || Array.isArray(records)) return;
    assert(
      Object.keys(records).length === platforms.length &&
        Object.keys(records).every((platform) => platforms.includes(platform)),
      `${interaction.id} platforms must contain web, desktop, marketing, and mobile.`,
    );

    for (const platform of platforms) {
      const record = records[platform];
      const label = `${interaction.id} ${platform}`;
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        failures.push(`${label} needs a platform record.`);
        continue;
      }
      assert(
        ["applicable", "not_applicable", "deferred"].includes(record.applicability),
        `${label} has invalid applicability.`,
      );
      if (record.applicability === "applicable") {
        assert(
          ["implemented", "planned"].includes(record.status),
          `${label} applicable status must be implemented or planned.`,
        );
      } else {
        assert(record.status === record.applicability, `${label} status must match its applicability.`);
        assert(isNonEmptyString(record.reason), `${label} needs an explicit applicability reason.`);
      }
      if (record.status === "implemented") {
        assert(isNonEmptyStringArray(record.implementation), `${label} needs implementation references.`);
        assert(Array.isArray(record.evidence), `${label} needs an evidence array.`);
        if (platform === "desktop") {
          assert(Array.isArray(record.implementation) && record.implementation.some((reference) =>
            isNonEmptyString(reference) && reference.startsWith("apps/desktop/")),
            `${label} needs a desktop implementation reference; shared or web code alone does not prove desktop usage.`);
          // A cataloged source is a scanned file (it holds a control) that is not in source_exclusions.
          assert(Array.isArray(record.implementation) && record.implementation.some((reference) => {
            if (!isNonEmptyString(reference)) return false;
            const { file } = splitReference(reference);
            return file.startsWith("apps/desktop/") && catalogedSources.has(file);
          }), `${label} needs a cataloged desktop source linked to this interaction; a developer bench cannot establish parity. Fix: cite the apps/desktop file that renders the control; a file in source_exclusions or one without a control does not count.`);
        }
      } else {
        assert(record.implementation === undefined && record.evidence === undefined,
          `${label} must not claim implementation or evidence before implementation.`);
      }
      if (record.status === "planned") {
        assert(isNonEmptyString(record.follow_up), `${label} needs a follow-up ticket reference.`);
      }
      const references = [
        ...(Array.isArray(record.implementation) ? record.implementation : []),
        ...(Array.isArray(record.evidence) ? record.evidence : []),
        ...(isNonEmptyString(record.follow_up) ? [record.follow_up] : []),
      ];
      for (const reference of references) {
        if (!isNonEmptyString(reference)) {
          failures.push(`${label} has an invalid reference.`);
          continue;
        }
        const { file, symbol } = splitReference(reference);
        const safePath = !path.isAbsolute(file) && !file.split("/").includes("..");
        assert(safePath, `${label} references must stay repository-relative.`);
        if (!safePath) continue;
        assert(exists(file), `${label} reference does not exist: ${file}.`);
        if (exists(file) && symbol) {
          assert(
            file.endsWith(".md") ? markdownHeadingAnchors(file).has(symbol) : read(file).includes(symbol),
            `${label} reference does not resolve: ${reference}.`,
          );
        }
        if (reference === record.follow_up) {
          assert(file === "docs/TICKETS.md" && /^ticket-\d{3}\b/.test(symbol), `${label} follow-up must reference an existing ticket heading.`);
        }
        if (Array.isArray(record.implementation) && record.implementation.includes(reference)) {
          assert(/\.(?:[cm]?[jt]sx?|astro|rs|swift|m)$/.test(file), `${label} implementation must reference source code: ${file}.`);
        }
        if (Array.isArray(record.evidence) && record.evidence.includes(reference)) {
          assert(
            isCoverageEvidenceReference(file) || /^docs\/qa\/.+\.md$/.test(file),
            `${label} evidence must reference tests, checks, or recorded QA: ${file}.`,
          );
        }
      }
      if (desktopRelease && platform === "desktop" && record.applicability === "applicable") {
        assert(record.status === "implemented", `${label} is incomplete for desktop release (${record.status}).`);
        if (record.status === "implemented") {
          assert(isNonEmptyStringArray(record.evidence), `${label} needs verification evidence for desktop release.`);
          assert(Array.isArray(record.evidence) && record.evidence.some((reference) => {
            if (!isNonEmptyString(reference)) return false;
            const { file } = splitReference(reference);
            return isAutomatedTestReference(file) || /^docs\/qa\/.+\.md$/.test(file);
          }), `${label} needs test or recorded QA evidence; structural checks alone do not prove desktop parity.`);
        }
      }
    }
  }

  assert(exists(registryPath), `Missing ${registryPath}.`);
  assert(exists(schemaPath), `Missing ${schemaPath}.`);
  assert(exists(journeyPath), `Missing ${journeyPath}.`);

  const registry = exists(registryPath) ? readJson(registryPath) : null;
  const schema = exists(schemaPath) ? readJson(schemaPath) : null;

  if (!registry || !schema) return failed();

  assert(
    registry.$schema === "./interaction-registry.schema.json",
    `${registryPath} must reference ./interaction-registry.schema.json.`,
  );
  assert(
    registry.schema_version === "1.5.0" && schema.properties.schema_version.const === "1.5.0",
    `${registryPath} and schema schema_version must be 1.5.0.`,
  );
  assert(
    registry.registry_id === "cadence.user-interactions",
    `${registryPath} registry_id must be cadence.user-interactions.`,
  );
  assert(registry.product === "Cadence", `${registryPath} product must be Cadence.`);
  assert(
    /^\d{4}-\d{2}-\d{2}$/.test(registry.updated ?? ""),
    `${registryPath} updated must use YYYY-MM-DD.`,
  );
  assert(
    isNonEmptyString(registry.scope?.unit),
    `${registryPath} scope.unit must define the catalog granularity.`,
  );
  assert(
    isNonEmptyStringArray(registry.scope?.includes),
    `${registryPath} scope.includes must be a unique non-empty string array.`,
  );
  assert(
    isNonEmptyStringArray(registry.scope?.excludes),
    `${registryPath} scope.excludes must be a unique non-empty string array.`,
  );
  assert(Array.isArray(registry.surfaces), `${registryPath} surfaces must be an array.`);
  assert(
    Array.isArray(registry.source_exclusions),
    `${registryPath} source_exclusions must be an array.`,
  );
  assert(
    registry.source_inventory === undefined,
    `${registryPath} must not have source_inventory (removed in schema 1.5.0). Fix: list developer benches in source_exclusions with a reason, cite every other interactive file from an interaction's implementation, and run "npm run codegen" for ${LOCK_PATH}.`,
  );
  assert(
    Array.isArray(registry.interactions),
    `${registryPath} interactions must be an array.`,
  );

  const surfaces = Array.isArray(registry.surfaces) ? registry.surfaces : [];
  const sourceExclusions = Array.isArray(registry.source_exclusions)
    ? registry.source_exclusions
    : [];
  // Every .tsx, .astro and .js file under the source roots that holds a control
  // (scripts/lib/interaction-markers.mjs). Scanned before the entries, because
  // the desktop parity rule reads it.
  const { scan, graph } = sources ?? scanWorkingTree(root);
  failures.push(...scan.problems);
  assert(
    COUNTED_TAGS.join(" ") === pinnedMarkerTags && COUNTED_HANDLERS.join(" ") === pinnedMarkerHandlers,
    `The interaction marker definition in scripts/lib/interaction-markers.mjs (COUNTED_TAGS, COUNTED_HANDLERS) differs from the copy pinned in scripts/check-interactions.mjs. Rule: changing what counts as a control is a deliberate change to every file's lock lines. Fix: update both, then run "npm run codegen" and review the lock diff.`,
  );
  const catalogedSources = catalogedSourcePaths(scan.files, sourceExclusions);
  const interactions = Array.isArray(registry.interactions)
    ? registry.interactions
    : [];
  const surfaceIds = new Set();
  const interactionIds = new Set();
  const allowedSurfaceKinds = new Set([
    "public",
    "authenticated",
    "conditional_development",
  ]);
  const allowedStatuses = new Set(["implemented", "planned", "deferred"]);
  const allowedTriggerKinds = new Set([
    "activate",
    "change",
    "input",
    "submit",
    "upload",
    "keyboard",
    "gesture",
  ]);
  const allowedRisks = new Set(["low", "moderate", "high", "destructive"]);
  const allowedConfirmations = new Set([
    "none",
    "browser_prompt",
    "acknowledgement",
    "typed",
    "acknowledgement_and_typed",
  ]);
  const allowedCoverageLevels = new Set(["direct", "indirect", "manual", "none"]);

  for (const surface of surfaces) {
    assert(
      /^[a-z][a-z0-9_]*$/.test(surface.id ?? ""),
      `Surface id ${String(surface.id)} is invalid.`,
    );
    assert(!surfaceIds.has(surface.id), `Duplicate surface id: ${surface.id}.`);
    surfaceIds.add(surface.id);
    assert(isNonEmptyString(surface.label), `Surface ${surface.id} needs a label.`);
    assert(
      allowedSurfaceKinds.has(surface.kind),
      `Surface ${surface.id} has invalid kind ${String(surface.kind)}.`,
    );
    assert(
      isNonEmptyStringArray(surface.routes),
      `Surface ${surface.id} needs unique routes.`,
    );
  }

  const features = Array.isArray(registry.features) ? registry.features : [];
  const featureIds = new Set();
  assert(features.length > 0, `${registryPath} features must be a non-empty array.`);
  for (const feature of features) {
    const featureLabel = `Feature ${String(feature.id)}`;
    assert(
      /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(feature.id ?? ""),
      `${featureLabel} id must be lowercase words joined by hyphens.`,
    );
    assert(!featureIds.has(feature.id), `Duplicate feature id: ${feature.id}.`);
    featureIds.add(feature.id);
    const featureKeys = Object.keys(feature).sort().join(",");
    assert(featureKeys === "id,meaning,name,spec", `${featureLabel} must have exactly id, name, meaning and spec.`);
    assert(isNonEmptyString(feature.name), `${featureLabel} needs a name.`);
    assert(isNonEmptyString(feature.meaning), `${featureLabel} needs a meaning.`);
    const { file: specFile, symbol: specAnchor } = splitReference(feature.spec ?? "");
    assert(
      isNonEmptyString(specFile) && /\.md$/.test(specFile) && exists(specFile),
      `${featureLabel} spec must reference an existing Markdown file: ${String(feature.spec)}.`,
    );
    if (isNonEmptyString(specAnchor) && exists(specFile ?? "")) {
      assert(
        markdownHeadingAnchors(specFile).has(specAnchor),
        `${featureLabel} spec anchor does not resolve: ${feature.spec}.`,
      );
    }
  }
  const coveredFeatureIds = new Set();

  for (const interaction of interactions) {
    const label = interaction.id ?? "<missing id>";
    assert(
      featureIds.has(interaction.feature),
      `${label} must name a feature listed in ${registryPath} features: ${String(interaction.feature)}.`,
    );
    coveredFeatureIds.add(interaction.feature);
    assert(
      /^INT-[A-Z]+-\d{3}$/.test(label),
      `Interaction id ${String(label)} must match INT-<DOMAIN>-NNN.`,
    );
    assert(!interactionIds.has(label), `Duplicate interaction id: ${label}.`);
    interactionIds.add(label);
    inspectPlatformRecords(interaction);
    assert(isNonEmptyString(interaction.name), `${label} needs a name.`);
    assert(
      allowedStatuses.has(interaction.status),
      `${label} has invalid status ${String(interaction.status)}.`,
    );
    assert(isNonEmptyStringArray(interaction.surfaces), `${label} needs surfaces.`);
    for (const surfaceId of interaction.surfaces ?? []) {
      assert(surfaceIds.has(surfaceId), `${label} references unknown surface ${surfaceId}.`);
    }
    assert(isNonEmptyStringArray(interaction.routes), `${label} needs routes.`);
    assert(
      Array.isArray(interaction.journeys) && interaction.journeys.length > 0,
      `${label} journeys must be a non-empty array.`,
    );
    for (const journey of interaction.journeys ?? []) {
      assert(/^J\d{2}$/.test(journey), `${label} has invalid journey id ${journey}.`);
    }
    assert(isNonEmptyString(interaction.intent), `${label} needs an intent.`);
    assert(
      Array.isArray(interaction.triggers) && interaction.triggers.length > 0,
      `${label} needs at least one trigger.`,
    );
    for (const trigger of interaction.triggers ?? []) {
      assert(
        allowedTriggerKinds.has(trigger.kind),
        `${label} has invalid trigger kind ${String(trigger.kind)}.`,
      );
      assert(isNonEmptyString(trigger.control), `${label} has a trigger without a control.`);
    }
    if (interaction.variants !== undefined) {
      assert(
        Array.isArray(interaction.variants) && interaction.variants.length > 0,
        `${label} variants must be a non-empty array when present.`,
      );
      const variantIds = new Set();
      for (const variant of interaction.variants ?? []) {
        assert(
          /^[a-z][a-z0-9_]*$/.test(variant.id ?? ""),
          `${label} has invalid variant id ${String(variant.id)}.`,
        );
        assert(!variantIds.has(variant.id), `${label} repeats variant ${variant.id}.`);
        variantIds.add(variant.id);
        assert(isNonEmptyString(variant.label), `${label} variant ${variant.id} needs a label.`);
        assert(isNonEmptyString(variant.result), `${label} variant ${variant.id} needs a result.`);
      }
    }
    assert(isNonEmptyString(interaction.availability), `${label} needs availability.`);
    assert(isNonEmptyString(interaction.success_result), `${label} needs a success result.`);
    assert(
      typeof interaction.failure_result === "string",
      `${label} failure_result must be a string.`,
    );
    assert(isNonEmptyStringArray(interaction.effects), `${label} needs effects.`);
    assert(allowedRisks.has(interaction.risk), `${label} has invalid risk ${interaction.risk}.`);
    assert(
      allowedConfirmations.has(interaction.confirmation),
      `${label} has invalid confirmation ${String(interaction.confirmation)}.`,
    );
    if (interaction.risk === "destructive") {
      assert(
        interaction.confirmation !== "none",
        `${label} is destructive and must declare a confirmation gate.`,
      );
    }
    assert(
      isNonEmptyStringArray(interaction.implementation),
      `${label} needs implementation references.`,
    );
    for (const reference of interaction.implementation ?? []) {
      const { file, symbol } = splitReference(reference);
      assert(exists(file), `${label} implementation file does not exist: ${file}.`);
      if (symbol && exists(file)) {
        assert(
          read(file).includes(symbol),
          `${label} implementation symbol ${symbol} is missing from ${file}.`,
        );
      }
    }
    const effectInspection = inspectEffectChecks(interaction);
    failures.push(...effectInspection.issues);
    if (effectInspection.uncheckedEffects.length === 0) {
      mechanicallyCheckedEntries.push(label);
    } else {
      humanReviewEntries.push({
        id: label,
        effects: effectInspection.uncheckedEffects,
      });
    }
    const guidance = interaction.user_guidance;
    assert(
      guidance && typeof guidance === "object" && !Array.isArray(guidance),
      `${label} needs user_guidance.`,
    );
    if (guidance && typeof guidance === "object" && !Array.isArray(guidance)) {
      const expectedAudience = internalQaInteractionIds.has(label) ? "internal_qa" : "user";
      assert(
        guidance.audience === expectedAudience,
        `${label} user_guidance.audience must be ${expectedAudience}.`,
      );
      assert(
        isNonEmptyStringArray(guidance.references),
        `${label} user_guidance.references must be a unique non-empty string array.`,
      );

      for (const reference of Array.isArray(guidance.references)
        ? guidance.references
        : []) {
        if (!isNonEmptyString(reference)) continue;
        const { file, symbol: anchor } = splitReference(reference);
        assert(
          /^docs\/user-guide\/[^/#]+\.md$/.test(file) && !file.includes(".."),
          `${label} user guidance must use a docs/user-guide/*.md#anchor reference: ${reference}.`,
        );
        assert(isNonEmptyString(anchor), `${label} user guidance needs an anchor: ${reference}.`);
        assert(exists(file), `${label} user guidance file does not exist: ${file}.`);
        if (expectedAudience === "internal_qa") {
          assert(
            file === `${userGuideDirectory}/internal-qa.md`,
            `${label} internal QA guidance must stay in ${userGuideDirectory}/internal-qa.md.`,
          );
        } else {
          assert(
            file !== `${userGuideDirectory}/internal-qa.md`,
            `${label} user guidance must not point to the internal QA appendix.`,
          );
        }
        if (exists(file) && isNonEmptyString(anchor)) {
          assert(
            markdownHeadingAnchors(file).has(anchor),
            `${label} user guidance anchor does not resolve: ${reference}.`,
          );
        }
      }
    }
    const coverage = interaction.test_coverage;
    assert(coverage && typeof coverage === "object", `${label} needs test_coverage.`);
    if (coverage && typeof coverage === "object") {
      assert(
        allowedCoverageLevels.has(coverage.level),
        `${label} has invalid test coverage level ${String(coverage.level)}.`,
      );
      assert(Array.isArray(coverage.references), `${label} test references must be an array.`);
      assert(typeof coverage.notes === "string", `${label} test coverage notes must be a string.`);
      if (coverage.level === "direct" || coverage.level === "indirect") {
        assert(
          coverage.references.length > 0,
          `${label} ${coverage.level} test coverage needs at least one reference.`,
        );
      }
      if (coverage.level === "none") {
        assert(
          coverage.references.length === 0,
          `${label} test coverage level none must not cite evidence.`,
        );
      }
      for (const reference of coverage.references ?? []) {
        const { file, symbol } = splitReference(reference);
        assert(exists(file), `${label} test reference does not exist: ${file}.`);
        assert(
          isCoverageEvidenceReference(file),
          `${label} test evidence must use tests/*.(test|spec).* or a repository check-* script: ${file}.`,
        );
        if (coverage.level === "direct") {
          assert(
            isAutomatedTestReference(file),
            `${label} direct test coverage must cite an automated test under tests/: ${file}.`,
          );
        }
        if (symbol && exists(file)) {
          assert(
            read(file).includes(symbol),
            `${label} test symbol ${symbol} is missing from ${file}.`,
          );
        }
      }
    }
  }

  // Source files and links: G1 every interactive file is cited or excluded, G2 no
  // stale exclusion, G4 no cited exclusion, G5 every interaction cites a
  // cataloged file, plus data-interaction ids in source.
  failures.push(...inspectSourceLinks({ files: scan.files, exclusions: sourceExclusions, interactions, registryPath }));

  // G6 desktop parity witness: the cited apps/desktop files must import the
  // interaction's control (scripts/lib/interaction-markers.mjs inspectDesktopReach).
  failures.push(...inspectDesktopReach({
    interactions,
    files: scan.files,
    exclusions: sourceExclusions,
    graph,
    registryPath,
  }));

  // The committed lock records the controls at the last acknowledgement. A
  // difference names what changed and the interactions to re-read.
  if (!exists(lockPath)) {
    failures.push(`Missing ${lockPath}. Rule: the interaction marker lock is committed so a changed control shows in review. Fix: run "npm run codegen" and commit ${LOCK_PATH}.`);
  } else {
    const lock = parseLock(read(lockPath));
    if (!lock) {
      failures.push(`${lockPath} is not an interaction marker lock (a JSON object with a "markers" array of "<file> <control>" strings). Fix: run "npm run codegen" and commit ${LOCK_PATH}.`);
    } else {
      const drift = describeLockDrift({ lock, files: scan.files, interactions, exclusions: sourceExclusions, lockPath: LOCK_PATH });
      failures.push(...drift);
      // Same controls, other bytes (order, spacing, header): the release preflight runs only this check, so it holds the generated form too.
      assert(
        drift.length > 0 || read(lockPath) === renderLock(scan.files),
        `${lockPath} lists the right controls but is not in its generated form (line order, spacing or header differ). Rule: the lock is written only by "npm run codegen". Fix: run "npm run codegen" and commit ${LOCK_PATH}.`,
      );
    }
  }

  for (const featureId of featureIds) {
    assert(coveredFeatureIds.has(featureId), `Feature ${featureId} has no interaction in ${registryPath}.`);
  }

  const journeyIds = [...read(journeyPath).matchAll(/^### (J\d{2})\b/gm)].map(
    (match) => match[1],
  );
  const knownJourneyIds = new Set(journeyIds);
  const coveredJourneyIds = new Set(interactions.flatMap((interaction) => interaction.journeys));
  for (const interaction of interactions) {
    for (const journey of interaction.journeys) {
      assert(
        knownJourneyIds.has(journey),
        `${interaction.id} references journey ${journey}, which is missing from ${journeyPath}.`,
      );
    }
  }
  for (const journeyId of journeyIds) {
    assert(
      coveredJourneyIds.has(journeyId),
      `${journeyId} has no interaction in ${registryPath}.`,
    );
  }

  const positiveEffectFixture = readJson(
    "tests/fixtures/governance/interaction-side-effect-positive.json",
  );
  const alteredEffectFixture = readJson(
    "tests/fixtures/governance/interaction-side-effect-altered.json",
  );
  if (positiveEffectFixture && alteredEffectFixture) {
    assert(
      inspectEffectChecks(positiveEffectFixture).issues.length === 0,
      "The positive interaction side-effect fixture must pass handler evidence checks.",
    );
    assert(
      inspectEffectChecks(alteredEffectFixture).issues.length > 0,
      "The deliberately altered interaction side-effect fixture must fail handler evidence checks.",
    );
  }

  return failures.length > 0 ? failed() : passed();

  function failed() {
    const lines = [`interactions:check failed with ${failures.length} issue(s):`, ...failures.map((failure) => `- ${failure}`)];
    return { status: 1, output: `${lines.join("\n")}\n` };
  }

  function passed() {
    const lines = [
      `interactions:check passed (${mechanicallyCheckedEntries.length} mechanically checked entries; ${humanReviewEntries.length} entries require human side-effect review).`,
    ];
    if (humanReviewEntries.length > 0) {
      lines.push("human review:");
      for (const entry of humanReviewEntries) {
        lines.push(`- ${entry.id}: ${entry.effects.join(", ")}`);
      }
    }
    return { status: 0, output: `${lines.join("\n")}\n` };
  }
}

function main() {
  const root = process.cwd();
  const { status, output } = checkInteractions({ root, ...parseArguments(process.argv.slice(2), root) });
  (status === 0 ? process.stdout : process.stderr).write(output);
  process.exitCode = status;
}

// Run only as the command; tests import checkInteractions(). Fails loudly when Node
// says this is the entry point but the paths disagree, so the gate never exits 0 unrun.
if (isCliEntry(import.meta)) main();
