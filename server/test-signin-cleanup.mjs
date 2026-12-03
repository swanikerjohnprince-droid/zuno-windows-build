/**
 * Checks that a sign-in attempt does not leave a browser behind.
 *
 * The sign-in launches a real browser, waits for the user to sign in, and then closes
 * it. "Closes it" is the part worth testing: a browser that is not closed keeps a
 * dozen processes and a hundred megabytes alive, and every attempt adds another one.
 *
 * ```sh
 * node server/test-signin-cleanup.mjs
 * ```
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DATA_DIR = join(process.cwd(), ".zuno-data");
const SERVER = "http://127.0.0.1:8787";

let failures = 0;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`PASS  ${label}`);
  else {
    failures += 1;
    console.log(`FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
};

/** How many Chrome processes are running against a sign-in profile. */
function signInBrowsers() {
  try {
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-Command",
        "(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | " +
        "Where-Object { $_.CommandLine -like '*login-profile-*' } | " +
        "Measure-Object).Count"],
      { encoding: "utf8" },
    );
    return Number(output.trim()) || 0;
  } catch {
    return 0;
  }
}

/** The sign-in profiles on disk. */
function signInProfiles() {
  if (!existsSync(DATA_DIR)) return [];
  return readdirSync(DATA_DIR).filter((name) => name.startsWith("login-profile-"));
}

const before = signInBrowsers();
const profilesBefore = signInProfiles().length;

// A short timeout: the point is what happens when the attempt ends, not the signing in.
const started = Date.now();
const response = await fetch(`${SERVER}/__zuno/ipc`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ cmd: "sign_in_youtube_music", args: { timeoutMs: 6000 } }),
}).then(async (r) => ({ status: r.status, body: await r.text() }));
const elapsed = ((Date.now() - started) / 1000).toFixed(1);

console.log(`the attempt ended after ${elapsed} s with HTTP ${response.status}`);

// Give the browser a moment to go away. The kill and the profile removal are not
// instantaneous, and a process that is on its way out is still on the list.
await new Promise((r) => setTimeout(r, 6000));

const after = signInBrowsers();
const profilesAfter = signInProfiles().length;

check(after <= before, "no browser is left running", `${before} -> ${after}`);
check(
  profilesAfter <= profilesBefore,
  "the sign-in profile is cleaned up",
  `${profilesBefore} -> ${profilesAfter}`,
);

console.log(failures === 0 ? "\nRESULT the sign-in cleans up after itself" : `\nRESULT ${failures} check(s) failed`);
process.exitCode = failures === 0 ? 0 : 1;
