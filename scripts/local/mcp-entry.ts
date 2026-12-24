// Calls Cadence's MCP tools in-process, on this worktree's code, against the local stack.
// Bundled and driven by scripts/local/mcp.mjs (`npm run local:mcp`); never run directly.
//
// Protocol: one JSON request per line on stdin, one JSON reply per line on file
// descriptor 3. stdout and stderr stay free for product logging (the MCP route logs a
// `cadence_mcp` line per request), which the driver keeps in a log file.
//
//   { id, op: "registry" }                         tool names, scopes, access; the view tools when MCP Apps is on
//   { id, op: "setup", email, password, clientId, clientName, grants: { label: scopes[] } }
//                                                  a real OAuth client, consent and code exchange per grant
//   { id, op: "call", via, grant, name, input, now? }
//                                                  executeMcpOperation, or app/mcp/route.ts POST
//   { id, op: "route-handshake", grant }           initialize + notifications/initialized + tools/list
//   { id, op: "apps", via, grant, tool, input }    one MCP Apps view tool and its view resource
//
// Auth is the product's own: registerOAuthClient, approveOAuthConsent (as the signed-in
// account), exchangeAuthorizationCode, then verifyMcpAccessToken on the opaque bearer and
// createIntegrationContext, which signs the per-request ES256 token with
// CADENCE_INTEGRATION_JWT_SIGNING_KEY. Refuses any Supabase URL that is not loopback.
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { createClient } from "@supabase/supabase-js";
import {
  INTEGRATION_OPERATION_NAMES, getIntegrationOperation, integrationErrorSchema, listIntegrationToolDescriptors,
  resolveOperationName, validateAgainstSchema, validateOperationInput, validateOperationOutput,
  type IntegrationError, type IntegrationOperationName, type JsonSchemaObject, type ValidationIssue,
} from "@cadence/core/integration";
import { POST } from "@/app/mcp/route";
import { approveOAuthConsent, exchangeAuthorizationCode, registerOAuthClient, type OAuthScope } from "@/lib/db/oauth.repo";
import type { Database } from "@/lib/db/database.types";
import { executeMcpOperation } from "@/lib/integrations/operations/execute";
import { createIntegrationContext, type VerifiedIntegrationGrant } from "@/lib/integrations/request-context";
import { MCP_APP_MIME_TYPE, mcpAppsEnabled } from "@/lib/mcp/apps/config";
import { VIEW_TOOLS } from "@/lib/mcp/apps/view-tools";
import { readAppResource } from "@/lib/mcp/apps/view-resources";
import { mcpListedTools } from "@/lib/mcp/server";
import { integrationContractOptions } from "@/lib/services/integration-contract-options";
import { oauthConfig } from "@/lib/services/oauth/protocol";
import { verifyMcpAccessToken } from "@/lib/services/oauth/server";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Request = { id: number; op: string; [key: string]: unknown };
type Grant = { label: string; access: string; verified: VerifiedIntegrationGrant };
type CallReply = {
  tool: string;
  via: "executor" | "route";
  ok: boolean;
  output?: unknown;
  error?: unknown;
  outputValid: boolean;
  issues: ValidationIssue[];
  inputValid: boolean | null;
  ms: number;
  http?: { status: number; wwwAuthenticate: string | null; textMatchesStructured: boolean | null; jsonRpcError: unknown };
};

/** MCP revision the route is spoken to. The SDK serves it through its legacy stateless path. */
const PROTOCOL_VERSION = "2025-06-18";
const REDIRECT_URI = "http://127.0.0.1/cadence-local-mcp/callback";

const replies = createWriteStream("", { fd: 3 });
const send = (message: Record<string, unknown>) => replies.write(`${JSON.stringify(message)}\n`);
const grants = new Map<string, Grant>();
let routeRequestId = 0;

function localConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  let host = "";
  try { host = new URL(url).hostname; } catch { host = ""; }
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error("refusing: NEXT_PUBLIC_SUPABASE_URL is not loopback");
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!publishableKey || !serviceRoleKey) throw new Error("refusing: the local Supabase keys are missing");
  return { url, publishableKey, serviceRoleKey };
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const opaque = () => randomBytes(32).toString("base64url");
const contract = () => integrationContractOptions();
const elapsed = (since: number) => Math.round(performance.now() - since);

function grantFor(label: unknown): Grant {
  const grant = grants.get(String(label));
  if (!grant) throw new Error(`no grant named ${JSON.stringify(label)}; run setup first`);
  return grant;
}

