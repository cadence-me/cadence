/**
 * What every MCP Apps view tool shares (Tickets 376 and 434): the descriptor, the closed
 * schemas, admission, the response cap, the activity row and the result `_meta`.
 *
 * A view tool is a transport tool, outside the contract registry during the trial, so
 * Cadence Chat (which builds its tools from the registry) never lists or runs one.
 */
import type { Tool } from "@modelcontextprotocol/server";
import {
  boolean, createIntegrationError, invalidInputError, nullable, object, occurrenceShape, optional, string, validateAgainstSchema,
  INTEGRATION_LIMITS, INTEGRATION_SCOPE_LIST, type IntegrationError, type IntegrationErrorCode, type JsonSchemaObject, type SchemaNode,
} from "@cadence/core/integration";
import { IntegrationReadError } from "@/lib/services/integration-read.service";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { admitTransportRead, recordTransportRead } from "@/lib/integrations/transport-read";
import { GRANTED_SCOPES_META_KEY } from "./config";

/** An Occurrence as get_timeline returns it, plus the connector label the views show. */
export const viewOccurrence = object({
  ...occurrenceShape,
  alongside: optional(nullable(boolean(), { description: "The Behavior's alongside setting. Present only in the alongside contract edition." })),
  connector_completion: nullable(object({
    source: string({ description: "Stable id of the connected service, for example `hevy`." }),
    source_label: string({ description: "Display name of the connected service, for example `Hevy`." }),
  }), {
    description: "Server-computed. Null when the person set the status, or when the Occurrence is not Completed.",
  }),
}, { description: "An Occurrence as get_timeline returns it, plus `connector_completion`." });

export type ViewToolResult<Output> =
  | { ok: true; value: Output; meta: Record<string, unknown> }
  | { ok: false; error: IntegrationError };

export type ViewTool<Output = unknown> = Readonly<{
  name: string;
  /** The entry `tools/list` appends after the registry while `CADENCE_MCP_APPS` is on. */
  descriptor(): Tool;
  /** Runs the tool for a verified grant, with the admission and activity rules of a registry read. */
  run(context: IntegrationContext, rawInput: unknown): Promise<ViewToolResult<Output>>;
}>;

type ViewToolSpec<Input, Output> = Readonly<{
  /** Also the activity label, so it must match the activity table's operation rule. */
  name: string;
  title: string;
  description: string;
  viewUri: string;
  input: SchemaNode<Input>;
  output: SchemaNode<Output>;
  /** Returns the result. It is checked against `output`, so a field outside the projection never leaves. */
  read(context: IntegrationContext, input: Input): Promise<unknown>;
  /** The service's own codes the tool returns as they are. Any other failure is `internal_error`. */
  errors?: readonly IntegrationErrorCode[];
  tooLarge: string;
}>;

const readFailed = () => createIntegrationError("internal_error", "Cadence could not read tracking data. Retry the request.");

export const responseBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

export function defineViewTool<Input, Output>(spec: ViewToolSpec<Input, Output>): ViewTool<Output> {
  const inputSchema: JsonSchemaObject = spec.input.schema;
  const outputSchema: JsonSchemaObject = spec.output.schema;
  const declared: ReadonlySet<IntegrationErrorCode> = new Set(spec.errors ?? ["service_unavailable", "invalid_input"]);

  /** Reads and validates. Every failure becomes one of the tool's own error codes. */
  async function read(context: IntegrationContext, rawInput: unknown): Promise<{ value: Output } | { error: IntegrationError }> {
    const input = validateAgainstSchema<Input>(inputSchema, rawInput ?? {});
    if (!input.ok) return { error: invalidInputError(input.issues) };
    let result: unknown;
    try {
      result = await spec.read(context, input.value);
    } catch (error) {
      return { error: error instanceof IntegrationReadError && declared.has(error.error.code) ? error.error : readFailed() };
    }
    const checked = validateAgainstSchema<Output>(outputSchema, result);
    if (!checked.ok) {
      return { error: createIntegrationError("internal_error", "Cadence produced a result that does not match the tool's output schema.") };
    }
    if (responseBytes(checked.value) > INTEGRATION_LIMITS.maxResponseBytes) return { error: createIntegrationError("internal_error", spec.tooLarge) };
    return { value: checked.value };
  }

  return {
    name: spec.name,
    descriptor() {
      const securitySchemes = [{ type: "oauth2", scopes: ["cadence.read"] }];
      return {
        name: spec.name, title: spec.title, description: spec.description,
        inputSchema: { ...inputSchema, type: "object" }, outputSchema: { ...outputSchema, type: "object" },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        securitySchemes, _meta: { securitySchemes, ui: { resourceUri: spec.viewUri } },
      } as Tool;
    },
    async run(context, rawInput) {
      const refused = await admitTransportRead(context, spec.name);
      if (refused) return { ok: false, error: refused };
      const result = await read(context, rawInput);
      const unrecorded = await recordTransportRead(context, spec.name, "error" in result ? result.error : null);
      if (unrecorded) return { ok: false, error: unrecorded };
      if ("error" in result) return { ok: false, error: result.error };
      return { ok: true, value: result.value, meta: {
        // Tracking scopes only, in consent order. The view reads them; the model's context does not carry them.
        [GRANTED_SCOPES_META_KEY]: INTEGRATION_SCOPE_LIST.filter((scope) => context.actor.grantedScopes.includes(scope)),
      } };
    },
  };
}
