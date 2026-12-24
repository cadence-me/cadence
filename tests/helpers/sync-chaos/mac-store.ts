import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

/**
 * One simulated Mac: a `local-store-contract` child process over its own SQLite file.
 * It answers the Tauri `invoke` calls the desktop code makes, in order, and rejects with
 * a bare string the way Tauri does. Faults model a crash or a lost reply around one
 * native call.
 */
export type NativeFault = {
  /** The `local_store` operation or the native command name to fail. */
  target: string;
  /** `before`: the call never reaches SQLite. `after`: SQLite commits and the reply is lost. */
  phase: "before" | "after";
  /** Kill the process and reopen the database, as a crash would. */
  crash: boolean;
};

const ACCOUNT_COMMANDS = new Set([
  "auth_account_metadata", "auth_record_account_metadata", "auth_read_day_note_checkpoints",
  "auth_stage_day_note_checkpoint", "auth_begin_first_link", "auth_first_link_baseline",
  "auth_account_sync_context", "auth_complete_account_sync", "auth_finish_sync_journal",
  // Ticket 414: the durable sync journal and the Occurrence command ledger.
  "auth_write_sync_journal", "auth_read_sync_journal", "auth_clear_sync_journal",
  "occurrence_command_read", "occurrence_command_record",
  // Ticket 410: the delta round's store commands.
  "auth_read_sync_delta_context", "auth_sync_lookups", "auth_read_sync_rows", "auth_apply_account_sync_delta",
  "auth_advance_sync_cursor", "auth_record_sync_lost_reply", "auth_read_sync_baseline_hashes", "auth_append_sync_log",
  "auth_record_sync_check",
]);

export const INJECTED_NATIVE_FAULT = "Injected native fault";

export function contractBinaryPath() {
  return path.resolve(process.env.CADENCE_SQLITE_CONTRACT_BINARY ?? "apps/desktop/src-tauri/target/debug/local-store-contract");
}

export class MacStore {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stopped: Promise<void> = Promise.resolve();
  private pending: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
  private stderr = "";
  private fault: NativeFault | null = null;
  /** Every native error this Mac returned, for the invariant checks. */
  readonly errors: { target: string; message: string }[] = [];
  directory = "";
  requests = 0;

  constructor(readonly name: string, private readonly binary = contractBinaryPath()) {}

  get databasePath() { return path.join(this.directory, "cadence.sqlite3"); }

  async create() {
    this.directory = await mkdtemp(path.join(tmpdir(), `cadence-chaos-${this.name}-`));
    this.start();
  }

  private start() {
    const child = spawn(this.binary, [this.databasePath]);
    this.child = child;
    this.stderr = "";
    child.stderr.on("data", (chunk) => { this.stderr += chunk.toString(); });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const waiter = this.pending.shift();
      if (!waiter) return;
      try {
        const response = JSON.parse(line) as { result?: unknown; error?: unknown };
        if ("error" in response) waiter.reject(response.error);
        else waiter.resolve(response.result);
      } catch (error) { waiter.reject(String(error)); }
    });
    child.on("error", (error) => { for (const waiter of this.pending.splice(0)) waiter.reject(String(error)); });
    this.stopped = new Promise((resolve) => child.on("close", () => {
      for (const waiter of this.pending.splice(0)) waiter.reject(`The ${this.name} store exited: ${this.stderr}`);
      resolve();
    }));
  }

  /** A crash: the process dies without closing SQLite, then the app starts again. */
  async crash() {
    this.child?.kill("SIGKILL");
    await this.stopped;
    this.start();
  }

  async destroy() {
    this.child?.stdin.end();
    await this.stopped;
    this.child = null;
    if (this.directory) await rm(this.directory, { recursive: true, force: true });
  }

  failNext(fault: NativeFault) { this.fault = fault; }
  /** Disarms the fault; true when it never fired. */
  clearFault() { const unused = this.fault !== null; this.fault = null; return unused; }

  private send(request: unknown): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(`The ${this.name} store is not running.`);
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.requests += 1;
      child.stdin.write(`${JSON.stringify(request)}\n`);
    });
  }

  /** The Tauri `invoke` of this Mac. */
  async invoke(command: string, args?: Record<string, unknown>): Promise<unknown> {
    let request: unknown;
    let target = command;
    if (command === "local_store") {
      request = args?.request;
      target = String((request as { operation?: unknown } | undefined)?.operation);
    } else if (ACCOUNT_COMMANDS.has(command)) {
      request = { nativeCommand: command, args: args ?? {} };
    } else {
      throw `Unexpected native command: ${command}`;
    }
    const fault = this.fault?.target === target ? this.fault : null;
    if (fault) this.fault = null;
    try {
      if (fault?.phase === "before") {
        if (fault.crash) await this.crash();
        throw `${INJECTED_NATIVE_FAULT} before ${target}`;
      }
      const result = await this.send(request);
      if (fault?.phase === "after") {
        if (fault.crash) await this.crash();
        throw `${INJECTED_NATIVE_FAULT} after ${target}`;
      }
      return result;
    } catch (error) {
      const message = typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
      this.errors.push({ target, message });
      // Tauri rejects with the command's error string, not an Error.
      throw message;
    }
  }
}
