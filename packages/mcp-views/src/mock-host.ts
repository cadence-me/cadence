// A stand-in MCP Apps host for the bench page and the tests. It speaks the view's side of
// the protocol (MCP Apps spec 2026-01-26, JSON-RPC over postMessage): `ui/initialize`, the
// tool result notification, `tools/call`, `ui/update-model-context` and size reports. A
// `MockServer` (mock-servers.ts) answers the tools; this file adds the grant's scopes and
// the refusals a scenario asks for. Never shipped in a view bundle.
import { GRANTED_SCOPES_META_KEY } from "./contract";
import { errorAnswer, type MockServer, type ToolAnswer } from "./mock-servers";

export type MockWrites =
  /** Writes apply. */
  | "ok"
  /** The item changes "somewhere else" before the first write, which then conflicts. */
  | "conflict-once"
  /** The first write is refused with `rate_limited`. */
  | "rate-limit-once"
  /** Every write returns the `insufficient_scope` tool error. */
  | "insufficient-scope"
  /** Every write returns `isError: true` with text only and no `structuredContent`. */
  | "uncoded-error"
  /** Every write is rejected at the JSON-RPC level, as an SDK-built host does on a 403. */
  | "reject"
  /** Every write is never answered, as VS Code Copilot did on a 403 step-up challenge. */
  | "stall";

export type MockHostOptions = Readonly<{
  /** Sends one JSON-RPC message to the view. */
  post(message: Record<string, unknown>): void;
  /** Answers the tools. The host keeps no data. */
  server: MockServer;
  /** Scopes in each read result's `_meta`. null sends no `_meta` at all. */
  scopes?: readonly string[] | null;
  /** Scopes for the first result only, when they differ from later reads. */
  initialScopes?: readonly string[] | null;
  writes?: MockWrites;
  retryAfterSeconds?: number;
  /** "never": the host sends no tool result. "cancelled": it reports the call cancelled. */
  result?: "send" | "never" | "cancelled";
  theme?: "light" | "dark";
  styleVariables?: Readonly<Record<string, string>>;
  onSize?(size: { width?: number; height?: number }): void;
  onLog?(entry: MockHostLogEntry): void;
}>;

export type MockHostLogEntry =
  | Readonly<{ kind: "tool"; name: string; arguments: Record<string, unknown>; outcome: string }>
  | Readonly<{ kind: "model-context"; text: string }>
  | Readonly<{ kind: "other"; method: string }>;

export type MockHost = Readonly<{
  receive(message: unknown): void;
  log: readonly MockHostLogEntry[];
  setTheme(theme: "light" | "dark", styleVariables?: Readonly<Record<string, string>>): void;
}>;

export const FULL_SCOPES = ["cadence.read", "cadence.occurrences.write", "cadence.behaviors.write"] as const;
export const READ_ONLY_SCOPES = ["cadence.read"] as const;

type Rpc = { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> };

export function createMockHost(options: MockHostOptions): MockHost {
  const { server } = options;
  const log: MockHostLogEntry[] = [];
  const writes = options.writes ?? "ok";
  const scopes = options.scopes === undefined ? FULL_SCOPES : options.scopes;
  let firstRead = true;
  let firstWrite = true;

  const record = (entry: MockHostLogEntry) => {
    log.push(entry);
    options.onLog?.(entry);
  };

  /** A read result with the grant's scopes, as the server attaches them. */
  const withScopes = (result: ToolAnswer): ToolAnswer => {
    const granted = firstRead && options.initialScopes !== undefined ? options.initialScopes : scopes;
    firstRead = false;
    return result.isError || !granted ? result : { ...result, _meta: { [GRANTED_SCOPES_META_KEY]: [...granted] } };
  };

  const callTool = (name: string, args: Record<string, unknown>): ToolAnswer | "reject" | "stall" => {
    const read = server.reads[name];
    if (read) return withScopes(read(args));
    const write = server.writes[name];
    if (!write) return errorAnswer("invalid_input");
    if (writes === "stall") return "stall";
    if (writes === "reject") return "reject";
    if (writes === "insufficient-scope") return errorAnswer("insufficient_scope");
    if (writes === "uncoded-error") return { isError: true, content: [{ type: "text", text: "Insufficient scope" }] };
    const first = firstWrite;
    firstWrite = false;
    if (first && writes === "rate-limit-once") return errorAnswer("rate_limited", { retry_after_seconds: options.retryAfterSeconds ?? 8 });
    if (first && writes === "conflict-once") server.changeElsewhere(name, args);
    return write(args);
  };

  const hostContext = (theme: "light" | "dark", styleVariables?: Readonly<Record<string, string>>) => ({
    theme,
    ...(styleVariables ? { styles: { variables: styleVariables } } : {}),
    displayMode: "inline",
    availableDisplayModes: ["inline"],
    platform: "web",
  });

  const reply = (id: string | number, result: unknown) => options.post({ jsonrpc: "2.0", id, result });

  return {
    log,
    setTheme(theme, styleVariables) {
      options.post({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: hostContext(theme, styleVariables) });
    },
    receive(message) {
      const rpc = message as Rpc | null;
      if (!rpc || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") return;
      const { id, method, params = {} } = rpc;

      if (method === "ui/initialize" && id !== undefined) {
        reply(id, {
          protocolVersion: "2026-01-26",
          hostInfo: { name: "cadence-mock-host", version: "1.0.0" },
          hostCapabilities: { serverTools: {}, updateModelContext: { text: {} } },
          hostContext: hostContext(options.theme ?? "light", options.styleVariables),
        });
        return;
      }
      if (method === "ui/notifications/initialized") {
        if (options.result === "never") return;
        if (options.result === "cancelled") {
          options.post({ jsonrpc: "2.0", method: "ui/notifications/tool-cancelled", params: { reason: "cancelled" } });
          return;
        }
        options.post({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: {} } });
        options.post({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: withScopes(server.open()) });
        return;
      }
      if (method === "ui/notifications/size-changed") {
        options.onSize?.(params as { width?: number; height?: number });
        return;
      }
      if (id === undefined) return;
      if (method === "tools/call") {
        const name = String(params.name);
        const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
        const result = callTool(name, args);
        if (result === "stall") {
          record({ kind: "tool", name, arguments: args, outcome: "stalled" });
          return;
        }
        if (result === "reject") {
          record({ kind: "tool", name, arguments: args, outcome: "rejected" });
          options.post({ jsonrpc: "2.0", id, error: { code: -32000, message: "Insufficient scope" } });
          return;
        }
        const code = result.isError ? String((result.structuredContent?.error as { code?: string } | undefined)?.code ?? "error") : "ok";
        record({ kind: "tool", name, arguments: args, outcome: code });
        reply(id, result);
        return;
      }
      if (method === "ui/update-model-context") {
        const blocks = (params.content as { type: string; text?: string }[] | undefined) ?? [];
        record({ kind: "model-context", text: blocks.map((block) => block.text ?? "").join("\n") });
        reply(id, {});
        return;
      }
      if (method === "ping") {
        reply(id, {});
        return;
      }
      record({ kind: "other", method });
      options.post({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    },
  };
}
