export const MAX_REQUEST_BYTES = 1024 * 1024;
export const MAX_HISTORY_BYTES = 32 * 1024 * 1024;

// Keep Git diffs readable while allowing compact owner snapshots to use the same byte budget.
export function encodeHistory(history, maxBytes = MAX_HISTORY_BYTES) {
  const pretty = JSON.stringify(history, null, 2) + "\n";
  if (Buffer.byteLength(pretty) <= maxBytes) return pretty;
  const compact = JSON.stringify(history);
  return Buffer.byteLength(compact) <= maxBytes ? compact : null;
}

/** Read one UTF-8 JSON document within the configured byte and time limits. */
export async function readBoundedJson(stream, { maxBytes = MAX_REQUEST_BYTES, timeoutMs } = {}) {
  const chunks = [];
  let size = 0;
  const timer = timeoutMs && setTimeout(() => stream.destroy(new Error("JSON input timed out.")), timeoutMs);
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) throw new Error("JSON input exceeds the size limit.");
      chunks.push(bytes);
    }
  } finally {
    clearTimeout(timer);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch {
    throw new Error("Expected one UTF-8 JSON document.");
  }
}
