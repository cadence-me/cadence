/** Read one UTF-8 JSON document without retaining more than the configured limit. */
export async function readBoundedJson(stream, maxBytes = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) throw new Error('JSON input exceeds the size limit.');
    chunks.push(bytes);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch {
    throw new Error('Expected one UTF-8 JSON document.');
  }
}
