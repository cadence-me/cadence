import { describe, expect, it } from "vitest";
import { ACCOUNT_SYNC_ROW_LIMIT, accountSyncFingerprint, resolveAccountSync, resolveFirstLinkReplacement, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

const row = (id: string, title: string, user_id = "owner"): AccountSyncEntity => ({ kind: "behavior", id, value: { id, title, user_id } });
const history = (id: string, occurrence: string, predecessor: string | null, status = "completed"): AccountSyncEntity => ({ kind: "status_event", id, value: { id, occurrence_id: occurrence, revises_event_id: predecessor, status, user_id: "owner" } });
const rawSnapshot = (entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities });
const snapshot = (entities: AccountSyncEntity[]): AccountSyncSnapshot => {
  const rows = new Map<string, AccountSyncEntity>();
  const add = (entity: AccountSyncEntity) => rows.set(entity.kind === "profile" ? "profile:profile" : `${entity.kind}:${entity.id}`, entity);
  add({ kind: "profile", id: "profile", value: { timezone: "UTC" } });
  for (const source of entities) {
    const value = source.value && !Array.isArray(source.value) && typeof source.value === "object" ? { ...source.value } : source.value;
    if (value && !Array.isArray(value) && typeof value === "object") {
      if (["schedule", "schedule_slot", "definition_event", "configuration_event", "occurrence", "status_event", "time_session"].includes(source.kind)) value.behavior_id ??= "fixture-behavior";
      if (["mapping", "imported_note", "imported_intervention"].includes(source.kind)) value.import_run_id ??= "fixture-import";
    }
    add({ ...source, value });
  }
  for (const entity of [...rows.values()]) {
    const value = entity.value && !Array.isArray(entity.value) && typeof entity.value === "object" ? entity.value : {};
    const behaviorId = typeof value.behavior_id === "string" ? value.behavior_id : null;
    if (behaviorId && !rows.has(`behavior:${behaviorId}`)) add(row(behaviorId, "Fixture Behavior"));
    const occurrenceId = typeof value.occurrence_id === "string" ? value.occurrence_id : null;
    if (occurrenceId && !rows.has(`occurrence:${occurrenceId}`)) add({ kind: "occurrence", id: occurrenceId, value: { id: occurrenceId, behavior_id: behaviorId ?? "fixture-behavior", status: "unresolved" } });
    const importRunId = typeof value.import_run_id === "string" ? value.import_run_id : null;
    if (importRunId && !rows.has(`import_run:${importRunId}`)) add({ kind: "import_run", id: importRunId, value: { id: importRunId } });
  }
  if ([...rows.values()].some(({ kind, value }) => kind === "occurrence" && value && !Array.isArray(value) && typeof value === "object" && value.behavior_id === "fixture-behavior") && !rows.has("behavior:fixture-behavior")) add(row("fixture-behavior", "Fixture Behavior"));
  return rawSnapshot([...rows.values()]);
};
const empty = snapshot([]);
const rawEmpty = rawSnapshot([]);
const plan = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
const completeRows = (extra: AccountSyncEntity[] = []): AccountSyncEntity[] => [
  { kind: "profile", id: "profile", value: { timezone: "UTC" } },
  { kind: "behavior", id: "b", value: { id: "b", title: "Behavior", status: "active" } },
  ...extra,
];
const occurrence = (status = "unresolved", note: string | null = null): AccountSyncEntity => ({
  kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status, note, scheduled_for: "2026-09-01T12:00:00Z" },
});
const reminder = (status: "pending" | "sent" | "failed" | "cancelled" = "pending"): AccountSyncEntity => ({
  kind: "reminder_delivery", id: `r-${status}`, value: { id: `r-${status}`, occurrence_id: "o", status },
});
const delivery = (overrides: Partial<Record<string, string | null>> = {}): AccountSyncEntity => ({
  kind: "reminder_delivery", id: "delivery", value: {
    id: "delivery", occurrence_id: "o", channel: "browser_push", status: "pending",
    scheduled_send_at: "2026-09-15T22:00:00Z", sent_at: null, error: null,
    processing_started_at: null, import_run_id: null, imported_intervention_id: null,
    created_at: "2026-09-01T00:00:00Z", updated_at: "2026-09-01T00:00:00Z", ...overrides,
  },
});
const sentDelivery = { status: "sent", sent_at: "2026-09-15T22:00:44Z", processing_started_at: "2026-09-15T22:00:43Z" };
const shortcutBehaviorId = "11111111-1111-4111-8111-111111111111";
const excludedA = "22222222-2222-4222-8222-222222222222";
const excludedB = "33333333-3333-4333-8333-333333333333";
const excludedLocal = "44444444-4444-4444-8444-444444444444";
const excludedHosted = "55555555-5555-4555-8555-555555555555";
const acceptedShortcut = (key: string, text: string) => ({
  key: key.repeat(64), text, status: "accepted" as const, source: "repeated_text" as const,
  evidence: [], created_at: "2026-09-01T12:00:00Z", expires_at: null,
});
const shortcutState = (excluded: string[], revision: number, entry?: ReturnType<typeof acceptedShortcut>): AccountSyncEntity => ({
  kind: "note_shortcut_state", id: shortcutBehaviorId, value: {
    id: shortcutBehaviorId, user_id: "normalized-owner", behavior_id: shortcutBehaviorId, enabled: true,
    entries: entry ? [entry] : [], excluded_occurrence_ids: excluded, revision, updated_at: `2026-09-01T12:00:0${revision}Z`,
  },
});

/** Fixture edits often carry no history event; drop the system events the merge writes for them (Ticket 405). */
const withoutMintedHistory = <T extends { kind: string; value?: unknown }>(writes: readonly T[]): T[] => writes.filter(({ kind, value }) =>
  !((kind === "definition_event" && (value as { reason?: string } | null)?.reason === "account_sync_merge")
    || (kind === "configuration_event" && (value as { reason_code?: string } | null)?.reason_code === "account_sync_merge")));

describe("connector and manual first marks (Ticket 319)", () => {
  const mark = (id: string, status: string, stamp: string, provenance: "connector" | "manual" | "manual_text"): AccountSyncEntity => ({ kind: "status_event", id, value: {
    id, occurrence_id: "o", behavior_id: "b", revises_event_id: null, previous_status: "unresolved", status,
    status_semantics: provenance === "connector" ? "system_rule_declared" : "explicit_user_mark",
    source_capture_method: provenance === "connector" ? "derived" : provenance === "manual" ? "manual_tap" : "manual_text",
    source_confidence: "high", reason_code: provenance === "connector" ? "connector:hevy" : null,
    local_date: "2026-09-16", timezone: "UTC",
    recorded_at: stamp, effective_at: status === "completed" && provenance === "connector" ? "2026-09-16T00:10:00Z" : stamp, created_at: stamp,
  } });
  const projection = (event: AccountSyncEntity): AccountSyncEntity => {
    const value = event.value as Record<string, string | null>;
    return { ...occurrence(value.status!), value: {
      ...(occurrence(value.status!).value as object), status_marked_at: value.recorded_at,
      completed_at: value.status === "completed" ? value.effective_at : null,
    } };
  };
  const earlier = "2026-09-16T00:30:00Z", later = "2026-09-16T03:30:00Z";
  const baseline = snapshot([occurrence()]);

  it("converges a connector Completed with a manual Completed and keeps both events", () => {
    for (const [connectorStamp, manualStamp, winner] of [[earlier, later, "manual"], [later, earlier, "connector"]] as const) {
      const connector = mark("conn", "completed", connectorStamp, "connector"), manual = mark("user", "completed", manualStamp, "manual");
      const hosted = snapshot([projection(connector), connector]), local = snapshot([projection(manual), manual]);
      const result = plan(baseline, local, hosted);
      expect(result.conflicts).toEqual([]);
      expect(result.mergedEntities.filter(({ kind }) => kind === "status_event").map(({ id }) => id)).toEqual(["conn", "user"]);
      const merged = result.mergedEntities.find(({ kind }) => kind === "occurrence")!.value as Record<string, string>;
      expect(merged.status).toBe("completed");
      expect(merged.status_marked_at).toBe(`${(winner === "manual" ? manualStamp : connectorStamp).slice(0, -1)}.000000Z`);
      expect(plan(baseline, hosted, local).mergedEntities).toEqual(result.mergedEntities);
      const settled = { entities: result.mergedEntities };
      expect(plan(settled, settled, settled)).toMatchObject({ localWrites: [], hostedWrites: [] });
    }
  });

  it("converges a connector Completed with a manual Not Completed to Not Completed", () => {
    for (const manualStamp of [earlier, later]) {
      const connector = mark("conn", "completed", manualStamp === earlier ? later : earlier, "connector");
      const manual = mark("user", "not_completed", manualStamp, "manual_text");
      const result = plan(baseline, snapshot([projection(manual), manual]), snapshot([projection(connector), connector]));
      expect(result.conflicts).toEqual([]);
      expect(result.mergedEntities.find(({ kind }) => kind === "occurrence")!.value).toMatchObject({ status: "not_completed", completed_at: null });
      expect(result.hostedWrites).toMatchObject([{ kind: "occurrence", value: { status: "not_completed" } }, { kind: "status_event", id: "user" }]);
      expect(result.mergedEntities.filter(({ kind }) => kind === "status_event").map(({ id }) => id)).toEqual(["conn", "user"]);
    }
  });

  it("puts two connector marks for one Occurrence in review (Ticket 405, B10)", () => {
    const one = mark("conn-1", "completed", earlier, "connector"), two = mark("conn-2", "completed", later, "connector");
    expect(plan(baseline, snapshot([projection(one), one]), snapshot([projection(two), two])).conflicts).toMatchObject([{ kind: "occurrence", id: "o" }]);
  });

  describe("both marks already hosted (Ticket 341)", () => {
    // The hosted state Ticket 319 leaves behind: both roots, and the user's mark shown.
    const connector = mark("conn", "completed", earlier, "connector"), manual = mark("user", "not_completed", later, "manual");
    const hosted = snapshot([projection(manual), connector, manual]);
    const firstLinkModes = [
      ["hydrate", (local: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline: local, local, hosted, firstLink: true, firstHostedHydration: true })],
      ["import", (local: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline: local, local, hosted, firstLink: true, noteShortcutExclusionPolicy: "preserve" })],
    ] as const;

    it("links, re-links and imports with the manual status shown", () => {
      for (const local of [empty, baseline]) for (const [, resolve] of firstLinkModes) {
        const result = resolve(local);
        expect(result.conflicts).toEqual([]);
        expect(result.hostedWrites).toEqual([]);
        expect(result.mergedEntities.filter(({ kind }) => kind === "status_event").map(({ id }) => id)).toEqual(["conn", "user"]);
        expect(result.mergedEntities.find(({ kind }) => kind === "occurrence")!.value).toMatchObject({ status: "not_completed", completed_at: null });
        expect(result.localWrites).toContainEqual(expect.objectContaining({ kind: "occurrence", id: "o", value: expect.objectContaining({ status: "not_completed" }) }));
        const settled = { entities: result.mergedEntities };
        expect(plan(settled, settled, settled)).toMatchObject({ conflicts: [], localWrites: [], hostedWrites: [] });
      }
    });

    it("lets a linked Mac whose baseline predates the pair keep syncing", () => {
      const result = plan(baseline, baseline, hosted);
      expect(result.conflicts).toEqual([]);
      expect(result.hostedWrites).toEqual([]);
      expect(result.mergedEntities.find(({ kind }) => kind === "occurrence")!.value).toMatchObject({ status: "not_completed" });
    });

    it("accepts a local copy that already holds one or both of the hosted marks", () => {
      for (const local of [snapshot([projection(manual), connector, manual]), snapshot([projection(connector), connector])]) {
        const result = resolveAccountSync({ accountLinkId: "link", baseline: local, local, hosted, firstLink: true, firstHostedHydration: true });
        expect(result.conflicts).toEqual([]);
        expect(result.mergedEntities.find(({ kind }) => kind === "occurrence")!.value).toMatchObject({ status: "not_completed" });
        expect(result.mergedEntities.filter(({ kind }) => kind === "status_event").map(({ id }) => id)).toEqual(["conn", "user"]);
      }
    });

    it("reviews a local root mark of its own beside the hosted pair (Ticket 405, B10)", () => {
      const localMark = mark("local", "completed", later, "manual");
      expect(resolveAccountSync({ accountLinkId: "link", baseline, local: snapshot([projection(localMark), localMark]), hosted, firstLink: true, firstHostedHydration: true }).conflicts)
        .toMatchObject([{ kind: "occurrence", id: "o" }]);
    });

    it("reviews a local root mark already in the baseline beside the hosted pair (Ticket 405, B10)", () => {
      const localMark = mark("local", "completed", later, "manual");
      const local = snapshot([projection(localMark), localMark]);
      for (const resolve of [
        () => resolveAccountSync({ accountLinkId: "link", baseline: local, local, hosted, firstLink: true, firstHostedHydration: true }),
        () => resolveAccountSync({ accountLinkId: "link", baseline: local, local, hosted, firstLink: true, noteShortcutExclusionPolicy: "preserve" }),
        () => plan(local, local, hosted),
      ]) expect(resolve().conflicts).toMatchObject([{ kind: "occurrence", id: "o" }]);
    });

    // Ticket 405 (B9): a branch only an accepted merge or review can have put on the account
    // is taken as it is by a copy that adds nothing to it; refusing it stopped that copy for good.
    it("takes any hosted branch the local copy adds nothing to (Ticket 405, B9)", () => {
      const done = mark("user-a", "completed", earlier, "manual"), notDone = mark("user-b", "not_completed", later, "manual");
      const manualPair = snapshot([projection(notDone), done, notDone]);
      for (const resolve of [
        () => resolveAccountSync({ accountLinkId: "link", baseline, local: baseline, hosted: manualPair, firstLink: true, firstHostedHydration: true }),
        () => resolveAccountSync({ accountLinkId: "link", baseline, local: baseline, hosted: manualPair, firstLink: true }),
        () => plan(baseline, baseline, manualPair),
      ]) expect(resolve()).toMatchObject({ conflicts: [], hostedWrites: [] });
      const second = mark("conn-2", "completed", later, "connector");
      expect(plan(baseline, baseline, snapshot([projection(second), connector, second])).conflicts).toEqual([]);
      const third = mark("user-c", "completed", later, "manual");
      expect(plan(baseline, baseline, snapshot([projection(manual), connector, manual, third])).conflicts).toEqual([]);
      const otherDay = { ...connector, value: { ...(connector.value as object), local_date: "2026-09-17" } };
      expect(plan(baseline, baseline, snapshot([projection(manual), otherDay, manual])).conflicts).toEqual([]);
      const prior = mark("prior", "completed", earlier, "manual");
      const revising = { ...manual, value: { ...(manual.value as object), revises_event_id: "prior" } };
      const revisingConnector = { ...connector, value: { ...(connector.value as object), revises_event_id: "prior" } };
      expect(plan(baseline, baseline, snapshot([projection(manual), prior, revisingConnector, revising])).conflicts).toEqual([]);
    });
  });

  it("reviews a connector mark that is not a root mark or whose projections disagree (Ticket 405, B10)", () => {
    const manual = mark("user", "completed", later, "manual");
    const connector = mark("conn", "completed", earlier, "connector");
    const notRoot = { ...connector, value: { ...(connector.value as object), revises_event_id: "x" } };
    expect(() => plan(baseline, snapshot([projection(manual), manual]), snapshot([projection(connector), notRoot]))).toThrow();
    const wrongProjection = { ...projection(connector), value: { ...(projection(connector).value as object), completed_at: later } };
    expect(plan(baseline, snapshot([projection(manual), manual]), snapshot([wrongProjection, connector])).conflicts).toMatchObject([{ kind: "occurrence", id: "o" }]);
    const otherDate = { ...connector, value: { ...(connector.value as object), local_date: "2026-09-17" } };
    expect(plan(baseline, snapshot([projection(manual), manual]), snapshot([projection(connector), otherDate])).conflicts).toMatchObject([{ kind: "occurrence", id: "o" }]);
  });
});

