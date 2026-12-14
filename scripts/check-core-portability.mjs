import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const allowedImports = new Set(["@js-temporal/polyfill", "ohash/crypto"]);
const forbiddenGlobals = new Set([
  "window", "document", "navigator", "localStorage", "sessionStorage",
  "Notification", "fetch", "process", "Buffer", "global", "globalThis",
  "require", "eval", "Function",
]);

/**
 * Ticket 408: the same rules for `packages/local-runtime` (`@cadence/local-runtime`), which may
 * also import `@cadence/core`. Its host supplies time, timers, randomness and I/O through ports,
 * so the timer, abort, crypto and random globals are forbidden there too.
 */
const LOCAL_RUNTIME_HELP =
  "The local runtime takes everything from its host through the ports in packages/local-runtime/src/ports.ts: " +
  "ClockPort for the time and timers, CryptoPort for ids, randomness and hashing, StorePort and HttpPort for I/O. " +
  "It may import only @cadence/core, @js-temporal/polyfill and its own files.";
export const PORTABILITY_PROFILES = {
  core: {
    label: "core",
    passed: "core:check passed (AST imports/globals and TypeScript without DOM or Node types).",
    allowsImport: (specifier) => allowedImports.has(specifier),
    forbiddenGlobals,
    forbiddenMembers: new Map(),
    help: "",
  },
  "local-runtime": {
    label: "local-runtime",
    passed: "core:check passed for packages/local-runtime (imports only @cadence/core and Temporal; no host globals).",
    allowsImport: (specifier) => specifier === "@js-temporal/polyfill" || specifier.startsWith("@cadence/core/"),
    forbiddenGlobals: new Set([...forbiddenGlobals, "setTimeout", "clearTimeout", "setInterval", "clearInterval",
      "queueMicrotask", "AbortController", "AbortSignal", "crypto", "XMLHttpRequest", "WebSocket"]),
    forbiddenMembers: new Map([["Math", new Set(["random"])]]),
    help: ` ${LOCAL_RUNTIME_HELP}`,
  },
};

// Date construction and parsing in core. A calendar date has no instant, and `Date` parses
// "YYYY-MM-DD" as UTC midnight, which is the previous day west of Greenwich.
const DATE_HELP =
  "Core must not build or parse a JavaScript Date. Use Temporal from @js-temporal/polyfill: " +
  "Temporal.PlainDate.from(\"YYYY-MM-DD\") for a calendar date, Temporal.Instant.from(iso) for an instant, " +
  "and the helpers in packages/core/src/resolvers/time.resolver.ts (localDateAt(instant, timezone), " +
  "todayIn(clock, timezone), localDayBounds(localDate, timezone), zonedInstant(localDate, wallTime, timezone)). " +
  "To format an instant, pass Intl.DateTimeFormat(...).format(instant.epochMilliseconds): it takes a number. " +
  "Take the current time as an injected instant or CadenceClock, never from the clock.";
// Host-locale reads (Ticket 401). Core runs in hosts whose default locale is the person's, so a bare
// localeCompare, toLocaleLowerCase or Intl constructor gives a different order, case fold or fingerprint
// in Lithuanian, Turkish or Danish.
const LOCALE_HELP =
  "Core must not read the host's default locale. Use the helpers in packages/core/src/text-order.ts: " +
  "compareCodePoints(left, right) for ids, timestamps, keys and anything that feeds a fingerprint, a stored " +
  "or synced order, or a database-order rule; compareDisplayText(left, right) for an order a person reads; " +
  "foldCase(value) for case-insensitive matching. Formatting must pass an explicit locale, such as \"en-US\".";
// Method name -> index of the locale argument that must be present and not `undefined`.
const LOCALE_METHODS = new Map([
  ["localeCompare", 1], ["toLocaleLowerCase", 0], ["toLocaleUpperCase", 0],
  ["toLocaleString", 0], ["toLocaleDateString", 0], ["toLocaleTimeString", 0],
]);
const INTL_CONSTRUCTORS = new Set([
  "Collator", "DateTimeFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat", "ListFormat",
  "DisplayNames", "Segmenter", "DurationFormat", "Locale",
]);

/**
 * Hits that existed when the rule was added (2026-12-03), as "path under the core root" -> count.
 * A file may not exceed its count, and the count must drop when a hit is removed.
 * Do not add entries: fix the new code instead.
 */
