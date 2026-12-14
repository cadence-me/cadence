// Shared fakes for connector service tests (Outlook, iCloud, Hevy). Synthetic data only.
// The fake database mirrors the Ticket 235 connector RPC rules; tests/connector-lifecycle.test.ts
// and tests/sql/context-connectors-contract.sql prove those rules against the real code and Postgres.
import type { User } from "@supabase/supabase-js";
import { expect, vi } from "vitest";
import * as connectorRepo from "@/lib/db/connectors.repo";
import type { ConnectorCaller } from "@/lib/services/connector-credentials";
import { ConnectorError } from "@/lib/types/connectors";

export type ConnectorRow = { user_id: string; provider: string; account_digest: string | null; attempt_hash?: string | null; generation: number; status: string };
export type ConnectorPref = {
  user_id: string; provider: string; selection_revision: number; selected_source_ids: string[]; hidden_source_ids: string[]; visible: boolean; show_all_day: boolean;
};
export type ConnectorAttempt = {
  state_hash: string; user_id: string; provider: string; generation: number; sealed_verifier: string; target: string; client_state: string; expires_at: string;
};
export type ConnectorDb = ReturnType<typeof createConnectorDb>;

export const connectorKey = (user: string, provider: string) => `${user}/${provider}`;
const fail = (message: string) => ({ data: null, error: { message } });

/**
 * An in-memory connector database and RPC handler. `directIntake` providers (iCloud) install a
 * credential with no consent attempt and refuse a state hash; OAuth providers (Outlook) install only
 * against the live attempt's state hash.
 */
export function createConnectorDb(options: Readonly<{ directIntake?: boolean }> = {}) {
  const db = {
    connections: new Map<string, ConnectorRow>(),
    preferences: new Map<string, ConnectorPref>(),
    credentials: new Map<string, { account_digest: string; generation: number; sealed_credential: string }>(),
    attempts: new Map<string, ConnectorAttempt>(),
    rpcCalls: [] as string[],
    reset() {
      db.connections.clear(); db.preferences.clear(); db.credentials.clear(); db.attempts.clear(); db.rpcCalls = [];
    },
    runRpc,
  };
  function ensureRow(user: string, provider: string): ConnectorRow {
    const existing = db.connections.get(connectorKey(user, provider));
    if (existing) return existing;
    const row = { user_id: user, provider, account_digest: null, attempt_hash: null, generation: 0, status: "disconnected" };
    db.connections.set(connectorKey(user, provider), row);
    return row;
  }
  function ensurePref(user: string, provider: string) {
    if (!db.preferences.has(connectorKey(user, provider))) db.preferences.set(connectorKey(user, provider),
      { user_id: user, provider, selection_revision: 0, selected_source_ids: [], hidden_source_ids: [], visible: true, show_all_day: true });
  }
  function clearAttempts(owner: string, provider: string) {
    for (const [hash, attempt] of db.attempts) if (attempt.user_id === owner && attempt.provider === provider) db.attempts.delete(hash);
  }
  function runRpc(name: string, a: Record<string, unknown>) {
    db.rpcCalls.push(name);
    const owner = a.owner_id as string; const provider = a.provider_key as string; const id = connectorKey(owner, provider);
    if (name === "connector_begin_attempt") {
      const row = ensureRow(owner, provider);
      if (row.generation !== a.expected_generation) return fail("connector_connection_changed");
      row.attempt_hash = a.state_digest as string; ensurePref(owner, provider);
      clearAttempts(owner, provider);
      db.attempts.set(a.state_digest as string, { state_hash: a.state_digest as string, user_id: owner, provider, generation: row.generation,
        sealed_verifier: a.verifier_ciphertext as string, target: a.return_target as string, client_state: a.client_nonce as string, expires_at: "2099-01-01T00:00:00Z" });
      return { data: row.generation, error: null };
    }
    if (name === "connector_consume_attempt") {
      const attempt = db.attempts.get(a.state_digest as string);
      if (!attempt || attempt.provider !== provider) return { data: null, error: null };
      db.attempts.delete(attempt.state_hash);
      return { data: { ...attempt }, error: null };
    }
    if (name === "connector_install_credential") {
      let row: ConnectorRow | undefined;
      if (options.directIntake) {
        if (a.expected_state_hash !== null) return fail("connector_connection_changed");
        row = ensureRow(owner, provider);
        if (row.generation !== a.expected_generation) return fail("connector_connection_changed");
      } else {
        row = db.connections.get(id);
        if (!row || row.generation !== a.expected_generation || !a.expected_state_hash || row.attempt_hash !== a.expected_state_hash) return fail("connector_connection_changed");
      }
      if (row.account_digest && row.account_digest !== a.provider_account_digest) return fail("connector_wrong_account");
      Object.assign(row, { generation: row.generation + 1, status: "connected", account_digest: a.provider_account_digest, attempt_hash: null });
      db.credentials.set(id, { account_digest: row.account_digest!, generation: row.generation, sealed_credential: a.credential_ciphertext as string });
      ensurePref(owner, provider);
      return { data: row.generation, error: null };
    }
    if (name === "connector_read_credential") {
      const row = db.connections.get(id); const credential = db.credentials.get(id);
      const ok = row && credential && row.status === "connected" && row.generation === a.expected_generation && credential.generation === row.generation &&
        credential.account_digest === a.expected_account_digest;
      return { data: ok ? credential.sealed_credential : null, error: null };
    }
    if (name === "connector_replace_credential") {
      const row = db.connections.get(id); const credential = db.credentials.get(id);
      if (!row || !credential || row.status !== "connected" || row.generation !== a.expected_generation || row.account_digest !== a.expected_account_digest) return { data: false, error: null };
      credential.sealed_credential = a.credential_ciphertext as string;
      return { data: true, error: null };
    }
    if (name === "connector_disconnect") {
      const row = db.connections.get(id);
      if (!row || row.generation !== a.expected_generation || (a.next_status === "reconnect_required" && row.status !== "connected")) return fail("connector_connection_changed");
      Object.assign(row, { generation: row.generation + 1, status: a.next_status, attempt_hash: null, account_digest: a.next_status === "disconnected" ? null : row.account_digest });
      clearAttempts(owner, provider);
      db.credentials.delete(id);
      const pref = db.preferences.get(id);
      if (pref) Object.assign(pref, { selected_source_ids: [], hidden_source_ids: [], selection_revision: pref.selection_revision + 1 });
      return { data: row.generation, error: null };
    }
    return fail("unknown rpc");
  }
  return db;
}