function registry() {
  const apps = mcpAppsEnabled();
  const descriptors = new Map(listIntegrationToolDescriptors(contract()).map((tool) => [tool.name, tool]));
  type ListedTool = {
    name: string; title: string; access: "read" | "write"; scope: string; transport: boolean;
    readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; listed: boolean;
  };
  const tools: ListedTool[] = INTEGRATION_OPERATION_NAMES.map((name) => {
    const operation = getIntegrationOperation(name);
    return {
      name, title: operation.title, access: operation.access, scope: operation.scope, transport: false,
      readOnlyHint: operation.annotations.readOnlyHint, destructiveHint: operation.annotations.destructiveHint,
      idempotentHint: operation.annotations.idempotentHint, listed: descriptors.has(name),
    };
  });
  for (const view of apps ? VIEW_TOOLS : []) {
    const tool = view.descriptor();
    tools.push({
      name: tool.name, title: tool.title ?? tool.name, access: "read", scope: "cadence.read", transport: true,
      readOnlyHint: tool.annotations?.readOnlyHint ?? true, destructiveHint: tool.annotations?.destructiveHint ?? false,
      idempotentHint: tool.annotations?.idempotentHint ?? true, listed: true,
    });
  }
  return { names: [...INTEGRATION_OPERATION_NAMES], apps, tools, listedNames: mcpListedTools(apps).map((tool) => tool.name) };
}

async function setup(request: Request) {
  const config = localConfig();
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  const admin = createClient<Database>(config.url, config.serviceRoleKey, options);
  const user = createClient<Database>(config.url, config.publishableKey, options);
  const signIn = await user.auth.signInWithPassword({ email: String(request.email), password: String(request.password) });
  if (signIn.error || !signIn.data.user) throw new Error(`signing in as ${String(request.email)} failed: ${signIn.error?.message ?? "no user"}`);
  const clientId = String(request.clientId);
  await registerOAuthClient(admin, {
    clientId, registrationType: "dcr", clientName: String(request.clientName), clientUri: null, logoUri: null,
    redirectUris: [REDIRECT_URI], applicationType: "native", metadata: {}, verifiedClient: null, metadataExpiresAt: null,
  });
  const { resource } = oauthConfig();
  const made: Record<string, { grantId: string; scopes: string[] }> = {};
  for (const [label, scopes] of Object.entries(request.grants as Record<string, OAuthScope[]>)) {
    const verifier = opaque();
    const code = opaque();
    const access = opaque();
    await approveOAuthConsent(user, {
      clientId, redirectUri: REDIRECT_URI, resource, scopes,
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"), codeHash: sha256(code),
    });
    const exchanged = await exchangeAuthorizationCode(admin, {
      clientId, redirectUri: REDIRECT_URI, resource, codeHash: sha256(code), codeVerifier: verifier,
      accessTokenHash: sha256(access), refreshTokenHash: sha256(opaque()),
    });
    if (!exchanged.ok) throw new Error(`the code exchange for grant ${label} failed: ${exchanged.error}`);
    // The same verification the route runs on every request.
    const verified = await verifyMcpAccessToken(access);
    if (!verified) throw new Error(`verifyMcpAccessToken rejected the fresh token of grant ${label}`);
    grants.set(label, { label, access, verified });
    made[label] = { grantId: verified.grantId, scopes: [...verified.scopes] };
  }
  return { userId: signIn.data.user.id, resource, grants: made };
}

function errorIssues(error: unknown): ValidationIssue[] {
  const checked = validateAgainstSchema(integrationErrorSchema.schema, error);
  return checked.ok ? [] : checked.issues;
}

function inputValidity(name: string, input: unknown): boolean | null {
  const resolved = resolveOperationName(name);
  if (!resolved.ok) return null;
  return validateOperationInput(resolved.value, input, contract()).ok;
}

const viewToolNamed = (name: string) => VIEW_TOOLS.find((tool) => tool.name === name);

function outputValidity(name: string, ok: boolean, value: unknown): { outputValid: boolean; issues: ValidationIssue[] } {
  if (!ok) {
    const issues = errorIssues(value);
    return { outputValid: issues.length === 0, issues };
  }
  const view = viewToolNamed(name);
  if (view) {
    const checked = validateAgainstSchema(view.descriptor().outputSchema as JsonSchemaObject, value);
    return checked.ok ? { outputValid: true, issues: [] } : { outputValid: false, issues: checked.issues };
  }
  const resolved = resolveOperationName(name);
  if (!resolved.ok) return { outputValid: false, issues: [{ path: "$", keyword: "tool", message: "is not a registry tool" }] };
  const checked = validateOperationOutput(resolved.value, value, contract());
  return checked.ok ? { outputValid: true, issues: [] } : { outputValid: false, issues: checked.issues };
}

