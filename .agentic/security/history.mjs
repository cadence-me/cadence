import { isDeepStrictEqual } from "node:util";

const severities = new Set(["critical", "high", "medium", "low", "info", "high-bug", "bug", "unknown"]);
const verdicts = new Set(["unreviewed", "true-positive", "false-positive", "fixed", "uncertain", "duplicate", "accepted-risk"]);
const statuses = new Set(["open", "in-progress", "resolved", "accepted-risk", "false-positive", "duplicate", "deferred"]);
const issueFields = ["id", "title", "paths", "control", "status", "authority", "references"];
const runFields = ["id", "source", "revision", "scope", "observedAt"];
const observationFields = ["id", "runId", "issueId", "title", "originalSeverity", "severity", "verdict", "evidence", "recommendation"];
const limits = { issues: 4096, runs: 4096, observations: 65536 };
const batchLimits = { runs: 64, observations: 1024 };

export class HistoryValidationError extends TypeError {}

function invalid(location, reason) {
  throw new HistoryValidationError(`${location}: ${reason}`);
}

function fields(value, location, required, optional = []) {
  if (value === null || typeof value !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    invalid(location, "expected a plain object");
  }
  for (const name of required) {
    if (!Object.hasOwn(value, name)) invalid(location, `missing field ${name}`);
  }
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) invalid(location, "unknown field");
  }
}

function list(value, location, maximum, minimum = 0) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    invalid(location, `expected an array with ${minimum} to ${maximum} entries`);
  }
}

function text(value, location, maximum) {
  if (typeof value !== "string" || !value.length || value.length > maximum || value.trim() !== value ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) {
    invalid(location, `expected single-line text of up to ${maximum} characters`);
  }
}

function id(value, location) {
  text(value, location, 192);
  if (!/^[a-z0-9](?:[a-z0-9._:-]*[a-z0-9])?$/i.test(value)) invalid(location, "invalid stable ID");
}

function choice(value, location, allowed) {
  if (!allowed.has(value)) invalid(location, "unsupported value");
}

function repoPath(value, location) {
  text(value, location, 1024);
  const parts = value.split("/");
  if (parts.at(-1) === "") parts.pop();
  if (value.startsWith("~") || /[\\:*?{}|<>"]|[!+@]\(/u.test(value) ||
      parts.some(part => !part || part === "." || part === "..")) {
    invalid(location, "expected a literal repository-relative path");
  }
  const isFrameworkRoute = value.startsWith("app/") || value.startsWith("apps/marketing/src/pages/");
  for (const part of parts) {
    if (!/[\[\]]/u.test(part)) continue;
    // Dynamic route names in the tracked Next.js and Astro trees are literal filenames.
    const routeSegment = /^(?:\[(?:\.\.\.)?[a-zA-Z_]\w*\]|\[\[\.\.\.[a-zA-Z_]\w*\]\])(?:\.[a-zA-Z0-9_-]+)*$/u;
    if (!isFrameworkRoute || !routeSegment.test(part)) invalid(location, "glob syntax is not allowed");
  }
}

function validateIssue(row, location) {
  fields(row, location, issueFields, ["decision"]);
  id(row.id, `${location}.id`);
  text(row.title, `${location}.title`, 384);
  text(row.control, `${location}.control`, 2048);
  choice(row.status, `${location}.status`, statuses);
  text(row.authority, `${location}.authority`, 256);
  if (Object.hasOwn(row, "decision")) text(row.decision, `${location}.decision`, 4096);
  list(row.paths, `${location}.paths`, 128, 1);
  for (const path of row.paths) repoPath(path, `${location}.paths`);
  list(row.references, `${location}.references`, 128);
  for (const ref of row.references) text(ref, `${location}.references`, 1024);
}

function validateRun(row, location) {
  fields(row, location, runFields);
  id(row.id, `${location}.id`);
  text(row.source, `${location}.source`, 256);
  text(row.scope, `${location}.scope`, 2048);
  if (typeof row.revision !== "string" || !/^[a-f\d]{40}$/i.test(row.revision) || row.revision.length !== 40) {
    invalid(`${location}.revision`, "expected a 40-hex Git revision");
  }
  text(row.observedAt, `${location}.observedAt`, 24);
  const isoUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
  const instant = Date.parse(row.observedAt);
  const canonical = row.observedAt.replace(/(T\d{2}:\d{2}:\d{2})Z$/, "$1.000Z");
  if (!isoUtc.test(row.observedAt) || !Number.isFinite(instant) || new Date(instant).toISOString() !== canonical) {
    invalid(`${location}.observedAt`, "expected an actual UTC date and time in ISO format");
  }
}

function validateObservation(row, location) {
  fields(row, location, observationFields, ["revalidationRunId"]);
  for (const key of ["id", "runId", "issueId"]) id(row[key], `${location}.${key}`);
  if (Object.hasOwn(row, "revalidationRunId")) id(row.revalidationRunId, `${location}.revalidationRunId`);
  text(row.title, `${location}.title`, 384);
  for (const key of ["originalSeverity", "severity"]) choice(row[key], `${location}.${key}`, severities);
  choice(row.verdict, `${location}.verdict`, verdicts);
  for (const key of ["evidence", "recommendation"]) text(row[key], `${location}.${key}`, 4096);
}

function validateRows(rows, name, check) {
  list(rows, name, limits[name]);
  const ids = new Set();
  for (const [index, row] of rows.entries()) {
    const location = `${name}[${index}]`;
    check(row, location);
    if (ids.has(row.id)) invalid(location, "duplicate ID");
    ids.add(row.id);
  }
  return ids;
}

/** Validate a complete version-1 history. Return that history or throw a TypeError. */
export function validateHistory(history) {
  fields(history, "history", ["version", "issues", "runs", "observations"]);
  if (history.version !== 1) invalid("history.version", "unsupported version");
  const issues = validateRows(history.issues, "issues", validateIssue);
  const runs = validateRows(history.runs, "runs", validateRun);
  validateRows(history.observations, "observations", validateObservation);
  validateReferences(history.observations, "observations", issues, runs);
  return history;
}

function validateReferences(observations, location, issues, runs) {
  for (const [index, row] of observations.entries()) {
    if (!issues.has(row.issueId)) invalid(`${location}[${index}].issueId`, "unknown issue");
    if (!runs.has(row.runId)) invalid(`${location}[${index}].runId`, "unknown run");
    if (row.revalidationRunId && !runs.has(row.revalidationRunId)) {
      invalid(`${location}[${index}].revalidationRunId`, "unknown revalidation run");
    }
  }
}

function* directoryPrefixes(path) {
  for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
    yield path.slice(0, slash);
  }
}