describe("resolveAccountSync", () => {
  it.each(["completed", "not_completed"])("converges compatible initial %s marks without deleting history", (status) => {
    const mark = (id: string, stamp: string): AccountSyncEntity => ({ kind: "status_event", id, value: {
      id, occurrence_id: "o", behavior_id: "b", revises_event_id: null, previous_status: "unresolved", status,
      status_semantics: "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high",
      recorded_at: stamp, effective_at: stamp, created_at: stamp,
    } });
    const projection = (stamp: string): AccountSyncEntity => ({ ...occurrence(status), value: {
      ...(occurrence(status).value as object), status_marked_at: stamp, completed_at: status === "completed" ? stamp : null,
    } });
    const earlier = "2026-09-16T00:30:00Z", later = "2026-09-16T03:30:00Z";
    const a = mark("a", earlier), b = mark("b", later);
    const baseline = snapshot([occurrence()]), local = snapshot([projection(earlier), a]), hosted = snapshot([projection(later), b]);
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(({ kind }) => kind === "status_event").map(({ id }) => id)).toEqual(["a", "b"]);
    expect(result.localWrites).toMatchObject([{ kind: "occurrence", value: { status, status_marked_at: "2026-09-16T03:30:00.000000Z" } }, { kind: "status_event", id: "b", expected: null }]);
    expect(result.hostedWrites).toMatchObject([{ kind: "status_event", id: "a", expected: null }]);
    expect(plan(baseline, hosted, local).mergedEntities).toEqual(result.mergedEntities);
    const merged = { entities: result.mergedEntities };
    expect(plan(baseline, local, merged)).toMatchObject({ hostedWrites: [], localWrites: result.localWrites });
    expect(plan(merged, merged, merged)).toMatchObject({ hostedWrites: [], localWrites: [] });
    expect(resolveReviewedAccountSync({ baseline, local, hosted, reviewedFingerprints: result.fingerprints, decisions: [] }).mergedEntities).toEqual(result.mergedEntities);

    const combinedBase = snapshot([occurrence(), delivery(), row("other", "Original")]);
    const combinedLocal = snapshot([projection(earlier), a, mark("c", earlier), delivery({ status: "cancelled" }), row("other", "Mac")]);
    const combinedHosted = snapshot([projection(later), b, delivery(sentDelivery), row("other", "Account")]);
    const review = plan(combinedBase, combinedLocal, combinedHosted);
    expect(review.conflicts).toMatchObject([{ kind: "behavior", id: "other" }]);
    expect(review.localWrites).toEqual([]);
    const reviewed = resolveReviewedAccountSync({ baseline: combinedBase, local: combinedLocal, hosted: combinedHosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "behavior", id: "other", choice: "local" }] });
    expect(reviewed.mergedEntities.filter(({ kind }) => kind === "status_event").map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(reviewed.mergedEntities.find(({ id }) => id === "delivery")?.value).toMatchObject({ status: "sent", sent_at: "2026-09-15T22:00:44.000000Z" });
    const accepted = { entities: reviewed.mergedEntities };
    expect(plan(accepted, accepted, accepted)).toMatchObject({ localWrites: [], hostedWrites: [] });

    // A later correction uses the accepted union as its baseline, without reopening old siblings.
    const correctedStatus = status === "completed" ? "not_completed" : "completed";
    const correction: AccountSyncEntity = { ...mark("correction", "2026-09-16T04:00:00Z"), value: {
      ...(mark("correction", "2026-09-16T04:00:00Z").value as object), revises_event_id: "b", previous_status: status,
      status: correctedStatus, status_semantics: "explicit_user_correction",
    } };
    const corrected = snapshot([...result.mergedEntities.filter(({ kind }) => kind !== "occurrence"), occurrence(correctedStatus), correction]);
    expect(plan(merged, corrected, merged).conflicts).toEqual([]);
    expect(resolveAccountSync({ baseline: empty, local: empty, hosted: corrected, firstHostedHydration: true }).conflicts).toEqual([]);
    // Ticket 405 (B10): what Ticket 130 does not accept goes to review instead of stopping sync.
    expect(plan(baseline, local, corrected).conflicts).toMatchObject([{ kind: "occurrence", id: "o" }]);

    for (const change of [{ status: correctedStatus }, { source_capture_method: "import" }, { behavior_id: "other" },
      { recorded_at: "invalid" }, { status_semantics: "explicit_user_correction" }]) {
      const changed = snapshot([projection(later), { ...b, value: { ...(b.value as object), ...change } }]);
      expect(plan(baseline, local, changed).conflicts).toMatchObject([{ kind: "occurrence", id: "o" }]);
    }
    for (const change of [{ note: "Different Note" }, { status_marked_at: earlier }, { completed_at: "invalid" }]) {
      const changed = snapshot([{ ...projection(later), value: { ...(projection(later).value as object), ...change } }, b]);
      expect(plan(baseline, local, changed).conflicts).toMatchObject([{ kind: "occurrence", id: "o" }]);
    }
    const rewrite = snapshot([projection(later), { ...a, value: { ...(a.value as object), recorded_at: later } }, b]);
    expect(() => plan(baseline, local, rewrite)).toThrow("incompatible append-only history");
  });

  it.each(["browser_push", "email"])("preserves a hosted %s send and the offline completion, including retry and review", (channel) => {
    const baseline = snapshot([occurrence(), delivery({ channel })]);
    const completion: AccountSyncEntity = { kind: "status_event", id: "completion", value: {
      id: "completion", occurrence_id: "o", behavior_id: "b", revises_event_id: null, status: "completed",
    } };
    const local = snapshot([occurrence("completed", "Local Note"), completion,
      delivery({ channel, status: "cancelled", updated_at: "2026-09-16T00:30:00Z" })]);
    const hosted = snapshot([occurrence(), delivery({ channel, ...sentDelivery })]);
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites).toMatchObject([{ kind: "reminder_delivery", expected: { status: "cancelled" },
      value: { status: "sent", sent_at: "2026-09-15T22:00:44.000000Z", processing_started_at: "2026-09-15T22:00:43.000000Z" } }]);
    expect(result.hostedWrites.map(({ kind }) => kind)).toEqual(["occurrence", "status_event"]);
    expect(result.hostedWrites[0].value).toMatchObject({ status: "completed", note: "Local Note" });
    expect(plan(baseline, local, hosted)).toEqual(result);
    const merged = { entities: result.mergedEntities };
    const retry = plan(baseline, local, merged);
    expect(retry.conflicts).toEqual([]);
    expect(retry.hostedWrites).toEqual([]);
    expect(retry.localWrites).toEqual(result.localWrites);
    expect(plan(merged, merged, merged)).toMatchObject({ localWrites: [], hostedWrites: [], conflicts: [] });
    expect(resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted,
      reviewedFingerprints: result.fingerprints, decisions: [] })).toEqual(result);
  });

  it.each([
    ["a different schedule", { scheduled_send_at: "2026-09-15T23:00:00Z" }],
    ["a different channel", { channel: "email" }],
    ["a different creation timestamp", { created_at: "2026-09-02T00:00:00Z" }],
    ["a new field", { extra: "changed" }],
    ["a failed delivery", { status: "failed" }],
    ["an active processing claim", { status: "pending" }],
    ["missing send evidence", { sent_at: null }],
    ["invalid send evidence", { sent_at: "invalid" }],
  ] as const)("still reviews %s", (_label, change) => {
    const baseline = snapshot([delivery()]);
    const result = plan(baseline, snapshot([delivery({ status: "cancelled" })]), snapshot([delivery({ ...sentDelivery, ...change })]));
    expect(result).toMatchObject({ localWrites: [], hostedWrites: [], conflicts: [{ kind: "reminder_delivery", reason: "concurrent_update" }] });
  });

  it("does not extend the rule to local send claims, changed identities, or changed baselines", () => {
    const baseline = snapshot([delivery()]), cancelled = snapshot([delivery({ status: "cancelled" })]), sent = snapshot([delivery(sentDelivery)]);
    expect(plan(baseline, sent, cancelled).conflicts).toHaveLength(1);
    expect(plan(empty, cancelled, sent).conflicts).toContainEqual(expect.objectContaining({ kind: "reminder_delivery", reason: "append_id_collision" }));
    for (const change of [{ status: "failed" }, { scheduled_send_at: "2026-09-15T23:00:00Z" }] as const) {
      expect(plan(snapshot([delivery(change)]), cancelled, sent).conflicts).toHaveLength(1);
    }
    for (const change of [{ occurrence_id: "other" }, { id: "other" }, { import_run_id: "import" },
      { sent_at: "2026-09-15T21:00:00Z" }, { processing_started_at: "2026-09-15T21:00:00Z" }] as const) {
      expect(plan(baseline, snapshot([delivery({ status: "cancelled", ...change })]), sent).conflicts)
        .toContainEqual(expect.objectContaining({ kind: "reminder_delivery" }));
    }
  });

  it("keeps occurrence conflicts blocking the full plan while reconciling reminder evidence", () => {
    const baseline = snapshot([occurrence(), delivery()]);
    const local = snapshot([occurrence("completed", "Local Note"), delivery({ status: "cancelled" })]);
    const hosted = snapshot([occurrence("not_completed", "Account Note"), delivery(sentDelivery)]);
    const review = plan(baseline, local, hosted);
    expect(review).toMatchObject({ localWrites: [], hostedWrites: [], conflicts: [{ kind: "occurrence", id: "o" }] });
    expect(review.conflicts).toHaveLength(1);
    const resolved = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "occurrence", id: "o", choice: "local" }] });
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.hostedWrites).toMatchObject([{ kind: "occurrence", value: { status: "completed", note: "Local Note" } }]);
    expect(resolved.localWrites).toMatchObject([{ kind: "reminder_delivery", value: { status: "sent" } }]);
  });

  it("still propagates cancellation before the server sends", () => {
    const baseline = snapshot([occurrence(), delivery()]);
    const local = snapshot([occurrence("not_completed"), delivery({ status: "cancelled" })]);
    const result = plan(baseline, local, baseline);
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites).toEqual([]);
    expect(result.hostedWrites).toMatchObject([{ kind: "occurrence", value: { status: "not_completed" } },
      { kind: "reminder_delivery", value: { status: "cancelled", sent_at: null } }]);
  });

  it("replaces remapped first-link behavior and history IDs exactly without hosted writes", () => {
    const local = snapshot([row("local-behavior", "Local"), history("local-event", "local-occurrence", null)]);
    const hosted = snapshot([row("hosted-behavior", "Local"), history("hosted-event", "hosted-occurrence", null)]);
    const result = resolveFirstLinkReplacement({ accountLinkId: "link", baseline: local, local, hosted });
    expect(result.hostedWrites).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites.filter(({ id }) => ["hosted-behavior", "hosted-event", "local-behavior", "local-event"].includes(id))).toMatchObject([
      { id: "hosted-behavior", operation: "upsert" }, { id: "hosted-event", operation: "upsert" },
      { id: "local-behavior", operation: "delete" }, { id: "local-event", operation: "delete" },
    ]);
    expect(result.mergedEntities.filter(({ id }) => ["hosted-behavior", "hosted-event"].includes(id)).map(({ id }) => id)).toEqual(["hosted-behavior", "hosted-event"]);
  });
  it("merges independent changes and normalizes local and hosted ownership", () => {
    const base = snapshot([row("a", "A"), row("b", "B")]);
    const result = plan(base, snapshot([row("a", "Local", "local"), row("b", "B", "local")]), snapshot([row("a", "A", "hosted"), row("b", "Hosted", "hosted")]));
    expect(result.conflicts).toEqual([]);
    // The fixture's title edits carry no definition event, so the merge writes one (Ticket 405).
    expect(withoutMintedHistory(result.hostedWrites)).toMatchObject([{ id: "a", operation: "upsert", value: { id: "a", title: "Local" } }]);
    expect(withoutMintedHistory(result.localWrites)).toMatchObject([{ id: "b", operation: "upsert", value: { id: "b", title: "Hosted" } }]);
    expect(result.idempotencyKey!).toHaveLength(64);
  });

  it("synchronizes profile settings and includes reminder delivery rows", () => {
    const profile = (id: string, timezone: string, email: string): AccountSyncEntity => ({ kind: "profile", id, value: { id, timezone, email } });
    const behavior = row("b", "Behavior");
    const occurrence: AccountSyncEntity = { kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status: "unresolved" } };
    const delivery: AccountSyncEntity = { kind: "reminder_delivery", id: "r", value: { id: "r", occurrence_id: "o", status: "sent", user_id: "hosted" } };
    const base = snapshot([profile("hosted", "UTC", "old@example.test"), behavior, occurrence]);
    const result = plan(base, snapshot([profile("local", "UTC", "local@example.test"), behavior, occurrence]), snapshot([profile("hosted", "America/New_York", "hosted@example.test"), behavior, occurrence, delivery]));
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites.map(({ kind }) => kind)).toEqual(["profile", "reminder_delivery"]);
    expect(result.mergedEntities.find(({ kind }) => kind === "profile")?.value).toEqual({
      timezone: "America/New_York", travel_enabled: false, base_location_text: null,
      travel_mode: null, navigation_preference: null, routing_consent_at: null,
      onboarding_completed_at: null, updated_at: null,
      travel_preparation_minutes: null, travel_arrival_buffer_minutes: null,
      travel_place_modes: [], travel_leave_feedback: [], travel_habits_updated_at: null,
    });
  });

  it("propagates one-sided deletes and makes repeated snapshots no-ops", () => {
    const base = snapshot([{ kind: "category", id: "a", value: { id: "a", name: "A" } }]);
    expect(plan(base, empty, base).hostedWrites).toMatchObject([{ id: "a", operation: "delete" }]);
    const replay = plan(base, base, base);
    expect(replay.localWrites).toEqual([]); expect(replay.hostedWrites).toEqual([]);
  });

  it("deletes an attached reminder when an unresolved Occurrence deletion is accepted", () => {
    const occurrence: AccountSyncEntity = { kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status: "unresolved", note: null } };
    const reminder: AccountSyncEntity = { kind: "reminder_delivery", id: "r", value: { id: "r", occurrence_id: "o", status: "sent" } };
    const baseline = snapshot(completeRows([occurrence, reminder]));
    const result = plan(baseline, snapshot(completeRows()), baseline);

    expect(result.localWrites).toEqual([]);
    expect(result.hostedWrites).toMatchObject([
      { kind: "reminder_delivery", id: "r", operation: "delete" },
      { kind: "occurrence", id: "o", operation: "delete" },
    ]);
  });

  it("deletes every reminder status with an accepted parent in either direction", () => {
    const reminders = (["pending", "sent", "failed", "cancelled"] as const).map(reminder);
    const baseline = snapshot(completeRows([occurrence(), ...reminders]));
    const deleted = snapshot(completeRows());
    const localDeletion = plan(baseline, deleted, baseline);
    expect(localDeletion.hostedWrites.map(({ kind, operation }) => [kind, operation])).toEqual([
      ...reminders.map(() => ["reminder_delivery", "delete"]),
      ["occurrence", "delete"],
    ]);
    const hostedDeletion = plan(baseline, baseline, deleted);
    expect(hostedDeletion.localWrites.map(({ kind, operation }) => [kind, operation])).toEqual([
      ...reminders.map(() => ["reminder_delivery", "delete"]),
      ["occurrence", "delete"],
    ]);
    expect(plan(baseline, deleted, deleted).mergedEntities.some(({ kind }) => kind === "reminder_delivery" || kind === "occurrence")).toBe(false);
  });

  it("rejects incomplete input graphs instead of inferring parent deletion", () => {
    const baseline = snapshot(completeRows([occurrence(), reminder()]));
    expect(() => plan(baseline, rawEmpty, baseline)).toThrow("requires complete baseline, local, and hosted graphs");
    expect(() => plan(rawEmpty, rawEmpty, rawEmpty)).toThrow("requires complete baseline, local, and hosted graphs");
    const orphaned = rawSnapshot(completeRows([reminder()]));
    expect(() => plan(baseline, orphaned, baseline)).toThrow("references missing occurrence o; read a complete graph");
    const malformed = rawSnapshot(completeRows([{ kind: "reminder_delivery", id: "r", value: { id: "r", status: "pending" } }]));
    expect(() => plan(baseline, malformed, baseline)).toThrow("missing required reference occurrence_id");
  });

  it("rejects a merge that would retain a child after deleting its parent", () => {
    const category: AccountSyncEntity = { kind: "category", id: "c", value: { id: "c", name: "Category" } };
    const behavior: AccountSyncEntity = { kind: "behavior", id: "linked", value: { id: "linked", category_id: "c", title: "Linked" } };
    const baseline = snapshot([category]);
    expect(() => plan(baseline, empty, snapshot([category, behavior]))).toThrow("references missing category c; read a complete graph");
  });

  it("restores Occurrences and reminders that contain protected user data", () => {
    const protectedGraphs = [
      completeRows([occurrence("completed"), reminder("sent")]),
      completeRows([occurrence("unresolved", "User Note"), reminder("failed")]),
      completeRows([{ ...occurrence(), value: { ...(occurrence().value as object), origin: "opportunity", added_by: "user" } }, { kind: "status_event", id: "s", value: { id: "s", behavior_id: "b", occurrence_id: "o", revises_event_id: null, status: "completed" } }, reminder("cancelled")]),
      completeRows([occurrence(), { kind: "time_session", id: "t", value: { id: "t", behavior_id: "b", occurrence_id: "o" } }, reminder("pending")]),
    ];
    for (const rows of protectedGraphs) {
      const baseline = snapshot(rows);
      const deleted = snapshot(completeRows());
      const result = plan(baseline, deleted, baseline);
      expect(result.conflicts).toEqual([]);
      expect(result.localWrites.some(({ kind, operation }) => kind === "occurrence" && operation === "upsert")).toBe(true);
      expect(result.localWrites.some(({ kind, operation }) => kind === "reminder_delivery" && operation === "upsert")).toBe(true);
      expect(result.hostedWrites).toEqual([]);
    }
  });

  it("deletes reminders after reviewed acceptance of an unprotected parent deletion", () => {
    const baseline = snapshot(completeRows([occurrence(), reminder("sent")]));
    const local = snapshot(completeRows());
    const hosted = snapshot(completeRows([{ ...occurrence(), value: { ...(occurrence().value as object), scheduled_for: "2026-09-01T13:00:00Z" } }, reminder("sent")]));
    const review = plan(baseline, local, hosted);
    const resolved = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "occurrence", id: "o", choice: "local" }] });
    expect(resolved.hostedWrites.map(({ kind, operation }) => [kind, operation])).toEqual([
      ["reminder_delivery", "delete"], ["occurrence", "delete"],
    ]);
    expect(resolved.localWrites).toEqual([]);
  });

  // Ticket 405 (B25): neither store deletes protected Occurrence content, so the review never
  // offers that deletion; the copy with the content comes back to the deleting side.
  it("does not offer deleting protected Occurrence content", () => {
    const baseline = snapshot(completeRows([occurrence(), reminder()]));
    const local = snapshot(completeRows());
    for (const hosted of [
      snapshot(completeRows([occurrence("unresolved", "Account Note"), reminder()])),
      snapshot(completeRows([occurrence(), { kind: "time_session", id: "t", value: { id: "t", behavior_id: "b", occurrence_id: "o" } }, reminder()])),
    ]) {
      const result = plan(baseline, local, hosted);
      expect(result.conflicts).toEqual([]);
      expect(result.hostedWrites).toEqual([]);
      expect(result.localWrites.map(({ kind, operation }) => `${operation}:${kind}`)).toEqual(expect.arrayContaining(["upsert:occurrence", "upsert:reminder_delivery"]));
    }
  });

  it("synchronizes Note shortcut state as a mutable whole row", () => {
    const shortcut = (revision: number, enabled = true): AccountSyncEntity => ({ kind: "note_shortcut_state", id: "global", value: {
      id: "global", behavior_id: null, enabled, entries: [], excluded_occurrence_ids: [], revision, updated_at: `2026-09-01T12:00:0${revision}Z`,
    } });
    const base = snapshot([shortcut(1)]);
    expect(plan(base, snapshot([shortcut(2, false)]), base).hostedWrites).toMatchObject([{ kind: "note_shortcut_state", operation: "upsert", value: { revision: 2, enabled: false } }]);
    expect(plan(base, empty, base).hostedWrites).toMatchObject([{ kind: "note_shortcut_state", operation: "delete" }]);
    expect(plan(base, snapshot([shortcut(2)]), snapshot([shortcut(3)])).conflicts).toMatchObject([{ kind: "note_shortcut_state", reason: "concurrent_update" }]);
  });

  it("synchronizes the day-note shortcut pool (contract 4) and keeps its day-note exclusions", () => {
    const dayNoteA = "29200000-0000-4000-8000-000000000101", dayNoteB = "29200000-0000-4000-8000-000000000102";
    const dayPool = (excluded: string[], revision: number, enabled = true): AccountSyncEntity => ({ kind: "note_shortcut_state", id: "day_notes", value: {
      id: "day_notes", behavior_id: null, enabled, entries: [], excluded_occurrence_ids: excluded, revision, updated_at: `2026-11-11T12:00:0${revision}Z`,
    } });
    const base = snapshot([dayPool([dayNoteA], 1)]);
    expect(plan(base, base, snapshot([dayPool([dayNoteA], 2, false)])).localWrites).toMatchObject([{ kind: "note_shortcut_state", id: "day_notes", operation: "upsert", value: { enabled: false, revision: 2 } }]);
    const result = plan(base, snapshot([dayPool([dayNoteA, dayNoteB], 2)]), snapshot([dayPool([], 2, false)]));
    expect(result.conflicts).toMatchObject([{ kind: "note_shortcut_state", id: "day_notes", reason: "concurrent_update" }]);
    expect(() => plan(empty, snapshot([{ kind: "note_shortcut_state", id: "day_notes", value: { id: "day_notes", behavior_id: shortcutBehaviorId,
      enabled: true, entries: [], excluded_occurrence_ids: [], revision: 1, updated_at: "2026-11-11T12:00:00Z" } }]), empty)).toThrow("Note shortcut state is invalid");
  });

  it("restores exclusions cleared by an ordinary one-sided state edit", () => {
    const behavior = row(shortcutBehaviorId, "Behavior");
    const base = snapshot([behavior, shortcutState([excludedA], 1)]);
    const result = plan(base, snapshot([behavior, shortcutState([], 2)]), base);
    expect(result.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value).toMatchObject({ excluded_occurrence_ids: [excludedA], revision: 3 });
    expect(result.localWrites).toMatchObject([{ kind: "note_shortcut_state", operation: "upsert", value: { excluded_occurrence_ids: [excludedA], revision: 3 } }]);
    expect(result.hostedWrites).toMatchObject([{ kind: "note_shortcut_state", operation: "upsert", value: { excluded_occurrence_ids: [excludedA], revision: 3 } }]);
  });

  it("retains exclusions but clears text when an ordinary state deletion wins", () => {
    const behavior = row(shortcutBehaviorId, "Behavior");
    const state = shortcutState([excludedA], 1, acceptedShortcut("d", "Private text"));
    const base = snapshot([behavior, state]);
    const result = plan(base, snapshot([behavior]), base);
    expect(result.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value).toEqual({
      id: shortcutBehaviorId, behavior_id: shortcutBehaviorId, enabled: false, entries: [], excluded_occurrence_ids: [excludedA], revision: 2, updated_at: "2026-09-01T12:00:01.000000Z",
    });
    expect(result.hostedWrites).toMatchObject([{ kind: "note_shortcut_state", operation: "upsert", value: { enabled: false, entries: [], excluded_occurrence_ids: [excludedA] } }]);
  });

  it("unions exclusions after reviewed state conflict without merging losing text", () => {
    const behavior = row(shortcutBehaviorId, "Behavior");
    const baseline = snapshot([behavior, shortcutState([], 1, acceptedShortcut("a", "Base"))]);
    const local = snapshot([behavior, shortcutState([excludedA], 2, acceptedShortcut("b", "Local"))]);
    const hosted = snapshot([behavior, shortcutState([excludedB], 2, acceptedShortcut("c", "Hosted"))]);
    const review = plan(baseline, local, hosted);
    const resolved = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "note_shortcut_state", id: shortcutBehaviorId, choice: "hosted" }] });
    expect(resolved.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value).toMatchObject({
      entries: [{ key: "c".repeat(64), text: "Hosted" }], excluded_occurrence_ids: [excludedA, excludedB], revision: 3,
    });
    expect(JSON.stringify(resolved.mergedEntities)).not.toContain("Local");
  });

  it("turns a reviewed state deletion into a text-free exclusion marker", () => {
    const behavior = row(shortcutBehaviorId, "Behavior");
    const baseline = snapshot([behavior, shortcutState([excludedA], 1, acceptedShortcut("a", "Base"))]);
    const local = snapshot([behavior]);
    const hosted = snapshot([behavior, shortcutState([excludedA, excludedB], 2, acceptedShortcut("c", "Hosted"))]);
    const review = plan(baseline, local, hosted);
    const resolved = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "note_shortcut_state", id: shortcutBehaviorId, choice: "local" }] });
    expect(resolved.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value).toEqual({
      id: shortcutBehaviorId, behavior_id: shortcutBehaviorId, enabled: false, entries: [], excluded_occurrence_ids: [excludedA, excludedB], revision: 3, updated_at: "2026-09-01T12:00:02.000000Z",
    });
    expect(JSON.stringify(resolved.mergedEntities)).not.toContain("Hosted");
  });

  it("discards local exclusions only under the explicit first-link policy", () => {
    const behavior = row(shortcutBehaviorId, "Behavior");
    const baseline = snapshot([behavior, shortcutState([excludedLocal], 1)]);
    const local = baseline;
    const hosted = snapshot([behavior, shortcutState([excludedHosted], 2)]);
    const result = resolveAccountSync({ accountLinkId: "link", baseline, local, hosted, noteShortcutExclusionPolicy: "discard_local" });
    expect(result.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value).toMatchObject({ excluded_occurrence_ids: [excludedHosted], revision: 2 });
  });

  it("keeps explicit first-link replacement exact and enforces the exclusion ceiling", () => {
    const behavior = row(shortcutBehaviorId, "Behavior");
    const replacement = resolveFirstLinkReplacement({ accountLinkId: "link", baseline: empty,
      local: snapshot([behavior, shortcutState([excludedLocal], 1)]), hosted: snapshot([behavior, shortcutState([excludedHosted], 1)]) });
    expect(replacement.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value).toMatchObject({ excluded_occurrence_ids: [excludedHosted], revision: 1 });
    const tooMany = Array.from({ length: ACCOUNT_SYNC_ROW_LIMIT + 1 }, (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`);
    expect(() => plan(empty, snapshot([behavior, shortcutState(tooMany, 1)]), empty)).toThrow("invalid for synchronization");
    const exhausted: AccountSyncEntity = { ...shortcutState([excludedA], 1), value: { ...(shortcutState([excludedA], 1).value as object), revision: 2_147_483_647 } };
    expect(() => plan(snapshot([behavior, exhausted]), snapshot([behavior, shortcutState([], 1)]), snapshot([behavior, exhausted]))).toThrow("revision cannot be advanced");
    const invalid: AccountSyncEntity = { ...exhausted, value: { ...(exhausted.value as object), revision: 2_147_483_648 } };
    expect(() => accountSyncFingerprint(snapshot([behavior, invalid]))).toThrow("invalid for synchronization");
    expect(() => plan(empty, snapshot([behavior, invalid]), snapshot([behavior, invalid]))).toThrow("invalid for synchronization");
  });

  it("rejects malformed Note shortcut state before fingerprinting or no-op planning", () => {
    const valid = shortcutState([], 1, acceptedShortcut("a", "Valid shortcut"));
    const value = valid.value as Record<string, unknown>;
    const malformedValues = [
      { ...value, enabled: "yes" },
      { ...value, entries: "invalid" },
      { ...value, entries: [{ ...acceptedShortcut("a", "Valid shortcut"), evidence: "invalid" }] },
      { ...value, entries: [{ ...acceptedShortcut("a", "Valid shortcut"), created_at: "invalid" }] },
      { ...value, updated_at: "invalid" },
      { ...value, schedule_range_identity: 1 },
    ];
    for (const malformedValue of malformedValues) {
      const malformed = { ...valid, value: malformedValue } as AccountSyncEntity;
      expect(() => accountSyncFingerprint(snapshot([malformed]))).toThrow("invalid for synchronization");
      expect(() => plan(snapshot([malformed]), snapshot([malformed]), snapshot([malformed]))).toThrow("invalid for synchronization");
    }
  });

  it("normalizes equivalent UTC instant encodings without changing local dates or times", () => {
    const local: AccountSyncEntity = { kind: "occurrence", id: "o", value: { id: "o", scheduled_for: "2026-09-01T12:00:00.123456789Z", local_date: "2026-09-01", scheduled_time: "08:00:00" } };
    const hosted: AccountSyncEntity = { ...local, value: { ...local.value as object, scheduled_for: "2026-09-01T12:00:00.123457+00:00" } };
    const result = plan(snapshot([local]), snapshot([local]), snapshot([hosted]));
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites).toEqual([]);
    expect(result.hostedWrites).toEqual([]);
    expect(result.fingerprints.local).toBe(result.fingerprints.hosted);
    expect(result.mergedEntities.find(({ kind }) => kind === "occurrence")?.value).toMatchObject({ local_date: "2026-09-01", scheduled_time: "08:00:00", scheduled_for: "2026-09-01T12:00:00.123457Z" });
  });

  it("uses PostgreSQL bytewise entity ordering and half-even microsecond rounding", () => {
    const entities: AccountSyncEntity[] = [
      { kind: "schedule_slot", id: "slot", value: { id: "slot", created_at: "2026-09-01T12:00:00.123456500Z" } },
      { kind: "schedule", id: "schedule", value: { id: "schedule", created_at: "2026-09-01T12:00:00.123457500Z", metadata: { "𐀀": 2, "": 1 } } },
      { kind: "occurrence", id: "carry", value: { id: "carry", scheduled_for: "2026-09-01T12:00:00.999999500Z" } },
    ];
    const result = plan(empty, snapshot(entities), empty);
    expect(result.mergedEntities.filter(({ kind }) => ["occurrence", "schedule", "schedule_slot"].includes(kind)).map(({ kind }) => kind)).toEqual(["occurrence", "schedule", "schedule_slot"]);
    expect(result.mergedEntities.filter(({ kind }) => ["occurrence", "schedule", "schedule_slot"].includes(kind)).map(({ value }) => value)).toMatchObject([
      { scheduled_for: "2026-09-01T12:00:01.000000Z" },
      { created_at: "2026-09-01T12:00:00.123458Z", metadata: { "𐀀": 2, "": 1 } },
      { created_at: "2026-09-01T12:00:00.123456Z" },
    ]);
    expect(accountSyncFingerprint(snapshot(entities))).toBe(result.fingerprints.merged);
  });

  it("ignores database-generated occurrence range identity across stores", () => {
    const occurrence = (identity: number): AccountSyncEntity => ({ kind: "occurrence", id: "o", value: { id: "o", status: "unresolved", schedule_range_identity: identity } });
    const local = snapshot([occurrence(-1)]), hosted = snapshot([occurrence(999)]);
    expect(plan(local, local, hosted).localWrites).toEqual([]);
    expect(plan(local, local, hosted).fingerprints.local).toBe(plan(local, local, hosted).fingerprints.hosted);
  });

  it("ignores only server-managed updated_at drift in comparisons and fingerprints", () => {
    const local = snapshot([{ kind: "category", id: "c", value: { id: "c", name: "A", updated_at: "2026-09-01T12:00:00Z", metadata: { updated_at: "keep-a" } } }]);
    const hosted = snapshot([{ kind: "category", id: "c", value: { id: "c", name: "A", updated_at: "2026-09-01T12:01:00Z", metadata: { updated_at: "keep-a" } } }]);
    const result = plan(local, local, hosted);
    expect(result.localWrites).toEqual([]);
    expect(result.hostedWrites).toEqual([]);
    expect(result.fingerprints.local).toBe(result.fingerprints.hosted);
  });

  it("repairs deletion of protected Behavior and provenance rows from the retained copy", () => {
    for (const kind of ["behavior", "import_run", "imported_note", "imported_intervention"] as const) {
      const base = snapshot([{ kind, id: kind, value: { id: kind } }]);
      const result = plan(base, empty, base);
      expect(result.conflicts).toEqual([]);
      expect(result.localWrites).toContainEqual(expect.objectContaining({ kind, id: kind, operation: "upsert" }));
    }
  });

  it("retains every reminder while its Occurrence remains", () => {
    const occurrence: AccountSyncEntity = { kind: "occurrence", id: "o", value: { id: "o", status: "unresolved" } };
    const reminder: AccountSyncEntity = { kind: "reminder_delivery", id: "r", value: { id: "r", occurrence_id: "o", status: "failed" } };
    const baseline = snapshot([occurrence, reminder]);
    expect(plan(baseline, snapshot([occurrence]), baseline).localWrites).toMatchObject([
      { kind: "reminder_delivery", id: "r", operation: "upsert" },
    ]);
  });

  it("repairs deletion of a resolved or annotated Occurrence and reviews another edited one", () => {
    const occurrence = (status: "unresolved" | "completed"): AccountSyncEntity => ({ kind: "occurrence", id: "o", value: { id: "o", status } });
    const resolved = snapshot([occurrence("completed")]);
    expect(plan(resolved, empty, resolved).localWrites).toContainEqual(expect.objectContaining({ kind: "occurrence", id: "o", operation: "upsert" }));
    // Ticket 405 (B25): neither store deletes an Occurrence with a Note, so its deletion is not offered.
    const unresolved = snapshot([occurrence("unresolved")]), hosted = snapshot([{ ...occurrence("unresolved"), value: { id: "o", status: "unresolved", note: "changed" } }]);
    expect(plan(unresolved, empty, hosted).conflicts).toEqual([]);
    expect(plan(unresolved, empty, hosted).localWrites).toContainEqual(expect.objectContaining({ kind: "occurrence", id: "o", operation: "upsert" }));
    const moved = snapshot([{ ...occurrence("unresolved"), value: { id: "o", status: "unresolved", scheduled_for: "2026-09-01T13:00:00Z" } }]);
    expect(plan(unresolved, empty, moved).conflicts).toMatchObject([{ kind: "occurrence", id: "o", reason: "delete_vs_update" }]);
  });

  it("fails the whole plan on concurrent updates and delete versus update", () => {
    const base = snapshot([row("a", "A"), row("b", "B"), row("c", "C")]);
    const result = plan(base, snapshot([row("a", "Local"), row("c", "Local")]), snapshot([row("a", "Hosted"), row("b", "Changed"), row("c", "C")]));
    expect(result.conflicts.map(({ id, reason }) => [id, reason])).toEqual([["a", "concurrent_update"]]);
    expect(result.localWrites).toEqual([]); expect(result.hostedWrites).toEqual([]); expect(result.mergedEntities).toEqual([]); expect(result.idempotencyKey).toBeNull();
  });

  it("unions append-only history but rejects rewrites, deletions, id collisions, and branches", () => {
    const prior = history("prior", "occ", null), localNext = history("local", "occ", "prior"), hostedNext = history("hosted", "occ", "prior");
    expect(plan(snapshot([prior]), snapshot([prior, history("l", "other", null)]), snapshot([prior, history("h", "third", null)])).conflicts).toEqual([]);
    // D39 (Ticket 405, B30): an Unresolved scheduled Occurrence leaves with its history; the
    // account cascades the events, so its plan carries the Occurrence deletion alone.
    const removed = plan(snapshot([prior]), empty, snapshot([prior]));
    expect(removed.hostedWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`)).toEqual(["delete:occurrence:occ"]);
    expect(removed.mergedEntities.some(({ kind }) => kind === "status_event")).toBe(false);
    expect(() => plan(empty, snapshot([history("same", "occ", null)]), snapshot([{ ...history("same", "occ", null), value: { id: "same", occurrence_id: "different" } }]))).toThrow("incompatible append-only history");
    // Ticket 405 (B10): two devices revising one event open a review of the Occurrence.
    expect(plan(snapshot([prior]), snapshot([prior, localNext]), snapshot([prior, hostedNext])).conflicts).toMatchObject([{ kind: "occurrence", id: "occ", reason: "history_branch" }]);
  });

  it("accepts a linear multi-event status chain created on one side", () => {
    const prior = history("prior", "occ", null), next = history("next", "occ", "prior"), final = history("final", "occ", "next");
    expect(plan(snapshot([prior]), snapshot([prior, next, final]), snapshot([prior])).conflicts).toEqual([]);
  });

  it("preserves same-status hosted branches only during first hydration", () => {
    const first = history("first", "occ", null), second = history("second", "occ", null);
    const hydrated = resolveAccountSync({ accountLinkId: "link", baseline: empty, local: empty, hosted: snapshot([first, second]), firstHostedHydration: true });
    expect(hydrated.conflicts).toEqual([]);
    expect(hydrated.hostedWrites).toEqual([]);
    expect(hydrated.localWrites.filter(({ kind }) => kind === "status_event")).toMatchObject([{ id: "first", operation: "upsert" }, { id: "second", operation: "upsert" }]);
    expect(hydrated.mergedEntities.filter(({ kind }) => kind === "status_event").map(({ id }) => id)).toEqual(["first", "second"]);

    // Ticket 405 (B9, B10): a hosted branch the local copy adds nothing to is taken; a local one is reviewed.
    expect(resolveAccountSync({ accountLinkId: "link", baseline: empty, local: empty,
      hosted: snapshot([first, history("different", "occ", null, "not_completed")]), firstHostedHydration: true }).conflicts).toEqual([]);
    expect(resolveAccountSync({ accountLinkId: "link", baseline: empty, local: snapshot([first, second]), hosted: empty, firstHostedHydration: true }).conflicts)
      .toMatchObject([{ kind: "occurrence", id: "occ", reason: "history_branch" }]);
    const prior = history("prior", "later", null);
    expect(resolveAccountSync({ accountLinkId: "link", baseline: snapshot([prior]), local: snapshot([prior]),
      hosted: snapshot([prior, history("next-a", "later", "prior"), history("next-b", "later", "prior")]), firstHostedHydration: true }).conflicts).toEqual([]);
  });

  it("produces stable fingerprints regardless of row, object-key, and owner order", () => {
    const first = snapshot([row("b", "B"), { kind: "category", id: "a", value: { name: "A", id: "a" } }]);
    const second = snapshot([{ kind: "category", id: "a", value: { id: "a", name: "A" } }, row("b", "B", "different-owner")]);
    expect(plan(first, first, first).fingerprints!).toEqual(plan(second, second, second).fingerprints!);
    expect(plan(first, first, first).idempotencyKey).toBe(plan(second, second, second).idempotencyKey);
  });

  it("preserves domain revision fields while removing ownership", () => {
    const revised: AccountSyncEntity = { kind: "behavior", id: "a", value: { id: "a", revision: 3, user_id: "local", metadata: { user_id: "provenance-owner" } } };
    expect(plan(empty, snapshot([revised]), empty).hostedWrites[0].value).toEqual({
      archive_notes: [], default_duration_minutes: null, end_on: null, end_time: null,
      pause_from_on: null, pause_from_time: null, pause_back_on: null, auto_archived_at: null, location_text: null, is_opportunity: false,
      where_kind: null, parent_behavior_id: null, sub_behavior_sort_order: 0, inherit_parent_schedule: false, routine_schedule: null, alongside: null,
      id: "a", revision: 3, metadata: { user_id: "provenance-owner" },
    });
  });

  it("rejects duplicate identities and collection rows above the ceiling", () => {
    expect(() => plan(empty, rawSnapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, row("a", "A"), row("a", "A")]), empty)).toThrow("Duplicate account synchronization entity");
    const rows = Array.from({ length: ACCOUNT_SYNC_ROW_LIMIT + 1 }, (_, index) => row(String(index), "A"));
    expect(() => plan(empty, snapshot(rows), empty)).toThrow("exceeds 100,000 rows");
  });

  it("applies reviewed winners and rejects a stale review", () => {
    const base = snapshot([row("a", "A")]), local = snapshot([row("a", "Local")]), hosted = snapshot([row("a", "Hosted")]);
    const review = plan(base, local, hosted);
    const resolved = resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "behavior", id: "a", choice: "local" }] });
    expect(resolved.conflicts).toEqual([]);
    expect(withoutMintedHistory(resolved.hostedWrites)).toMatchObject([{ id: "a", value: { id: "a", title: "Local" } }]);
    expect(withoutMintedHistory(resolved.localWrites)).toEqual([]);
    const accountWinner = resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "behavior", id: "a", choice: "hosted" }] });
    expect(accountWinner.localWrites).toMatchObject([{ id: "a", operation: "upsert", value: { id: "a", title: "Hosted" } }]);
    expect(accountWinner.hostedWrites).toEqual([]);
    expect(() => resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local: snapshot([row("a", "Changed again")]), hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "behavior", id: "a", choice: "local" }] })).toThrow("review is stale");
  });

  it("applies a reviewed Behavior winner when each side appended its own configuration event", () => {
    // Test Mac, November 20, 2026: the Mac archived a Behavior at midnight while the web archived it
    // by hand. Each side wrote a configuration event and pointed the Behavior at it.
    const event = (id: string): AccountSyncEntity => ({ kind: "configuration_event", id, value: { id, behavior_id: "a", user_id: "owner" } });
    const behavior = (title: string, eventId: string): AccountSyncEntity => ({ kind: "behavior", id: "a", value: { id: "a", title, current_configuration_event_id: eventId, user_id: "owner" } });
    const base = snapshot([event("config-base"), behavior("Running", "config-base")]);
    const local = snapshot([event("config-base"), event("config-mac"), behavior("Archived on the Mac", "config-mac")]);
    const hosted = snapshot([event("config-base"), event("config-account"), behavior("Archived on the web", "config-account")]);
    const review = plan(base, local, hosted);
    expect(review.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:a"]);
    const resolve = (choice: "local" | "hosted") => resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "behavior", id: "a", choice }] });
    const writes = (list: readonly { kind: string; id: string }[]) => list.map(({ kind, id }) => `${kind}:${id}`).sort();

    const account = resolve("hosted");
    expect(account.mergedEntities).toContainEqual(expect.objectContaining({ kind: "behavior", value: expect.objectContaining({ current_configuration_event_id: "config-account" }) }));
    expect(writes(account.localWrites)).toEqual(["behavior:a", "configuration_event:config-account"]);
    expect(writes(account.hostedWrites)).toEqual(["configuration_event:config-mac"]);

    const mac = resolve("local");
    expect(mac.mergedEntities).toContainEqual(expect.objectContaining({ kind: "behavior", value: expect.objectContaining({ current_configuration_event_id: "config-mac" }) }));
    expect(writes(withoutMintedHistory(mac.localWrites))).toEqual(["configuration_event:config-account"]);
    expect(writes(withoutMintedHistory(mac.hostedWrites))).toEqual(["behavior:a", "configuration_event:config-mac"]);
  });

  it("brings back a Category the other side deleted when a reviewed Behavior winner still uses it", () => {
    const category: AccountSyncEntity = { kind: "category", id: "c", value: { id: "c", name: "Health", user_id: "owner" } };
    const behavior = (title: string, categoryId: string | null): AccountSyncEntity => ({ kind: "behavior", id: "a", value: { id: "a", title, category_id: categoryId, user_id: "owner" } });
    // Ticket 405 (B16): the winner keeps the groups it changed, here its title and its Category.
    const base = snapshot([category, behavior("Running", null)]);
    const kept = snapshot([category, behavior("Running on the Mac", "c")]);
    const deleted = snapshot([behavior("Running on the web", null)]);
    const keys = (list: readonly { kind: string; id: string }[]) => list.map(({ kind, id }) => `${kind}:${id}`).sort();
    for (const [local, hosted, choice] of [[kept, deleted, "local"], [deleted, kept, "hosted"]] as const) {
      const review = plan(base, local, hosted);
      expect(review.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toContain("behavior:a");
      const resolved = resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted, reviewedFingerprints: review.fingerprints,
        decisions: review.conflicts.map(({ kind, id }) => ({ kind, id, choice })) });
      expect(resolved.mergedEntities).toContainEqual(expect.objectContaining({ kind: "category", id: "c", value: expect.objectContaining({ name: "Health" }) }));
      expect(resolved.mergedEntities).toContainEqual(expect.objectContaining({ kind: "behavior", id: "a", value: expect.objectContaining({ title: "Running on the Mac", category_id: "c" }) }));
      const restored = choice === "local" ? resolved.hostedWrites : resolved.localWrites;
      expect(keys(withoutMintedHistory(restored))).toEqual(["behavior:a", "category:c"]);
      const merged = { entities: resolved.mergedEntities };
      expect(plan(merged, merged, merged).hostedWrites).toEqual([]);
    }
  });

  it("retains processing claims when a reviewed reminder winner has no claim", () => {
    const claim = "2026-09-11T03:00:39.179039Z";
    const delivery = (status: string, processing_started_at: string | null): AccountSyncEntity => ({
      kind: "reminder_delivery", id: "r", value: { id: "r", occurrence_id: "o", status, processing_started_at },
    });
    const baseline = snapshot([delivery("pending", null)]);
    for (const status of ["pending", "sent", "failed"]) {
      for (const choice of ["local", "hosted"] as const) {
        const cancelled = snapshot([delivery("cancelled", null)]), processed = snapshot([delivery(status, claim)]);
        const local = choice === "local" ? cancelled : processed, hosted = choice === "local" ? processed : cancelled;
        const review = plan(baseline, local, hosted);
        expect(review.conflicts).toMatchObject([{ kind: "reminder_delivery", id: "r" }]);
        const input = { accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: review.fingerprints,
          decisions: [{ kind: "reminder_delivery" as const, id: "r", choice }] };
        const resolved = resolveReviewedAccountSync(input);
        expect(resolved.mergedEntities.find(({ id }) => id === "r")?.value).toMatchObject({ status: "cancelled", processing_started_at: claim });
        for (const writes of [resolved.localWrites, resolved.hostedWrites]) {
          expect(writes.find(({ id }) => id === "r")?.value).toMatchObject({ status: "cancelled", processing_started_at: claim });
        }
        expect(resolveReviewedAccountSync(input)).toEqual(resolved);
        const merged = { entities: resolved.mergedEntities };
        expect(plan(merged, merged, merged).hostedWrites).toEqual([]);
      }
    }
  });

  it("retains processing claims in ordinary synchronization without resurrecting deleted reminders", () => {
    const claimed: AccountSyncEntity = { kind: "reminder_delivery", id: "r", value: {
      id: "r", occurrence_id: "o", status: "pending", processing_started_at: "2026-09-11T03:00:39.179039Z",
    } };
    const cancelled: AccountSyncEntity = { ...claimed, value: { id: "r", occurrence_id: "o", status: "cancelled", processing_started_at: null } };
    const baseline = snapshot([claimed]), changed = snapshot([cancelled]);
    for (const [local, hosted] of [[changed, baseline], [baseline, changed]]) {
      const result = plan(baseline, local, hosted);
      expect(result.conflicts).toEqual([]);
      expect(result.mergedEntities.find(({ id }) => id === "r")?.value).toMatchObject({
        status: "cancelled", processing_started_at: "2026-09-11T03:00:39.179039Z",
      });
    }
    const retained = snapshot(completeRows([{ kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status: "unresolved" } }, claimed]));
    expect(plan(retained, snapshot(completeRows()), retained).mergedEntities.some(({ id }) => id === "r")).toBe(false);
  });

  it("produces legal upsert or delete plans for both delete-versus-update choices", () => {
    const category = (name: string): AccountSyncEntity => ({ kind: "category", id: "c", value: { id: "c", name } });
    const base = snapshot([category("Base")]), local = empty, hosted = snapshot([category("Account")]), review = plan(base, local, hosted);
    expect(review.conflicts).toMatchObject([{ kind: "category", id: "c", reason: "delete_vs_update" }]);
    const keepDeleted = resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "category", id: "c", choice: "local" }] });
    expect(keepDeleted.hostedWrites).toMatchObject([{ kind: "category", id: "c", operation: "delete" }]);
    const keepAccount = resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "category", id: "c", choice: "hosted" }] });
    expect(keepAccount.localWrites).toMatchObject([{ kind: "category", id: "c", operation: "upsert" }]);
  });

  it("does not offer Keep both when duplicating one identity would break graph references", () => {
    const category = (name: string): AccountSyncEntity => ({ kind: "category", id: "c", value: { id: "c", name } });
    const base = snapshot([category("Base")]), local = snapshot([category("Mac")]), hosted = snapshot([category("Account")]);
    const review = plan(base, local, hosted);
    expect(() => resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "category", id: "c", choice: "both", duplicateId: "copy" }] })).toThrow("Keep both is unavailable");
  });

  it("reviews local and cross-side history branches and takes a hosted one (Ticket 405, B9, B10)", () => {
    const prior = history("prior", "occ", null), first = history("first", "occ", "prior"), second = history("second", "occ", "prior");
    expect(plan(snapshot([prior]), snapshot([prior, first, second]), snapshot([prior])).conflicts).toMatchObject([{ kind: "occurrence", id: "occ", reason: "history_branch" }]);
    expect(plan(snapshot([prior]), snapshot([prior]), snapshot([prior, first, second])).conflicts).toEqual([]);
    expect(plan(snapshot([prior]), snapshot([prior, first]), snapshot([prior, second])).conflicts).toMatchObject([{ kind: "occurrence", id: "occ", reason: "history_branch" }]);
  });
});