const DATE_BASELINE = new Map([
  // formatBriefingTime(value, timezone): `new Date(value)` then toLocaleTimeString in the briefing's
  // timezone, with "recently" for an unparseable value. Not a calendar-date parse. Left as is because
  // Temporal.Instant.from rejects strings Date accepts (no offset), so a swap could change saved-brief text.
  ["src/services/daily-brief-presentation.ts", 1],
]);

// TypeScript's own library declarations do not change within a process, so checks with the same
// compiler options parse and bind them once. The options are part of the key, as in TypeScript's document registry.
const librarySourceFiles = new Map();
function compilerHost(options) {
  const host = ts.createCompilerHost(options);
  const libraryDirectory = path.dirname(ts.getDefaultLibFilePath(options));
  const optionsKey = JSON.stringify({ ...options, configFilePath: undefined });
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    if (path.dirname(fileName) !== libraryDirectory) return getSourceFile(fileName, languageVersion, ...rest);
    const key = `${fileName}\0${JSON.stringify(languageVersion)}\0${optionsKey}`;
    if (!librarySourceFiles.has(key)) librarySourceFiles.set(key, getSourceFile(fileName, languageVersion, ...rest));
    return librarySourceFiles.get(key);
  };
  return host;
}

function missingLocale(argument) {
  return !argument || (ts.isIdentifier(argument) && argument.text === "undefined") ||
    argument.kind === ts.SyntaxKind.VoidExpression;
}

/** Returns a description of a call that falls back to the host's default locale, or null. */
function hostLocaleRead(node, source) {
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return null;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const name = callee.name.text;
  const args = node.arguments ?? [];
  if (ts.isCallExpression(node) && LOCALE_METHODS.has(name) && callee.expression.getText(source) !== "Intl") {
    return missingLocale(args[LOCALE_METHODS.get(name)]) ? `${name}(…) without a locale` : null;
  }
  if (callee.expression.getText(source) === "Intl" && INTL_CONSTRUCTORS.has(name) && missingLocale(args[0])) {
    return `Intl.${name}(…) without a locale`;
  }
  return null;
}

/**
 * Checks the core package at `coreRoot` (or, with the `local-runtime` profile, the local runtime).
 * Returns whether it passed and the message the CLI prints.
 */
