// Shared pieces of the loopback sign-in and rate-limit runs (*.local-integration.test.ts):
// the local database container, Mailpit, a browser-like cookie jar and the evidence file.
// Nothing here runs unless a test's own environment gate opens.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const localDbContainer = process.env.CADENCE_LOCAL_SUPABASE_DB_CONTAINER ?? "supabase_db_habit-tracking-app";
export const localMailpitUrl = process.env.CADENCE_LOCAL_MAILPIT_URL ?? "http://127.0.0.1:55324";

/** Runs one statement through psql in the local Supabase database container; returns trimmed tuples-only output. */
export function localSql(statement: string, container = localDbContainer): string {
  return execFileSync("docker", ["exec", container, "psql", "-U", "postgres", "-tAc", statement], { encoding: "utf8" }).trim();
}

/** A SQL string literal. */
export const sqlLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Writes a run's evidence JSON, creating its folder. */
export function writeEvidence(path: string | undefined, payload: Record<string, unknown>): void {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`);
}

/** Applies a response's Set-Cookie headers to a jar the way a browser would: an empty value or Max-Age=0 deletes. */
export function applySetCookies(jar: Map<string, string>, response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...attributes] = line.split(";");
    const [name, ...rest] = pair!.split("=");
    const value = rest.join("=");
    const expired = attributes.some((a) => /max-age=0\b/i.test(a.trim())) || value === "";
    if (expired) jar.delete(name!.trim());
    else jar.set(name!.trim(), value);
  }
}

export const cookieHeader = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

export type MailpitMessage = { ID: string; Created: string };

/** Mailpit messages addressed to `email` created at or after `after` (ms). */
export async function mailpitMessages(email: string, after: number, url = localMailpitUrl): Promise<MailpitMessage[]> {
  const search = (await fetch(`${url}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`).then((r) => r.json())) as {
    messages?: MailpitMessage[];
  };
  return (search.messages ?? []).filter((m) => Date.parse(m.Created) >= after);
}

export async function mailpitMessage<T extends object = { HTML: string; Subject: string }>(id: string, url = localMailpitUrl): Promise<T> {
  return (await fetch(`${url}/api/v1/message/${id}`).then((r) => r.json())) as T;
}

export const mailCountSince = async (email: string, after: number, url = localMailpitUrl) => (await mailpitMessages(email, after, url)).length;

/** Polls Mailpit until a message for `email` arrives after `after`; null after `attempts` polls. */
export async function waitForMailpitMessage(email: string, after: number, attempts = 60, url = localMailpitUrl): Promise<MailpitMessage | null> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const [message] = await mailpitMessages(email, after, url);
    if (message) return message;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}
