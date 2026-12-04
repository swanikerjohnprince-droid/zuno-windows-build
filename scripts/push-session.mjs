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
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/*
 * Where this machine's session might be.
 *
 * There are two ways to run the app, and each keeps its state somewhere different:
 *
 *  - from a checkout, in `.zuno-data` beside the code
 *  - from the one-file app, in `.zuno` in the home folder
 *
 * A `ZUNO_DATA_DIR` overrides both, and is looked at first.
 */
const CANDIDATE_DIRS = [
  process.env.ZUNO_DATA_DIR ? resolve(process.env.ZUNO_DATA_DIR) : null,
  join(ROOT, ".zuno-data"),
  join(homedir(), ".zuno"),
].filter(Boolean);

/** The accounts file, if there is one with a session in it. */
function findSession() {
  for (const dir of CANDIDATE_DIRS) {
    const file = join(dir, "accounts.json");
    if (!existsSync(file)) continue;
    try {
      const state = JSON.parse(readFileSync(file, "utf8"));
      const accounts = Array.isArray(state.accounts) ? state.accounts : [];
      const active = accounts.find((account) => account.slotId === state.activeSlotId) ?? accounts[0];
      if (active?.cookie) return { cookie: active.cookie, from: dir };
    } catch {
      // A file that cannot be read is no use; try the next one.
    }
  }
  return null;
}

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

const session = findSession();
if (!session) {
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
    args: { cookie: session.cookie },
  }),
});

const text = await response.text();
if (!response.ok) {
  console.error(`The server refused the session (HTTP ${response.status}).`);
  console.error(text.slice(0, 400));
  process.exit(1);
}

console.log(`The session was handed to ${target}.`);
console.log(`It came from ${session.from}.`);
console.log("It stays valid until Google decides otherwise; if it stops working, sign in again here and push it once more.");