/** A context exactly as the route builds one. `now` pins the operation clock; the token keeps the real one. */
function contextFor(grant: Grant, now: unknown) {
  const context = createIntegrationContext(grant.verified, { now: new Date() });
  if (typeof now === "string" && now !== "") {
    const pinned = new Date(now);
    if (Number.isNaN(pinned.getTime())) throw new Error(`--now ${JSON.stringify(now)} is not a date-time`);
    return { ...context, now: pinned };
  }
  return context;
}

async function callExecutor(grant: Grant, name: string, input: unknown, now: unknown): Promise<CallReply> {
  const started = performance.now();
  const context = contextFor(grant, now);
  let result: { ok: true; value: unknown } | { ok: false; error: IntegrationError };
  const view = viewToolNamed(name);
  if (view) {
    const shown = await view.run(context, input);
    result = shown.ok ? { ok: true, value: shown.value } : shown;
  } else {
    // The route resolves the name first; the executor assumes a registry name.
    const resolved = resolveOperationName(name);
    result = resolved.ok
      ? await executeMcpOperation(resolved.value as IntegrationOperationName, context, input)
      : { ok: false, error: resolved.error };
  }
  const ms = elapsed(started);
  const body = result.ok ? result.value : result.error;
  return { tool: name, via: "executor", ok: result.ok, ...(result.ok ? { output: body } : { error: body }), ...outputValidity(name, result.ok, body), inputValid: inputValidity(name, input), ms };
}

function parseMcpBody(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const data = trimmed.startsWith("event:") || trimmed.startsWith("data:")
    ? trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("")
    : trimmed;
  if (!data) return null;
  try { return JSON.parse(data) as Record<string, unknown>; } catch { return { unparsed: text.slice(0, 300) }; }
}

async function postRoute(grant: Grant | null, method: string, params: Record<string, unknown> | undefined, { notification = false } = {}) {
  const { resource } = oauthConfig();
  const headers: Record<string, string> = {
    "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": PROTOCOL_VERSION,
  };
  if (grant) headers.Authorization = `Bearer ${grant.access}`;
  const message = notification
    ? { jsonrpc: "2.0", method, ...(params ? { params } : {}) }
    : { jsonrpc: "2.0", id: (routeRequestId += 1), method, ...(params ? { params } : {}) };
  const response = await POST(new Request(resource, { method: "POST", headers, body: JSON.stringify(message) }));
  const text = await response.text();
  return { status: response.status, wwwAuthenticate: response.headers.get("www-authenticate"), body: parseMcpBody(text) };
}

async function routeHandshake(grant: Grant) {
  const started = performance.now();
  const init = await postRoute(grant, "initialize", {
    protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "cadence-local-mcp", version: "1.0.0" },
  });
  const initResult = (init.body?.result ?? null) as Record<string, unknown> | null;
  const initialized = await postRoute(grant, "notifications/initialized", undefined, { notification: true });
  const list = await postRoute(grant, "tools/list", {});
  const tools = ((list.body?.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []);
  const anonymous = await postRoute(null, "tools/list", {});
  return {
    ms: elapsed(started),
    initialize: {
      status: init.status, protocolVersion: initResult?.protocolVersion ?? null,
      serverName: (initResult?.serverInfo as { name?: string } | undefined)?.name ?? null,
      serverVersion: (initResult?.serverInfo as { version?: string } | undefined)?.version ?? null,
      capabilities: initResult?.capabilities ?? null, error: init.body?.error ?? null,
    },
    initializedStatus: initialized.status,
    toolsList: { status: list.status, names: tools.map((tool) => tool.name), error: list.body?.error ?? null },
    anonymous: { status: anonymous.status, challenged: /resource_metadata=/.test(anonymous.wwwAuthenticate ?? "") },
  };
}

