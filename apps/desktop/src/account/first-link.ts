import { invoke } from "@tauri-apps/api/core";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountSyncConflictDecision } from "@cadence/core/resolvers/account-sync.resolver";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import type { HostedEnvelope } from "@cadence/local-runtime/account-sync";
import * as runtime from "@cadence/local-runtime/first-link";
import type { FirstLinkConflict, FirstLinkResult } from "@cadence/local-runtime/first-link";
import type { FirstLinkAttempt, FirstLinkChoice, FirstLinkHttpPort, FirstLinkPorts, FirstLinkStorePort } from "@cadence/local-runtime/ports";
import type { Profile } from "../../../../lib/types/database";
import { createProtectedLocalBackup } from "../local-database";
import { getLocalExportPageData } from "../local-export.service";
import { localCommand } from "../local-store";
import { macAccountSyncPorts } from "./account-sync";

// Ticket 408: the first account link lives in the local runtime (`packages/local-runtime`). This
// file builds Cadence for Mac's ports for it and keeps the entry points the app calls.

export {
  applyVerifiedFirstLinkPlan, assertFirstLinkLocalUnchanged, commitFirstLink, completedFirstLinkState, existingRecordsFromHostedEnvelope,
  firstLinkAccountSyncBaseline, firstLinkFailureBackupPath, firstLinkLocalFingerprint, localChangedSinceFirstLinkAttempt,
  planFirstLinkReconciliation, recoverRejectedFirstLinkReview, stabilizeFirstLinkAttempt,
} from "@cadence/local-runtime/first-link";
export type { FirstLinkCommitOps, FirstLinkConflict, FirstLinkResult } from "@cadence/local-runtime/first-link";

function macFirstLinkStore(profile: Pick<Profile, "id"> & Partial<Profile>): FirstLinkStorePort {
  return {
    beginFirstLink: (value) => invoke<FirstLinkAttempt>("auth_begin_first_link", value),
    applyFirstLinkAccountSync: async (input) => { await localCommand("applyFirstLinkAccountSync", input); },
    createProtectedBackup: createProtectedLocalBackup,
    readBehaviorLogFiles: async () => (await getLocalExportPageData(profile as Profile, { range: "all", includeArchived: true, includeNotes: true, includeTimeTracking: true })).behaviorLog.files,
  };
}

/** The client is read only inside each call: building the ports touches nothing. */
function macFirstLinkHttp(client: SupabaseClient): FirstLinkHttpPort {
  return {
    async hasAppliedImport(previewRunId) {
      const prior = await client.from("behaviorlog_import_runs").select("id").eq("accepted_preview_run_id", previewRunId).eq("status", "applied").maybeSingle();
      if (prior.error) throw prior.error;
      return Boolean(prior.data);
    },
    async insertImportRun(run) {
      const inserted = await client.from("behaviorlog_import_runs").upsert(run as never, { onConflict: "id", ignoreDuplicates: true });
      if (inserted.error) throw inserted.error;
    },
    async applyBehaviorLogImport(payload) {
      const { data, error } = await client.rpc("apply_behaviorlog_import", { import_payload: payload });
      if (error) throw error;
      return data;
    },
  };
}

function macFirstLinkPorts(client: SupabaseClient, profile: Pick<Profile, "id"> & Partial<Profile>): FirstLinkPorts {
  return { ...macAccountSyncPorts(client), firstLinkStore: macFirstLinkStore(profile), firstLinkHttp: macFirstLinkHttp(client) };
}

export async function finishFirstAccountLink(input: { client: SupabaseClient; profile: Profile; hostedUserId: string; choice: FirstLinkChoice; attemptId?: string }): Promise<FirstLinkResult> {
  return runtime.finishFirstAccountLink(macFirstLinkPorts(input.client, input.profile), {
    profileId: input.profile.id, hostedUserId: input.hostedUserId, choice: input.choice, ...(input.attemptId ? { attemptId: input.attemptId } : {}),
  });
}

export async function finishReviewedFirstAccountLink(input: { client: SupabaseClient; profileId: string; reviewed: FirstLinkConflict; decisions: readonly AccountSyncConflictDecision[] }) {
  return runtime.finishReviewedFirstAccountLink(macFirstLinkPorts(input.client, { id: input.profileId }), {
    profileId: input.profileId, reviewed: input.reviewed, decisions: input.decisions,
  });
}

export function reconcileLocalFromHosted(client: SupabaseClient, profileId: string, hostedUserId: string, hosted: HostedEnvelope, local: PortabilitySnapshot, choice: FirstLinkChoice,
  attemptId: string, localFingerprint: string, hostedFingerprint: string, backupPath: string | null, preAttemptBaselineJson: string) {
  return runtime.reconcileLocalFromHosted(macFirstLinkPorts(client, { id: profileId }), profileId, hostedUserId, hosted, local, choice,
    attemptId, localFingerprint, hostedFingerprint, backupPath, preAttemptBaselineJson);
}
