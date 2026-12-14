import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN_ID = "20260729t200000z-abcdef123456";
const GET_REQUEST = "INT-SHELL-001 GET /timeline protected-document";
const SPIKE_RECOVERY_COMPARISON = "spike-recovery-comparison";
const CALIBRATION = "mixed-calibration-1";
const STATS = "smoke-1_stats.csv";
const HISTORY = "smoke-1_stats_history.csv";
const FAILURES = "smoke-1_failures.csv";
const EXCEPTIONS = "smoke-1_exceptions.csv";
const HTML = "smoke-1.html";
const FAILURE_HEADER = "Method,Name,Error,Occurrences,First Seen,Last Seen\n";
const HISTORY_TAIL = ",29,0,10,10,5,20,10\n";
const GIB = 1024 * 1024 * 1024;
const MAX_RSS = 4 * GIB;
const MUTATION_EVIDENCE_CAVEATS = [
  "Weights are initial product assumptions, not observed analytics.",
  "All provider sends target a loopback fake; Web Push is disabled.",
  "Results are local capacity evidence, not production capacity.",
];
const RAMP = ["ramp-10", "ramp-25", "ramp-50", "ramp-100"];
const SPIKE = ["spike-baseline-10", "spike-hold-100", "spike-recovery-10"];
const BREAKPOINT = ["breakpoint-10", "breakpoint-25", "breakpoint-50", "breakpoint-75", "breakpoint-100"];
const SUITE_STAGE_NAMES: Record<string, string[]> = {
  smoke: ["smoke-1"],
  baseline: [CALIBRATION, "mixed-baseline-5", "mixed-baseline-10"],
  ramp: [CALIBRATION, ...RAMP],
  spike: [CALIBRATION, ...SPIKE],
  soak: [CALIBRATION, ...RAMP, "soak-25"],
  breakpoint: [CALIBRATION, ...BREAKPOINT],
  timezone: ["timezone-changed-5"],
  contention: ["contention-1"],
  operator: [CALIBRATION, "operator-overlap-10"],
  full: [
    "smoke-1", CALIBRATION, "mixed-baseline-5", "mixed-baseline-10", ...RAMP, ...SPIKE, "soak-25",
    ...BREAKPOINT, "timezone-changed-5", "contention-1", "operator-overlap-10",
  ],
};

type Json = ReturnType<typeof JSON.parse>;

let evidenceModule: Json;
let readReportModule: Json;
let mutationReportModule: Json;
let interactionManifest: Json;
let root: string;
let fixtureCount = 0;
const baseModels = new Map<string, Json>();