describe("archive notes in account synchronization", () => {
  const first = { id: "11111111-1111-4111-8111-111111111111", archived_at: "2026-09-01T12:00:00Z", updated_at: "2026-09-01T12:00:00Z", note: "Program finished" };
  const withNotes = (notes: typeof first[]): AccountSyncSnapshot => snapshot([{ kind: "behavior", id: "b", value: { id: "b", title: "Walk", archive_notes: notes } }]);
  it("treats an older baseline as empty and transfers all later archive entries", () => {
    const base = snapshot([row("b", "Walk")]);
    expect(plan(base, withNotes([]), withNotes([])).hostedWrites).toEqual([]);
    const second = { ...first, id: "22222222-2222-4222-8222-222222222222", note: "Routine established" };
    const result = plan(base, withNotes([first, second]), withNotes([]));
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites[0].value).toMatchObject({ archive_notes: [first, second] });
  });
  it("requires review for concurrent note edits without issuing writes", () => {
    const result = plan(withNotes([first]), withNotes([{ ...first, note: "Local correction" }]), withNotes([{ ...first, note: "Account correction" }]));
    expect(result.conflicts).toMatchObject([{ kind: "behavior", reason: "concurrent_update" }]);
    expect(result.hostedWrites).toEqual([]);
    expect(result.localWrites).toEqual([]);
  });
  it("rejects malformed archive history before planning a write", () => {
    expect(() => plan(empty, withNotes([first, first]), empty)).toThrow(/duplicated/);
  });
});