export function validatePaths(paths) {
  list(paths, "paths", 1024);
  for (const path of paths) repoPath(path, "paths");
}

/** Return issues whose literal path scopes intersect the query, with their observations and runs. */
export function contextForPaths(history, paths = []) {
  validateHistory(history);
  validatePaths(paths);
  if (!paths.length) return history;
  const selection = new Set();
  const ancestors = new Set();
  for (const query of paths) {
    const path = query.replace(/\/$/, "");
    selection.add(path);
    for (const directory of directoryPrefixes(path)) ancestors.add(directory);
  }
  function intersects(scope) {
    const path = scope.replace(/\/$/, "");
    if (selection.has(path) || ancestors.has(path)) return true;
    for (const directory of directoryPrefixes(path)) {
      if (selection.has(directory)) return true;
    }
    return false;
  }
  const issues = history.issues.filter(issue => issue.paths.some(intersects));
  const issueIds = new Set(issues.map(issue => issue.id));
  const observations = history.observations.filter(row => issueIds.has(row.issueId));
  const runIds = new Set(observations.map(row => row.runId));
  for (const row of observations) {
    if (row.revalidationRunId) runIds.add(row.revalidationRunId);
  }
  const runs = history.runs.filter(row => runIds.has(row.id));
  return { version: 1, issues, runs, observations };
}

export function validateAuditBatch(batch) {
  fields(batch, "audit", ["runs", "observations"]);
  for (const [name, check] of [["runs", validateRun], ["observations", validateObservation]]) {
    list(batch[name], `audit.${name}`, batchLimits[name]);
    for (const [index, row] of batch[name].entries()) check(row, `audit.${name}[${index}]`);
  }
  return batch;
}

function appendRows(existing, incoming, name) {
  if (!incoming.length) return existing;
  const known = new Map(existing.map(row => [row.id, row]));
  for (const [index, row] of incoming.entries()) {
    const location = `audit.${name}[${index}]`;
    const prior = known.get(row.id);
    if (prior && !isDeepStrictEqual({ ...prior }, { ...row })) invalid(location, "conflicting record with the same ID");
    known.set(row.id, prior ?? row);
  }
  if (known.size > limits[name]) invalid(`audit.${name}`, "private history full for this record type");
  return known.size === existing.length ? existing : Array.from(known.values());
}

/** Append immutable run and observation rows. Issue fields belong to the owner. */
export function appendAudit(history, batch) {
  validateHistory(history);
  validateAuditBatch(batch);
  const runs = appendRows(history.runs, batch.runs, "runs");
  const observations = appendRows(history.observations, batch.observations, "observations");
  if (runs === history.runs && observations === history.observations) return history;
  validateReferences(batch.observations, "audit.observations",
    new Set(history.issues.map(issue => issue.id)), new Set(runs.map(run => run.id)));
  return { ...history, runs, observations };
}
