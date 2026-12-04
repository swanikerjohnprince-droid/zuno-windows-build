/**
 * Packs the app into a folder anybody can read.
 *
 * The one-file app is the easy way to run Zuno — one download, one click — but it
 * is ninety megabytes of unsigned binary, and not everyone wants to run that
 * without knowing what is in it. This is the other way: the server, the web
 * bundle and a launcher, in a folder, in plain files you can open and read.
 *
 * It needs Node on the machine, which is the trade for being able to see
 * everything:
 *
 *   npm run web:pack
 *
 * The result is `release/zuno-<version>-portable.zip` (or a `.tar.gz`).
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const BUILD = join(ROOT, "build");
const RELEASE = join(ROOT, "release");

const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

/** The folder that is packed, and the name it is packed under. */
const FOLDER = join(RELEASE, `zuno-${version}-portable`);

/** The server files the app needs. The rest are tests. */
const SERVER_FILES = ["index.mjs", "id3.mjs", "browser.mjs", "keepalive.mjs"];

/** The Windows launcher: double-click it. */
const CMD = `@echo off
rem Zuno — the app and its server, in this folder.
rem It needs Node.js (https://nodejs.org) to run.

where node >nul 2>nul
if errorlevel 1 (
  echo Zuno needs Node.js, and it is not installed.
  echo Get it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

set ZUNO_OPEN=1
node "%~dp0server\\index.mjs"
pause
`;

/** The macOS and Linux launcher: run it, or double-click it. */
const SH = `#!/bin/sh
# Zuno — the app and its server, in this folder.
# It needs Node.js (https://nodejs.org) to run.

if ! command -v node > /dev/null 2>&1; then
  echo "Zuno needs Node.js, and it is not installed."
  echo "Get it from https://nodejs.org and run this again."
  exit 1
fi

ZUNO_OPEN=1 exec node "$(dirname "$0")/server/index.mjs"
`;

const README = `# Zuno ${version}

The app, and the server it needs, in one folder.

## Running it

- **Windows** — double-click \`zuno.cmd\`.
- **macOS and Linux** — double-click \`zuno.sh\`, or run \`./zuno.sh\` in a terminal.

The app opens in your browser at <http://127.0.0.1:8787>. Nothing is hosted for
this to work: the server runs on this machine, which is the only place it can,
because the signed audio URLs are bound to the address that fetched them.

The browser will offer to install the app as one of its own — its own window,
its own icon, and the same offline behaviour.

## What it needs

Node.js, version 22 or newer. Nothing else: the server has no dependencies at
all, and the app is plain HTML, CSS and JavaScript.

## What is in here

| | |
| --- | --- |
| \`dist/\` | the app itself — the page, the bundles and the service worker |
| \`server/\` | the companion server, in plain JavaScript |
| \`zuno.cmd\`, \`zuno.sh\` | the launchers |

## Where it keeps your things

Your YouTube Music session, the tracks you download for offline play and your
settings are kept in \`.zuno-data\` inside this folder. Move the folder and they
move with it; delete the folder and they go with it.
`;

/** Runs a command and stops if it fails. */
function run(command, args) {
  process.stdout.write(`[zuno] ${command} ${args.join(" ")}\n`);
  const result = spawnSync(command, args, { stdio: "inherit", cwd: ROOT });
  if (result.status !== 0) {
    throw new Error(`${command} failed with exit code ${result.status}`);
  }
}

function main() {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error("the web bundle is missing — run `npm run web:build` first");
  }

  rmSync(FOLDER, { recursive: true, force: true });
  mkdirSync(FOLDER, { recursive: true });

  // -- the app ----------------------------------------------------------------
  cpSync(DIST, join(FOLDER, "dist"), { recursive: true });

  // -- the server -------------------------------------------------------------
  mkdirSync(join(FOLDER, "server"), { recursive: true });
  for (const file of SERVER_FILES) {
    cpSync(join(ROOT, "server", file), join(FOLDER, "server", file));
  }

  // -- the launchers ----------------------------------------------------------
  writeFileSync(join(FOLDER, "zuno.cmd"), CMD);
  writeFileSync(join(FOLDER, "zuno.sh"), SH, { mode: 0o755 });
  writeFileSync(join(FOLDER, "README.md"), README);

  // -- the archive ------------------------------------------------------------
  /*
   * A `.zip` on Windows, a `.tar.gz` elsewhere.
   *
   * The archive keeps the permission to run, which a file downloaded on its own
   * loses.
   */
  const archive =
    process.platform === "win32"
      ? join(RELEASE, `zuno-${version}-portable.zip`)
      : join(RELEASE, `zuno-${version}-portable.tar.gz`);
  rmSync(archive, { force: true });

  if (process.platform === "win32") {
    run("tar", ["-a", "-cf", archive, "-C", RELEASE, `zuno-${version}-portable`]);
  } else {
    run("tar", ["-czf", archive, "-C", RELEASE, `zuno-${version}-portable`]);
  }

  const size = (statSync(archive).size / (1024 * 1024)).toFixed(1);
  console.log();
  console.log(`[zuno] ${archive} — ${size} MB`);
  console.log("[zuno] unpack it and run the launcher; it needs Node, and nothing else.");
}

main();