async function callRoute(grant: Grant, name: string, input: unknown): Promise<CallReply> {
  const started = performance.now();
  const reply = await postRoute(grant, "tools/call", { name, arguments: input });
  const ms = elapsed(started);
  const rpcError = reply.body?.error as { data?: { structuredContent?: { error?: unknown } } } | undefined;
  const result = (reply.body?.result ?? null) as
    | { isError?: boolean; structuredContent?: Record<string, unknown>; content?: Array<{ type: string; text?: string }> }
    | null;
  const ok = Boolean(result) && result?.isError !== true;
  const body = ok ? result?.structuredContent : (result?.structuredContent?.error ?? rpcError?.data?.structuredContent?.error ?? reply.body);
  let textMatchesStructured: boolean | null = null;
  const text = result?.content?.find((item) => item.type === "text")?.text;
  if (ok && typeof text === "string") {
    try { textMatchesStructured = JSON.stringify(JSON.parse(text)) === JSON.stringify(result?.structuredContent); } catch { textMatchesStructured = false; }
  }
  const validity = outputValidity(name, ok, body);
  // A tool result must carry the text twin of its structured content.
  if (ok && textMatchesStructured !== true) {
    validity.outputValid = false;
    validity.issues = [...validity.issues, { path: "$.content", keyword: "text", message: "text content is missing or differs from structuredContent" }];
  }
  return {
    tool: name, via: "route", ok, ...(ok ? { output: body } : { error: body }), ...validity, inputValid: inputValidity(name, input), ms,
    http: { status: reply.status, wwwAuthenticate: reply.wwwAuthenticate, textMatchesStructured, jsonRpcError: (reply.body?.error as Json) ?? null },
  };
}

/** One view tool plus the view resource it points at. */
async function apps(request: Request) {
  const grant = grantFor(request.grant);
  const input = (request.input ?? {}) as Record<string, unknown>;
  if (!mcpAppsEnabled()) return { enabled: false };
  const view = viewToolNamed(String(request.tool));
  if (!view) throw new Error(`${JSON.stringify(request.tool)} is not an MCP Apps view tool`);
  const uri = (view.descriptor()._meta as { ui: { resourceUri: string } }).ui.resourceUri;
  const call = request.via === "route" ? await callRoute(grant, view.name, input) : await callExecutor(grant, view.name, input, request.now);
  const started = performance.now();
  let resource: { ok: boolean; uri: string | null; mimeType: string | null; bytes: number; looksLikeHtml: boolean; error: unknown };
  if (request.via === "route") {
    const read = await postRoute(grant, "resources/read", { uri });
    const contents = ((read.body?.result as { contents?: Array<{ uri: string; mimeType: string; text: string }> } | undefined)?.contents ?? [])[0];
    resource = { ok: read.status === 200 && Boolean(contents), uri: contents?.uri ?? null, mimeType: contents?.mimeType ?? null,
      bytes: Buffer.byteLength(contents?.text ?? ""), looksLikeHtml: /<html[\s>]/i.test(contents?.text ?? ""), error: read.body?.error ?? null };
  } else {
    const read = await readAppResource(contextFor(grant, null), uri);
    const contents = read.ok ? read.contents[0] : undefined;
    resource = { ok: read.ok, uri: contents?.uri ?? null, mimeType: contents?.mimeType ?? null,
      bytes: Buffer.byteLength(contents?.text ?? ""), looksLikeHtml: /<html[\s>]/i.test(contents?.text ?? ""), error: read.ok ? null : read.error };
  }
  return {
    enabled: true, call, expectedUri: uri, expectedMimeType: MCP_APP_MIME_TYPE, resource, resourceMs: elapsed(started),
  };
}

async function handle(request: Request): Promise<unknown> {
  // Only the registry listing runs without the local stack; everything else needs loopback Supabase.
  if (request.op !== "registry") localConfig();
  switch (request.op) {
    case "registry": return registry();
    case "setup": return setup(request);
    case "route-handshake": return routeHandshake(grantFor(request.grant));
    case "call": {
      const grant = grantFor(request.grant);
      const name = String(request.name);
      return request.via === "route" ? callRoute(grant, name, request.input ?? {}) : callExecutor(grant, name, request.input ?? {}, request.now);
    }
    case "apps": return apps(request);
    default: throw new Error(`unknown op ${JSON.stringify(request.op)}`);
  }
}

async function main() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let request: Request;
    try { request = JSON.parse(line) as Request; } catch { send({ id: null, ok: false, error: "unparseable request" }); continue; }
    if (request.op === "exit") break;
    try {
      send({ id: request.id, ok: true, result: await handle(request) });
    } catch (error) {
      send({ id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  replies.end();
}

main().catch((error: unknown) => {
  process.stderr.write(`local:mcp entry: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
