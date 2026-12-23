import type {
  AccountSyncDayNoteCheckpoint, AccountSyncEntity, AccountSyncEntityKind, AccountSyncWrite,
} from "@cadence/core/resolvers/account-sync.resolver";
import type { AccountSyncKey, AccountSyncLookup } from "@cadence/core/resolvers/account-sync-working-set.resolver";
import type { BehaviorLogFile } from "@cadence/core/types/export";
import type { NoteShortcutState } from "@cadence/core/types/note-shortcut";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import type { SyncJournalPort } from "./sync-journal";

/**
 * Ticket 408 (IOS-190e). Everything the local runtime needs from its host comes through these
 * ports, so the same TypeScript runs inside Cadence for Mac (Tauri) and, later, an iPhone host.
 * The package imports nothing but `@cadence/core` and Temporal (`npm run core:check`).
 */

/** A cancellation the runtime raises when an attempt runs past its deadline. Hosts map it to their own abort. */
export type Cancellation = Readonly<{
  readonly cancelled: boolean;
  /** Calls `listener` once, when cancelled (at once when already cancelled). Returns an unsubscribe. */
  onCancel(listener: () => void): () => void;
}>;

export type TimerHandle = unknown;

export type ClockPort = Readonly<{
  /** The current instant, ISO 8601 with offset `Z`. */
  now(): string;
  setTimer(delayMs: number, callback: () => void): TimerHandle;
  clearTimer(handle: TimerHandle): void;
}>;

export type CryptoPort = Readonly<{
  /** A random UUID (v4). */
  randomId(): string;
  /** A uniform number in [0, 1), for retry jitter. */
  random(): number;
  /** Lowercase hex SHA-256 of the UTF-8 text. */
  sha256(value: string): string;
}>;

/**
 * Session tokens for a host whose HTTP port signs requests itself. The Mac's HTTP port is a
 * Supabase client that keeps its own session (Keychain through `auth.rs`), so the Mac does not
 * use this port; an iPhone host that calls the hosted API directly does.
 */
export type SecretPort = Readonly<{
  readAccessToken(): Promise<string | null>;
}>;

/** Asks the host to run the coordinator's next sync (a retry, or a sync asked for during a round). */
export type NotifierPort = Readonly<{
  requestSync(): void;
}>;

export type LogPort = Readonly<{
  /** A recoverable event worth a line in the host's log; never shown to a person. */
  info(event: string, detail?: Readonly<Record<string, unknown>>): void;
}>;

// ---- The local store --------------------------------------------------------------------

/** Read-only copies of hosted connector records (Ticket 320) and per-day moves (Advisor Phase 2B). */
export type ConnectorRecordRow = Readonly<Record<string, unknown> & { id: string }>;
export type AccountSyncPortabilitySnapshot = PortabilitySnapshot & {
  noteShortcutStates?: NoteShortcutState[]; sourceLinks?: ConnectorRecordRow[]; sourceMatches?: ConnectorRecordRow[];
  occurrenceMoves?: ConnectorRecordRow[];
  /** Ticket 410: the local change log's mark r, read in the same read transaction (SQLite 0035). */
  logMark?: number;
};

export type DayNoteCheckpoint = AccountSyncDayNoteCheckpoint & { idempotencyKey: string; resultFingerprint: string };

/** The saved account link and baseline (`auth_account_sync_context` on the Mac). */
export type AccountSyncContext = {
  hostedUserId: string;
  baselineFingerprint: string;
  baselineJson: string;
  outboxHighWater: number;
  tombstones: { entityType: string; entityId: string; deletedAt: string; mutationId: string }[];
  dayNoteCheckpoints?: DayNoteCheckpoint[];
};

/** Records a finished sync: the new baseline under a compare-and-set on the old one, and the outbox high-water. */
export type CompleteAccountSyncInput = {
  hostedUserId: string;
  expectedBaselineFingerprint: string;
  idempotencyKey: string;
  baselineFingerprint: string;
  baselineJson: string;
  dayNoteCheckpointKeys: string[];
  outboxHighWater: number;
  completedAt: string;
} & AccountSyncBaselineRowsInput;

export type FinishAccountSyncInput = CompleteAccountSyncInput & { profileId: string; localWrites: AccountSyncWrite[] };

/**
 * Ticket 410: a full round's baseline as rows (SQLite 0035). All absent: the store keeps
 * `baselineJson` and clears the rows and the cursor (today's runtime). `rowHashes` holds
 * `accountSyncRowHash` of each entity of `baselineJson`, in its order.
 */
