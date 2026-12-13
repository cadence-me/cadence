import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

/**
 * Ticket 410 benchmark (tests/account-sync-delta.bench.ts): one Mac store, the
 * `local-store-contract` binary over its own SQLite file, answering the Tauri `invoke` calls
 * the desktop code makes, in order. It rejects with the command's error string, as Tauri does.
 * Each call's time is counted by command, so a round's store time can be split out.
 */
export function contractBinaryPath() {
  return path.resolve(process.env.CADENCE_SQLITE_CONTRACT_BINARY ?? "apps/desktop/src-tauri/target/debug/local-store-contract");
}

export const contractBinaryExists = () => existsSync(contractBinaryPath());

export class BenchStore {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stopped: Promise<void> = Promise.resolve();
  private pending: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
  private stderr = "";
  directory = "";
  /** Runs before a `local_store` operation of this name is sent, once; the bench edits during a first link with it. */
  before: { operation: string; run: () => Promise<void> } | null = null;

  async create() {
    this.directory = await mkdtemp(path.join(tmpdir(), "cadence-delta-bench-"));
    const child = spawn(contractBinaryPath(), [path.join(this.directory, "cadence.sqlite3")]);
    this.child = child;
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
      for (const waiter of this.pending.splice(0)) waiter.reject(`The benchmark store exited: ${this.stderr}`);
      resolve();
    }));
  }

  async destroy() {
    this.child?.stdin.end();
    await this.stopped;
    this.child = null;
    if (this.directory) await rm(this.directory, { recursive: true, force: true });
  }

  private send(request: unknown): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject("The benchmark store is not running.");
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      child.stdin.write(`${JSON.stringify(request)}\n`);
    });
  }

  async invoke(command: string, args?: Record<string, unknown>): Promise<unknown> {
    const request = command === "local_store" ? args?.request : { nativeCommand: command, args: args ?? {} };
    const operation = command === "local_store" ? String((request as { operation?: unknown } | undefined)?.operation) : command;
    if (this.before?.operation === operation) {
      const hook = this.before;
      this.before = null;
      await hook.run();
    }
    try {
      return await this.send(request);
    } catch (error) {
      throw typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
    }
  }
}

/** What the mocked `@tauri-apps/api/core` forwards to. */
export const benchBridge: { store: BenchStore | null; invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> } = {
  store: null,
  invoke(command, args) {
    if (!benchBridge.store) return Promise.reject(`No benchmark store is open for ${command}.`);
    return benchBridge.store.invoke(command, args);
  },
};