describe("Behavior persistence fields in account synchronization", () => {
  const behavior = (value: Record<string, unknown>): AccountSyncSnapshot => snapshot([{
    kind: "behavior", id: "b", value: { id: "b", title: "Walk", archive_notes: [], ...value },
  } as AccountSyncEntity]);

  it("normalizes legacy rows and carries complete fields into writes", () => {
    const result = plan(snapshot([row("b", "Walk")]), behavior({
      default_duration_minutes: 30,
      end_date: "2026-10-01",
      auto_archived_at: null,
    }), behavior({}));
    expect(result.hostedWrites[0].value).toMatchObject({
      default_duration_minutes: 30,
      end_on: "2026-09-30",
      end_time: null,
      pause_from_on: null,
      auto_archived_at: null,
    });
    expect(result.hostedWrites[0].value).not.toHaveProperty("end_date");
  });

  // Mac 0.1.12 to 0.1.13: the saved baseline still holds end_date, while the local rows
  // (migration 0026) and the hosted rows (contract 7 migration) both hold end_on. Edits
  // made on 0.1.12 before the upgrade must still reach the account, with no conflict.
  it("flushes edits made under contract 6 after the Mac upgrade", () => {
    const run = { end_on: "2026-11-30", end_time: null, pause_from_on: null, pause_from_time: null, pause_back_on: null };
    const baseline = snapshot([
      { kind: "behavior", id: "b", value: { id: "b", title: "Walk", archive_notes: [], end_date: "2026-12-01" } },
      { kind: "behavior", id: "c", value: { id: "c", title: "Read", archive_notes: [], end_date: null } },
    ] as AccountSyncEntity[]);
    const local = snapshot([
      { kind: "behavior", id: "b", value: { id: "b", title: "Walk daily", archive_notes: [], ...run } },
      { kind: "behavior", id: "c", value: { id: "c", title: "Read", archive_notes: [], ...run, end_on: null } },
    ] as AccountSyncEntity[]);
    const hosted = snapshot([
      { kind: "behavior", id: "b", value: { id: "b", title: "Walk", archive_notes: [], ...run } },
      { kind: "behavior", id: "c", value: { id: "c", title: "Read", archive_notes: [], ...run, end_on: null } },
    ] as AccountSyncEntity[]);
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(withoutMintedHistory(result.localWrites)).toEqual([]);
    expect(withoutMintedHistory(result.hostedWrites)).toHaveLength(1);
    expect(result.hostedWrites[0]).toMatchObject({ kind: "behavior", id: "b", value: { title: "Walk daily", ...run } });
    expect(result.hostedWrites[0].value).not.toHaveProperty("end_date");
  });

  it("carries end and pause fields into writes", () => {
    const run = { end_on: "2026-12-01", end_time: "18:30:00", pause_from_on: "2026-11-21", pause_from_time: null, pause_back_on: "2026-11-24" };
    const result = plan(snapshot([row("b", "Walk")]), behavior(run), behavior({}));
    expect(result.hostedWrites[0].value).toMatchObject(run);
  });

  it.each([
    { default_duration_minutes: 0 },
    { default_duration_minutes: 1.5 },
    { end_date: "2026-02-30" },
    { end_on: "2026-02-30" },
    { end_on: "0001-01-01" },
    { end_on: "2026-12-01", end_time: "18:30" },
    { end_time: "18:30:00" },
    { pause_from_on: "2026-11-21" },
    { pause_from_on: "2026-11-21", pause_back_on: "2026-11-21" },
    { pause_from_time: "08:00:00", pause_back_on: "2026-11-21" },
    { auto_archived_at: "not-an-instant" },
    { auto_archived_at: "2026-09-18T00:00:00Z", active: true, archived_at: null },
  ])("rejects invalid persistence values %#", (invalid) => {
    expect(() => plan(empty, behavior(invalid), empty)).toThrow(/Behavior|archive marker/);
  });
});

describe("hosted travel canonicalization of configuration history (September 22, 2026)", () => {
  const graph = [{ recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 0 }];
  const config = (active: boolean, schedule: unknown = graph): { [key: string]: Json } => ({ category_id: null, schedule_graph: schedule as Json, active, timezone: "UTC" });
  const baselineEvent = (canonical: boolean): AccountSyncEntity => ({ kind: "configuration_event", id: "config-baseline", value: {
    id: "config-baseline", behavior_id: "b", event_kind: "baseline", previous_configuration: null,
    next_configuration: canonical ? { ...config(true), location_text: null } : config(true),
    changed_fields: canonical ? ["category_id", "schedule_graph", "location_text"] : ["category_id", "schedule_graph"] } });
  const revisionEvent = (canonical: boolean, schedule: unknown = graph): AccountSyncEntity => ({ kind: "configuration_event", id: "config-revision", value: {
    id: "config-revision", behavior_id: "b", event_kind: "revision",
    previous_configuration: canonical ? { ...config(true, schedule), location_text: null } : config(true, schedule),
    next_configuration: canonical ? { ...config(false, schedule), location_text: null } : config(false, schedule),
    changed_fields: ["active"] } });
  const behaviorRow: AccountSyncEntity = { kind: "behavior", id: "b", value: { id: "b", title: "Behavior", status: "active" } };

  it("accepts canonicalized hosted rows against pre-travel baseline and local rows without writes", () => {
    const preTravel = snapshot([behaviorRow, baselineEvent(false), revisionEvent(false)]);
    const hosted = snapshot([behaviorRow, baselineEvent(true), revisionEvent(true)]);
    const result = plan(preTravel, preTravel, hosted);
    expect(result.conflicts.filter((item) => item.reason === "history_rewrite")).toEqual([]);
    const touched = [...result.localWrites, ...result.hostedWrites].filter((write) => write.kind === "configuration_event");
    expect(touched).toEqual([]);
  });

  it("still rejects a hosted configuration event whose schedule_graph differs", () => {
    const preTravel = snapshot([behaviorRow, baselineEvent(false), revisionEvent(false)]);
    const hosted = snapshot([behaviorRow, baselineEvent(true), revisionEvent(true, [{ recurrenceRule: { frequency: "daily", interval: 2 }, sortOrder: 0 }])]);
    expect(() => plan(preTravel, preTravel, hosted)).toThrow("The account snapshot rewrites append-only history.");
  });
});


describe("independent occurrence generation", () => {
  const generated = (id: string, extra: Record<string, Json> = {}): AccountSyncEntity => ({ kind: "occurrence", id, value: {
    id, behavior_id: "b", local_date: "2026-10-18", schedule_start_time: "10:00:00", schedule_kind: "exact", schedule_end_time: null,
    scheduled_for: "2026-10-18T14:00:00Z", status: "unresolved", note: null, ...extra,
  } });
  const base = snapshot([row("b", "Behavior")]);
  it("retains the hosted identity and deletes only a newly generated, untouched local duplicate", () => {
    const local = snapshot([row("b", "Behavior"), generated("local")]);
    const hosted = snapshot([row("b", "Behavior"), generated("hosted", { schedule_start_time: "10:00:00.000000" })]);
    const result = plan(base, local, hosted);
    expect(result.hostedWrites).toEqual([]);
    expect(result.localWrites).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "occurrence", id: "local", operation: "delete" }),
      expect.objectContaining({ kind: "occurrence", id: "hosted", operation: "upsert" }),
    ]));
    expect(result.mergedEntities.filter(e => e.kind === "occurrence").map(e => e.id)).toEqual(["hosted"]);
    expect(plan(hosted, hosted, hosted).localWrites).toEqual([]);
  });
  // Ticket 405 (B8): the copy that holds data stays and the clean twin leaves, whichever side holds it.
  const keepsLocal = (result: ReturnType<typeof plan>) => {
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(e => e.kind === "occurrence").map(e => e.id)).toEqual(["local"]);
    expect(result.hostedWrites).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "occurrence", id: "hosted", operation: "delete" }),
      expect.objectContaining({ kind: "occurrence", id: "local", operation: "upsert" }),
    ]));
  };
  it.each<Record<string, Json>>([{ note: "keep" }, { status: "completed" }])("keeps the duplicate that holds user data: %j", (extra) => {
    keepsLocal(plan(base, snapshot([row("b", "Behavior"), generated("local", extra)]), snapshot([row("b", "Behavior"), generated("hosted")])));
    // Ticket 412: when both copies hold data, the account's copy stays and the Mac's twin merges into it.
    const both = plan(base, snapshot([row("b", "Behavior"), generated("local", extra)]), snapshot([row("b", "Behavior"), generated("hosted", { note: "also kept" })]));
    if ("note" in extra) expect(both.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["occurrence:hosted"]);
    else {
      expect(both.conflicts).toEqual([]);
      expect(both.mergedEntities.filter(e => e.kind === "occurrence").map(e => [e.id, (e.value as Record<string, Json>).status, (e.value as Record<string, Json>).note])).toEqual([["hosted", "completed", "also kept"]]);
    }
  });
  it("keeps the duplicate with attached status history", () => {
    keepsLocal(plan(base, snapshot([row("b", "Behavior"), generated("local"), { ...history("event", "local", null), value: { ...(history("event", "local", null).value as object), behavior_id: "b" } }]), snapshot([row("b", "Behavior"), generated("hosted")])));
  });
  it.each(["time_session", "imported_intervention"] as const)("keeps a duplicate with an attached %s", (kind) => {
    const attachment: AccountSyncEntity = { kind, id: "attachment", value: { id: "attachment", occurrence_id: "local", behavior_id: "b", status: "pending" } };
    keepsLocal(plan(base, snapshot([row("b", "Behavior"), generated("local"), attachment]), snapshot([row("b", "Behavior"), generated("hosted")])));
  });
  it("drops a clean local duplicate with its pending reminder", () => {
    const attachment: AccountSyncEntity = { kind: "reminder_delivery", id: "attachment", value: { id: "attachment", occurrence_id: "local", status: "pending" } };
    const result = plan(base, snapshot([row("b", "Behavior"), generated("local"), attachment]), snapshot([row("b", "Behavior"), generated("hosted")]));
    expect(result.mergedEntities.filter(e => e.kind === "occurrence" || e.kind === "reminder_delivery").map(e => e.id)).toEqual(["hosted"]);
    expect(result.localWrites.filter(({ operation }) => operation === "delete").map(({ kind, id }) => `${kind}:${id}`).sort()).toEqual(["occurrence:local", "reminder_delivery:attachment"]);
  });
  it("keeps distinct overlapping exact and range schedule identities", () => {
    const result = plan(base, snapshot([row("b", "Behavior"), generated("local", { schedule_kind: "range", schedule_end_time: "11:00:00" })]), snapshot([row("b", "Behavior"), generated("hosted")]));
    expect(result.mergedEntities.filter(e => e.kind === "occurrence")).toHaveLength(2);
  });
});

