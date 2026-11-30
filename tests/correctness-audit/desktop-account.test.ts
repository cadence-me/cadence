import { expect, it } from "vitest";
import {
  accountSyncFingerprint,
  resolveAccountSync,
  type AccountSyncEntity,
  type AccountSyncSnapshot,
} from "@cadence/core/resolvers/account-sync.resolver";
import { hasRecognizedLocalData } from "@cadence/core/services/first-account-link";
import { DEFAULT_CATEGORY_NAMES } from "@cadence/core/types/database";
import { runAccountSync, shouldRetryAccountSync, type AccountSyncOperations } from "../../apps/desktop/src/sync-engine";
import { emptyPortabilitySnapshot, fixtureIds, PORTABILITY_NOW } from "../helpers/portability-fixture";

const macNoteId = "10000000-0000-4000-8000-000000000001";
const hostedNoteId = "10000000-0000-4000-8000-000000000002";

function snapshot(...rows: AccountSyncEntity[]): AccountSyncSnapshot {
  return { entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }, ...rows] };
}

function dayNote(id: string, note: string | null, revision = 1): AccountSyncEntity {
  return {
    kind: "day_note", id,
    value: { id, local_date: "2026-06-08", note, revision, created_at: PORTABILITY_NOW, updated_at: PORTABILITY_NOW },
  };
}

it("keeps a merged day note unchanged when the hosted commit succeeded before a local failure", async () => {
  let baseline = snapshot();
  let local = snapshot(dayNote(macNoteId, "Mac entry"));
  let hosted = snapshot(dayNote(hostedNoteId, "Web entry"));
  const receipts = new Map<string, string>();
  let failLocal = true;
  const operations: AccountSyncOperations = {
    readInputs: async () => ({ baseline, local, hosted, outboxHighWater: 1 }),
    plan: resolveAccountSync,
    async applyHosted(plan) {
      const key = plan.idempotencyKey!;
      const prior = receipts.get(key);
      if (prior) return { fingerprint: prior };
      expect(plan.fingerprints.hosted).toBe(accountSyncFingerprint(hosted));
      for (const write of plan.hostedWrites) {
        if (write.kind !== "day_note" || write.operation !== "upsert" || !write.value) {
          throw new Error("Unexpected write for this day-note fixture");
        }
        hosted = snapshot({ kind: write.kind, id: write.id, value: write.value });
      }
      const fingerprint = accountSyncFingerprint(hosted);
      expect(fingerprint).toBe(plan.fingerprints.merged);
      receipts.set(key, fingerprint);
      return { fingerprint };
    },
    async applyLocal(plan) {
      if (failLocal) {
        failLocal = false;
        throw new Error("Local write interrupted");
      }
      local = { entities: plan.mergedEntities };
    },
    async complete() { baseline = hosted; },
    now: () => PORTABILITY_NOW,
  };

  const first = await runAccountSync(operations);
  expect(first).toEqual({ state: "failed", message: "Local write interrupted" });
  expect(shouldRetryAccountSync(first, 0)).toBe(true);
  expect(hosted.entities.find(({ kind }) => kind === "day_note")?.value)
    .toMatchObject({ note: "Web entry\n\nMac entry" });

  expect(await runAccountSync(operations)).toMatchObject({ state: "current" });
  expect(hosted.entities.find(({ kind }) => kind === "day_note")?.value)
    .toMatchObject({ note: "Web entry\n\nMac entry" });
});

it("keeps a shortcut-assisted day note excluded when sync gives it the hosted note ID", () => {
  const local = snapshot(dayNote(macNoteId, "Shortcut text"), {
    kind: "note_shortcut_state", id: "day_notes", value: {
      id: "day_notes", behavior_id: null, enabled: true, entries: [],
      excluded_occurrence_ids: [macNoteId], revision: 1, updated_at: PORTABILITY_NOW,
    },
  });
  // Clearing a hosted day note keeps its ID with a null note.
  const hosted = snapshot(dayNote(hostedNoteId, null, 2));
  const plan = resolveAccountSync({ baseline: snapshot(), local, hosted });
  expect(plan.mergedEntities.filter(({ kind }) => kind === "day_note"))
    .toMatchObject([{ id: hostedNoteId, value: { note: "Shortcut text" } }]);
  expect(plan.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value)
    .toMatchObject({ excluded_occurrence_ids: expect.arrayContaining([hostedNoteId]) });
});

it("requires a first-link choice after editing only a default Category description", () => {
  const local = emptyPortabilitySnapshot();
  const nextId = fixtureIds();
  local.categories = DEFAULT_CATEGORY_NAMES.map((name, sort_order) => ({
    id: nextId(), user_id: local.profile.id, name, sort_order, description: null,
    created_at: PORTABILITY_NOW, updated_at: PORTABILITY_NOW,
  }));
  expect(hasRecognizedLocalData(local)).toBe(false);
  local.categories[0]!.description = "Appointments and prescriptions";
  expect(hasRecognizedLocalData(local)).toBe(true);
});