beforeAll(async () => {
  // @ts-expect-error The evidence checker is a plain Node ESM module.
  evidenceModule = await import("../scripts/check-load-test-mutation-evidence.mjs");
  // @ts-expect-error The report helper is a plain Node ESM module.
  readReportModule = await import("../scripts/load-test-read-report.mjs");
  // @ts-expect-error The mutation helper is a plain Node ESM module.
  mutationReportModule = await import("../scripts/load-test-mutation-report.mjs");
  interactionManifest = JSON.parse(
    readFileSync(path.join(process.cwd(), "load-tests", "scenarios", "interaction-map.json"), "utf8"),
  );
  root = mkdtempSync(path.join(tmpdir(), "cadence-mutation-evidence-"));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

type Mutate = (m: Json) => void;
type Case = [RegExp, Mutate, string?];

const ALIASES: Record<string, string> = {
  decl: "declaration",
  sum: "summary",
  stage: "summary.stages.0",
  res: "summary.stages.0.resources",
  sample: "summary.stages.0.resources.resource_samples",
  after: "summary.integrity.after",
  due: "summary.integrity.after.duePastReminderNonReactivation",
  fake: "summary.fake_provider",
};
const locate = (m: Json, target: string): [Json, string] => {
  const [head, ...rest] = target.split(".");
  const keys = [...(ALIASES[head] ?? head).split("."), ...rest];
  const last = keys.pop()!;
  return [keys.reduce((node, key) => node[key], m), last];
};
const set = (target: string, value: unknown): Mutate => (m) => {
  const [node, key] = locate(m, target);
  node[key] = structuredClone(value);
};
const add = (target: string, delta = 1): Mutate => (m) => {
  const [node, key] = locate(m, target);
  node[key] += delta;
};
const del = (target: string): Mutate => (m) => {
  const [node, key] = locate(m, target);
  delete node[key];
};
const gate = (m: Json, name: string) => m.summary.gates.find((g: Json) => g.stage === name);
const soakStage = (m: Json) => m.summary.stages.find((s: Json) => s.stage === "soak-25");
const trimSamples = (start: number, count?: number): Mutate => (m) => {
  const resources = m.summary.stages[0].resources;
  if (count === undefined) resources.resource_samples.splice(start);
  else resources.resource_samples.splice(start, count);
  resources.samples = resources.resource_samples.length;
};
const artifact = (name: string, content: string): Mutate => (m) => setArtifact(m, name, content);
const replaceIn = (name: string, ...pairs: [string, string][]): Mutate => (m) =>
  setArtifact(m, name, pairs.reduce((text: string, [from, to]) => text.replace(from, to), m.files[name]));
const editRows = (name: string, edit: (rows: string[]) => void): Mutate => (m) => {
  const rows = m.files[name].trimEnd().split("\n");
  edit(rows);
  setArtifact(m, name, `${rows.join("\n")}\n`);
};
const editCell = (row: number, column: number, value: (rows: string[]) => string) =>
  editRows(HISTORY, (rows) => {
    const cells = rows[row].split(",");
    cells[column] = value(rows);
    rows[row] = cells.join(",");
  });
const getRequests = (get: number, aggregated: number) =>
  replaceIn(
    STATS,
    [`${GET_REQUEST},20,0,`, `${GET_REQUEST},${get},0,`],
    [",Aggregated,29,0,", `,Aggregated,${aggregated},0,`],
  );
const locustHtml = (body: string) =>
  `<!DOCTYPE html><html><head><title>Locust</title></head><body>Locust Test Report${body}</body></html>\n`;
const timedPost = () => mutationReportModule.REQUIRED_TIMED_MUTATION_REQUEST_NAMES[0];

const REJECTIONS: Record<string, Case[]> = {
  "canonical identities, cohorts, pacing, weights, ceilings, and request bounds": [
    [/declaration identity count.*11/i, set("decl.identity_count", 10), "operator"],
    [/summary cohort counts/i, add("sum.cohort_counts.typical_daily", -1), "baseline"],
    [/declaration task weights/i, set("decl.task_weights.timeline_read", 29)],
    [/summary think time seconds/i, set("sum.think_time_seconds.maximum", 4)],
    [/read weight percent/i, set("decl.read_weight_percent", 64)],
    [/request ceiling scope/i, add("sum.request_ceiling_scope.cumulative_supervised_requests")],
    [
      /abort thresholds.*canonical supervised mutation contract/i,
      set("decl.abort_thresholds.soak_rss_growth.maximum_sample_gap_seconds", 16),
    ],
  ],
  "producer-exact session renewals": [
    [/refreshed accounts.*operator-overlap-10/i, set("sum.session_renewals.1.refreshed_accounts", 10), "operator"],
    [
      /session renewal stage 1/i,
      (m) => m.summary.session_renewals.splice(0, 2, ...m.summary.session_renewals.slice(0, 2).reverse()),
      "baseline",
    ],
    [/contention sessions renewed/i, set("sum.session_renewals.0.contention_sessions_renewed", 0), "contention"],
  ],
  "internally reconciled integrity checkpoints": [
    [/integrity before row counts.*invalid schema/i, del("sum.integrity.before.rowCounts.categories")],
    [/integrity after total row count/i, add("after.totalRows")],
    [/reminder statuses.*reminder_deliveries/i, set("after.reminderStatuses.pending", 1)],
    [/cohort counts.*canonical declaration/i, add("after.cohorts.typical_daily", -1)],
    [/occurrences mutation delta/i, add("after.mutationDeltas.occurrences")],
    [/status-transition baseline event count/i, set("after.statusTransitionEvidence.baselineEventCount", 1)],
    [/active push subscription count/i, set("after.activePushSubscriptions", 1)],
    [
      /due-past reminder evidence.*invalid schema/i,
      del("sum.integrity.before.duePastReminderNonReactivation.exercised_occurrences"),
    ],
    [/clear events.*unique exercised occurrences/i, set("due.exercised_occurrences", 2)],
    [/cancelled due-past deliveries.*unique exercised occurrences/i, set("due.cancelled_deliveries", 0)],
    [/reactivation count must be zero/i, set("due.reactivated_deliveries", 1)],
    [
      /unique exercise evidence.*applicability/i,
      (m) => {
        for (const checkpoint of m.summary.integrity.checkpoints.slice(1)) {
          const due = checkpoint.duePastReminderNonReactivation;
          Object.assign(due, { exercised_occurrences: 0, clear_events: 0, cancelled_deliveries: 0 });
          Object.assign(checkpoint.reminderStatuses, { pending: 1, cancelled: 0 });
          Object.assign(checkpoint.cancellationReminderStatuses, { pending: 1, cancelled: 0 });
        }
      },
    ],
    [
      /due\/past reminder non-reactivation gate.*recomputed/i,
      (m) => {
        const dueGate = gate(m, "due-past-reminder-non-reactivation");
        dueGate.evidence = structuredClone(dueGate.evidence);
        delete dueGate.evidence.exercised_occurrences;
      },
    ],
  ],
  "recomputed timezone evidence": [
    [/timezone occurrence-preservation evidence/i, set("sum.timezone_occurrence_preservation", null), "timezone"],
    [
      /timezone verified occurrence count|timezone dynamic preservation gate.*recomputed/i,
      set("sum.timezone_occurrence_preservation.verified_occurrences", 1),
      "timezone",
    ],
    [
      /non-timezone.*null timezone/i,
      set("sum.timezone_occurrence_preservation", {
        captured_occurrences: 1, verified_occurrences: 1, violations: 0,
      }),
    ],
  ],
  "recomputed operator gates": [
    [/fake provider evidence.*invalid schema/i, del("fake.requests"), "operator"],
    [/occurrence-sync counts do not reconcile/i, set("fake.requests.0.result.synced", 0), "operator"],
    [/reminder-process operator request count/i, set("fake.reminder_request_count", 3), "operator"],
    [
      /final operator reminder replay claimed/i,
      (m) => Object.assign(m.summary.fake_provider.final_replay, { checked: 1, claimed: 1, cancelled: 1 }),
      "operator",
    ],
    [/operator isolation check count/i, set("fake.isolation_checks", 4), "operator"],
    [/response statuses.*accepted fake sends/i, set("fake.snapshot.response_statuses", { "202": 2 }), "operator"],
    [
      /operator provider reconciliation gate.*recomputed/i,
      (m) => {
        const checkpoint = m.summary.integrity.checkpoints.find((c: Json) => c.label === `after-${CALIBRATION}`);
        checkpoint.reminderStatuses.sent = 1;
        checkpoint.operatorReminderStatuses.sent = 1;
        checkpoint.rowCounts.reminder_deliveries += 1;
        checkpoint.totalRows += 1;
        checkpoint.mutationDeltas.reminders += 1;
      },
      "operator",
    ],
    [
      /provider reconciliation sent count/i,
      (m) => (gate(m, "operator-provider-reconciliation").evidence.reminder_process_totals.sent = 2),
      "operator",
    ],
  ],
  "stage metric, resource, duration, peak, and exit evidence": [
    [/stage smoke-1 metrics/i, del("stage.metrics")],
    [/resource evidence.*invalid schema/i, del("res.samples")],
    [/achieved duration.*bounded/i, set("stage.achieved_duration_seconds", 120)],
    [/active-user ceiling/i, set("stage.achieved_peak_users", 0)],
    [/Locust exit code.*0/i, set("stage.locust_exit_code", 1)],
  ],
  "runtime metadata, cohort mix, and numeric resource ceilings": [
    [
      /hardware runtime.*invalid schema/i,
      (m) => {
        delete m.declaration.runtime.hardware.cpu_model;
        delete m.summary.runtime.hardware.cpu_model;
      },
    ],
    [
      /cohort mix.*deterministic active-account allocation/i,
      (m) => (m.summary.stages[1].cohort_mix = { typical_daily: m.summary.stages[1].users }),
      "baseline",
    ],
    [/max_app_rss_bytes.*retained raw observations/i, set("res.max_app_rss_bytes", MAX_RSS + 1)],
    [/final_locust_rss_bytes.*retained raw observations/i, set("res.final_locust_rss_bytes", 101)],
    [/first_app_rss_bytes.*retained raw observations/i, set("res.first_app_rss_bytes", 0)],
    [/resource evidence.*invalid schema/i, del("res.max_locust_rss_bytes")],
  ],
  "exact, ordered, covered raw resource samples": [
    [/resource sample count.*raw observations/i, add("res.samples")],
    [/raw resource sample 0.*invalid schema/i, set("sample.0.extra", true)],
    [/elapsed milliseconds.*strictly increasing/i, set("sample.1.elapsed_milliseconds", 0)],
    [/maximum sampling gap/i, trimSamples(1, 3)],
    [/do not cover the stage start/i, trimSamples(0, 4)],
    [/do not cover the achieved stage end/i, trimSamples(-4)],
    [/host-load ratio.*logical CPU count/i, set("sample.0.host_load_per_logical_cpu", 0.25)],
    [/resource breaches.*independently recomputed/i, set("sample.1.locust_rss_bytes", null)],
    [/resource breaches.*independently recomputed/i, set("sample.1.app_rss_bytes", null)],
    [
      /resource breaches.*independently recomputed/i,
      (m) => {
        const resources = m.summary.stages[0].resources;
        for (const sample of resources.resource_samples) sample.app_rss_bytes = MAX_RSS + 1;
        for (const key of ["max", "first", "final"]) resources[`${key}_app_rss_bytes`] = MAX_RSS + 1;
      },
    ],
  ],
  "soak RSS windows recomputed from raw samples": [
    [
      /soak no-growth gate.*independently recomputed/i,
      (m) => (gate(m, "soak-no-growth").evidence.rss.baseline_window.median_bytes += 1),
      "soak",
    ],
    [
      /soak no-growth gate.*independently recomputed/i,
      (m) => {
        const resources = soakStage(m).resources;
        const terminalRss = 200 * 1024 * 1024;
        for (const sample of resources.resource_samples) {
          if (sample.elapsed_milliseconds >= 3_300_000) sample.app_rss_bytes = terminalRss;
        }
        resources.max_app_rss_bytes = terminalRss;
        resources.final_app_rss_bytes = terminalRss;
      },
      "soak",
    ],
    [
      /soak no-growth gate.*independently recomputed/i,
      (m) => {
        const resources = soakStage(m).resources;
        resources.resource_samples = resources.resource_samples.filter(
          ({ elapsed_milliseconds: ms }: Json) => ms < 300_000 || ms >= 600_000 || ms % 10_000 === 0,
        );
        resources.samples = resources.resource_samples.length;
      },
      "soak",
    ],
  ],
  "recomputed stats metrics and request mix": [
    [/named request\/failure totals.*Aggregated/i, replaceIn(STATS, [",Aggregated,29,0,", ",Aggregated,30,0,"])],
    [
      /duplicate method\/name row/i,
      (m) => {
        const rows = m.files[STATS].split("\n");
        rows.splice(2, 0, rows[1]);
        setArtifact(m, STATS, rows.join("\n"));
      },
    ],
    [/final request mix does not reconcile/i, set("sum.request_mix.reads_dominant", false), "baseline"],
    [
      /stable request names gate.*recomputed/i,
      (m) => delete gate(m, "stable-request-names").invalid_names,
      "baseline",
    ],
  ],
  "raw per-stage request and RPS ceilings": [
    [/reached the canonical per-stage request ceiling/i, getRequests(199991, 200000)],
    [
      /reached the canonical requests-per-second ceiling/i,
      replaceIn(HISTORY, [",Aggregated,0,0,", ",Aggregated,60,0,"]),
    ],
  ],
  "one-to-one mutation semantics for every successful POST": [
    [
      /semantic verification/i,
      (m) => setSemantic(m, {
        schema_version: "1.0.0", successful_submissions: {}, semantic_verifications: {}, pending_verifications: {},
      }),
    ],
    [
      /semantic verification/i,
      (m) => {
        const evidence = structuredClone(m.summary.stages[0].semantic_verifications);
        evidence.semantic_verifications[timedPost()] = 0;
        evidence.pending_verifications[timedPost()] = 1;
        setSemantic(m, evidence);
      },
    ],
  ],
  "history peak, duration, failures, and exceptions": [
    [
      /achieved peak users/i,
      (m) => setArtifact(m, HISTORY, m.files[HISTORY].replaceAll(",1,,Aggregated,", ",0,,Aggregated,")),
    ],
    [/duration does not reconcile/i, (m) => setArtifact(m, HISTORY, buildHistoryCsv(20, 1))],
    [
      /failure occurrences.*0.*received 1/i,
      (m) => setArtifact(m, FAILURES, `${FAILURE_HEADER}POST,${timedPost()},HTTP 409,1,1,1\n`),
    ],
    [/exception count.*1/i, artifact(EXCEPTIONS, "Count,Message,Traceback,Nodes\n1,boom,trace,worker\n")],
    [/history.*ahead of stats\.csv/i, replaceIn(HISTORY, [HISTORY_TAIL, ",30,0,10,10,5,20,10\n"])],
    [/ordered, nondecreasing aggregate evidence/i, replaceIn(HISTORY, [HISTORY_TAIL, ",9,0,10,10,5,20,10\n"])],
  ],
  "periodic cumulative history and Locust rolling Requests/s": [
    [/timestamps must be strictly increasing/i, editCell(3, 0, (rows) => rows[2].split(",")[0])],
    [/periodic-sample gap bound/i, editRows(HISTORY, (rows) => rows.splice(2, 1))],
    [/reported Requests\/s contradicts.*cumulative request counts/i, editCell(6, 4, () => "50")],
    [
      /requests-per-second ceiling.*independently derived/i,
      (m) => {
        getRequests(591, 600)(m);
        editRows(HISTORY, rewriteRollingHistory)(m);
      },
    ],
    [/bounded 5-second periodic-history freshness lag/i, getRequests(320, 329)],
  ],
  "canonical raw report headers and occurrence-counted 5xx": [
    [/failure CSV has an invalid canonical header/i, artifact(FAILURES, "Method,Name,Error\n")],
    [/exception CSV has an invalid canonical header/i, artifact(EXCEPTIONS, "Count,Message\n")],
    [
      /unexpected 5xx count.*0.*received 3/i,
      artifact(FAILURES, `${FAILURE_HEADER}GET,${GET_REQUEST},HTTP 503,3,1,2\n`),
    ],
  ],
  "capacity, cumulative usage, timed coverage, and spike recovery": [
    [/local-capacity.*do not reconcile/i, set("sum.local_capacity.highest_sustainable_local_users", 25), "ramp"],
    [/cumulative request usage/i, add("sum.cumulative_request_usage.locust_requests"), "baseline"],
    [/timed mutation coverage.*recomputed/i, (m) => (gate(m, "timed-mutation-coverage").covered = []), "full"],
    [
      /missing required gate.*spike-recovery-comparison/i,
      (m) => (m.summary.gates = m.summary.gates.filter((g: Json) => g.stage !== SPIKE_RECOVERY_COMPARISON)),
      "spike",
    ],
  ],
  "exact artifact inventories, digests, and retained content": [
    [/artifact inventory.*exactly/i, (m) => delete m.summary.stages[0].artifacts[HTML]],
    [/artifact inventory.*exactly/i, (m) => (m.summary.stages[0].artifacts["smoke-1_extra.csv"] = "0".repeat(64))],
    [/smoke-1\.html.*required/i, (m) => delete m.files[HTML]],
    [/digest does not match/i, (m) => (m.files[HTML] = "<html>changed</html>\n")],
    [/smoke-1\.html.*recognizable Locust HTML/i, artifact(HTML, " \n")],
    [/recognizable Locust HTML/i, artifact(HTML, "<!DOCTYPE html><html><body>arbitrary</body></html>\n")],
    [/orphan mutation stage artifact/i, (m) => (m.files["smoke-1_interrupted.partial"] = "partial\n")],
  ],
  "owner-only permissions and sanitization": [
    [/owner-only 0600 permissions/i, (m) => (m.post = (dir: string) => chmodSync(path.join(dir, HTML), 0o644))],
    [/directory.*0700 permissions/i, (m) => (m.post = (dir: string) => chmodSync(dir, 0o755))],
    [/private load-session material/i, artifact(HTML, locustHtml(" cadence-load-secret@example.invalid"))],
    ...[
      "550e8400-e29b-41d4-a716-446655440000",
      "/Users/alice/private/session.json",
      "cadence-load-fake-abcdefghijklmnop",
      "cadence-load-process-abcdefghijklmnop",
    ].map((needle): Case => [
      /private identifier, secret, or absolute local path|private load-session material/i,
      artifact(HTML, locustHtml(` ${needle}`)),
    ]),
  ],
  "parseable final records": [
    [/completion\.json.*required/i, (m) => delete m.completion],
    [
      /summary\.json.*valid JSON/i,
      (m) => (m.post = (dir: string) => writePrivateFile(path.join(dir, "summary.json"), '{"status":')),
    ],
  ],
  "producer-exact declaration, summary, and completion schemas": [
    [
      /legacy mutation run-evidence schema 1\.0\.0.*raw resource samples.*rerun/i,
      (m) => {
        for (const record of [m.declaration, m.summary, m.completion]) record.schema_version = "1.0.0";
      },
    ],
    [/declaration\.json.*invalid schema/i, set("decl.unexpected", true)],
    [/summary\.json.*invalid schema/i, del("sum.caveats")],
    [/completion\.json.*invalid schema/i, set("completion.extra", null)],
    [/timestamp.*canonical UTC ISO instant/i, set("decl.declared_at", "2026-02-31T20:00:00.000Z")],
    [/exact local-capacity caveats/i, set("sum.caveats.0", "changed")],
  ],
};

describe("Ticket 065 final mutation evidence checker", () => {
  it.each(Object.keys(SUITE_STAGE_NAMES))("accepts canonical, reconcilable evidence for the %s suite", (suite) => {
    expect(baseModel(suite).declaration.stages.map((stage: Json) => stage.name)).toEqual(SUITE_STAGE_NAMES[suite]);
    expect(check(suite)).toEqual({
      run_id: RUN_ID, suite, completed_stage_count: SUITE_STAGE_NAMES[suite].length, skipped_stage_count: 0,
    });
  });

  it("derives deterministic cohort mix from each stage identity offset", () => {
    const plan = evidenceModule.canonicalMutationSuitePlan("full");
    const timezone = plan.stages.find((stage: Json) => stage.group === "timezone_changed");
    expect(timezone.identityOffset).toBe(plan.identityCount - timezone.users);
    expect(baseModel("full").summary.stages.find((s: Json) => s.group === "timezone_changed").cohort_mix).toEqual(
      activeCohortMix(timezone, plan.cohortAllocation),
    );
  });

  it("rejects the formerly accepted truncated and arbitrary full declaration", () => {
    const kept = new Set([
      ...RAMP, "timezone-changed-5", "operator-overlap-10", "breakpoint-10", "breakpoint-25", "breakpoint-50",
      "spike-hold-100", "spike-recovery-10",
    ]);
    const truncate: Mutate = (m) => {
      m.declaration.stages = m.declaration.stages
        .filter((stage: Json) => kept.has(stage.name))
        .map((stage: Json) => ({ ...stage, spawnRate: 10, durationSeconds: 60 }));
    };
    expect(() => check("full", truncate)).toThrow(/canonical full suite exactly/i);
  });

  it.each([
    ["name", "smoke-altered"], ["group", "ramp"], ["profile", "ramp"], ["workload", "contention"], ["users", 2],
    ["spawnRate", 2], ["durationSeconds", 181], ["sessionRenewalStrategy", "password_sign_in"],
    ["renewContentionSessions", true], ["operatorOverlap", true], ["integrityCheckpoint", false],
    ["identityOffset", 1],
  ])("rejects a noncanonical stage %s", (field, value) => {
    expect(() => check("smoke", set(`decl.stages.0.${field}`, value))).toThrow(/canonical smoke suite exactly/i);
  });

  it("builds one producer-exact session renewal and integrity checkpoint per completed stage", () => {
    const { integrity } = baseModel("baseline").summary;
    expect(integrity.checkpoints.map((c: Json) => c.label)).toEqual([
      "before", `after-${CALIBRATION}`, "after-mixed-baseline-10",
    ]);
    expect(integrity.after).toEqual(integrity.checkpoints.at(-1));
    expect(baseModel("operator").summary.session_renewals.at(-1)).toMatchObject({
      before_stage: "operator-overlap-10",
      refreshed_accounts: 11,
      contention_sessions_renewed: 0,
      renewal_strategies: { refresh: 11, password_sign_in: 0, password_sign_in_fallback: 0 },
    });
  });

  it.each([
    ["repeated due-past clear events", set("due.clear_events", 2)],
    ["periodic history lagging stats.csv", replaceIn(HISTORY, [HISTORY_TAIL, ",28,0,10,10,5,20,10\n"])],
  ])("accepts %s", (_, mutate) => {
    expect(() => check("smoke", mutate)).not.toThrow();
  });

  for (const [group, cases] of Object.entries(REJECTIONS)) {
    it.each(cases)(`rejects ${group}: %s`, (pattern, mutate, suite = "smoke") => {
      expect(() => check(suite, mutate)).toThrow(pattern);
    });
  }

  it("requires one exact run-id argument", () => {
    expect(evidenceModule.parseMutationEvidenceArgs(["--run-id", RUN_ID])).toEqual({ runId: RUN_ID });
    expect(() => evidenceModule.parseMutationEvidenceArgs([])).toThrow(/--run-id/i);
    expect(() => evidenceModule.parseMutationEvidenceArgs(["--run-id", "../../outside"])).toThrow(/run id/i);
  });
});

function baseModel(suite: string) {
  if (!baseModels.has(suite)) baseModels.set(suite, buildModel(suite));
  return baseModels.get(suite);
}

function check(suite: string, mutate?: Mutate) {
  const m = structuredClone(baseModel(suite));
  mutate?.(m);
  const runsRoot = path.join(root, String(fixtureCount++), ".runs");
  const dir = path.join(runsRoot, RUN_ID);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const [name, content] of Object.entries<string>(m.files)) writePrivateFile(path.join(dir, name), content);
  for (const record of ["declaration", "summary", "completion"]) {
    if (m[record]) writePrivateFile(path.join(dir, `${record}.json`), `${JSON.stringify(m[record], null, 2)}\n`);
  }
  m.post?.(dir);
  return evidenceModule.validateMutationEvidenceDirectory({ runId: RUN_ID, runsRoot });
}

function setArtifact(m: Json, name: string, content: string) {
  m.files[name] = content;
  m.summary.stages[0].artifacts[name] = sha256(content);
}

function setSemantic(m: Json, evidence: Json) {
  m.summary.stages[0].semantic_verifications = evidence;
  setArtifact(m, "smoke-1_semantic-verifications.json", `${JSON.stringify(evidence, null, 2)}\n`);
}

function rewriteRollingHistory(rows: string[]) {
  const header = rows[0].split(",");
  const ts = header.indexOf("Timestamp");
  const req = header.indexOf("Total Request Count");
  const data = rows.slice(1).map((row) => row.split(","));
  for (const row of data) {
    const elapsed = Number(row[ts]) - 1_000;
    row[req] = elapsed < 10 ? "0" : String(Math.min(600, 300 + Math.floor((300 * (elapsed - 10)) / 170)));
  }
  data.forEach((current, index) => {
    const latestAtOrBefore = (target: number) =>
      data.slice(0, index).findLast((previous) => Number(previous[ts]) <= target);
    const recent = latestAtOrBefore(Number(current[ts]) - 2);
    const older = latestAtOrBefore(Number(current[ts]) - 12);
    current[4] = recent && older
      ? String((Number(recent[req]) - Number(older[req])) / (Number(recent[ts]) - Number(older[ts])))
      : "0";
  });
  rows.splice(1, data.length, ...data.map((row) => row.join(",")));
}

function buildModel(suite: string) {
  const plan = evidenceModule.canonicalMutationSuitePlan(suite);
  const files: Record<string, string> = {};
  const stages: Json[] = plan.stages.map((stage: Json) => createStageResult(files, stage, plan.cohortAllocation));
  const byName = (name: string) => stages.find((stage) => stage.stage === name);
  const byGroup = (group: string) => stages.find((stage) => stage.group === group);
  const operatorRequired = Boolean(byGroup("operator_overlap"));
  const operatorIndex = stages.findIndex((stage) => stage.group === "operator_overlap");
  const nonContention = stages.filter((stage) => stage.group !== "contention");
  const statusCount = nonContention.length * mutationReportModule.STATUS_TRANSITION_REQUEST_NAMES.length;
  const exercised = byName("smoke-1") || byName(CALIBRATION) ? 1 : 0;
  const dueEvidence = {
    tracked_occurrences: 1, tracked_deliveries: 1, exercised_occurrences: exercised, clear_events: exercised,
    unresolved_occurrences: 1, cancelled_deliveries: exercised, reactivated_deliveries: 0,
  };
  const checkpoint = (label: string, statusEvents: number, operatorSent: number, due: Json) =>
    createIntegrityCheckpoint(label, plan, statusEvents, operatorSent, due);
  const before = checkpoint("before", 0, 0, {
    ...dueEvidence, exercised_occurrences: 0, clear_events: 0, cancelled_deliveries: 0,
  });
  const stageCheckpoints = stages.flatMap((stage, index) => {
    if (!stage.declaration.integrityCheckpoint) return [];
    const sent = operatorRequired && index >= operatorIndex ? 1 : 0;
    return [checkpoint(`after-${stage.stage}`, statusCount, sent, dueEvidence)];
  });
  const checkpoints = [
    before,
    ...(stageCheckpoints.length
      ? stageCheckpoints
      : [checkpoint("after", statusCount, Number(operatorRequired), dueEvidence)]),
  ];
  const after = checkpoints[checkpoints.length - 1];
  const primaryGates = stages.map((stage) => createPrimaryStageGate(stage, stages));
  const gates: Json[] = [...primaryGates];
  if (suite === "spike" || suite === "full") {
    const recovery = readReportModule.evaluateRecoveryGate({
      baseline: byName("spike-baseline-10").metrics, recovery: byName("spike-recovery-10").metrics,
    });
    gates.push({ ...recovery, stage: SPIKE_RECOVERY_COMPARISON });
  }
  const representative = stages.filter((stage) => stage.group !== "mixed_calibration");
  const representativeMetrics = aggregateSequentialMetrics(representative);
  const requestsByName = representativeMetrics.requests_by_name;
  gates.push({
    stage: "stable-request-names",
    ...mutationReportModule.evaluateStableRequestNameGate({ requestsByName, interactionManifest }),
  });
  for (const { stage, workload, metrics } of representative) {
    if (workload === "mixed") {
      gates.push({ stage: `${stage}-request-mix`, ...mutationReportModule.evaluateRequestMixGate(metrics) });
    }
  }
  if (suite === "full") {
    const semanticVerifications = aggregateSemanticEvidence(representative).semantic_verifications;
    gates.push({
      stage: "timed-mutation-coverage",
      ...mutationReportModule.evaluateTimedMutationCoverage({ requestsByName, semanticVerifications }),
    });
  }
  gates.push({
    stage: "status-event-correlation",
    ...mutationReportModule.evaluateStatusEventCorrelation({
      requestsByName: nonContention.flatMap((stage) => stage.metrics.requests_by_name),
      statusEventDelta: statusCount,
      statusTransitionEvidence: after.statusTransitionEvidence,
      requireAppended: suite === "full",
    }),
  });
  gates.push({
    stage: "due-past-reminder-non-reactivation",
    ...mutationReportModule.evaluateDuePastReminderNonReactivation({
      evidence: dueEvidence,
      requireExercised: plan.stages.some((stage: Json) => stage.name === "smoke-1" || stage.name === CALIBRATION),
    }),
  });
  const timezoneEvidence = { captured_occurrences: 2, verified_occurrences: 2, violations: 0 };
  const timezoneRequired = Boolean(byGroup("timezone_changed"));
  if (timezoneRequired) {
    gates.push({
      stage: "timezone-dynamic-preservation",
      ...mutationReportModule.evaluateTimezoneDynamicOccurrencePreservation(timezoneEvidence),
    });
  }
  for (const c of checkpoints) {
    gates.push({ stage: `integrity-${c.label}`, ...mutationReportModule.evaluateMutationIntegrityGate(c) });
  }
  const soak = byGroup("soak");
  const ramp = stages.filter((stage) => stage.group === "ramp").sort((a, b) => b.users - a.users)[0];
  const passed = { passed: true, failures: [] };
  if (soak) {
    gates.push({
      stage: `${soak.stage}-ramp-headroom`, ...passed, basis: "passing_ramp_plateau", soak_users: soak.users,
      supporting_ramp_stage: ramp.stage, supporting_ramp_users: ramp.users,
    });
    gates.push({
      stage: "soak-no-growth",
      ...mutationReportModule.evaluateSoakNoGrowthGate({
        resourceSamples: soak.resources.resource_samples,
        declaredDurationSeconds: soak.duration_seconds,
        firstResource: { databaseConnections: 5 },
        finalResource: { databaseConnections: 5 },
        failureHalves: soak.failure_halves,
      }),
    });
  }
  gates.push({
    stage: "soak-plateau-provenance", ...passed,
    ...(soak
      ? { basis: "passing_plateau", soak_users: [soak.users], boundary_stage: ramp.stage,
          boundary_users: ramp.users }
      : { basis: "not_applicable", soak_users: [], boundary_stage: null, boundary_users: null }),
  });
  if (operatorRequired) {
    gates.push({
      stage: "operator-provider-reconciliation", ...passed,
      evidence: {
        operator_requests: 3, fake_provider_accepted: 1,
        reminder_process_totals: { sent: 1, failed: 0, cancelled: 0 },
      },
    });
    gates.push({
      stage: "operator-isolation-and-causal-repair", ...passed,
      evidence: {
        operator_requests: 3, isolation_checks: 5, isolated_accounts: plan.identityCount,
        prepared_occurrence_sync_accounts: 1, verified_fresh_occurrence_sync_accounts: 1,
        causal_occurrence_repair_proofs: 1,
      },
    });
  }
  const operatorRequests = operatorRequired ? 3 : 0;
  const locustRequests = stages.reduce((total, stage) => total + stage.metrics.requests, 0);
  const runtime = {
    source: { commit: "a".repeat(40), working_tree_dirty: true },
    hardware: {
      platform: "darwin", release: "test-release", architecture: "arm64", cpu_model: "test cpu",
      logical_cpu_count: 8, memory_bytes: 16 * GIB,
    },
    runtime: {
      node: "v22.0.0", next: "16.0.0", python: "Python 3.13.0", locust: "locust 2.43.3", docker: "28.0.0",
      supabase_cli: "2.0.0",
    },
    application: {
      target_classification: "local", base_url: "http://127.0.0.1:3100",
      next_mode: "production persistent Node process", supabase_mode: "project-local CLI Docker stack",
      provider_mode: "loopback fake Sequenzy only", web_push_enabled: false,
      interpretation: "Local persistent-Node mutation evidence only; not hosted or production capacity.",
    },
  };
  const requestCeilingScope = {
    maximum_requests: "per Locust stage", cumulative_supervised_requests: plan.cumulativeRequestCeiling,
    cumulative_includes_operator_requests: true,
  };
  const resourceCeilings = {
    max_host_load_per_logical_cpu: 2, min_available_memory_bytes: 512 * 1024 * 1024,
    max_app_rss_bytes: MAX_RSS, max_locust_rss_bytes: MAX_RSS,
  };
  const abortThresholds = {
    unexpected_request_failure_ratio_percent: "less than 0.5",
    unexpected_5xx_ratio: plan.ceilings.unexpected_5xx_ratio,
    unexpected_5xx_window_seconds: plan.ceilings.unexpected_5xx_window_seconds,
    unexpected_5xx_consecutive_windows: plan.ceilings.unexpected_5xx_consecutive_windows,
    repeated_database_refusals: 3,
    soak_rss_growth: {
      sampling_interval_seconds: 5, baseline_window_start_seconds: 300, baseline_window_end_seconds: 600,
      terminal_window_duration_seconds: 300, minimum_valid_samples_per_window: 50,
      maximum_boundary_offset_seconds: 15, maximum_sample_gap_seconds: 15,
      maximum_growth_bytes: 128 * 1024 * 1024, maximum_growth_ratio: 0.25,
    },
    cross_owner_or_real_provider_attempt: "immediate", false_fresh_or_integrity_failure: "at checkpoint",
    per_stage_request_runtime_user_rps_ceiling: "immediate",
    cumulative_suite_request_ceiling: "after each bounded stage",
  };
  const cleanup = {
    runId: RUN_ID, dryRun: false, matchedUsers: plan.identityCount, deletedUsers: plan.identityCount,
    residualProductRows: 0,
  };
  const artifactInspection = {
    status: "passed", completed_stage_count: stages.length, expected_stage_artifact_count: stages.length * 6,
    retained_stage_artifact_count: stages.length * 6, orphan_stage_artifact_count: 0,
  };
  const sends = operatorRequired ? 1 : 0;
  const fakeProvider: Json = {
    snapshot: {
      schema_version: "1.0.0", target_classification: "local", provider: "fake_sequenzy", requests_total: sends,
      accepted: sends, rejected: 0, unique_delivery_fingerprints: sends, duplicate_send_attempts: 0,
      web_push_attempts: 0, rejection_reasons: {}, response_statuses: operatorRequired ? { "202": 1 } : {},
    },
    operator_required: operatorRequired,
  };
  if (operatorRequired) {
    const replay = { checked: 0, claimed: 0, skipped: 0, sent: 0, failed: 0, cancelled: 0 };
    const request = (name: string, result: unknown) => ({ name, status: 200, duration_ms: 10, result });
    const reminder = "SYS-REMINDER-001 POST /api/reminders/process operator";
    Object.assign(fakeProvider, {
      isolation_checks: 5, occurrence_sync_prepared_accounts: 1, occurrence_sync_verified_fresh_accounts: 1,
      occurrence_sync_causal_repair_proofs: 1, occurrence_request_count: 1, reminder_request_count: 2,
      final_replay: replay,
      requests: [
        request("SYS-OCCURRENCE-001 POST /api/occurrences/sync operator", {
          checked: 1, synced: 1, skipped: 0, failed: 0,
        }),
        request(reminder, { checked: 1, claimed: 1, skipped: 0, sent: 1, failed: 0, cancelled: 0 }),
        request(reminder, replay),
      ],
    });
  }
  const clone = structuredClone;
  const shared = { schema_version: "1.1.0", run_id: RUN_ID, suite };
  const planShape = () => ({
    identity_count: plan.identityCount, cohort_counts: clone(plan.cohortCounts),
    contention_pair_count: plan.contentionPairCount,
  });
  const declaration = {
    ...shared, declared_at: "2026-07-29T20:00:00.000Z", workload_classification: "mutation", ...planShape(),
    stages: clone(plan.stages), task_weights: clone(plan.taskWeights), read_task_keys: [...plan.readTaskKeys],
    think_time_seconds: clone(plan.thinkTimeSeconds), read_weight_percent: plan.readWeightPercent,
    ceilings: clone(plan.ceilings), request_ceiling_scope: clone(requestCeilingScope),
    resource_ceilings: clone(resourceCeilings), abort_thresholds: abortThresholds, runtime,
    caveats: [...MUTATION_EVIDENCE_CAVEATS],
  };
  const summary = {
    ...shared, status: "passed", workload_classification: "mutation", ...planShape(),
    task_weights: clone(plan.taskWeights), think_time_seconds: clone(plan.thinkTimeSeconds), stages,
    skipped_stages: [], session_renewals: stages.map(createSessionRenewal), gates,
    integrity: { before, after, checkpoints }, fake_provider: fakeProvider,
    timezone_occurrence_preservation: timezoneRequired ? timezoneEvidence : null,
    request_mix: mutationReportModule.summarizeRequestMix(representativeMetrics),
    local_capacity: buildLocalCapacity(stages, primaryGates), rls_smoke: "passed", cleanup: clone(cleanup),
    runtime,
    ceilings: clone(plan.ceilings), request_ceiling_scope: clone(requestCeilingScope),
    cumulative_request_usage: {
      locust_requests: locustRequests, operator_requests: operatorRequests,
      total_requests: locustRequests + operatorRequests, ceiling: plan.cumulativeRequestCeiling, reached: false,
    },
    resource_ceilings: clone(resourceCeilings), artifact_inspection: clone(artifactInspection),
    caveats: [...MUTATION_EVIDENCE_CAVEATS], failure: null, inspection_failures: [],
  };
  const completion = {
    ...shared, status: "passed", completed_stage_count: stages.length,
    artifact_inspection: clone(artifactInspection), cleanup: clone(cleanup), failure: null,
  };
  return { files, declaration, summary, completion };
}

function createStageResult(files: Record<string, string>, declaration: Json, cohortAllocation: string[]) {
  const { name, durationSeconds, users } = declaration;
  const statsCsv = buildStatsCsv(durationSeconds);
  const parsedMetrics = readReportModule.parseLocustStatsCsv(statsCsv);
  const timed: string[] = mutationReportModule.REQUIRED_TIMED_MUTATION_REQUEST_NAMES;
  const counts = (count: number) => Object.fromEntries(timed.map((request) => [request, count]));
  const semanticVerifications = {
    schema_version: "1.0.0", successful_submissions: counts(1), semantic_verifications: counts(1),
    pending_verifications: counts(0),
  };
  const artifacts: Record<string, string> = {};
  for (const [file, content] of Object.entries({
    [`${name}.html`]: locustHtml(`: ${name}`),
    [`${name}_exceptions.csv`]: "Count,Message,Traceback,Nodes\n",
    [`${name}_failures.csv`]: FAILURE_HEADER,
    [`${name}_semantic-verifications.json`]: `${JSON.stringify(semanticVerifications, null, 2)}\n`,
    [`${name}_stats.csv`]: statsCsv,
    [`${name}_stats_history.csv`]: buildHistoryCsv(durationSeconds, users),
  })) {
    files[file] = content;
    artifacts[file] = sha256(content);
  }
  const resourceSamples = Array.from({ length: Math.floor(durationSeconds / 5) + 1 }, (_, index) => ({
    elapsed_milliseconds: index * 5_000, host_load_1m: 1, host_load_per_logical_cpu: 0.125,
    available_memory_bytes: GIB, app_rss_bytes: 100,
    locust_rss_bytes: index * 5_000 === durationSeconds * 1_000 ? null : 100,
  }));
  return {
    stage: name, group: declaration.group, profile: declaration.profile, workload: declaration.workload, users,
    spawn_rate: declaration.spawnRate, duration_seconds: durationSeconds,
    achieved_duration_seconds: durationSeconds, achieved_peak_users: users,
    cohort_mix: activeCohortMix(declaration, cohortAllocation),
    metrics: { ...parsedMetrics, request_mix: mutationReportModule.summarizeRequestMix(parsedMetrics) },
    failure_halves: { first: { requests: 14, failures: 0 }, second: { requests: 15, failures: 0 } },
    unexpected_5xx: 0,
    exception_count: 0,
    semantic_verifications: semanticVerifications,
    resources: {
      samples: resourceSamples.length, max_host_load_1m: 1, max_host_load_per_logical_cpu: 0.125,
      min_available_memory_bytes: GIB, max_app_rss_bytes: 100, max_locust_rss_bytes: 100,
      first_app_rss_bytes: 100, final_app_rss_bytes: 100, first_locust_rss_bytes: 100, final_locust_rss_bytes: 100,
      resource_samples: resourceSamples, breaches: [],
    },
    locust_exit_code: 0,
    artifacts,
    declaration,
  };
}

function createPrimaryStageGate(stage: Json, stages: Json[]) {
  const calibration = stages.find((candidate) => candidate.stage === CALIBRATION);
  const comparable = ["mixed_baseline", "ramp", "spike", "soak", "breakpoint", "operator_overlap"];
  const usesCalibration = stage.workload === "mixed" && comparable.includes(String(stage.group));
  const raw = readReportModule.evaluateStageGates({
    stage: stage.stage,
    metrics: stage.metrics,
    warmBaselineP95: usesCalibration ? calibration.metrics.latency_ms.p95 : undefined,
    unexpected5xx: stage.unexpected_5xx,
    exceptionCount: stage.exception_count,
    resourceBreaches: stage.resources.breaches,
    declaredDurationSeconds: stage.duration_seconds,
    achievedDurationSeconds: stage.achieved_duration_seconds,
    declaredUsers: stage.users,
    achievedPeakUsers: stage.achieved_peak_users,
  });
  const semantic = mutationReportModule.evaluateSemanticVerificationGate({
    requestsByName: stage.metrics.requests_by_name, evidence: stage.semantic_verifications,
  });
  const gate: Json = {
    ...raw, passed: true, failures: [], semantic_verification: semantic, plateau_passed: true,
    expected_terminal: false,
  };
  if (stage.group === "spike") gate.expected_stress = false;
  const reference = { stage: CALIBRATION, label: "calibrated representative mixed warm baseline" };
  if (stage.stage === CALIBRATION) {
    gate.latency_reference = { role: "established", ...reference, p95_ms: stage.metrics.latency_ms.p95 };
  } else if (usesCalibration) {
    gate.latency_reference = { role: "applied", ...reference, p95_ms: calibration.metrics.latency_ms.p95 };
  }
  return gate;
}

function activeCohortMix(stage: Json, cohortAllocation: string[]) {
  const offset = stage.identityOffset;
  const active = stage.workload === "contention"
    ? [cohortAllocation[offset], cohortAllocation[offset]]
    : cohortAllocation.slice(offset, offset + stage.users);
  const counts: Record<string, number> = {};
  for (const cohort of active) counts[cohort] = (counts[cohort] ?? 0) + 1;
  return counts;
}

function createSessionRenewal(stage: Json) {
  const contention = stage.workload === "contention";
  const refreshedAccounts = contention ? 1 : stage.users + Number(stage.declaration.operatorOverlap);
  const total = refreshedAccounts + (contention ? 1 : 0);
  const password = stage.declaration.sessionRenewalStrategy === "password_sign_in";
  return {
    before_stage: stage.stage,
    refreshed_accounts: refreshedAccounts,
    renewal_strategy: stage.declaration.sessionRenewalStrategy,
    contention_sessions_renewed: contention ? 1 : 0,
    renewal_strategies: {
      refresh: password ? 0 : total, password_sign_in: password ? total : 0, password_sign_in_fallback: 0,
    },
  };
}

function createIntegrityCheckpoint(label: string, plan: Json, statusEvents: number, sent: number, due: Json) {
  const occurrences = Math.max(statusEvents, due.tracked_occurrences);
  const pending = due.tracked_deliveries - due.cancelled_deliveries;
  const cancelled = due.cancelled_deliveries;
  const zeroes = (keys: string) => Object.fromEntries(keys.split(" ").map((key) => [key, 0]));
  const rowCounts = {
    profiles: plan.identityCount,
    ...zeroes("categories behaviors behavior_definition_events behavior_schedules behavior_schedule_slots"),
    occurrences,
    reminder_deliveries: due.tracked_deliveries + sent,
    push_subscriptions: 0,
    occurrence_status_events: statusEvents,
    ...zeroes("occurrence_sync_state behaviorlog_import_runs behaviorlog_import_record_mappings"),
    ...zeroes("imported_notes imported_interventions"),
  };
  const emptyStatuses = { pending: 0, processing: 0, sent: 0, failed: 0, cancelled: 0 };
  return {
    label, runId: RUN_ID, checkedAccounts: plan.identityCount, violations: 0, workloadClassification: "mutation",
    integrityChecks: zeroes(
      "crossOwnerRows duplicateOccurrences duplicateDeliveries invalidStatusChains invalidDefinitionChains " +
        "scheduleOnlyDefinitionEvents invalidReminderStates orphanRows falseFreshHorizons preservationFailures " +
        "stuckProcessingClaims forbiddenRows boundedGrowth",
    ),
    activePushSubscriptions: 0,
    totalRows: Object.values<number>(rowCounts).reduce((sum, count) => sum + count, 0),
    rowCounts,
    reminderStatuses: { pending, processing: 0, sent, failed: 0, cancelled },
    operatorReminderStatuses: { ...emptyStatuses, sent },
    cancellationReminderStatuses: { ...emptyStatuses, pending, cancelled },
    duePastReminderNonReactivation: due,
    mutationDeltas: {
      behaviors: 0, schedules: 0, slots: 0, occurrences: occurrences - due.tracked_occurrences,
      statusEvents, definitionEvents: 0, reminders: sent,
    },
    statusTransitionEvidence: {
      baselineEventCount: 0, totalEventCount: statusEvents, appendedEventCount: statusEvents,
      eventBackedOccurrenceCount: statusEvents, snapshotCorrelatedOccurrenceCount: statusEvents,
    },
    databaseConnectionCount: 5,
    cohorts: structuredClone(plan.cohortCounts),
  };
}

function buildLocalCapacity(stages: Json[], gates: Json[]) {
  const plateaus = stages.filter((stage) => stage.group === "ramp" || stage.group === "breakpoint");
  if (plateaus.length === 0) return null;
  const gatesByStage = new Map(gates.map((gate) => [gate.stage, gate]));
  const calibration = stages.find((stage) => stage.stage === CALIBRATION);
  return {
    ...mutationReportModule.selectHighestSustainableLocalPlateau({
      targetClassification: "local",
      plateaus: plateaus.map(({ stage, users, metrics }) => ({
        stage, users, metrics, passed: gatesByStage.get(stage).plateau_passed,
      })),
    }),
    latency_reference: {
      stage: CALIBRATION,
      label: "calibrated representative mixed warm baseline",
      p95_ms: calibration.metrics.latency_ms.p95,
    },
  };
}

function aggregateSequentialMetrics(stages: Json[]) {
  const byKey = new Map<string, { method: string; name: string; requests: number; failures: number }>();
  const duration = stages.reduce((total, stage) => total + Number(stage.achieved_duration_seconds), 0);
  for (const { method, name, requests, failures } of stages.flatMap((stage) => stage.metrics.requests_by_name)) {
    const key = `${method}\u0000${name}`;
    const current = byKey.get(key) ?? { method, name, requests: 0, failures: 0 };
    current.requests += requests;
    current.failures += failures;
    byKey.set(key, current);
  }
  const rows = [...byKey.values()]
    .map((row) => ({ ...row, requests_per_second: row.requests / duration }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.method.localeCompare(right.method));
  const requests = rows.reduce((total, row) => total + row.requests, 0);
  return {
    achieved_duration_seconds: duration, requests, requests_per_second: requests / duration,
    requests_by_name: rows,
  };
}

function aggregateSemanticEvidence(stages: Json[]) {
  const output: Record<string, Record<string, number>> = {
    successful_submissions: {}, semantic_verifications: {}, pending_verifications: {},
  };
  for (const stage of stages) {
    for (const field of Object.keys(output)) {
      for (const [name, count] of Object.entries(stage.semantic_verifications[field])) {
        output[field][name] = (output[field][name] ?? 0) + Number(count);
      }
    }
  }
  return output;
}

const PERCENTILES = "50%,66%,75%,80%,90%,95%,98%,99%,99.9%,99.99%,100%";
const PERCENTILE_VALUES = [10, 10, 10, 10, 15, 20, 20, 20, 20, 20, 20];

function buildStatsCsv(durationSeconds: number) {
  const header =
    "Type,Name,Request Count,Failure Count,Median Response Time,Average Response Time,Min Response Time," +
    `Max Response Time,Average Content Size,Requests/s,Failures/s,${PERCENTILES}`;
  const row = (method: string, name: string, requests: number) =>
    [method, name, requests, 0, 10, 10, 5, 20, 10, requests / durationSeconds, 0, ...PERCENTILE_VALUES].join(",");
  const timed: string[] = mutationReportModule.REQUIRED_TIMED_MUTATION_REQUEST_NAMES;
  const rows = [row("GET", GET_REQUEST, 20), ...timed.map((name) => row("POST", name, 1))];
  rows.push(row("", "Aggregated", 29));
  return `${[header, ...rows].join("\n")}\n`;
}

function buildHistoryCsv(durationSeconds: number, users: number) {
  const rows = [
    `Timestamp,User Count,Type,Name,Requests/s,Failures/s,${PERCENTILES},Total Request Count,` +
      "Total Failure Count,Total Median Response Time,Total Average Response Time,Total Min Response Time," +
      "Total Max Response Time,Total Average Content Size",
  ];
  for (let elapsed = 0; elapsed <= durationSeconds; elapsed += 5) {
    const requests = elapsed === durationSeconds ? 29 : Math.floor((29 * elapsed) / durationSeconds);
    const timing = [1_000 + elapsed, elapsed === 0 ? 0 : users, "", "Aggregated", 0, 0, ...PERCENTILE_VALUES];
    rows.push([...timing, requests, 0, 10, 10, 5, 20, 10].join(","));
  }
  return `${rows.join("\n")}\n`;
}

function sha256(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

function writePrivateFile(filePath: string, content: string) {
  writeFileSync(filePath, content, { mode: 0o600 });
  chmodSync(filePath, 0o600);
}