describe("Ticket 216 place label synchronization", () => {
  const key = "k".repeat(43);
  const settings = (enabled: boolean, updatedAt: string): AccountSyncEntity => ({ kind: "place_label_settings", id: "place_labels", value: {
    id: "place_labels", user_id: "owner", enabled, retention: "90_days", enabled_at: enabled ? "2026-10-01T00:00:00Z" : null,
    marker_prompt_dismissed_at: null, updated_at: updatedAt,
  } });
  const marker = (recordedAt: string, latitude = 41_878_100): AccountSyncEntity => ({ kind: "place_marker", id: "home", value: {
    id: "home", user_id: "owner", place_key: key, latitude_e6: latitude, longitude_e6: -87_629_800, accuracy_meters: 20,
    rule_version: "place-label-rules@1", recorded_at: recordedAt,
  } });
  const completed: AccountSyncEntity = { kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status: "completed", local_date: "2026-10-22" } };
  const label = (value = "home", recordedAt = "2026-10-22T13:00:00Z"): AccountSyncEntity => ({ kind: "completion_place_label", id: "o", value: {
    id: "o", user_id: "owner", behavior_id: "b", local_date: "2026-10-22", label: value, rule_version: "place-label-rules@1", recorded_at: recordedAt,
  } });
  const base = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z")]));

  it("uploads labels and markers recorded on the desktop", () => {
    const local = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), marker("2026-10-22T12:00:00Z"), label()]));
    const result = plan(base, local, base);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites.map(({ kind, operation }) => `${kind}:${operation}`).sort()).toEqual(["completion_place_label:upsert", "place_marker:upsert"]);
  });

  it("lets the later marker win and a deletion beat an edit without review", () => {
    const local = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), marker("2026-10-22T12:00:00Z", 41_000_000)]));
    const hosted = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), marker("2026-10-22T12:05:00Z")]));
    const result = plan(base, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites).toMatchObject([{ kind: "place_marker", operation: "upsert", value: { latitude_e6: 41_878_100 } }]);
    const withLabel = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), label("home")]));
    const relabeled = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), label("elsewhere", "2026-10-22T13:01:00Z")]));
    const deleted = plan(withLabel, relabeled, base);
    expect(deleted.conflicts).toEqual([]);
    expect(deleted.localWrites).toMatchObject([{ kind: "completion_place_label", operation: "delete" }]);
  });

  it("drops every location-derived row while labels are off", () => {
    const disabled = snapshot(completeRows([completed, settings(false, "2026-10-02T00:00:00Z")]));
    const local = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), marker("2026-10-22T12:00:00Z"), label()]));
    const result = plan(base, local, disabled);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites).toEqual([]);
    expect(result.localWrites.map(({ kind, operation }) => `${kind}:${operation}`).sort())
      .toEqual(["completion_place_label:delete", "place_label_settings:upsert", "place_marker:delete"]);
  });

  it("drops a label when its occurrence leaves Completed on the other side", () => {
    const withLabel = snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), label()]));
    const reopened = snapshot(completeRows([{ ...completed, value: { ...(completed.value as object), status: "not_completed" } }, settings(true, "2026-10-01T00:00:00Z"),
      history("event", "o", null, "not_completed")]));
    const result = plan(withLabel, withLabel, reopened);
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.some(({ kind }) => kind === "completion_place_label")).toBe(false);
    expect(result.localWrites.some(({ kind, operation }) => kind === "completion_place_label" && operation === "delete")).toBe(true);
  });

  describe("Ticket 383 guess dismissals while labels are off", () => {
    const dismissal = (suggestion: string, dismissedAt = "2026-11-26T12:00:00Z"): AccountSyncEntity => ({ kind: "where_suggestion_dismissal", id: "b", value: {
      id: "b", user_id: "owner", suggestion, rule_version: "where-suggestion-rules@1", dismissed_at: dismissedAt,
    } });
    const off = settings(false, "2026-11-20T00:00:00Z");
    const offBase = snapshot(completeRows([completed, off]));
    const writes = (list: readonly { kind: string; operation: string }[]) => list.map(({ kind, operation }) => `${kind}:${operation}`).sort();

    it.each(["home", "anywhere", "add_place"])("keeps a web dismissal of the %s guess and copies it to the Mac", (suggestion) => {
      const hosted = snapshot(completeRows([completed, off, dismissal(suggestion)]));
      const result = plan(offBase, offBase, hosted);
      expect(result.conflicts).toEqual([]);
      expect(result.hostedWrites).toEqual([]);
      expect(writes(result.localWrites)).toEqual(["where_suggestion_dismissal:upsert"]);
      // The next sync from the merged state changes nothing on either side.
      const merged = snapshot(result.mergedEntities as AccountSyncEntity[]);
      expect(plan(merged, merged, merged).hostedWrites).toEqual([]);
    });

    it("also keeps a no-settings account's guess dismissal", () => {
      const bare = snapshot(completeRows([completed]));
      const result = plan(bare, bare, snapshot(completeRows([completed, dismissal("home")])));
      expect(result.hostedWrites).toEqual([]);
      expect(writes(result.localWrites)).toEqual(["where_suggestion_dismissal:upsert"]);
    });

    it("uploads a guess dismissal made on the Mac while labels are off", () => {
      const result = plan(offBase, snapshot(completeRows([completed, off, dismissal("anywhere")])), offBase);
      expect(result.localWrites).toEqual([]);
      expect(writes(result.hostedWrites)).toEqual(["where_suggestion_dismissal:upsert"]);
    });

    it("applies the hosted guess dismissal on a first-link replacement", () => {
      const hosted = snapshot(completeRows([completed, off, dismissal("home")]));
      const result = resolveFirstLinkReplacement({ accountLinkId: "link", baseline: empty, local: offBase, hosted });
      expect(writes(result.localWrites)).toEqual(["where_suggestion_dismissal:upsert"]);
    });

    it("still drops a saved-place dismissal while labels are off", () => {
      const saved = dismissal(`saved_place:${key}`);
      const result = plan(offBase, offBase, snapshot(completeRows([completed, off, saved])));
      expect(result.localWrites).toEqual([]);
      expect(writes(result.hostedWrites)).toEqual(["where_suggestion_dismissal:delete"]);
    });

    it("turning labels off still clears every dismissal, guess dismissals included", () => {
      const on = settings(true, "2026-10-01T00:00:00Z");
      const withDismissals = snapshot(completeRows([completed, on, dismissal("home")]));
      // Off on the Mac: the store deleted the dismissal; the plan deletes the hosted one.
      const offOnMac = plan(withDismissals, snapshot(completeRows([completed, off])), withDismissals);
      expect(writes(offOnMac.hostedWrites)).toEqual(["place_label_settings:upsert", "where_suggestion_dismissal:delete"]);
      // Off on the web: the hosted trigger deleted it; the plan deletes the Mac's copy.
      const offOnWeb = plan(withDismissals, withDismissals, snapshot(completeRows([completed, off])));
      expect(writes(offOnWeb.localWrites)).toEqual(["place_label_settings:upsert", "where_suggestion_dismissal:delete"]);
      // A guess dismissal made after the turn-off survives the next sync.
      const after = snapshot(completeRows([completed, off, dismissal("home", "2026-11-21T00:00:00Z")]));
      const next = plan(offOnWeb.mergedEntities.length ? snapshot(offOnWeb.mergedEntities as AccountSyncEntity[]) : offBase, offBase, after);
      expect(next.hostedWrites).toEqual([]);
      expect(writes(next.localWrites)).toEqual(["where_suggestion_dismissal:upsert"]);
    });

    it("lets a deletion win over a concurrent guess re-dismissal", () => {
      const on = settings(true, "2026-10-01T00:00:00Z");
      const withDismissal = snapshot(completeRows([completed, on, dismissal("home")]));
      const redismissed = snapshot(completeRows([completed, on, dismissal("anywhere", "2026-11-26T13:00:00Z")]));
      const result = plan(withDismissal, snapshot(completeRows([completed, off])), redismissed);
      expect(result.conflicts).toEqual([]);
      expect(result.mergedEntities.some(({ kind }) => kind === "where_suggestion_dismissal")).toBe(false);
    });

    it("clears a concurrent new guess dismissal when either side turns labels off (matches clear_place_labels_on_disable)", () => {
      const on = settings(true, "2026-10-01T00:00:00Z");
      const onBase = snapshot(completeRows([completed, on]));
      const onWithNewDismissal = snapshot(completeRows([completed, on, dismissal("anywhere")]));
      const offOnly = snapshot(completeRows([completed, off]));
      // Mac turned labels off while web dismissed a guess before seeing the turn-off:
      // Postgres's clear_place_labels_on_disable trigger deletes every dismissal on true -> false.
      const macOff = plan(onBase, offOnly, onWithNewDismissal);
      expect(macOff.conflicts).toEqual([]);
      expect(macOff.mergedEntities.some(({ kind }) => kind === "where_suggestion_dismissal")).toBe(false);
      expect(writes(macOff.hostedWrites)).toEqual(["place_label_settings:upsert", "where_suggestion_dismissal:delete"]);
      expect(macOff.localWrites).toEqual([]);
      // Web turned labels off while Mac concurrently dismissed a guess: local copy clears it too.
      const webOff = plan(onBase, onWithNewDismissal, offOnly);
      expect(webOff.conflicts).toEqual([]);
      expect(webOff.mergedEntities.some(({ kind }) => kind === "where_suggestion_dismissal")).toBe(false);
      expect(writes(webOff.localWrites)).toEqual(["place_label_settings:upsert", "where_suggestion_dismissal:delete"]);
      expect(webOff.hostedWrites).toEqual([]);
      // When both sides are already off (baseline was on), a post-turn-off guess dismissal survives.
      const alreadyOff = plan(onBase, offOnly, snapshot(completeRows([completed, off, dismissal("anywhere", "2026-11-21T00:00:00Z")])));
      expect(alreadyOff.conflicts).toEqual([]);
      expect(writes(alreadyOff.localWrites)).toEqual(["where_suggestion_dismissal:upsert"]);
      expect(alreadyOff.hostedWrites).toEqual([]);
    });
  });

  it("carries learned habits and place labels in one plan in either direction (Tickets 216 and 217)", () => {
    const habits = (minutes: number): AccountSyncEntity => ({ kind: "profile", id: "profile", value: {
      timezone: "UTC", travel_preparation_minutes: minutes, travel_arrival_buffer_minutes: null,
      travel_place_modes: [{ place_key: key, mode: "transit", chosen_at: "2026-10-22T12:00:00.000000Z" }],
      travel_leave_feedback: [], travel_habits_updated_at: "2026-10-22T12:00:00.000000Z",
    } });
    const recorded = [completed, settings(true, "2026-10-01T00:00:00Z"), marker("2026-10-22T12:00:00Z"), label()];
    const upload = plan(base, snapshot(completeRows([...recorded, habits(15)])), base);
    expect(upload.conflicts).toEqual([]);
    expect(upload.hostedWrites.map(({ kind, operation }) => `${kind}:${operation}`).sort())
      .toEqual(["completion_place_label:upsert", "place_marker:upsert", "profile:upsert"]);
    expect(upload.hostedWrites.find(({ kind }) => kind === "profile")?.value).toMatchObject({
      travel_preparation_minutes: 15, travel_place_modes: [{ place_key: key, mode: "transit" }] });
    // Habits changed on the web while the desktop recorded labels: each side receives the other's change.
    const crossed = plan(base, snapshot(completeRows(recorded)), snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), habits(20)])));
    expect(crossed.conflicts).toEqual([]);
    expect(crossed.localWrites.map(({ kind }) => kind)).toEqual(["profile"]);
    expect(crossed.hostedWrites.map(({ kind }) => kind).sort()).toEqual(["completion_place_label", "place_marker"]);
    // Out-of-range learned values fail the whole plan beside valid place labels.
    expect(() => plan(base, snapshot(completeRows([...recorded, habits(61)])), base)).toThrow(/travel habits are invalid/i);
  });

  it("rejects malformed rows and unknown rule versions", () => {
    const bad = (entity: AccountSyncEntity) => () => plan(base, snapshot(completeRows([completed, settings(true, "2026-10-01T00:00:00Z"), entity])), base);
    expect(bad({ ...marker("2026-10-22T12:00:00Z"), value: { ...(marker("2026-10-22T12:00:00Z").value as object), accuracy_meters: 101 } })).toThrow(/place marker is invalid/);
    expect(bad({ ...label(), value: { ...(label().value as object), rule_version: "place-label-rules@2" } })).toThrow(/completion place label is invalid/);
    expect(bad({ ...label(), value: { ...(label().value as object), latitude_e6: 1 } })).toThrow(/Update Cadence/);
    // A label for another Behavior than its occurrence's never survives the merge.
    expect(bad({ ...label(), value: { ...(label().value as object), behavior_id: "other" } })().mergedEntities
      .some(({ kind }) => kind === "completion_place_label")).toBe(false);
  });
});

describe("day note synchronization (Ticket 292)", () => {
  const dayNote = (id: string, note: string | null, overrides: Record<string, string | number | null> = {}): AccountSyncEntity => ({
    kind: "day_note", id, value: { id, local_date: "2026-11-10", note, revision: 1,
      created_at: "2026-11-10T12:00:00Z", updated_at: "2026-11-10T12:00:00Z", user_id: "owner", ...overrides },
  });
  const notes = (result: ReturnType<typeof plan>) => result.mergedEntities.filter(({ kind }) => kind === "day_note")
    .map(({ id, value }) => ({ id, note: (value as Record<string, unknown>).note }));

  it("copies a new day note in either direction", () => {
    const toHosted = plan(empty, snapshot([dayNote("d1", "Travel day")]), empty);
    expect(toHosted.hostedWrites).toEqual([expect.objectContaining({ kind: "day_note", id: "d1", operation: "upsert", expected: null })]);
    const toLocal = plan(empty, empty, snapshot([dayNote("d1", "Travel day")]));
    expect(toLocal.localWrites).toEqual([expect.objectContaining({ kind: "day_note", id: "d1", operation: "upsert" })]);
  });

  it("sends concurrent edits of the same day note to conflict review", () => {
    const base = snapshot([dayNote("d1", "Travel day")]);
    const result = plan(base, snapshot([dayNote("d1", "Local edit", { revision: 2 })]), snapshot([dayNote("d1", "Hosted edit", { revision: 2 })]));
    expect(result.conflicts).toEqual([expect.objectContaining({ kind: "day_note", id: "d1", reason: "concurrent_update" })]);
  });

  it("merges two new notes for the same date into the hosted row without losing either text", () => {
    const result = plan(empty, snapshot([dayNote("local", "Slept badly", { updated_at: "2026-11-10T13:00:00Z" })]),
      snapshot([dayNote("hosted", "Travel day", { revision: 2 })]));
    expect(result.conflicts).toEqual([]);
    expect(notes(result)).toEqual([{ id: "hosted", note: "Travel day\n\nSlept badly" }]);
    const merged = result.mergedEntities.find(({ kind }) => kind === "day_note")!.value as Record<string, unknown>;
    expect(merged).toMatchObject({ revision: 3, updated_at: "2026-11-10T13:00:00.000000Z" });
    expect(result.localWrites.map(({ id, operation }) => `${operation}:${id}`)).toEqual(["delete:local", "upsert:hosted"]);
    expect(result.hostedWrites).toEqual([expect.objectContaining({ kind: "day_note", id: "hosted", operation: "upsert" })]);
  });

  it("keeps the hosted row unchanged when both devices wrote the same text", () => {
    const result = plan(empty, snapshot([dayNote("local", "Travel day")]), snapshot([dayNote("hosted", "Travel day")]));
    expect(notes(result)).toEqual([{ id: "hosted", note: "Travel day" }]);
    expect(result.hostedWrites).toEqual([]);
  });

  it("preserves a repeated paragraph from independent notes and consumes each contribution once", () => {
    const local = snapshot([dayNote("mac", "Repeated")]);
    const hosted = snapshot([dayNote("web", "Original\n\nRepeated")]);
    const applied = plan(empty, local, hosted);
    const committed = { entities: applied.mergedEntities };
    expect(notes(applied)).toEqual([{ id: "web", note: "Original\n\nRepeated\n\nRepeated" }]);
    const retry = resolveAccountSync({ baseline: empty, local, hosted: committed, committedDayNoteCheckpoints: [applied.dayNoteCheckpoint!] });
    expect(retry.hostedWrites).toEqual([]);
    expect(notes(retry)).toEqual(notes(applied));
  });

  describe("retrying a shortcut-assisted day-note merge", () => {
    const mac = "29200000-0000-4000-8000-000000000101";
    const web = "29200000-0000-4000-8000-000000000102";
    const pool = (excluded: string[], revision: number, enabled = true): AccountSyncEntity => ({
      kind: "note_shortcut_state", id: "day_notes", value: {
        id: "day_notes", behavior_id: null, entries: [], excluded_occurrence_ids: excluded,
        enabled, revision, updated_at: "2026-11-10T12:00:00Z",
      },
    });

    it.each([false, true])("finishes when the baseline already contains the pool: %s", (existing) => {
      const previous = existing ? [pool([], 1)] : [];
      const baseline = snapshot(previous);
      const local = snapshot([dayNote(mac, "Mac"), pool([mac], 2)]);
      const first = plan(baseline, local, snapshot([dayNote(web, "Web"), ...previous]));
      expect(first.conflicts).toEqual([]);
      const hosted = { entities: first.mergedEntities };
      const retry = resolveAccountSync({ baseline, local, hosted, committedDayNoteCheckpoints: [first.dayNoteCheckpoint!] });
      expect(retry.conflicts).toEqual([]);
      expect(retry.hostedWrites).toEqual([]);
      expect(retry.mergedEntities).toEqual(first.mergedEntities);
      expect(retry.localWrites).toContainEqual(expect.objectContaining({
        kind: "note_shortcut_state", value: expect.objectContaining({ excluded_occurrence_ids: [mac, web] }),
      }));
    });

    it("keeps a later Mac edit and reviews competing edits to the same shortcut pool", () => {
      const initial = snapshot([dayNote(mac, "Mac"), pool([mac], 1)]);
      const first = plan(empty, initial, snapshot([dayNote(web, "Web")]));
      const local = snapshot([dayNote(mac, "Mac"), pool([mac], 2, false)]);
      const inputs = { baseline: empty, local, hosted: { entities: first.mergedEntities }, committedDayNoteCheckpoints: [first.dayNoteCheckpoint!] };
      const localEdit = resolveAccountSync(inputs);
      expect(localEdit.conflicts).toEqual([]);
      expect(localEdit.hostedWrites).toMatchObject([{ kind: "note_shortcut_state", value: {
        enabled: false, excluded_occurrence_ids: [mac, web], revision: 3,
      } }]);

      const otherNote = "29200000-0000-4000-8000-000000000103";
      const hosted = snapshot([...first.mergedEntities.filter((row) => row.kind !== "note_shortcut_state"), pool([mac, web, otherNote], 3)]);
      const conflict = resolveAccountSync({ ...inputs, hosted });
      expect(conflict.conflicts).toMatchObject([{ kind: "note_shortcut_state", reason: "concurrent_update" }]);
      const reviewed = resolveReviewedAccountSync({ ...inputs, hosted, reviewedFingerprints: conflict.fingerprints,
        decisions: [{ kind: "note_shortcut_state", id: "day_notes", choice: "local" }] });
      expect(reviewed.conflicts).toEqual([]);
      expect(reviewed.mergedEntities.find((row) => row.kind === "note_shortcut_state")?.value).toMatchObject({
        enabled: false, excluded_occurrence_ids: [mac, web, otherNote],
      });
    });

    it("keeps a later hosted preference edit when the Mac has yet to apply the merge", () => {
      const local = snapshot([dayNote(mac, "Mac"), pool([mac], 1)]);
      const first = plan(empty, local, snapshot([dayNote(web, "Web")]));
      const hosted = snapshot([...first.mergedEntities.filter((row) => row.kind !== "note_shortcut_state"), pool([mac, web], 3, false)]);
      const retry = resolveAccountSync({ baseline: empty, local, hosted, committedDayNoteCheckpoints: [first.dayNoteCheckpoint!] });
      expect(retry.conflicts).toEqual([]);
      expect(retry.hostedWrites).toEqual([]);
      expect(retry.localWrites).toContainEqual(expect.objectContaining({
        kind: "note_shortcut_state", value: expect.objectContaining({ enabled: false, excluded_occurrence_ids: [mac, web] }),
      }));
    });
  });

  it("rebases a Mac edit after a partial sync and reviews it if the hosted note also changed", () => {
    const applied = plan(empty, snapshot([dayNote("mac", "Original Mac")]), snapshot([dayNote("web", "Original web")]));
    const local = snapshot([dayNote("mac", "Edited Mac", { revision: 2 })]);
    const retry = { baseline: empty, local, hosted: { entities: applied.mergedEntities }, committedDayNoteCheckpoints: [applied.dayNoteCheckpoint!] };
    expect(notes(resolveAccountSync(retry))).toEqual([{ id: "web", note: "Original web\n\nEdited Mac" }]);

    const concurrent = { ...retry, hosted: snapshot([dayNote("web", "Edited web", { revision: 3 })]) };
    const review = resolveAccountSync(concurrent);
    expect(review.conflicts).toMatchObject([{ id: "web", reason: "concurrent_update" }]);
    const decision = resolveReviewedAccountSync({ ...concurrent, reviewedFingerprints: review.fingerprints,
      decisions: [{ kind: "day_note", id: "web", choice: "hosted" }] });
    expect(notes(decision)).toEqual([{ id: "web", note: "Edited web" }]);
    expect(decision.localWrites).toMatchObject([{ id: "mac", operation: "delete" }, { id: "web", operation: "upsert" }]);
  });

  it("refuses to merge same-date notes that would exceed the limit", () => {
    expect(() => plan(empty, snapshot([dayNote("local", "a".repeat(1500))]), snapshot([dayNote("hosted", "b".repeat(1500))])))
      .toThrow("Shorten one so both fit in 2,000 characters");
  });

  it("rejects invalid day note rows", () => {
    expect(() => plan(empty, snapshot([dayNote("d1", "   ")]), empty)).toThrow("The synced day note is invalid.");
    expect(() => plan(empty, snapshot([dayNote("d1", "x", { local_date: "2026-02-30" })]), empty)).toThrow("The synced day note is invalid.");
    expect(() => plan(empty, snapshot([{ kind: "day_note", id: "d1", value: { id: "d1", note: "x" } }]), empty)).toThrow("Update Cadence before synchronizing day notes.");
  });
});

