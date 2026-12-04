/**
 * Signs this machine in to YouTube Music.
 *
 * The sign-in needs a visible browser, so it cannot happen on a server in the cloud —
 * there is no screen there. It happens here, and the session is then handed to the
 * cloud server with `npm run web:push-session`.
 *
 *   npm run web:signin
 *
 * A browser window opens at YouTube Music. Sign in as usual; the window closes
 * itself when the session is captured.
 */

const target = (process.env.ZUNO_SERVER ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const key = process.env.ZUNO_ACCESS_KEY ?? "";

/** The local server has to be running for this to work. */
let health;
try {
  const response = await fetch(`${target}/__zuno/health`);
  health = await response.json();
} catch {
  console.error(
    `The companion server at ${target} is not running. Start it first:\n\n` +
      "  npm run web\n",
  );
  process.exit(1);
}

if (!health?.ok) {
  console.error(`The server at ${target} did not answer properly.`);
  process.exit(1);
}

console.log("A browser window will open. Sign in to YouTube Music there.");
console.log("The window closes itself when the session has been captured.\n");

const response = await fetch(`${target}/__zuno/ipc`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(key ? { "x-zuno-key": key } : {}),
  },
  body: JSON.stringify({ cmd: "sign_in_youtube_music", args: {} }),
});

const text = await response.text();
if (!response.ok) {
  console.error(`The sign-in failed (HTTP ${response.status}).`);
  console.error(text.slice(0, 400));
  process.exit(1);
}

console.log("Signed in.");
console.log("To give this session to a server in the cloud, run:");
console.log("  npm run web:push-session");
