/**
 * Hands the signed-in YouTube session to a server in the cloud.
 *
 * A server in the cloud cannot open a browser for someone to sign in in — there is no
 * screen on it. So the session is signed in on a machine that has one, and this
 * carries it over:
 *
 * ```sh
 * npm run web:signin          # sign in on this machine
 * npm run web:push-session    # copy the session to the cloud server
 * ```
 *
 * The cookie is read from the local server's own state file, so it is never printed.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/*
 * Where this machine's server keeps its state. It is the same place the server looks,
 * so a `ZUNO_DATA_DIR` set here is the one it was set with when the session was made.
 */
const DATA_DIR = resolve(process.env.ZUNO_DATA_DIR ?? join(ROOT, ".zuno-data"));
const ACCOUNTS_FILE = join(DATA_DIR, "accounts.json");

/**
 * The cloud server.
 *
 * From the environment, or from the same variable the build uses, so one address is
 * enough for the whole project.
 */
const target = (process.env.ZUNO_SERVER ?? process.env.VITE_ZUNO_SERVER_URL ?? "").replace(
  /\/+$/,
  "",
);
if (!target) {
  console.error(
    "Which server? Set ZUNO_SERVER to its address:\n\n" +
      "  ZUNO_SERVER=https://zuno.example.com npm run web:push-session\n",
  );
  process.exit(1);
}

/** The key, if the server asks for one. */
const key = process.env.ZUNO_ACCESS_KEY ?? process.env.VITE_ZUNO_SERVER_KEY ?? "";

if (!existsSync(ACCOUNTS_FILE)) {
  console.error(
    "There is no session on this machine yet. Sign in first:\n\n" +
      "  npm run web:signin\n",
  );
  process.exit(1);
}

const state = JSON.parse(readFileSync(ACCOUNTS_FILE, "utf8"));
const accounts = Array.isArray(state.accounts) ? state.accounts : [];
const active = accounts.find((account) => account.slotId === state.activeSlotId) ?? accounts[0];

if (!active?.cookie) {
  console.error(
    "There is no signed-in session on this machine. Sign in first:\n\n" +
      "  npm run web:signin\n",
  );
  process.exit(1);
}

const response = await fetch(`${target}/__zuno/ipc`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(key ? { "x-zuno-key": key } : {}),
  },
  body: JSON.stringify({
    cmd: "set_youtube_music_cookie",
    args: { cookie: active.cookie },
  }),
});

const text = await response.text();
if (!response.ok) {
  console.error(`The server refused the session (HTTP ${response.status}).`);
  console.error(text.slice(0, 400));
  process.exit(1);
}

console.log(`The session was handed to ${target}.`);
console.log("It stays valid until Google decides otherwise; if it stops working, sign in again here and push it once more.");