describe("connector completion records (Ticket 320, contract 5)", () => {
  const behaviorId = "66666666-6666-4666-8666-666666666666";
  const occurrenceId = "77777777-7777-4777-8777-777777777777";
  const linkId = "88888888-8888-4888-8888-888888888888";
  const matchId = "99999999-9999-4999-8999-999999999999";
  const parents: AccountSyncEntity[] = [
    { kind: "behavior", id: behaviorId, value: { id: behaviorId, title: "Gym" } },
    { kind: "occurrence", id: occurrenceId, value: { id: occurrenceId, behavior_id: behaviorId, status: "unresolved", scheduled_for: "2026-11-09T23:00:00Z" } },
  ];
  const link = (enabled = true): AccountSyncEntity => ({ kind: "behavior_source_link", id: linkId, value: {
    id: linkId, behavior_id: behaviorId, source: "hevy", selector_kind: "any", enabled,
    created_at: "2026-11-09T12:00:00Z", updated_at: enabled ? "2026-11-09T12:00:00Z" : "2026-11-10T12:00:00Z",
  } });
  const match = (state = "active"): AccountSyncEntity => ({ kind: "occurrence_source_match", id: matchId, value: {
    id: matchId, occurrence_id: occurrenceId, behavior_id: behaviorId, source: "hevy",
    activity_start_at: "2026-11-09T22:05:00Z", activity_end_at: "2026-11-09T22:50:00Z", role: "attached", state,
    created_at: "2026-11-09T23:00:00Z", updated_at: state === "active" ? "2026-11-09T23:00:00Z" : "2026-11-10T23:00:00Z",
  } });
  const keys = (writes: readonly { kind: string; id: string; operation: string }[]) => writes.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`);

  it("copies hosted records to the Mac and never writes them to the hosted account", () => {
    const base = snapshot(parents), hosted = snapshot([...parents, link(), match()]);
    const result = plan(base, base, hosted);
    expect(result.conflicts).toEqual([]);
    expect(keys(result.localWrites)).toEqual([`upsert:behavior_source_link:${linkId}`, `upsert:occurrence_source_match:${matchId}`]);
    expect(result.hostedWrites).toEqual([]);
  });

  it("lets the hosted row win over a differing or missing local copy, without a conflict", () => {
    const base = snapshot([...parents, link(), match()]);
    const changed = plan(base, snapshot([...parents, link(false), match()]), snapshot([...parents, link(), match("removed")]));
    expect(changed.conflicts).toEqual([]);
    expect(changed.hostedWrites).toEqual([]);
    expect(changed.localWrites).toMatchObject([
      { kind: "behavior_source_link", operation: "upsert", value: { enabled: true } },
      { kind: "occurrence_source_match", operation: "upsert", value: { state: "removed" } },
    ]);
    const missing = plan(base, snapshot(parents), base);
    expect(missing.hostedWrites).toEqual([]);
    expect(keys(missing.localWrites)).toEqual([`upsert:behavior_source_link:${linkId}`, `upsert:occurrence_source_match:${matchId}`]);
    const removedHosted = plan(base, base, snapshot(parents));
    expect(keys(removedHosted.localWrites)).toEqual([`delete:behavior_source_link:${linkId}`, `delete:occurrence_source_match:${matchId}`]);
    expect(removedHosted.hostedWrites).toEqual([]);
  });

  it("drops a match whose Occurrence the Mac deleted, as the hosted cascade does", () => {
    const base = snapshot([...parents, match()]);
    const local = snapshot([parents[0]!]);
    const result = plan(base, local, base);
    expect(result.conflicts).toEqual([]);
    expect(keys(result.hostedWrites)).toEqual([`delete:occurrence:${occurrenceId}`]);
    expect(result.localWrites).toEqual([]);
    expect(result.mergedEntities.some(({ kind }) => kind === "occurrence_source_match")).toBe(false);
  });

  it("orders connector deletes before their parents' deletes", () => {
    const base = snapshot([...parents, match()]);
    const result = plan(base, base, snapshot([parents[0]!]));
    expect(keys(result.localWrites)).toEqual([`delete:occurrence_source_match:${matchId}`, `delete:occurrence:${occurrenceId}`]);
  });

  it("rejects a record with fields a Mac must not hold", () => {
    const leaky: AccountSyncEntity = { ...link(), value: { ...(link().value as Record<string, Json>), selector_keys: ["a".repeat(64)] } };
    expect(() => plan(snapshot(parents), snapshot(parents), snapshot([...parents, leaky]))).toThrow("Update Cadence before synchronizing connector completions.");
    const reversed: AccountSyncEntity = { ...match(), value: { ...(match().value as Record<string, Json>), activity_end_at: "2026-11-09T22:00:00Z" } };
    expect(() => plan(snapshot(parents), snapshot(parents), snapshot([...parents, reversed]))).toThrow("The synced connector completion is invalid.");
  });
});

describe("per-day moves (advisor Phase 2A, contract 6)", () => {
  const behaviorId = "66666666-6666-4666-8666-666666666666";
  const occurrenceId = "77777777-7777-4777-8777-777777777777";
  const moveId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const occurrence = (status = "unresolved"): AccountSyncEntity => ({ kind: "occurrence", id: occurrenceId, value: {
    id: occurrenceId, behavior_id: behaviorId, status, scheduled_for: "2026-11-16T14:00:00Z",
    completed_at: status === "completed" ? "2026-11-16T16:10:00Z" : null,
    status_marked_at: status === "completed" ? "2026-11-16T16:10:00Z" : null,
  } });
  const behavior: AccountSyncEntity = { kind: "behavior", id: behaviorId, value: { id: behaviorId, title: "Gym" } };
  const move: AccountSyncEntity = { kind: "occurrence_move", id: moveId, value: {
    id: moveId, occurrence_id: occurrenceId, behavior_id: behaviorId, local_date: "2026-11-16", weekday: 1,
    timezone: "America/New_York", kind: "move", from_start_at: "2026-11-16T14:00:00Z", from_end_at: "2026-11-16T15:00:00Z",
    from_planned: true, to_start_at: "2026-11-16T16:00:00Z", to_end_at: "2026-11-16T17:00:00Z", to_planned: false,
    duration_source: "behavior_duration", revises_move_id: null, chain_root_id: moveId, chain_position: 1,
    reason: null, source: "person", created_at: "2026-11-16T13:00:00Z",
  } };
  const keys = (writes: readonly { kind: string; id: string; operation: string }[]) => writes.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`);

  it("copies a web move to the Mac and never writes moves to the hosted account", () => {
    const base = snapshot([behavior, occurrence()]);
    const result = plan(base, base, snapshot([behavior, occurrence(), move]));
    expect(result.conflicts).toEqual([]);
    expect(keys(result.localWrites)).toEqual([`upsert:occurrence_move:${moveId}`]);
    expect(result.hostedWrites).toEqual([]);
  });

  it("merges a web move with a Mac status mark without conflict review", () => {
    const base = snapshot([behavior, occurrence()]);
    const result = plan(base, snapshot([behavior, occurrence("completed")]), snapshot([behavior, occurrence(), move]));
    expect(result.conflicts).toEqual([]);
    expect(keys(result.hostedWrites)).toEqual([`upsert:occurrence:${occurrenceId}`]);
    expect(keys(result.localWrites)).toEqual([`upsert:occurrence_move:${moveId}`]);
  });

  it("keeps a move whose Occurrence is gone, as history", () => {
    const base = snapshot([behavior, move]);
    const result = plan(base, base, base);
    expect(result.mergedEntities.some(({ kind }) => kind === "occurrence_move")).toBe(true);
  });

  it("copies the server's timezone supersede record to the Mac", () => {
    const supersedeId = "2a030000-0000-4000-8000-0000000000aa";
    const supersede: AccountSyncEntity = { kind: "occurrence_move", id: supersedeId, value: {
      ...(move.value as Record<string, Json>), id: supersedeId, kind: "supersede", timezone: "Europe/London",
      from_start_at: "2026-11-16T16:00:00Z", from_end_at: "2026-11-16T17:00:00Z", from_planned: false,
      to_start_at: "2026-11-16T14:00:00Z", to_end_at: "2026-11-16T14:00:00Z", to_planned: true,
      duration_source: "restored", revises_move_id: moveId, chain_position: 2, reason: "timezone_change", source: "system",
    } };
    const base = snapshot([behavior, occurrence(), move]);
    const result = plan(base, base, snapshot([behavior, occurrence(), move, supersede]));
    expect(result.conflicts).toEqual([]);
    expect(keys(result.localWrites)).toEqual([`upsert:occurrence_move:${supersedeId}`]);
  });

  it("rejects a move carrying fields a Mac must not hold, or an invalid shape", () => {
    const leaky: AccountSyncEntity = { ...move, value: { ...(move.value as Record<string, Json>), idempotency_key: "k" } };
    expect(() => plan(snapshot([behavior]), snapshot([behavior]), snapshot([behavior, leaky]))).toThrow("Update Cadence before synchronizing moved Occurrences.");
    const broken: AccountSyncEntity = { ...move, value: { ...(move.value as Record<string, Json>), chain_position: 2 } };
    expect(() => plan(snapshot([behavior]), snapshot([behavior]), snapshot([behavior, broken]))).toThrow("The synced move is invalid.");
  });
});

describe("account sync contract 8 (Behaviors of Opportunity)", () => {
  const unscheduled = (extra: Record<string, Json> = {}): AccountSyncEntity => ({
    kind: "behavior", id: "b", value: { id: "b", title: "Walk", is_opportunity: true, recurrence_rule: null, scheduled_time: null, ...extra },
  });
  const added = (extra: Record<string, Json> = {}): AccountSyncEntity => ({
    kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status: "unresolved", note: null, origin: "opportunity", added_by: "user",
      local_date: "2026-09-01", schedule_kind: "exact", schedule_start_time: "08:00:00", schedule_end_time: null, ...extra },
  });
  const valueOf = (entities: readonly AccountSyncEntity[], key: string) => entities.find((entity) => `${entity.kind}:${entity.id}` === key)?.value;

  it("reads older baselines as scheduled Behaviors and scheduled Occurrences", () => {
    const old = snapshot(completeRows([occurrence()]));
    const result = plan(old, old, old);
    expect(valueOf(result.mergedEntities, "behavior:b")).toMatchObject({ is_opportunity: false });
    expect(valueOf(result.mergedEntities, "occurrence:o")).toMatchObject({ origin: "scheduled", added_by: null });
    expect(result.hostedWrites).toEqual([]);
    expect(accountSyncFingerprint(old)).toBe(accountSyncFingerprint(snapshot(completeRows([{ ...occurrence(), value: { ...(occurrence().value as Record<string, Json>), origin: "scheduled", added_by: null } }]))));
  });

  it("carries an unscheduled opportunity Behavior and its added Occurrence round trip", () => {
    const local = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled(), added()]);
    const result = plan(empty, local, empty);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites.map(({ kind, value }) => [kind, value])).toEqual(expect.arrayContaining([
      ["behavior", expect.objectContaining({ is_opportunity: true, recurrence_rule: null, scheduled_time: null })],
      ["occurrence", expect.objectContaining({ origin: "opportunity", added_by: "user" })],
    ]));
    const synced = { entities: result.mergedEntities };
    expect(plan(synced, synced, synced).hostedWrites).toEqual([]);
  });

  it("refuses a scheduled Behavior without a schedule", () => {
    const local = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled({ is_opportunity: false })]);
    expect(() => plan(empty, local, empty)).toThrow("needs a schedule");
  });

  it("refuses an origin and added_by that do not match", () => {
    for (const bad of [{ origin: "opportunity", added_by: null }, { origin: "scheduled", added_by: "chat" }, { origin: "opportunity", added_by: "robot" }]) {
      const local = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled(), added(bad)]);
      expect(() => plan(empty, local, empty)).toThrow("origin is invalid");
    }
  });

  it("keeps origin immutable on an existing synced Occurrence", () => {
    const base = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled(), added()]);
    const rewritten = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled(), added({ origin: "scheduled", added_by: null })]);
    expect(() => plan(base, rewritten, base)).toThrow("keeps its origin");
  });

  it("does not coalesce an added Occurrence with a scheduled one at the same time", () => {
    const scheduledHosted: AccountSyncEntity = { kind: "occurrence", id: "s", value: { id: "s", behavior_id: "b", status: "unresolved", note: null,
      local_date: "2026-09-01", schedule_kind: "exact", schedule_start_time: "08:00:00", schedule_end_time: null } };
    const hosted = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled({ is_opportunity: true, recurrence_rule: { frequency: "daily", interval: 1 }, scheduled_time: "08:00:00" }), scheduledHosted]);
    const local = snapshot([...hosted.entities, added()]);
    const result = plan(hosted, local, hosted);
    expect(result.hostedWrites.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["occurrence:o"]);
  });

  it("lets a clean added Occurrence leave when the hosted side removed it", () => {
    const base = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled(), added()]);
    const removed = snapshot([{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, unscheduled()]);
    const result = plan(base, base, removed);
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites).toMatchObject([{ kind: "occurrence", id: "o", operation: "delete" }]);
  });
});

describe("sub-behavior links (contract 9)", () => {
  const linked = (id: string, title: string, parent: string | null, inherit = parent !== null): AccountSyncEntity =>
    ({ kind: "behavior", id, value: { id, title, user_id: "owner", parent_behavior_id: parent, sub_behavior_sort_order: 0, inherit_parent_schedule: inherit } });

  it("syncs a new group with its link fields", () => {
    const result = plan(empty, snapshot([linked("p", "Skin routine", null), linked("c", "Cerave", "p")]), empty);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites).toMatchObject([
      { kind: "behavior", id: "c", value: { parent_behavior_id: "p", inherit_parent_schedule: true } },
      { kind: "behavior", id: "p", value: { parent_behavior_id: null, inherit_parent_schedule: false } },
    ]);
  });

  it("reviews a merge that would nest sub-behaviors two levels deep, and each answer keeps one level (Ticket 405, B18)", () => {
    const baseline = snapshot([linked("a", "A", null), linked("b", "B", null), linked("c", "C", null)]);
    const local = snapshot([linked("a", "A", "b"), linked("b", "B", null), linked("c", "C", null)]);
    const hosted = snapshot([linked("a", "A", null), linked("b", "B", "c"), linked("c", "C", null)]);
    const review = plan(baseline, local, hosted);
    expect(review.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["behavior", "b", "concurrent_update"]]);
    const parents = (choice: "local" | "hosted") => Object.fromEntries(resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: review.fingerprints,
      decisions: [{ kind: "behavior", id: "b", choice }] }).mergedEntities.filter(({ kind }) => kind === "behavior").map(({ id, value }) => [id, (value as { parent_behavior_id: string | null }).parent_behavior_id]));
    expect(parents("local")).toEqual({ a: "b", b: null, c: null });
    expect(parents("hosted")).toEqual({ a: null, b: "c", c: null });
  });

  it("reviews a step linked on one side to a parent the other side archived (Ticket 405, B27)", () => {
    const archived = (entity: AccountSyncEntity): AccountSyncEntity => ({ ...entity, value: { ...(entity.value as Record<string, string | boolean | null>), active: false } });
    const baseline = snapshot([linked("p", "Routine", null), linked("c", "Floss", null)]);
    const local = snapshot([linked("p", "Routine", null), linked("c", "Floss", "p")]);
    const hosted = snapshot([archived(linked("p", "Routine", null)), linked("c", "Floss", null)]);
    const review = plan(baseline, local, hosted);
    expect(review.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", "p"]]);
    const merged = (choice: "local" | "hosted") => Object.fromEntries(resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: review.fingerprints,
      decisions: [{ kind: "behavior", id: "p", choice }] }).mergedEntities.filter(({ kind }) => kind === "behavior").map(({ id, value }) => [id, value as { active?: boolean; parent_behavior_id: string | null }]));
    expect(merged("local")).toMatchObject({ p: { parent_behavior_id: null }, c: { parent_behavior_id: "p" } });
    expect(merged("local").p!.active).not.toBe(false);
    expect(merged("hosted")).toMatchObject({ p: { active: false }, c: { parent_behavior_id: null } });
    // A step that was already in the archived group before the last sync is not asked about.
    expect(plan(snapshot([archived(linked("p", "Routine", null)), linked("c", "Floss", "p")]), snapshot([archived(linked("p", "Routine", null)), linked("c", "Floss", "p")]),
      snapshot([archived(linked("p", "Routine", null)), { ...linked("c", "Floss", "p"), value: { ...(linked("c", "Floss", "p").value as Record<string, string | boolean | null>), title: "Floss daily" } }])).conflicts).toEqual([]);
  });

  it("points an Occurrence one side generated at the configuration the merged Behavior keeps (Ticket 405, B26)", () => {
    const behavior = (event: string, offset: number): AccountSyncEntity => ({ kind: "behavior", id: "b", value: { id: "b", title: "Walk", user_id: "owner", current_configuration_event_id: event, reminder_offset_minutes: offset } });
    const event = (id: string): AccountSyncEntity => ({ kind: "configuration_event", id, value: { id, behavior_id: "b" } });
    const generated = (id: string, event: string): AccountSyncEntity => ({ kind: "occurrence", id, value: { id, behavior_id: "b", behavior_configuration_event_id: event, status: "unresolved", note: null, origin: "scheduled", local_date: "2027-01-01" } });
    const baseline = snapshot([event("e0"), behavior("e0", 0)]);
    const local = snapshot([event("e0"), event("eMac"), behavior("eMac", 5), generated("o-mac", "eMac")]);
    const hosted = snapshot([event("e0"), event("eWeb"), behavior("eWeb", 15)]);
    const review = plan(baseline, local, hosted);
    expect(review.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", "b"]]);
    const pointer = (choice: "local" | "hosted") => (resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: review.fingerprints,
      decisions: [{ kind: "behavior", id: "b", choice }] }).mergedEntities.find(({ id }) => id === "o-mac")!.value as { behavior_configuration_event_id: string }).behavior_configuration_event_id;
    expect(pointer("local")).toBe("eMac");
    expect(pointer("hosted")).toBe("eWeb");
  });

  it("takes the chosen side's whole row when a field-by-field answer would keep the other side's link (Ticket 405, B28)", () => {
    const withOffset = (entity: AccountSyncEntity, offset: number): AccountSyncEntity => ({ ...entity, value: { ...(entity.value as Record<string, string | boolean | null>), reminder_offset_minutes: offset } });
    const baseline = snapshot([linked("p", "Routine", null), withOffset(linked("c", "Floss", null), 0)]);
    const local = snapshot([linked("p", "Routine", null), withOffset(linked("c", "Floss", "p"), 5)]);
    const hosted = snapshot([linked("p", "Routine", null), withOffset(linked("c", "Floss", null), 15)]);
    const review = plan(baseline, local, hosted);
    expect(review.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", "c"]]);
    const merged = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: review.fingerprints,
      decisions: [{ kind: "behavior", id: "c", choice: "hosted" }] }).mergedEntities.find(({ kind, id }) => kind === "behavior" && id === "c")!.value;
    expect(merged).toMatchObject({ parent_behavior_id: null, reminder_offset_minutes: 15 });
  });

  it("keeps a step the other side created when the answer takes its parent's group from the side without it (Ticket 405, B18)", () => {
    const baseline = snapshot([linked("p", "Routine", null), linked("q", "Evening", null)]);
    const local = snapshot([linked("p", "Routine", null), linked("q", "Evening", null), linked("c", "New step", "p")]);
    const hosted = snapshot([linked("p", "Routine", "q"), linked("q", "Evening", null)]);
    const review = plan(baseline, local, hosted);
    expect(review.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", "p"]]);
    const parents = Object.fromEntries(resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: review.fingerprints,
      decisions: [{ kind: "behavior", id: "p", choice: "hosted" }] }).mergedEntities.filter(({ kind }) => kind === "behavior").map(({ id, value }) => [id, (value as { parent_behavior_id: string | null }).parent_behavior_id]));
    expect(parents).toEqual({ c: null, p: "q", q: null });
  });

  it("rejects invalid links and links to a missing parent", () => {
    expect(() => plan(empty, snapshot([linked("s", "Self", "s")]), empty)).toThrow("sub-behavior link is invalid");
    expect(() => plan(empty, snapshot([linked("s", "Solo", null, true)]), empty)).toThrow("sub-behavior link is invalid");
    expect(() => plan(empty, snapshot([linked("c", "Orphan", "gone")]), empty)).toThrow("references missing behavior gone");
  });

  it("keeps a reviewed winner's new parent on the other side", () => {
    const baseline = snapshot([linked("c", "Cerave", null)]);
    const local = snapshot([linked("p", "Skin routine", null), linked("c", "Cerave AM", "p")]);
    const hosted = snapshot([linked("c", "Cerave PM", null)]);
    const review = plan(baseline, local, hosted);
    expect(review.conflicts).toMatchObject([{ kind: "behavior", id: "c" }]);
    const resolved = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "behavior", id: "c", choice: "local" }] });
    expect(withoutMintedHistory(resolved.hostedWrites).map(({ id }) => id)).toEqual(["c", "p"]);
    expect(resolved.mergedEntities.find(({ id }) => id === "c")?.value).toMatchObject({ parent_behavior_id: "p" });
  });
});