/** A signed-in user's Supabase client over `db`: profiles, connector_connections and connector_preferences, RLS-scoped to `subject`. */
export function connectorUserClient(db: ConnectorDb, subject: string) {
  return { from(table: string) {
    if (table === "profiles") return { select: () => ({ eq: () => ({ single: async () => ({ data: { timezone: "America/New_York" }, error: null }) }) }) };
    const filters: Record<string, unknown> = {}; let patch: Record<string, unknown> | null = null;
    const rows = () => [...(table === "connector_connections" ? db.connections.values() : db.preferences.values())]
      .filter((row) => row.user_id === subject && Object.entries(filters).every(([column, value]) => (row as Record<string, unknown>)[column] === value))
      .map((row) => ({ ...row, attempt_hash: undefined }));
    const builder = {
      select() { return builder; },
      update(values: Record<string, unknown>) { patch = values; return builder; },
      eq(column: string, value: unknown) { filters[column] = value; return builder; },
      async maybeSingle() {
        const found = rows()[0] ?? null;
        if (patch && found) { const pref = db.preferences.get(connectorKey(found.user_id, found.provider))!; Object.assign(pref, patch, { selection_revision: pref.selection_revision + 1 }); }
        return { data: found, error: null };
      },
      then(resolve: (value: unknown) => void) { resolve({ data: rows(), error: null }); },
    };
    return builder;
  } };
}

export const connectorCaller = (db: ConnectorDb, id: string): ConnectorCaller =>
  ({ client: connectorUserClient(db, id) as unknown as ConnectorCaller["client"], user: { id } as User });

/** Routes `rpc` to `db` and resolves a `Bearer <user id>` header to that user's caller. */
export function installConnectorMocks(db: ConnectorDb, mocks: { rpc: ReturnType<typeof vi.fn>; auth: ReturnType<typeof vi.fn> }) {
  mocks.rpc.mockReset(); mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => db.runRpc(name, args));
  mocks.auth.mockReset(); mocks.auth.mockImplementation(async (request: Request) => {
    const header = request.headers.get("authorization");
    if (!header?.startsWith("Bearer ")) throw new ConnectorError("unauthenticated");
    return connectorCaller(db, header.slice(7));
  });
}

/** Stubs a synthetic 32-byte credential encryption key filled with `fill`. */
export function stubConnectorCredentialKeys(fill: number) {
  vi.stubEnv("CONNECTOR_CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, fill).toString("base64"));
  vi.stubEnv("CONNECTOR_CREDENTIAL_KEY_ID", "c1");
  vi.stubEnv("CONNECTOR_CREDENTIAL_DECRYPTION_KEYS", "");
}

export type StallStage = "credential" | "final fence";

/** Holds the credential read, or the second (final fence) connection read, until the returned release runs. */
export function stallConnectorRepoRead(stage: StallStage): () => void {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  if (stage === "credential") {
    const original = connectorRepo.readConnectorCredential;
    vi.spyOn(connectorRepo, "readConnectorCredential").mockImplementation(async (connection) => { await pending; return original(connection); });
  } else {
    const original = connectorRepo.readConnectorConnection;
    let reads = 0;
    vi.spyOn(connectorRepo, "readConnectorConnection").mockImplementation(async (...args) => {
      if (++reads === 2) await pending;
      return original(...args);
    });
  }
  return release;
}

/**
 * Proves a read bounded by a short deadline times out while `stall` holds it, made `fenceCalls`
 * provider calls before a final-fence stall (none before a credential stall), and that releasing the
 * stall later sends nothing more and keeps the timeout.
 */
export async function expectStalledReadDiscarded(input: Readonly<{
  stage: StallStage; stall: () => () => void; read: () => Promise<unknown>; callCount: () => number; fenceCalls: number;
}>) {
  const release = input.stall();
  const result = input.read();
  await expect(result).rejects.toMatchObject({ code: "timeout" });
  const calls = input.callCount();
  expect(calls).toBe(input.stage === "credential" ? 0 : input.fenceCalls);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(input.callCount()).toBe(calls);
  await expect(result).rejects.toMatchObject({ code: "timeout" });
}
