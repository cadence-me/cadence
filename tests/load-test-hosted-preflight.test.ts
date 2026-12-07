import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HOSTED_HARD_CEILINGS,
  HostedPreflightError,
  parseHostedPreflightArgs,
  readHostedPreflightManifest,
  runHostedPreflight,
  validateHostedPreflightManifest,
} from "../scripts/load-test-hosted-preflight.mjs";

const NOW = new Date("2026-07-31T12:00:00.000Z");
const COMMIT = "1234567890abcdef1234567890abcdef12345678";
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function createTemporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "cadence-hosted-preflight-"));
  temporaryDirectories.push(directory);
  return directory;
}

function writeOwnerOnly(file: string, content = JSON.stringify(manifest()), mode = 0o600) {
  writeFileSync(file, content);
  chmodSync(file, mode);
  return file;
}

const allTrue = (keys: string) => Object.fromEntries(keys.split(" ").map((key) => [key, true]));

type Section = "target" | "approvals" | "traffic" | "data" | "monitoring" | "verification";
type Manifest = { schema_version: string } & Record<Section, Record<string, unknown>>;

function manifest(changes: Record<string, unknown> = {}): Manifest {
  const value: Manifest = {
    schema_version: "1.0.0",
    target: {
      classification: "hosted_staging",
      application_url: "https://staging.cadence.invalid",
      production_application_url: "https://app.cadence.invalid",
      deployment_id: "dpl_Staging123", deployment_environment: "staging", vercel_project_id: "prj_Staging123",
      vercel_region: "iad1", vercel_runtime: "nodejs24.x", fluid_compute: true,
      supabase_project_ref: "abcdefghijklmnopqrst", production_supabase_project_ref: "zyxwvutsrqponmlkjihg",
      supabase_region: "us-east-1", supabase_compute_tier: "small", isolation_posture: "dedicated_synthetic_only",
      deployment_protection: "source_ip_allowlist", unrelated_traffic_blocked: true,
    },
    approvals: {
      policy_reviewed_at: "2026-07-30T12:00:00.000Z",
      owner_authorization_reference: "owner-auth-20260731",
      vercel_plan: "enterprise", vercel_approval_reference: "vercel-approval-12345",
      vercel_approved_at: "2026-07-31T11:00:00.000Z",
      approved_start_at: "2026-07-31T13:00:00.000Z", approved_end_at: "2026-07-31T14:00:00.000Z",
      supabase_plan: "pro", supabase_coordination_status: "not_required_under_current_guidance",
      supabase_coordination_reference: null,
    },
    traffic: {
      stage: "public_read_baseline", prior_stage_evidence_reference: null,
      human_checkpoint_reference: "checkpoint-20260731-01",
      maximum_users: 20, maximum_requests_per_second: 10, maximum_runtime_seconds: 120, maximum_requests: 1_000,
      cost_ceiling_usd: 25, source_geography: "us-east", source_ips: ["192.0.2.10"], distributed: false,
      worker_count: 1, automatic_stage_advance: false,
    },
    data: {
      synthetic_only: true, production_data_copied: false, real_user_access: false, real_email_recipients: false,
      active_push_subscriptions: false, google_oauth_load: false, destructive_workloads: false,
      provider_mode: "isolated_stub",
      provider_stub_url: "https://provider-stub.cadence.invalid",
      production_provider_url: "https://provider.cadence.invalid",
      fixture_cohorts: { empty: 4, typical_daily: 4, review_heavy: 4, export_heavy: 4, heavy_schedule: 4 },
    },
    monitoring: {
      ...allTrue(
        "locust_artifacts cadence_performance_timing vercel_request_status vercel_duration vercel_invocations " +
          "vercel_memory_cpu vercel_cost supabase_cpu supabase_memory supabase_disk_io supabase_connections " +
          "supabase_postgrest_auth supabase_slow_queries",
      ),
      retention_end_at: "2026-08-02T14:00:00.000Z",
    },
    verification: {
      git_commit: COMMIT, deployment_git_commit: COMMIT, dirty_worktree: false,
      ...allTrue(
        "repository_verification_passed local_protocol_smoke_passed local_integrity_passed " +
          "hosted_rls_smoke_passed hosted_migration_comparison_passed supabase_advisors_reviewed " +
          "unauthenticated_smoke_passed authenticated_one_user_smoke_passed exact_cleanup_dry_run_passed " +
          "monitoring_collection_tested",
      ),
    },
  };
  for (const [key, change] of Object.entries(changes)) {
    const [sectionName, field] = key.split(".") as [Section, string];
    value[sectionName][field] = typeof change === "function" ? (change as (m: Manifest) => unknown)(value) : change;
  }
  return value;
}