export function checkCorePortability(coreRoot = "packages/core", profileName = "core") {
  const profile = PORTABILITY_PROFILES[profileName];
  if (!profile) throw new Error(`Unknown portability profile: ${profileName}`);
  const root = fs.realpathSync(path.resolve(coreRoot));
  const sourceRoot = path.join(root, "src");
  const failures = [];
  const dateHits = new Map();

  function insideSource(file) {
    const relative = path.relative(sourceRoot, file);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  }

  function inspectImport(specifier, file) {
    if (profile.allowsImport(specifier)) return;
    if (!specifier.startsWith(".")) {
      failures.push(`${file}: forbidden ${profile.label} import ${specifier}${profile.help}`);
      return;
    }
    const target = path.resolve(path.dirname(file), specifier);
    const resolved = [target, `${target}.ts`, `${target}.json`, path.join(target, "index.ts")]
      .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    if (!insideSource(target) || (resolved && !insideSource(fs.realpathSync(resolved)))) {
      failures.push(`${file}: ${profile.label} import escapes src: ${specifier}`);
    }
  }

  const configFile = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
  if (configFile.error) {
    failures.push(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  } else {
    const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
    if (!config.options.types || config.options.types.length ||
        !config.options.lib?.length || config.options.lib.some((lib) => !/^lib\.es\w*\.d\.ts$/i.test(lib))) {
      failures.push("Core must use only ES libraries and types: []; DOM and Node ambient types are forbidden.");
    }
    if (!config.options.strict || !config.options.noEmit || config.options.allowJs) {
      failures.push("Core requires strict, noEmit, and TypeScript source files.");
    }
    const sourceFiles = ts.sys.readDirectory(sourceRoot, [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
    if (!sourceFiles.length) failures.push("Core source files are missing.");
    for (const file of sourceFiles) {
      if (!file.endsWith(".ts") || !config.fileNames.includes(file) || !insideSource(fs.realpathSync(file))) {
        failures.push(`${file}: core source must be an included TypeScript file inside src.`);
      }
      const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      if (source.libReferenceDirectives.length || source.typeReferenceDirectives.length || source.referencedFiles.length) {
        failures.push(`${file}: ambient library/type references are forbidden in core.`);
      }
      function visit(node) {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
          inspectImport(node.moduleSpecifier.text, file);
        }
        if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
          inspectImport(node.argument.literal.text, file);
        }
        if (ts.isImportEqualsDeclaration(node)) failures.push(`${file}: require-style core imports are forbidden.`);
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          if (node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
            inspectImport(node.arguments[0].text, file);
          } else failures.push(`${file}: nonliteral dynamic import is forbidden in core.`);
        }
        if (ts.isIdentifier(node) && profile.forbiddenGlobals.has(node.text) && !isPropertyName(node)) {
          failures.push(`${file}: forbidden ${profile.label} global ${node.text}${profile.help}`);
        }
        if (ts.isPropertyAccessExpression(node) && profile.forbiddenMembers.get(node.expression.getText(source))?.has(node.name.text)) {
          failures.push(`${file}: forbidden ${profile.label} call ${node.expression.getText(source)}.${node.name.text}${profile.help}`);
        }
        const localeRead = hostLocaleRead(node, source);
        if (localeRead) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          failures.push(`${file}:${line}: ${localeRead} reads the host locale. ${LOCALE_HELP}`);
        }
        if (ts.isPropertyAccessExpression(node) &&
            ((node.expression.getText(source) === "Date" && node.name.text === "now") ||
             (node.expression.getText(source) === "Temporal" && node.name.text === "Now"))) {
          failures.push(`${file}: core clock reads must receive an injected instant.`);
        }
        if (ts.isNewExpression(node) && node.expression.getText(source) === "Date" && !node.arguments?.length) {
          failures.push(`${file}: core clock reads must receive an injected instant.`);
        }
        const dateUse =
          ts.isNewExpression(node) && node.expression.getText(source) === "Date" && node.arguments?.length ? "new Date(…)"
          : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
            node.expression.expression.getText(source) === "Date" &&
            ["parse", "UTC"].includes(node.expression.name.text) ? `Date.${node.expression.name.text}(…)`
          : null;
        if (dateUse) {
          const key = path.relative(root, file).split(path.sep).join("/");
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          dateHits.set(key, [...(dateHits.get(key) ?? []), `${file}:${line} ${dateUse}`]);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    for (const [key, hits] of dateHits) {
      const allowed = DATE_BASELINE.get(key) ?? 0;
      if (hits.length > allowed) {
        failures.push(
          `${hits.join(", ")}: ${DATE_HELP}` +
          (allowed ? ` (${key} has ${hits.length} uses; its baseline in scripts/check-core-portability.mjs allows ${allowed}.)` : ""),
        );
      }
    }
    for (const [key, allowed] of DATE_BASELINE) {
      const found = dateHits.get(key)?.length ?? 0;
      // Only the real core has baseline files; a --core-root fixture does not.
      if (found < allowed && fs.existsSync(path.join(root, key))) {
        failures.push(`${key}: has ${found} Date uses but DATE_BASELINE in scripts/check-core-portability.mjs says ${allowed}. Lower the number, or delete the entry at 0.`);
      }
    }
    const program = ts.createProgram(config.fileNames, config.options, compilerHost(config.options));
    const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
    for (const diagnostic of diagnostics) {
      failures.push(`${diagnostic.file?.fileName ?? "tsconfig"}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
    }
  }

  if (failures.length) {
    return { ok: false, message: `core:check failed:\n${[...new Set(failures)].map((message) => `- ${message}`).join("\n")}` };
  }
  return { ok: true, message: profile.passed };
}

/**
 * A property name (`value.crypto`, `{ crypto: … }`) is not a read of the global. Only the
 * local-runtime profile needs this: its extra names are also common property names.
 */
function isPropertyName(node) {
  const parent = node.parent;
  if (!parent) return false;
  return (ts.isPropertyAccessExpression(parent) && parent.name === node)
    || ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)
      || ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent) || ts.isGetAccessorDeclaration(parent)) && parent.name === node)
    || (ts.isBindingElement(parent) && parent.propertyName === node);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || !["--core-root", "--local-runtime-root"].includes(args[0]))) {
    throw new Error("Usage: node scripts/check-core-portability.mjs [--core-root path | --local-runtime-root path]");
  }
  // Without arguments: the core and the local runtime (Ticket 408).
  const checks = args[0] === "--core-root" ? [[args[1], "core"]]
    : args[0] === "--local-runtime-root" ? [[args[1], "local-runtime"]]
    : [["packages/core", "core"], ["packages/local-runtime", "local-runtime"]];
  let failed = false;
  for (const [root, profile] of checks) {
    const { ok, message } = checkCorePortability(root, profile);
    if (ok) console.log(message);
    else { console.error(message); failed = true; }
  }
  if (failed) process.exit(1);
}
