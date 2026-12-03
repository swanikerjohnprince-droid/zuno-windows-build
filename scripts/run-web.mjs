/**
 * Runs Zuno in the browser.
 *
 * Builds the web bundle if it is missing or out of date, starts the companion server, and
 * opens the app. This is the one command a person needs:
 *
 *   npm run web
 *
 * The server is what makes the app work: the browser cannot call YouTube's API directly,
 * and the signed audio URLs are bound to the machine that fetched them. So the app and the
 * server are the same program here — the server serves the bundle and answers the calls.
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const SERVER = join(ROOT, "server", "index.mjs");
const HOST = process.env.ZUNO_HOST ?? "127.0.0.1";
const PORT = Number(process.env.ZUNO_PORT ?? 8787);

/** The newest file under a directory, by modification time. */
function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(path));
    else newest = Math.max(newest, statSync(path).mtimeMs);
  }
  return newest;
}

/** The newest file under a path, by modification time. A file's own time. */
function newestMtimeOf(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * True when the bundle is older than the sources it was built from.
 *
 * The sources are the app's own code, the files the bundler copies straight over, the
 * page itself and the build configuration — anything of which can change what ends up
 * in `dist`.
 */
function bundleIsStale() {
  if (!existsSync(join(DIST, "index.html"))) return true;
  const built = statSync(join(DIST, "index.html")).mtimeMs;

  const sources = [
    newestMtime(join(ROOT, "src")),
    newestMtime(join(ROOT, "public")),
    newestMtimeOf(join(ROOT, "index.html")),
    newestMtimeOf(join(ROOT, "vite.config.web.ts")),
    newestMtimeOf(join(ROOT, "scripts", "service-worker.mjs")),
  ];
  return Math.max(...sources) > built;
}

async function build() {
  console.log("[zuno] building the web bundle…");
  const vite = join(ROOT, "node_modules", "vite", "bin", "vite.js");
  await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [vite, "build", "--config", "vite.config.web.ts"], {
      cwd: ROOT,
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`the build failed with exit code ${code}`));
    });
  });
}

async function main() {
  if (bundleIsStale()) await build();

  console.log("[zuno] starting the companion server…");
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ZUNO_HOST: HOST, ZUNO_PORT: String(PORT) },
  });

  const stop = () => {
    if (!child.killed) child.kill();
  };
  process.on("SIGINT", () => {
    stop();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    stop();
    process.exit(0);
  });

  child.on("exit", (code) => process.exit(code ?? 0));
}

await main();
