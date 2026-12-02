#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { validateAuditBatch, validateHistory, validatePaths } from "../.agentic/security/history.mjs";
import { MAX_HISTORY_BYTES, MAX_REQUEST_BYTES, readBoundedJson } from "../.agentic/security/input.mjs";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const usage = `Usage:
  node scripts/security.mjs context --path <repo-relative-path> [--path ...] [--json]
  node scripts/security.mjs context --all [--json]
  node scripts/security.mjs record < audit-batch.json
  node scripts/security.mjs validate < history.json

Context reads private security history. Record appends evidence to existing issues.
Owners manage issues, dispositions and decisions. See docs/SECURITY_CONTEXT.md.`;

function request(alias, message) {
  const input = JSON.stringify(message);
  if (Buffer.byteLength(input) > MAX_REQUEST_BYTES) throw new Error("Security request exceeds 1 MiB including its envelope.");
  const result = spawnSync("ssh", [
    "-T", "-oBatchMode=yes", "-oIdentitiesOnly=yes", "-oClearAllForwardings=yes",
    "-oForwardAgent=no", "-oControlPath=none", "-oStrictHostKeyChecking=yes",
    "-oConnectTimeout=8", "--", alias,
  ], {
    input,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 40 * 1024 * 1024,
  });
  if (result.error?.code === "ENOBUFS") throw new Error("Security history response exceeds the size limit.");
  if (result.error || result.status === 255 || result.status === null) {
    throw new Error(`Cannot reach ${alias}. Check the SSH alias, host key and assigned identity. A timed-out recording can be retried unchanged.`);
  }
  if (result.status !== 0) {
    throw new Error(result.stderr.trim().slice(0, 500) || "Security history rejected the request.");
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error("Invalid JSON response from the security broker.");
  }
}

function describe(history) {
  if (!history.issues.length) return "No matching issue in private security history.";
  const runs = new Map(history.runs.map((run) => [run.id, run]));
  const observations = new Map();
  for (const entry of history.observations) {
    if (!observations.has(entry.issueId)) observations.set(entry.issueId, []);
    observations.get(entry.issueId).push(entry);
  }
  return history.issues.map((issue) => {
    const lines = [`${issue.title} [${issue.id}, ${issue.status}]`, issue.control,
      `Authority: ${issue.authority}`, `Paths: ${issue.paths.join(", ")}`];
    if (issue.decision) lines.push(`Decision: ${issue.decision}`);
    for (const reference of issue.references) lines.push(`Reference: ${reference}`);
    for (const entry of observations.get(issue.id) ?? []) {
      const run = runs.get(entry.runId);
      const severity = entry.originalSeverity === entry.severity
        ? entry.severity : `${entry.originalSeverity} → ${entry.severity}`;
      lines.push("", `  ${entry.title} [${severity}, ${entry.verdict}]`,
        `  ${run.source} · ${run.observedAt} · ${run.id} · ${run.revision}`,
        `  Evidence: ${entry.evidence}`, `  Recommendation: ${entry.recommendation}`);
      if (entry.revalidationRunId) lines.push(`  Revalidation: ${entry.revalidationRunId}`);
    }
    return lines.join("\n");
  }).join("\n\n");
}

async function main(args) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return usage;
  const [operation, ...rest] = args;
  if (operation === "validate" && !rest.length) {
    validateHistory(await readBoundedJson(process.stdin, { maxBytes: MAX_HISTORY_BYTES }));
    return "Security history is valid.";
  }
  if (operation === "record" && !rest.length) {
    const batch = validateAuditBatch(await readBoundedJson(process.stdin));
    const reply = request("cadence-security-record", { op: "record", batch });
    if (typeof reply?.recorded !== "boolean" || typeof reply.revision !== "string" ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(reply.revision)) {
      throw new Error("Invalid recording acknowledgement. Retry the same batch.");
    }
    return JSON.stringify({ recorded: reply.recorded, revision: reply.revision });
  }
  if (operation !== "context") throw new Error(usage);
  const { values } = parseArgs({ args: rest, options: {
    path: { type: "string", multiple: true, default: [] },
    all: { type: "boolean" }, json: { type: "boolean" },
  } });
  if (Boolean(values.all) === Boolean(values.path.length)) throw new Error(usage);
  validatePaths(values.path);
  for (const path of values.path) {
    if (!existsSync(resolve(checkout, path))) console.error(`Path absent from this checkout: ${path}. Querying historical paths.`);
  }
  const history = validateHistory(request("cadence-security-read", { op: "context", paths: values.path }));
  return values.json ? JSON.stringify(history) : describe(history);
}

try {
  console.log(await main(process.argv.slice(2)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
