#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { validateHistory } from "../.agentic/security/history.mjs";
import { readBoundedJson } from "../.agentic/security/input.mjs";

const usage = `Usage:
  node scripts/security.mjs context --path <repo-relative-path> [--path ...] [--json]
  node scripts/security.mjs context --all [--json]
  node scripts/security.mjs record < audit-batch.json

Context reads private security history. Record appends evidence to existing issues.
Owners manage issues, dispositions and decisions. See docs/SECURITY_CONTEXT.md.`;

function request(alias, message) {
  const result = spawnSync("ssh", [
    "-T", "-oBatchMode=yes", "-oIdentitiesOnly=yes", "-oClearAllForwardings=yes",
    "-oForwardAgent=no", "-oControlPath=none", "-oStrictHostKeyChecking=yes",
    "-oConnectTimeout=8", "--", alias,
  ], {
    input: JSON.stringify(message),
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 40 * 1024 * 1024,
  });
  if (result.error || result.status === 255 || result.status === null) {
    throw new Error(`Cannot reach ${alias}. Check the SSH alias, host key and assigned identity. A timed-out recording can be retried unchanged.`);
  }
  if (result.status !== 0) {
    throw new Error(result.stderr.trim().slice(0, 500) || "Security history rejected the request.");
  }
  return JSON.parse(result.stdout);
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
  if (operation === "record" && !rest.length) {
    const batch = await readBoundedJson(process.stdin);
    return JSON.stringify(request("cadence-security-record", { op: "record", batch }));
  }
  if (operation !== "context") throw new Error(usage);
  const { values } = parseArgs({ args: rest, options: {
    path: { type: "string", multiple: true, default: [] },
    all: { type: "boolean" }, json: { type: "boolean" },
  } });
  if (Boolean(values.all) === Boolean(values.path.length)) throw new Error(usage);
  const history = validateHistory(request("cadence-security-read", { op: "context", paths: values.path }));
  return values.json ? JSON.stringify(history) : describe(history);
}

try {
  console.log(await main(process.argv.slice(2)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
