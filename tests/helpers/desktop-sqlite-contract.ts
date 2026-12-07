import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, vi } from "vitest";

/** The hoisted object a contract file's `@tauri-apps/api/core` mock forwards `local_store` to. */
export type SqliteContractTransport = { send: (request: unknown) => Promise<unknown> };

/**
 * Runs the `local-store-contract` binary (built by `npm run desktop:contract:test`) as a
 * line-delimited JSON-RPC child over a fresh SQLite file per test, and points
 * `transport.send` at it. Call inside the gated `describe`; it registers the hooks.
 * `onRequest` sees each request's byte size (the portability capacity checks use it).
 */
export function useSqliteContractRunner(transport: SqliteContractTransport, options: { onRequest?: (bytes: number) => void } = {}) {
  let child: ChildProcessWithoutNullStreams;
  let stopped: Promise<void>;
  const runner = {
    directory: "",
    get databasePath() { return path.join(runner.directory, "contract.sqlite3"); },
    async start() {
      child = spawn(path.resolve("apps/desktop/src-tauri/target/debug/local-store-contract"), [runner.databasePath]);
      const pending: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
      createInterface({ input: child.stdout }).on("line", (line) => {
        const waiter = pending.shift();
        if (!waiter) return;
        try {
          const response = JSON.parse(line);
          if (response.error) waiter.reject(new Error(response.error));
          else waiter.resolve(response.result);
        } catch (error) { waiter.reject(error as Error); }
      });
      child.on("error", (error) => { for (const waiter of pending.splice(0)) waiter.reject(error); });
      stopped = new Promise((resolve) => child.on("close", () => {
        for (const waiter of pending.splice(0)) waiter.reject(new Error(`SQLite runner exited: ${stderr}`));
        resolve();
      }));
      transport.send = (request) => new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        const payload = JSON.stringify(request);
        options.onRequest?.(Buffer.byteLength(payload));
        child.stdin.write(`${payload}\n`);
      });
    },
    async stop() { child.stdin.end(); await stopped; },
    async restart() { await runner.stop(); await runner.start(); },
  };
  beforeEach(async () => { runner.directory = await mkdtemp(path.join(tmpdir(), "cadence-ts-sqlite-")); await runner.start(); });
  afterEach(async () => { vi.restoreAllMocks(); await runner.stop(); await rm(runner.directory, { recursive: true, force: true }); });
  return runner;
}