const validate = (changes?: Record<string, unknown>) =>
  validateHostedPreflightManifest(manifest(changes), { now: NOW });

describe("hosted load preflight manifest", () => {
  it("returns only a sanitized, single-stage authorization summary", () => {
    const result = validate();
    expect(result).toEqual({
      schema_version: "1.0.0", status: "ready_for_single_stage_human_checkpoint",
      target_classification: "hosted_staging", authorized_stage: "public_read_baseline",
      deployment_environment: "staging", fluid_compute: true, supabase_plan: "pro",
      supabase_coordination_required: false,
      approved_start_at: "2026-07-31T13:00:00.000Z", approved_end_at: "2026-07-31T14:00:00.000Z",
      maximum_users: 20, maximum_requests_per_second: 10, maximum_runtime_seconds: 120, maximum_requests: 1_000,
      cost_ceiling_usd: 25, distributed: false, worker_count: 1, source_ip_count: 1, fixture_identity_count: 20,
      automatic_stage_advance: false, synthetic_only: true, real_provider_traffic: false,
    });
    const serialized = JSON.stringify(result);
    for (const secret of ["staging.cadence.invalid", "abcdefghijklmnopqrst", "vercel-approval-12345"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("accepts Supabase Team coordination when approved", () => {
    expect(
      validate({
        "approvals.supabase_plan": "team",
        "approvals.supabase_coordination_status": "approved",
        "approvals.supabase_coordination_reference": "supabase-case-12345",
      }),
    ).toMatchObject({ supabase_coordination_required: true });
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ["non-Enterprise Vercel", { "approvals.vercel_plan": "pro" }, /enterprise/],
    ["missing Vercel approval", { "approvals.vercel_approval_reference": null }, /approval reference/],
    ["production application", { "target.application_url": (m: Manifest) => m.target.production_application_url },
      /isolated from production/],
    ["production Supabase", { "target.supabase_project_ref": (m: Manifest) => m.target.production_supabase_project_ref },
      /isolated from production/],
    ["Team without coordination", { "approvals.supabase_plan": "team" }, /support coordination/],
    ["Pro with coordination reference", { "approvals.supabase_coordination_reference": "supabase-case-12345" },
      /null reference/],
    ["production provider", { "data.provider_stub_url": (m: Manifest) => m.data.production_provider_url },
      /provider stub URL.*isolated/],
    ["hostname source IP", { "traffic.source_ips": ["load-generator.invalid"] }, /literal IPv4 or IPv6/],
    ["duplicate source IPs", { "traffic.source_ips": ["192.0.2.10", "192.0.2.10"] }, /unique/],
    ["excessive source IPs",
      { "traffic.source_ips": Array.from({ length: HOSTED_HARD_CEILINGS.maximum_source_ips + 1 }, () => "192.0.2.10") },
      /1-999/],
    ["excessive users", { "traffic.maximum_users": HOSTED_HARD_CEILINGS.maximum_users + 1 }, /Maximum hosted users/],
    ["impossible request envelope", { "traffic.maximum_requests": 1_201 }, /RPS envelope/],
    ["automatic stage advance", { "traffic.automatic_stage_advance": true }, /must be false/],
    ["later stage without prior evidence",
      { "traffic.stage": "authenticated_read_baseline", "traffic.prior_stage_evidence_reference": null },
      /Prior-stage evidence/],
    ["first stage claiming prior evidence", { "traffic.prior_stage_evidence_reference": "prior-stage-12345" },
      /must not claim/],
    ["stale policy review", { "approvals.policy_reviewed_at": "2026-06-01T12:00:00.000Z" }, /30 days/],
    ["expired window",
      {
        "approvals.approved_start_at": "2026-07-31T10:00:00.000Z",
        "approvals.approved_end_at": "2026-07-31T11:59:59.000Z",
      },
      /expired/],
    ["short window", { "approvals.approved_end_at": "2026-07-31T13:01:00.000Z" }, /runtime exceeds/],
    ["short retention", { "monitoring.retention_end_at": "2026-08-01T13:59:59.000Z" }, /24 hours/],
    ["missing monitoring metric", { "monitoring.vercel_cost": false }, /vercel_cost/],
    ["deployment commit mismatch",
      { "verification.deployment_git_commit": "abcdef1234567890abcdef1234567890abcdef12" }, /match exactly/],
    ["dirty worktree", { "verification.dirty_worktree": true }, /must be false/],
    ["failed hosted RLS smoke", { "verification.hosted_rls_smoke_passed": false }, /hosted_rls_smoke_passed/],
    ["secret-bearing field", { "target.api_token": "placeholder" }, /secret-bearing field/],
    ["identity-looking value", { "traffic.human_checkpoint_reference": "operator@example.invalid" },
      /identity material/],
  ])("rejects %s", (_label, changes, message) => {
    expect(() => validate(changes)).toThrow(message);
  });

  it.each([
    ["target.unrelated_traffic_blocked", false],
    ["data.synthetic_only", false],
    ["data.production_data_copied", true],
    ["data.real_user_access", true],
    ["data.real_email_recipients", true],
    ["data.active_push_subscriptions", true],
    ["data.google_oauth_load", true],
    ["data.destructive_workloads", true],
  ])("rejects unsafe %s posture", (key, value) => {
    expect(() => validate({ [key]: value })).toThrow(HostedPreflightError);
  });

  it("parses exactly one manifest argument", () => {
    expect(parseHostedPreflightArgs(["--manifest", "/tmp/manifest.json"])).toEqual({
      manifestPath: "/tmp/manifest.json",
    });
    expect(() => parseHostedPreflightArgs([])).toThrow(/requires --manifest/);
    expect(() => parseHostedPreflightArgs(["--unknown"])).toThrow(/Unknown/);
    expect(() =>
      parseHostedPreflightArgs(["--manifest", "/tmp/one.json", "--manifest", "/tmp/two.json"]),
    ).toThrow(/requires one/);
  });

  it("reads owner-only manifests outside the repository", () => {
    const file = writeOwnerOnly(path.join(createTemporaryDirectory(), "manifest.json"));
    expect(readHostedPreflightManifest(file)).toEqual(manifest());
    expect(runHostedPreflight(["--manifest", file], { now: NOW })).toMatchObject({
      status: "ready_for_single_stage_human_checkpoint",
      authorized_stage: "public_read_baseline",
    });
  });

  it("accepts only the ignored private directory for repository-local manifests", () => {
    const repositoryRoot = createTemporaryDirectory();
    const privateDirectory = path.join(repositoryRoot, "load-tests", ".hosted");
    mkdirSync(privateDirectory, { recursive: true });
    const privateFile = writeOwnerOnly(path.join(privateDirectory, "manifest.json"));
    expect(readHostedPreflightManifest(privateFile, { repositoryRoot })).toEqual(manifest());
    const exposedFile = writeOwnerOnly(path.join(repositoryRoot, "manifest.json"));
    expect(() => readHostedPreflightManifest(exposedFile, { repositoryRoot })).toThrow(/load-tests\/.hosted/);
  });

  it("rejects broad permissions, symlinks, and invalid JSON", () => {
    const directory = createTemporaryDirectory();
    const broad = writeOwnerOnly(path.join(directory, "broad.json"), undefined, 0o644);
    expect(() => readHostedPreflightManifest(broad)).toThrow(/owner-only/);
    const link = path.join(directory, "link.json");
    symlinkSync(writeOwnerOnly(path.join(directory, "target.json")), link);
    expect(() => readHostedPreflightManifest(link)).toThrow(/non-symlink/);
    const invalid = writeOwnerOnly(path.join(directory, "invalid.json"), "not json");
    expect(() => readHostedPreflightManifest(invalid)).toThrow(/valid JSON/);
    expect(() => readHostedPreflightManifest(path.join(directory, "missing.json"))).toThrow(
      /accessible regular file/,
    );
  });
});