describe("Occurrence whose time both sides removed (Ticket 405, B6)", () => {
  it("takes the side that also moved it, with no review", () => {
    const slot: AccountSyncEntity = { kind: "schedule_slot", id: "s1", value: { id: "s1", behavior_id: "b", start_time: "09:00:00" } };
    const row = (fields: Record<string, string | null>): AccountSyncEntity => ({ kind: "occurrence", id: "o", value: {
      id: "o", behavior_id: "b", origin: "scheduled", status: "unresolved", note: null, local_date: "2026-12-12", schedule_kind: "exact",
      schedule_start_time: "09:00:00", behavior_schedule_slot_id: "s1", scheduled_for: "2026-12-12T14:00:00Z", ...fields } });
    const result = plan(snapshot([slot, row({})]), snapshot([row({ behavior_schedule_slot_id: null })]),
      snapshot([row({ behavior_schedule_slot_id: null, scheduled_for: "2026-12-12T08:00:00Z" })]));
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.find(({ id }) => id === "o")!.value).toMatchObject({ behavior_schedule_slot_id: null, scheduled_for: "2026-12-12T08:00:00.000000Z" });
  });
});

describe("shared times (contract 13)", () => {
  const slot = (id: string, schedule: string, order: number): AccountSyncEntity => ({
    kind: "schedule_slot", id, value: { id, behavior_id: "p", behavior_schedule_id: schedule, sort_order: order, start_time: "08:00:00" },
  });
  const graph: AccountSyncEntity[] = [
    { kind: "schedule", id: "s1", value: { id: "s1", behavior_id: "p", sort_order: 1 } },
    { kind: "schedule", id: "s0", value: { id: "s0", behavior_id: "p", sort_order: 0 } },
    slot("second", "s1", 0), slot("first", "s0", 0),
  ];
  const child: AccountSyncEntity = { kind: "behavior", id: "c", value: {
    id: "c", title: "Step", parent_behavior_id: "p", inherit_parent_schedule: true,
  } };
  const parent = (name?: string): AccountSyncEntity => ({ kind: "behavior", id: "p", value: {
    id: "p", title: "Routine", ...(name ? { routine_schedule: { kind: "parent",
      times: [{ slotId: "first", name }, { slotId: "second", name: "08:00 (2)" }] } } : {}),
  } });

  it("syncs an offline rename against a pre-upgrade baseline including repeated clocks", () => {
    const old = snapshot([parent(), child, ...graph]);
    const hosted = snapshot([parent("08:00"), child, ...graph]);
    const local = snapshot([parent("Morning"), child, ...graph]);
    const result = plan(old, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites).toMatchObject([{ id: "p", value: { routine_schedule: {
      kind: "parent", times: [{ slotId: "first", name: "Morning" }, { slotId: "second", name: "08:00 (2)" }],
    } } }]);
    expect(result.localWrites).toEqual([]);
  });

  it("synchronizes a selected shared time and an empty parent without inventing a graph", () => {
    const following = { ...child, value: { ...(child.value as object), routine_schedule: { kind: "follow", slotIds: ["first"] } } };
    const emptyParent: AccountSyncEntity = { kind: "behavior", id: "empty", value: { id: "empty", title: "Empty",
      scheduled_time: null, recurrence_rule: null, routine_schedule: { kind: "parent", times: [] } } };
    const base = snapshot([parent("Morning"), child, ...graph]);
    // A follower mirrors the time it follows (Ticket 405 reviews a group that does not).
    const mirror: AccountSyncEntity[] = [{ kind: "schedule", id: "cs", value: { id: "cs", behavior_id: "c", sort_order: 0 } },
      { kind: "schedule_slot", id: "c-first", value: { id: "c-first", behavior_id: "c", behavior_schedule_id: "cs", sort_order: 0, start_time: "08:00:00" } }];
    const result = plan(base, snapshot([parent("Morning"), following, emptyParent, ...graph, ...mirror]), base);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites.filter(({ kind }) => kind === "behavior")).toMatchObject([
      { id: "c", value: { routine_schedule: following.value.routine_schedule } },
      { id: "empty", value: { scheduled_time: null, recurrence_rule: null, routine_schedule: { kind: "parent", times: [] } } },
    ]);
  });
});

describe("the alongside answer (contract 10, Ticket 363)", () => {
  const answered = (alongside: boolean | null | undefined, title = "Red light helmet"): AccountSyncEntity => ({
    kind: "behavior", id: "h", value: { id: "h", title, user_id: "owner", ...(alongside === undefined ? {} : { alongside }) },
  });
  const revision = (id: string, previous: boolean | null, next: boolean | null): AccountSyncEntity => ({
    kind: "configuration_event", id, value: { id, behavior_id: "h", event_kind: "revision", changed_fields: ["alongside"],
      previous_configuration: { alongside: previous }, next_configuration: { alongside: next }, reason_code: "alongside_answered" },
  });

  it("carries a Mac's answer and its configuration revision to the hosted account", () => {
    const baseline = snapshot([answered(null)]);
    const local = snapshot([answered(true), revision("e1", null, true)]);
    const result = plan(baseline, local, baseline);
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites).toEqual([]);
    expect(result.hostedWrites).toMatchObject([
      { kind: "behavior", id: "h", operation: "upsert", expected: { alongside: null }, value: { alongside: true } },
      { kind: "configuration_event", id: "e1", operation: "upsert", expected: null, value: { changed_fields: ["alongside"] } },
    ]);
  });

  it("brings a hosted answer to a Mac whose baseline and rows predate the field without writing it back", () => {
    // The baseline was saved under contract 9 (no field); the local row has just gained the
    // SQLite column (null). The web answered Yes meanwhile.
    const baseline = snapshot([answered(undefined)]);
    const local = snapshot([answered(null)]);
    const hosted = snapshot([answered(true), revision("e1", null, true)]);
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites).toEqual([]);
    expect(result.localWrites).toMatchObject([
      { kind: "behavior", id: "h", value: { alongside: true } },
      { kind: "configuration_event", id: "e1" },
    ]);
  });

  it("reads a row without the field as unanswered, so contract-9 shapes compare equal", () => {
    expect(accountSyncFingerprint(snapshot([answered(undefined)]))).toBe(accountSyncFingerprint(snapshot([answered(null)])));
    expect(accountSyncFingerprint(snapshot([answered(true)]))).not.toBe(accountSyncFingerprint(snapshot([answered(null)])));
    // An older Mac (contract 9) never sees or sends the field: the server projects it out and
    // restores the stored answer on that Mac's writes (tests/sql/behavior-alongside-smoke.sql),
    // so this planner only meets rows that carry it, and a title edit keeps the answer.
    const result = plan(snapshot([answered(true)]), snapshot([answered(true, "Helmet")]), snapshot([answered(true)]));
    expect(withoutMintedHistory(result.hostedWrites)).toMatchObject([{ kind: "behavior", id: "h", value: { title: "Helmet", alongside: true } }]);
  });

  it("asks for review when both sides answered differently", () => {
    const baseline = snapshot([answered(null)]);
    const result = plan(baseline, snapshot([answered(true)]), snapshot([answered(false)]));
    expect(result.conflicts).toMatchObject([{ kind: "behavior", id: "h", reason: "concurrent_update" }]);
  });

  it("rejects an answer that is not true, false or null", () => {
    expect(() => plan(empty, snapshot([{ kind: "behavior", id: "h", value: { id: "h", title: "H", alongside: "yes" } }]), empty))
      .toThrow("alongside answer is invalid");
  });
});

describe("Period synchronization (Ticket 374, contract 12)", () => {
  const periodId = "37400000-0000-4000-8000-000000000001";
  const period = (overrides: Record<string, Json> = {}, id = periodId): AccountSyncEntity => ({ kind: "period", id, value: {
    id, label: "Sick", start_on: "2026-11-03", end_on: "2026-11-09", note: null, revision: 1,
    created_at: "2026-11-03T12:00:00Z", updated_at: "2026-11-03T12:00:00Z", ...overrides } });

  it("sends a Period made on one side to the other, with its id", () => {
    expect(plan(empty, snapshot([period()]), empty).hostedWrites).toEqual([expect.objectContaining({ kind: "period", id: periodId, operation: "upsert", expected: null })]);
    const fromWeb = plan(empty, empty, snapshot([period({ end_on: null })]));
    expect(fromWeb.localWrites).toMatchObject([{ kind: "period", id: periodId, operation: "upsert", value: { end_on: null } }]);
    expect(fromWeb.hostedWrites).toEqual([]);
  });

  it("carries a one-sided edit and a removal against an unchanged copy", () => {
    const base = snapshot([period()]);
    const edited = period({ label: "Flu", note: "Stayed home", revision: 2, updated_at: "2026-11-04T12:00:00Z" });
    expect(plan(base, snapshot([edited]), base).hostedWrites).toMatchObject([{ kind: "period", operation: "upsert", value: { label: "Flu", revision: 2 } }]);
    expect(plan(base, base, snapshot([edited])).localWrites).toMatchObject([{ kind: "period", operation: "upsert", value: { note: "Stayed home" } }]);
    expect(plan(base, empty, base).hostedWrites).toMatchObject([{ kind: "period", id: periodId, operation: "delete" }]);
    expect(plan(base, base, empty).localWrites).toMatchObject([{ kind: "period", id: periodId, operation: "delete" }]);
    expect(plan(base, empty, empty)).toMatchObject({ localWrites: [], hostedWrites: [], conflicts: [] });
  });

  it("asks for review when a removal meets an edit, and when both sides edit", () => {
    const base = snapshot([period()]);
    const edited = period({ label: "Flu", revision: 2, updated_at: "2026-11-04T12:00:00Z" });
    expect(plan(base, empty, snapshot([edited])).conflicts).toMatchObject([{ kind: "period", id: periodId, reason: "delete_vs_update" }]);
    expect(plan(base, snapshot([edited]), empty).conflicts).toMatchObject([{ kind: "period", id: periodId, reason: "delete_vs_update" }]);
    const other = period({ label: "Cold", revision: 2, updated_at: "2026-11-05T12:00:00Z" });
    expect(plan(base, snapshot([edited]), snapshot([other])).conflicts).toMatchObject([{ kind: "period", reason: "concurrent_update" }]);
    // Both sides made the same edit: no conflict and nothing to write.
    expect(plan(base, snapshot([edited]), snapshot([edited]))).toMatchObject({ localWrites: [], hostedWrites: [], conflicts: [] });
  });

  it("raises the revision above both sides when a reviewed edit conflict is decided", () => {
    const baseline = snapshot([period()]);
    const local = snapshot([period({ label: "Flu", revision: 2, updated_at: "2026-11-04T12:00:00Z" })]);
    const hosted = snapshot([period({ label: "Cold", revision: 4, updated_at: "2026-11-05T12:00:00Z" })]);
    const review = plan(baseline, local, hosted);
    for (const choice of ["local", "hosted"] as const) {
      const reviewed = resolveReviewedAccountSync({ baseline, local, hosted, reviewedFingerprints: review.fingerprints, decisions: [{ kind: "period", id: periodId, choice }] });
      const merged = reviewed.mergedEntities.find(({ kind }) => kind === "period")?.value;
      expect(merged).toMatchObject({ label: choice === "local" ? "Flu" : "Cold", revision: 5 });
      expect(reviewed.localWrites).toMatchObject([{ kind: "period", operation: "upsert", value: { revision: 5 } }]);
      expect(reviewed.hostedWrites).toMatchObject([{ kind: "period", operation: "upsert", value: { revision: 5 } }]);
    }
  });

  it("keeps or removes the Period as decided when a removal met an edit", () => {
    const baseline = snapshot([period()]);
    const hosted = snapshot([period({ label: "Flu", revision: 2, updated_at: "2026-11-04T12:00:00Z" })]);
    const review = plan(baseline, empty, hosted);
    const keep = resolveReviewedAccountSync({ baseline, local: empty, hosted, reviewedFingerprints: review.fingerprints, decisions: [{ kind: "period", id: periodId, choice: "hosted" }] });
    expect(keep.localWrites).toMatchObject([{ kind: "period", operation: "upsert", value: { label: "Flu", revision: 2 } }]);
    expect(keep.hostedWrites).toEqual([]);
    const remove = resolveReviewedAccountSync({ baseline, local: empty, hosted, reviewedFingerprints: review.fingerprints, decisions: [{ kind: "period", id: periodId, choice: "local" }] });
    expect(remove.hostedWrites).toMatchObject([{ kind: "period", operation: "delete" }]);
  });

  it("refuses a row outside the synced shape or the table rules without naming its text", () => {
    const bad = (overrides: Record<string, Json>) => () => plan(empty, empty, snapshot([period(overrides)]));
    expect(bad({ later_field: true })).toThrow("Update Cadence before synchronizing periods.");
    for (const overrides of [{ label: " Sick" }, { label: "" }, { label: "a".repeat(61) }, { label: "Si\nck" }, { end_on: "2026-11-02" },
      { start_on: "2026-02-30" }, { note: " " }, { note: "n".repeat(2001) }, { revision: 0 }, { updated_at: "yesterday" }] as Record<string, Json>[]) {
      expect(bad(overrides)).toThrow("The synced period is invalid.");
    }
    expect(() => plan(empty, empty, snapshot([period({}, "not-a-uuid")]))).toThrow("Update Cadence before synchronizing periods.");
  });
});

describe("generated Occurrences of a removed schedule slot", () => {
  const schedule: AccountSyncEntity = { kind: "schedule", id: "sched", value: { id: "sched", behavior_id: "b" } };
  const slot = (id: string): AccountSyncEntity => ({ kind: "schedule_slot", id, value: { id, behavior_id: "b", behavior_schedule_id: "sched" } });
  const generated = (id: string, slotId: string, extra: Record<string, Json> = {}): AccountSyncEntity => ({
    kind: "occurrence", id, value: { id, behavior_id: "b", behavior_schedule_slot_id: slotId, origin: "scheduled", status: "unresolved", note: null, local_date: "2026-12-25", ...extra },
  });
  const baseline = rawSnapshot(completeRows([schedule, slot("old")]));
  const hosted = rawSnapshot(completeRows([schedule, slot("new")]));

  it("drops an Unresolved Occurrence the Mac generated for a slot the account removed", () => {
    const local = rawSnapshot(completeRows([schedule, slot("old"), generated("late", "old")]));
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.some(({ kind, id }) => kind === "occurrence" && id === "late")).toBe(false);
    expect(result.localWrites).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "occurrence", id: "late", operation: "delete" })]));
    expect(result.hostedWrites).toEqual([]);
  });

  it("keeps an Occurrence that holds a status, a Note or history without its removed slot (Ticket 405, B6)", () => {
    for (const local of [
      rawSnapshot(completeRows([schedule, slot("old"), generated("late", "old", { status: "completed" })])),
      rawSnapshot(completeRows([schedule, slot("old"), generated("late", "old", { note: "kept" })])),
      rawSnapshot(completeRows([schedule, slot("old"), generated("late", "old"), { kind: "status_event", id: "e", value: { id: "e", behavior_id: "b", occurrence_id: "late", revises_event_id: null, status: "completed" } }])),
    ]) {
      const result = plan(baseline, local, hosted);
      expect(result.conflicts).toEqual([]);
      expect(result.mergedEntities.find(({ kind, id }) => kind === "occurrence" && id === "late")?.value).toMatchObject({ behavior_schedule_slot_id: null });
      expect(result.hostedWrites).toContainEqual(expect.objectContaining({ kind: "occurrence", id: "late", operation: "upsert" }));
    }
  });

  it("still fails for a slot the baseline never held", () => {
    expect(() => plan(baseline, rawSnapshot(completeRows([schedule, slot("old"), generated("late", "never")])), hosted)).toThrow(/references missing schedule_slot never/u);
  });
});

