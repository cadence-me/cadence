import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";

/**
 * The hosted account of a chaos scenario: a real user on a loopback Supabase stack.
 * Each actor (Mac A, Mac B, Web) holds its own client over the same account, with a
 * network fault hook, so a lost request or a lost reply happens at the HTTP boundary.
 */
/** A request the server never answered; the 40001 routine refusal is retried by PostgREST without end. */
export const REQUEST_TIMED_OUT = "Request timed out";
const REQUEST_DEADLINE_MS = 20_000;

export type HostedConfig = {
  url: string; serviceKey: string; publishableKey: string; jwtSecret: string;
  /** The database container, for the rows only the server may write (a connector connection). */
  dbContainer: string | null;
};

export type NetworkFault = {
  /** A substring of the request path, for example `/rpc/apply_account_sync_plan`. */
  target: string;
  /** `before`: the request never leaves. `after`: the server commits and the reply is lost. */
  phase: "before" | "after";
};

export const INJECTED_NETWORK_FAULT = "fetch failed: injected network fault";

export function readHostedConfig(env: NodeJS.ProcessEnv = process.env): HostedConfig | null {
  const url = env.CADENCE_LOCAL_SUPABASE_URL, serviceKey = env.CADENCE_LOCAL_SUPABASE_SERVICE_KEY;
  const publishableKey = env.CADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY, jwtSecret = env.CADENCE_LOCAL_SUPABASE_JWT_SECRET;
  if (!url || !serviceKey || !publishableKey || !jwtSecret) return null;
  if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("The sync chaos simulator requires a loopback Supabase stack.");
  return { url, serviceKey, publishableKey, jwtSecret, dbContainer: env.CADENCE_LOCAL_SUPABASE_DB_CONTAINER ?? null };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A session token for the local stack. Its expiry is fixed, so the simulated clock never expires it. */
function mintToken(config: HostedConfig, userId: string) {
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: userId, role: "authenticated", aud: "authenticated", iat: 1_700_000_000, exp: 4_102_444_800 })}`;
  return `${body}.${createHmac("sha256", config.jwtSecret).update(body).digest("base64url")}`;
}

export class HostedActor {
  private fault: NetworkFault | null = null;
  /** No request leaves while this is set: the device has no network. */
  offline = false;
  /** How many requests this actor sent. */
  requests = 0;
  /** The first request the server never answered, if any. */
  hung: string | null = null;
  readonly client: SupabaseClient<Database>;

  constructor(readonly name: string, config: HostedConfig, userId: string) {
    const token = mintToken(config, userId);
    this.client = createClient<Database>(config.url, config.publishableKey, {
      accessToken: async () => token,
      global: { fetch: (input, init) => this.fetch(input, init) },
    });
  }

  failNext(fault: NetworkFault) { this.fault = fault; }
  /** Disarms the fault; true when it never fired. */
  clearFault() { const unused = this.fault !== null; this.fault = null; return unused; }

  private async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const fault = this.fault && url.includes(this.fault.target) ? this.fault : null;
    if (fault) this.fault = null;
    this.requests += 1;
    if (this.offline || fault?.phase === "before") throw new TypeError(INJECTED_NETWORK_FAULT);
    // The app has no deadline of its own and waits for the gateway (60 s locally). A shorter
    // one keeps a seed that hits a retried 40001 refusal from stalling the whole campaign.
    const deadline = AbortSignal.timeout(REQUEST_DEADLINE_MS);
    const response = await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline })
      .catch((error: unknown) => {
        if (deadline.aborted) {
          const path = url.replace(/^.*\/(rest|auth)\/v1/, "").replace(/\?.*$/, "");
          this.hung ??= path;
          throw new Error(`${REQUEST_TIMED_OUT} after ${REQUEST_DEADLINE_MS / 1000} s: ${path}`);
        }
        throw error;
      });
    if (fault?.phase === "after") {
      await response.arrayBuffer();
      throw new TypeError(INJECTED_NETWORK_FAULT);
    }
    return response;
  }
}

export class HostedAccount {
  private constructor(readonly config: HostedConfig, readonly admin: SupabaseClient<Database>, readonly userId: string, readonly email: string) {}

  static async create(config: HostedConfig, name: string): Promise<HostedAccount> {
    const label = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    const admin = createClient<Database>(config.url, config.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const email = `sync-chaos-${label}.${process.pid}@example.test`;
    // A killed run leaves its account behind; a replay of the same seed reuses the same row ids.
    const listed = await admin.auth.admin.listUsers({ perPage: 1000 });
    for (const user of listed.data?.users ?? []) {
      if (user.email?.startsWith(`sync-chaos-${label}.`)) await admin.auth.admin.deleteUser(user.id);
    }
    const created = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(`Could not create the hosted chaos account: ${created.error?.message ?? "no user"}`);
    return new HostedAccount(config, admin, created.data.user.id, email);
  }

  actor(name: string) { return new HostedActor(name, this.config, this.userId); }

  /** One statement as the database owner, for rows no client role may write. */
  sql(statement: string): string {
    if (!this.config.dbContainer) throw new Error("Set CADENCE_LOCAL_SUPABASE_DB_CONTAINER to seed server-only rows.");
    return execFileSync("docker", ["exec", this.config.dbContainer, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-tAc", statement], { encoding: "utf8" }).trim();
  }

  /**
   * Deleting the account also ends any server retry loop it left (the 40001 routine refusal).
   * The delete can deadlock with that loop (40P01), so it is tried a few times.
   */
  async destroy() {
    for (let attempt = 1; ; attempt += 1) {
      const { error } = await this.admin.auth.admin.deleteUser(this.userId);
      if (!error) return;
      if (attempt >= 5) throw new Error(`Could not delete the hosted chaos account: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
}
