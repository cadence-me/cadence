import type { AccountSyncEntity, AccountSyncPlan, AccountSyncSnapshot, AccountSyncWrite } from "@cadence/core/resolvers/account-sync.resolver";

/**
 * Ticket 408 (IOS-190e): the two-commit sync journal.
 *
 * A sync commits twice: the account (`apply_account_sync_plan`), then this device's store. The
 * journal entry is written before the hosted call and cleared once this device has recorded the
 * result, so a reply lost between the two commits, or a crash, never loses the plan. The next
 * sync recovers it first (`recoverSyncJournal` in `account-sync.ts`): only the account's receipt
 * for the entry's idempotency key, with the entry's merged fingerprint, proves the hosted commit.
 *
 * A durable journal survives a restart; recovery then finishes the local apply from the entry.
 * Cadence for Mac's journal is durable since Ticket 414 (the store's `account_sync_journal`
 * table). A journal that is not durable lives as long as the process (the in-memory test
 * adapter): recovery then records the baseline the lost reply would have given, exactly as
 * Ticket 406 did. See docs/DESKTOP_DATA_MODEL.md, "Local runtime and sync journal (Ticket 408)".
 */
export type SyncJournalEntry = Readonly<{
  schemaVersion: 1;
  /** The hosted account the plan was applied to. */
  accountLinkId: string;
  /** The local profile the plan writes; null when the caller did not say (no local finish then). */
  profileId: string | null;
  idempotencyKey: string;
  /** The plan's merged fingerprint: the receipt's result fingerprint when the hosted commit ran. */
  mergedFingerprint: string;
  /** The saved baseline the plan started from: the compare-and-set of the completion. */
  baselineFingerprint: string;
  outboxHighWater: number;
  /** The writes for this device and for the account. */
  localWrites: readonly AccountSyncWrite[];
  hostedWrites: readonly AccountSyncWrite[];
  /** The merged result: the account's snapshot once the plan committed. */
  mergedEntities: readonly AccountSyncEntity[];
  /** This device's rows, at planning time, for each row the plan writes here. */
  localRows: readonly AccountSyncEntity[];
  dayNoteCheckpointKeys: readonly string[];
  /** A first account link: its local commit is `applyFirstLinkAccountSync`, which recovery never replays. */
  firstLink: boolean;
  createdAt: string;
}>;

export type SyncJournalPort = Readonly<{
  /** True when an entry survives a restart. */
  durable: boolean;
  /** The entry left behind, or null. One entry per local profile. */
  read(): Promise<SyncJournalEntry | null>;
  /** Writes (replaces) the entry. */
  write(entry: SyncJournalEntry): Promise<void>;
  /** Removes the entry when it holds this idempotency key; another entry is left alone. */
  clear(idempotencyKey: string): Promise<void>;
  /** Drops any entry (Disconnect, a deleted account, the end of a non-durable journal's process). */
  forget(): void;
}>;

const rowKey = (row: { kind: string; id: string }) => `${row.kind}:${row.id}`;

export function syncJournalEntry(input: {
  accountLinkId: string; profileId: string | null; baselineFingerprint: string; outboxHighWater: number;
  plan: AccountSyncPlan; local: AccountSyncSnapshot; dayNoteCheckpointKeys?: readonly string[]; firstLink?: boolean; createdAt: string;
}): SyncJournalEntry {
  const { plan } = input;
  if (!plan.idempotencyKey || !plan.fingerprints.merged) throw new Error("The synchronization plan has no stable commit identity.");
  const written = new Set(plan.localWrites.map(rowKey));
  return {
    schemaVersion: 1, accountLinkId: input.accountLinkId, profileId: input.profileId, idempotencyKey: plan.idempotencyKey,
    mergedFingerprint: plan.fingerprints.merged, baselineFingerprint: input.baselineFingerprint, outboxHighWater: input.outboxHighWater,
    localWrites: plan.localWrites, hostedWrites: plan.hostedWrites, mergedEntities: plan.mergedEntities,
    localRows: input.local.entities.filter((row) => written.has(rowKey(row))),
    dayNoteCheckpointKeys: [...(input.dayNoteCheckpointKeys ?? [])], firstLink: input.firstLink ?? false, createdAt: input.createdAt,
  };
}

/** A journal held in memory. `durable: true` is for tests that model a store which survives a crash. */
export function createMemorySyncJournal(options: { durable?: boolean } = {}): SyncJournalPort & { readonly entry: SyncJournalEntry | null } {
  let stored: string | null = null;
  return {
    durable: options.durable ?? false,
    get entry() { return stored === null ? null : JSON.parse(stored) as SyncJournalEntry; },
    async read() { return stored === null ? null : JSON.parse(stored) as SyncJournalEntry; },
    // Serialized, as a durable store keeps it: nothing the caller changes later reaches the entry.
    async write(entry) { stored = JSON.stringify(entry); },
    async clear(idempotencyKey) {
      if (stored !== null && (JSON.parse(stored) as SyncJournalEntry).idempotencyKey === idempotencyKey) stored = null;
    },
    forget() { stored = null; },
  };
}