describe("review answers keep what only the other side changed (Ticket 405, round 2)", () => {
  const review = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot, decide: (conflict: { kind: string; id: string }) => "local" | "hosted") => {
    const first = plan(baseline, local, hosted);
    return resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: first.fingerprints,
      decisions: first.conflicts.map((conflict) => ({ kind: conflict.kind, id: conflict.id, choice: decide(conflict) })) });
  };
  const behavior = (id: string, title: string, parent: string | null, extra: Record<string, Json> = {}): AccountSyncEntity =>
    ({ kind: "behavior", id, value: { id, title, user_id: "owner", parent_behavior_id: parent, sub_behavior_sort_order: 0, inherit_parent_schedule: parent !== null, ...extra } });

  it("an answer on a group's parent keeps a step's rename only the other side made (finding 1)", () => {
    const baseline = snapshot([behavior("p", "Routine", null), behavior("c", "Floss", "p", { reminder_offset_minutes: 0 })]);
    const local = snapshot([behavior("p", "Routine AM", null), behavior("c", "Floss daily", "p", { reminder_offset_minutes: 10 })]);
    const hosted = snapshot([behavior("p", "Routine PM", null), behavior("c", "Floss", "p", { reminder_offset_minutes: 0 })]);
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:p"]);
    const merged = review(baseline, local, hosted, () => "hosted").mergedEntities;
    expect(merged.find(({ kind, id }) => kind === "behavior" && id === "p")!.value).toMatchObject({ title: "Routine PM" });
    expect(merged.find(({ kind, id }) => kind === "behavior" && id === "c")!.value).toMatchObject({ title: "Floss daily", reminder_offset_minutes: 10, parent_behavior_id: "p" });
  });

  it("an answer on a marked Occurrence keeps a Note only the other side added (finding 3)", () => {
    const row = (status: string, note: string | null): AccountSyncEntity => ({ kind: "occurrence", id: "occ", value: { id: "occ", behavior_id: "b", status, note, origin: "scheduled", scheduled_for: "2026-09-01T12:00:00Z" } });
    const prior = history("prior", "occ", null, "unresolved");
    const baseline = snapshot([row("unresolved", null), prior]);
    const local = snapshot([row("completed", "felt good"), prior, { ...history("mac", "occ", "prior", "completed"), value: { ...(history("mac", "occ", "prior", "completed").value as Record<string, Json>), behavior_id: "b" } }]);
    const hosted = snapshot([row("not_completed", null), prior, { ...history("web", "occ", "prior", "not_completed"), value: { ...(history("web", "occ", "prior", "not_completed").value as Record<string, Json>), behavior_id: "b" } }]);
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["occurrence:occ"]);
    const merged = review(baseline, local, hosted, () => "hosted").mergedEntities.find(({ kind, id }) => kind === "occurrence" && id === "occ")!.value;
    expect(merged).toMatchObject({ status: "not_completed", note: "felt good" });
  });

  it("keeps a copy edited since the last sync over the account's regenerated clean twin (B8)", () => {
    const generated = (id: string, extra: Record<string, Json> = {}): AccountSyncEntity => ({ kind: "occurrence", id, value: { id, behavior_id: "b", status: "unresolved", note: null, origin: "scheduled",
      local_date: "2026-12-12", schedule_kind: "exact", schedule_start_time: "09:00:00", schedule_end_time: null, scheduled_for: "2026-12-12T09:00:00Z", ...extra } });
    const result = plan(snapshot([generated("old")]), snapshot([generated("old", { scheduled_for: "2026-12-12T09:30:00Z" })]), snapshot([generated("new")]));
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(({ kind }) => kind === "occurrence").map(({ id }) => id)).toEqual(["old"]);
  });

  it("plans the lineage the account keeps when an update moves an Occurrence (chaos: differs)", () => {
    const behavior: AccountSyncEntity = { kind: "behavior", id: "b", value: { id: "b", title: "Walk", user_id: "owner", current_configuration_event_id: "e-now" } };
    const events = ["e-old", "e-now"].map((id): AccountSyncEntity => ({ kind: "configuration_event", id, value: { id, behavior_id: "b" } }));
    const row = (lineage: string, at: string): AccountSyncEntity => ({ kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status: "unresolved", note: null, origin: "scheduled",
      behavior_configuration_event_id: lineage, scheduled_for: at, local_date: "2026-12-12" } });
    const lineage = (kept: string) => {
      const base = snapshot([behavior, ...events, row(kept, "2026-12-12T09:00:00Z")]);
      const result = plan(base, snapshot([behavior, ...events, row(kept, "2026-12-12T10:00:00Z")]), base);
      return (result.mergedEntities.find(({ kind }) => kind === "occurrence")!.value as { behavior_configuration_event_id: string | null }).behavior_configuration_event_id;
    };
    expect(lineage("e-old")).toBeNull();
    expect(lineage("e-now")).toBe("e-now");
  });

  it("plans a detached step the way the account stores it (chaos: differs)", () => {
    const baseline = snapshot([behavior("p", "Routine", null), behavior("c", "Floss", "p")]);
    const local = snapshot([behavior("p", "Routine", null), behavior("c", "Floss", null, { inherit_parent_schedule: false })]);
    const hosted = snapshot([behavior("p", "Routine", null), behavior("c", "Floss", "p", { sub_behavior_sort_order: 1 })]);
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.find(({ kind, id }) => kind === "behavior" && id === "c")!.value).toMatchObject({ parent_behavior_id: null, inherit_parent_schedule: false, sub_behavior_sort_order: 0 });
  });

  it("follows the account's deletion of a pending reminder it regenerated, never of a sent one (chaos: reminder key)", () => {
    const rows = (...extra: AccountSyncEntity[]) => snapshot(completeRows([occurrence(), ...extra]));
    const regenerated = { ...delivery(), id: "delivery-2", value: { ...(delivery().value as Record<string, Json>), id: "delivery-2" } };
    const result = plan(rows(delivery()), rows(delivery()), rows(regenerated));
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(({ kind }) => kind === "reminder_delivery").map(({ id }) => id)).toEqual(["delivery-2"]);
    expect(result.localWrites).toContainEqual(expect.objectContaining({ kind: "reminder_delivery", id: "delivery", operation: "delete" }));
    const alone = plan(rows(delivery()), rows(delivery()), rows());
    expect(alone.mergedEntities.filter(({ kind }) => kind === "reminder_delivery").map(({ id }) => id)).toEqual(["delivery"]);
    const sent = plan(rows(delivery(sentDelivery)), rows(delivery(sentDelivery)), rows());
    expect(sent.mergedEntities.filter(({ kind }) => kind === "reminder_delivery").map(({ id }) => id)).toEqual(["delivery"]);
  });

  it("leaves a parent only the other side made as it was when a step's answer moves the step elsewhere (chaos: not valid account state)", () => {
    const routine = (id: string, slotId: string): AccountSyncEntity[] => [
      behavior(id, `Routine ${id}`, null, { routine_schedule: { kind: "parent", times: [{ slotId, name: "Morning" }] } }),
      { kind: "schedule", id: `s-${id}`, value: { id: `s-${id}`, behavior_id: id, sort_order: 0 } },
      { kind: "schedule_slot", id: slotId, value: { id: slotId, behavior_id: id, behavior_schedule_id: `s-${id}`, sort_order: 0, start_time: "09:00:00", kind: "exact", end_time: null, preset: null } },
    ];
    const baseline = snapshot([behavior("c", "Floss", null)]);
    const local = snapshot([...routine("mac", "mac-slot"), behavior("c", "Floss", "mac")]);
    const hosted = snapshot([...routine("web", "web-slot"), behavior("c", "Floss", "web")]);
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:c"]);
    const merged = review(baseline, local, hosted, () => "local").mergedEntities;
    expect(merged.find(({ kind, id }) => kind === "behavior" && id === "c")!.value).toMatchObject({ parent_behavior_id: "mac" });
    expect(merged.filter(({ kind }) => kind === "schedule_slot").map(({ id }) => id).sort()).toEqual(["mac-slot", "web-slot"]);
  });

  describe("the same time added on both sides (finding 2)", () => {
    const schedule: AccountSyncEntity = { kind: "schedule", id: "s", value: { id: "s", behavior_id: "b", sort_order: 0 } };
    const slot = (id: string, fields: Record<string, Json>): AccountSyncEntity => ({ kind: "schedule_slot", id, value: { id, behavior_id: "b", behavior_schedule_id: "s", sort_order: 0, start_time: "09:00:00", kind: "exact", end_time: null, preset: null, ...fields } });

    it("reviews a time added as a range on one side and exact on the other, and keeps the chosen one", () => {
      const baseline = snapshot([behavior("b", "Walk", null), schedule]);
      const local = snapshot([behavior("b", "Walk", null), schedule, slot("mac", { kind: "range", end_time: "10:00:00" })]);
      const hosted = snapshot([behavior("b", "Walk", null), schedule, slot("web", {})]);
      expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:b"]);
      const slots = (choice: "local" | "hosted") => review(baseline, local, hosted, () => choice).mergedEntities.filter(({ kind }) => kind === "schedule_slot").map(({ id }) => id);
      expect(slots("local")).toEqual(["mac"]);
      expect(slots("hosted")).toEqual(["web"]);
    });

    it("rewrites a routine's reference to the copy it drops", () => {
      const parent = (times: string[]) => behavior("b", "Walk", null, { routine_schedule: { kind: "parent", times: times.map((slotId) => ({ slotId, name: "Morning" })) } });
      const baseline = snapshot([parent([]), schedule]);
      const local = snapshot([parent(["mac"]), schedule, slot("mac", {})]);
      const hosted = snapshot([parent([]), schedule, slot("web", {})]);
      const result = plan(baseline, local, hosted);
      expect(result.conflicts).toEqual([]);
      expect(result.mergedEntities.filter(({ kind }) => kind === "schedule_slot").map(({ id }) => id)).toEqual(["web"]);
      expect((result.mergedEntities.find(({ kind, id }) => kind === "behavior" && id === "b")!.value as { routine_schedule: unknown }).routine_schedule)
        .toEqual({ kind: "parent", times: [{ slotId: "web", name: "Morning" }] });
    });
  });
});

describe("complete Behavior rows (Ticket 405, round 3)", () => {
  type Value = Record<string, Json>;
  const at = "2026-12-01T15:00:00.000000Z";
  const profile = (timezone: string, updatedAt = at): AccountSyncEntity => ({ kind: "profile", id: "profile", value: { id: "profile", timezone, updated_at: updatedAt } });
  const complete = (id: string, extra: Value = {}): AccountSyncEntity => ({ kind: "behavior", id, value: {
    id, user_id: "owner", title: id, description: null, category_id: null, recurrence_rule: { frequency: "daily", interval: 1 }, scheduled_time: "09:00:00",
    timezone: "America/New_York", browser_reminder_enabled: true, email_reminder_enabled: false, reminder_offset_minutes: 0, active: true,
    archived_at: null, archive_notes: [], default_duration_minutes: 20, end_on: null, end_time: null, pause_from_on: null, pause_from_time: null,
    pause_back_on: null, auto_archived_at: null, location_text: null, where_kind: null, is_opportunity: false, parent_behavior_id: null,
    sub_behavior_sort_order: 0, inherit_parent_schedule: false, routine_schedule: null, alongside: null, current_configuration_event_id: `c-${id}`,
    created_at: "2026-11-01T12:00:00.000000Z", updated_at: "2026-11-01T12:00:00.000000Z", ...extra,
  } });
  const scheduleOf = (id: string): AccountSyncEntity[] => [
    { kind: "schedule", id: `s-${id}`, value: { id: `s-${id}`, behavior_id: id, recurrence_rule: { frequency: "daily", interval: 1 }, sort_order: 0 } },
    { kind: "schedule_slot", id: `t-${id}`, value: { id: `t-${id}`, behavior_id: id, behavior_schedule_id: `s-${id}`, kind: "exact", preset: null, start_time: "09:00:00", end_time: null, sort_order: 0 } },
    { kind: "configuration_event", id: `c-${id}`, value: { id: `c-${id}`, behavior_id: id, recorded_at: "2026-11-01T12:00:00.000000Z", created_at: "2026-11-01T12:00:00.000000Z" } },
  ];
  const rows = (...entities: AccountSyncEntity[]) => snapshot(entities);
  const behaviorIn = (result: { mergedEntities: readonly AccountSyncEntity[] }, id: string) => result.mergedEntities.find(({ kind, id: rowId }) => kind === "behavior" && rowId === id)!.value as Value;

  it("carries a default duration only the Mac changed to the account, with no configuration event (finding 1)", () => {
    const base = rows(profile("America/New_York"), complete("b"), ...scheduleOf("b"));
    const local = rows(profile("America/New_York"), complete("b", { default_duration_minutes: 45, updated_at: "2026-12-01T15:05:00.000000Z" }), ...scheduleOf("b"));
    const result = plan(base, local, base);
    expect(result.conflicts).toEqual([]);
    expect(result.localWrites).toEqual([]);
    expect(result.hostedWrites.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:b"]);
    expect(result.hostedWrites[0]!.value).toMatchObject({ default_duration_minutes: 45, current_configuration_event_id: "c-b" });
  });

  it("keeps archive notes only one side edited, and the account's schedule mirrors when the schedules match (finding 1)", () => {
    const note = { id: "11111111-1111-4111-8111-111111111111", archived_at: "2026-11-02T12:00:00.000000Z", note: "Too cold", updated_at: "2026-11-02T12:00:00.000000Z" };
    const base = rows(profile("America/New_York"), complete("b", { scheduled_time: "09:00:00" }), ...scheduleOf("b"));
    const local = rows(profile("America/New_York"), complete("b", { scheduled_time: "09:00", archive_notes: [note], updated_at: "2026-12-01T15:05:00.000000Z" }), ...scheduleOf("b"));
    const result = plan(base, local, base);
    expect(result.conflicts).toEqual([]);
    expect(behaviorIn(result, "b")).toMatchObject({ archive_notes: [note], scheduled_time: "09:00:00", current_configuration_event_id: "c-b" });
    expect(result.hostedWrites.filter(({ kind }) => kind === "configuration_event")).toEqual([]);
  });

  it("re-expresses a past end when the profile timezone moves an active Behavior (finding 2)", () => {
    const base = rows(profile("America/New_York"), complete("walk"), ...scheduleOf("walk"));
    // The Mac moved the profile (and its own Behavior) to Tokyo; the account added one in New York.
    const moved = complete("walk", { timezone: "Asia/Tokyo", current_configuration_event_id: "c-walk-tokyo", updated_at: at });
    const local = rows(profile("Asia/Tokyo"), moved, ...scheduleOf("walk"),
      { kind: "configuration_event", id: "c-walk-tokyo", value: { id: "c-walk-tokyo", behavior_id: "walk", recorded_at: at, created_at: at } });
    const ended = complete("read", { end_on: "2026-11-20", end_time: "20:00:00", pause_from_on: "2027-01-10", pause_from_time: "20:00:00", pause_back_on: "2027-01-20" });
    const hosted = rows(profile("America/New_York"), complete("walk"), ...scheduleOf("walk"), ended, ...scheduleOf("read"));
    const result = plan(base, local, hosted);
    expect(result.conflicts).toEqual([]);
    // 2026-11-20 20:00 in New York is 2026-11-21 10:00 in Tokyo; the pause still to come keeps its wall clock.
    expect(behaviorIn(result, "read")).toMatchObject({ timezone: "Asia/Tokyo", end_on: "2026-11-21", end_time: "10:00:00", pause_from_on: "2027-01-10", pause_from_time: "20:00:00", pause_back_on: "2027-01-20" });
  });

  it("re-expresses the past stops of a top-level Behavior the account restored in its old zone (finding 2)", () => {
    const archived = complete("old", { active: false, archived_at: "2026-11-05T12:00:00.000000Z", end_on: "2026-11-04", end_time: "08:00:00" });
    const base = rows(profile("America/New_York"), archived, ...scheduleOf("old"));
    const local = rows(profile("Europe/Madrid"), archived, ...scheduleOf("old"));
    const restored = complete("old", { active: true, end_on: "2026-11-04", end_time: "08:00:00", current_configuration_event_id: "c-old-2", updated_at: "2026-11-30T12:00:00.000000Z" });
    const hosted = rows(profile("America/New_York"), restored, ...scheduleOf("old"),
      { kind: "configuration_event", id: "c-old-2", value: { id: "c-old-2", behavior_id: "old", recorded_at: "2026-11-30T12:00:00.000000Z", created_at: "2026-11-30T12:00:00.000000Z" } });
    const result = plan(base, local, hosted);
    expect(result.conflicts).toEqual([]);
    // 2026-11-04 08:00 in New York (13:00 UTC) is 14:00 in Madrid.
    expect(behaviorIn(result, "old")).toMatchObject({ active: true, timezone: "Europe/Madrid", end_on: "2026-11-04", end_time: "14:00:00" });
  });

  it("keeps a Note only the other side added when both sides added the Occurrence with branched marks (finding 3)", () => {
    const row = (status: string, note: string | null): AccountSyncEntity => ({ kind: "occurrence", id: "occ", value: { id: "occ", behavior_id: "b", status, note, origin: "opportunity", added_by: "user", scheduled_for: "2026-09-01T12:00:00Z" } });
    const mark = (id: string, status: string): AccountSyncEntity => ({ ...history(id, "occ", null, status), value: { ...(history(id, "occ", null, status).value as Value), behavior_id: "b" } });
    const baseline = snapshot([]);
    const local = snapshot([row("completed", "felt good"), mark("mac", "completed")]);
    const hosted = snapshot([row("not_completed", null), mark("web", "not_completed")]);
    const first = plan(baseline, local, hosted);
    expect(first.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["occurrence:occ"]);
    const merged = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: first.fingerprints,
      decisions: [{ kind: "occurrence", id: "occ", choice: "hosted" }] }).mergedEntities.find(({ kind }) => kind === "occurrence")!.value;
    expect(merged).toMatchObject({ status: "not_completed", note: "felt good" });
  });

  // Ticket 412, from the last review of #522: which instant counts as "now" when the zone
  // follows the profile. It is the later of the profile's updated_at and the Behavior's
  // history stamp (its latest updated_at or event time, plus one microsecond); an end at or
  // before it has happened and keeps its moment, a later one keeps its wall-clock time.
  describe("the instant that counts as now for rule T1 (Ticket 412)", () => {
    // 2026-11-20 20:00 in New York is 2026-11-21 01:00Z, 2026-11-21 10:00 in Tokyo.
    const endsAt = { end_on: "2026-11-20", end_time: "20:00:00" };
    const follow = (profileAt: string, behaviorAt: string) => {
      const base = rows(profile("America/New_York", "2026-11-01T12:00:00.000000Z"), complete("walk"), ...scheduleOf("walk"));
      const local = rows(profile("Asia/Tokyo", profileAt), complete("walk"), ...scheduleOf("walk"));
      const hosted = rows(profile("America/New_York", "2026-11-01T12:00:00.000000Z"), complete("walk"), ...scheduleOf("walk"),
        complete("read", { ...endsAt, updated_at: behaviorAt }), ...scheduleOf("read"));
      return plan(base, local, hosted);
    };
    const early = "2026-11-02T00:00:00.000000Z";
    it("the profile change at the end's instant makes the end past", () => {
      expect(behaviorIn(follow("2026-11-21T01:00:00.000000Z", early), "read")).toMatchObject({ timezone: "Asia/Tokyo", end_on: "2026-11-21", end_time: "10:00:00" });
    });
    it("a profile change a second before the end keeps the end's wall clock", () => {
      expect(behaviorIn(follow("2026-11-21T00:59:59.000000Z", early), "read")).toMatchObject({ timezone: "Asia/Tokyo", end_on: "2026-11-20", end_time: "20:00:00" });
    });
    it("the Behavior's own history stamp counts, one microsecond after its latest record", () => {
      expect(behaviorIn(follow(early, "2026-11-21T00:59:59.999999Z"), "read")).toMatchObject({ end_on: "2026-11-21", end_time: "10:00:00" });
      expect(behaviorIn(follow(early, "2026-11-21T00:59:59.999998Z"), "read")).toMatchObject({ end_on: "2026-11-20", end_time: "20:00:00" });
    });
    it("an end in a zone that cannot be read stops the merge instead of moving the zone without it", () => {
      const base = rows(profile("America/New_York", "2026-11-01T12:00:00.000000Z"), complete("walk"), ...scheduleOf("walk"));
      const local = rows(profile("Asia/Tokyo", "2026-11-21T01:00:00.000000Z"), complete("walk"), ...scheduleOf("walk"));
      const hosted = rows(profile("America/New_York", "2026-11-01T12:00:00.000000Z"), complete("walk"), ...scheduleOf("walk"),
        complete("read", { ...endsAt, timezone: "Mars/Olympus_Mons" }), ...scheduleOf("read"));
      expect(() => plan(base, local, hosted)).toThrow("Unrecognized time zone Mars/Olympus_Mons");
    });
    it("the configuration event the merge writes carries the re-expressed end", () => {
      const result = follow("2026-11-21T01:00:00.000000Z", early);
      const event = result.hostedWrites.find(({ kind, value }) => kind === "configuration_event" && (value as Value).behavior_id === "read");
      expect(event).toBeDefined();
      expect(JSON.stringify(event!.value)).toContain("2026-11-21");
      expect(behaviorIn(result, "read").current_configuration_event_id).toBe(event!.id);
    });
  });

  it("a Behavior with no schedules keeps the mirror columns the merge took (Ticket 412)", () => {
    const configuration = scheduleOf("b")[2]!;
    const base = rows(profile("America/New_York"), complete("b", { scheduled_time: "09:00:00" }), configuration);
    const local = rows(profile("America/New_York"), complete("b", { scheduled_time: "10:00:00", updated_at: "2026-12-01T15:05:00.000000Z" }), configuration);
    const result = plan(base, local, base);
    expect(result.conflicts).toEqual([]);
    expect(behaviorIn(result, "b")).toMatchObject({ scheduled_time: "10:00:00" });
  });
});