export type AccountSyncBaselineRowsInput = { logMark?: number; rowHashes?: string[]; cursor?: AccountSyncCursor | null };

/** A hosted change-feed cursor and the sync contract it was read for (design §4.2). */
export type AccountSyncCursor = Readonly<{ epoch: string; seq: number; contract: number }>;
/** `[kind, id]`: core's key (design §4.5). */
export type AccountSyncStoreKey = AccountSyncKey;
/**
 * Both copies of one key as the store holds them: `baseline` is the saved baseline row's value,
 * `local` the raw local row (design §5.3, `LocalSyncRow`), which the runtime composes with
 * `localAccountSyncEntity` before the working set reads it. null: no row.
 */
export type AccountSyncStoreCopies = Readonly<{ kind: AccountSyncEntityKind; id: string; baseline: unknown; local: unknown }>;
/** Core's lookups (design §4.5). */
export type AccountSyncStoreLookup = AccountSyncLookup;
/** A baseline row a round writes; `value: null` deletes it. */
export type AccountSyncBaselineRowWrite = Readonly<{ kind: AccountSyncEntityKind; id: string; value: unknown; rowHash: string | null }>;

/** `auth_read_sync_delta_context`; null while no baseline is saved. */
export type AccountSyncDeltaContext = Readonly<{
  accountLinkId: string; cursor: AccountSyncCursor | null; forceFull: boolean; token: string; digest: string | null;
  baselineRowCount: number; logMark: number; logKeyCount: number;
  /** Empty when `logKeyCount` is over the store's limit (20,000): the round is full. */
  logKeys: AccountSyncStoreKey[];
  outboxHighWater: number; digestCheckedAt: string | null; auditCheckedAt: string | null;
}>;

/**
 * Ticket 410 (design §5.3): the store commands of a delta round, one transaction each. Part B
 * implements them in the store (Tauri, the contract harness and the C ABI); the delta round
 * (`account-sync-delta.ts`) calls them.
 */
export type AccountSyncDeltaStorePort = Readonly<{
  readSyncDeltaContext(input: { profileId: string }): Promise<AccountSyncDeltaContext | null>;
  syncLookups(input: { profileId: string; lookups: AccountSyncStoreLookup[] }): Promise<{ answers: { lookup: AccountSyncStoreLookup; rows: AccountSyncStoreCopies[] }[] }>;
  readSyncRows(input: { profileId: string; keys: AccountSyncStoreKey[]; sinceMark: number }): Promise<{ logMark: number; rows: AccountSyncStoreCopies[]; newLogKeys: AccountSyncStoreKey[] }>;
  applyAccountSyncDelta(input: {
    profileId: string; hostedUserId: string; expectedToken: string; expectedCursor: AccountSyncCursor; localWrites: AccountSyncWrite[];
    logMark: number; workingKeys: AccountSyncStoreKey[]; baselineRows: AccountSyncBaselineRowWrite[]; cursor: AccountSyncCursor;
    token: string; outboxHighWater: number; completedAt: string;
  }): Promise<void>;
  advanceSyncCursor(input: { expectedToken: string; expectedCursor: AccountSyncCursor; cursor: AccountSyncCursor }): Promise<void>;
  recordSyncLostReply(input: { expectedToken: string; baselineRows: AccountSyncBaselineRowWrite[]; outboxHighWater: number; completedAt?: string }): Promise<void>;
  readSyncBaselineHashes(input: { profileId: string }): Promise<{ rows: [kind: AccountSyncEntityKind, id: string, rowHash: string][] }>;
  appendSyncLog(input: { keys: AccountSyncStoreKey[]; auditedAt: string }): Promise<void>;
  /** An addition to §5.3: sets `force_full` (never clears it) and records the digest audit's time. */
  recordSyncCheck(input: { forceFull?: boolean; digestCheckedAt?: string }): Promise<void>;
}>;

export type FirstLinkChoice = "import" | "ignore" | "hydrate";
export type FirstLinkAttempt = { attemptId: string; localFingerprint: string; hostedFingerprint: string; preAttemptBaselineJson: string };

