/**
 * A client for the companion server's IPC endpoint.
 *
 * The endpoint answers with JSON, but a command that runs for a while is kept alive
 * with newlines while it runs, so the client does not give up on it for being quiet.
 * The newlines are in front of the JSON, and JSON does not allow leading whitespace, so
 * the body is trimmed before it is parsed.
 *
 * The tests use this rather than `fetch` and `response.json()` directly, because the
 * difference between the two is exactly the sort of thing that only shows up when the
 * network is slow.
 */

const SERVER = process.env.ZUNO_SERVER ?? "http://127.0.0.1:8787";

/** Calls one command and returns its result. */
export async function ipc(cmd, args = {}, { signal } = {}) {
  const response = await fetch(`${SERVER}/__zuno/ipc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd, args }),
    signal,
  });
  const text = await response.text();
  const payload = text.trim() ? JSON.parse(text.trim()) : null;
  if (!response.ok || payload?.error) {
    throw new Error(`${cmd}: ${payload?.error ?? `HTTP ${response.status}`}`);
  }
  return payload?.result ?? null;
}

/** The server's address. */
export const serverUrl = SERVER;