export type AccountStorePort = Readonly<{
  /** Null until the account link is finished. */
  readAccountSyncContext(): Promise<AccountSyncContext | null>;
  readImportSnapshot(profileId: string): Promise<AccountSyncPortabilitySnapshot>;
  /** Refuses a snapshot this build cannot store ("Update Cadence before synchronizing account data."). */
  validateAccountSyncSnapshot(entities: AccountSyncEntity[]): Promise<void>;
  readDayNoteCheckpoints(hostedUserId: string): Promise<DayNoteCheckpoint[]>;
  stageDayNoteCheckpoint(input: { hostedUserId: string; attemptedAt: string; checkpoint: DayNoteCheckpoint }): Promise<void>;
  /** One transaction; each write compares the stored row with its `expected` value. */
  applyAccountSync(input: { profileId: string; writes: AccountSyncWrite[] }): Promise<void>;
  completeAccountSync(input: CompleteAccountSyncInput): Promise<void>;
  /** Apply expected-row writes, complete the sync and clear only its journal key in one transaction. */
  finishAccountSync?(input: FinishAccountSyncInput): Promise<void>;
  /** The two-commit sync journal (`sync-journal.ts`). */
  journal: SyncJournalPort;
  /**
   * Ticket 410: the delta store commands. Absent (a store without SQLite 0035, a test double):
   * every round is full, as before.
   */
  delta?: AccountSyncDeltaStorePort;
}>;

export type FirstLinkStorePort = Readonly<{
  /** Saves (or returns the saved) first-link attempt for this account and choice. */
  beginFirstLink(input: FirstLinkAttempt & { hostedUserId: string; choice: FirstLinkChoice; createdAt: string }): Promise<FirstLinkAttempt>;
  applyFirstLinkAccountSync(input: {
    profileId: string; hostedUserId: string; choice: FirstLinkChoice; attemptId: string; localFingerprint: string; hostedFingerprint: string;
    expectedRevision: number; idempotencyKey: string; dayNoteCheckpointKeys?: string[]; baselineFingerprint: string; baselineJson: string;
    backupPath: string | null; completedAt: string; writes: AccountSyncWrite[];
  } & AccountSyncBaselineRowsInput): Promise<void>;
  /** A protected copy of the local database; returns its path. */
  createProtectedBackup(): Promise<string>;
  /** Every local record as a BehaviorLog export, for "Import this Mac's data". */
  readBehaviorLogFiles(): Promise<BehaviorLogFile[]>;
}>;

// ---- The hosted account -----------------------------------------------------------------

export type ApplyReceipt = { result_fingerprint: string; created_at?: string };

/**
 * Hosted calls. Each rejects with the hosted error; a host whose request ran without a
 * session adds `status: 401`, so the failure reads as a revoked session.
 */
export type AccountHttpPort = Readonly<{
  /** `read_account_sync_snapshot`: the raw envelope. */
  readAccountSyncSnapshot(input: { contract: number; cancellation: Cancellation }): Promise<unknown>;
  /** `apply_account_sync_plan`: the raw result. */
  applyAccountSyncPlan(syncPayload: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** The account's receipt for one sync plan (`account_sync_apply_receipts`), or null. */
  readApplyReceipt(input: { userId: string; idempotencyKey: string; withCreatedAt?: boolean; cancellation?: Cancellation }): Promise<ApplyReceipt | null>;
  /** The Auth error code for the current session (`user_not_found` for a deleted account), or undefined. */
  authErrorCode(): Promise<unknown>;
  /**
   * Ticket 410: `read_account_sync_changes`, one page of the change feed after a cursor: the raw
   * reply (design §2.2). Absent: every round is full.
   */
  readChanges?(input: { contract: number; epoch: string; after: number; maxRows?: number; cancellation: Cancellation }): Promise<unknown>;
  /** Ticket 410: `read_account_sync_digest`, the hosted audit (design §5.6): the raw reply. */
  readDigest?(input: { contract: number; cancellation: Cancellation }): Promise<unknown>;
}>;

export type FirstLinkHttpPort = Readonly<{
  /** True when the hosted import of this preview already applied. */
  hasAppliedImport(previewRunId: string): Promise<boolean>;
  insertImportRun(run: Readonly<Record<string, unknown>>): Promise<void>;
  /** `apply_behaviorlog_import`: the raw result. */
  applyBehaviorLogImport(payload: Readonly<Record<string, unknown>>): Promise<unknown>;
}>;

/** The ports one account sync needs. */
export type AccountSyncPorts = Readonly<{
  store: AccountStorePort;
  http: AccountHttpPort;
  clock: ClockPort;
  crypto: CryptoPort;
  log?: LogPort;
}>;

export type FirstLinkPorts = AccountSyncPorts & Readonly<{
  firstLinkStore: FirstLinkStorePort;
  firstLinkHttp: FirstLinkHttpPort;
}>;
