/**
 * Builds the app into one file.
 *
 * The whole thing — the web bundle, the service worker, the companion server — ends up
 * as a single executable. A person downloads it from the project's releases, runs it,
 * and the app opens in their browser at `127.0.0.1:8787`, with the server already
 * there behind it.
 *
 * Nothing is hosted for that to work: the server runs on the machine the app runs on,
 * which is the only place it can be, because the signed audio URLs are bound to the
 * address that fetched them.
 *
 * How it is made:
 *
 *   1. the server is bundled into one CommonJS file, because a single-file
 *      application has to be one file
 *   2. the web bundle is added to it as assets
 *   3. the whole thing is attached to a copy of Node's own executable
 *
 * The result is about a hundred megabytes, most of which is Node itself.
 *
 * ```sh
 * npm run web:build-single
 * ```
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const BUILD = join(ROOT, "build");
const RELEASE = join(ROOT, "release");

/** The version, which is in the file name so two can sit side by side. */
const { version } = JSON.parse(
  await import("node:fs/promises").then((fs) =>
    fs.readFile(join(ROOT, "package.json"), "utf8"),
  ),
);

/**
 * The version the app itself reports.
 *
 * It is written down in two places — the package and the build target — and they
 * have to agree: the file is named after one, and the app tells people it is the
 * other. A build that caught the difference would be better than a release that
 * did not.
 */
function appVersion() {
  const source = readFileSync(join(ROOT, "src", "bridge", "buildTarget.ts"), "utf8");
  const found = source.match(/BUILD_VERSION\s*=\s*"([^"]+)"/);
  if (!found) throw new Error("could not find BUILD_VERSION in src/bridge/buildTarget.ts");
  if (found[1] !== version) {
    throw new Error(
      `the app says it is ${found[1]} but package.json says ${version} — `
        + "change one to match the other before building a release",
    );
  }
  return found[1];
}

/** The names this build is known by. */
const PLATFORM = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
const ARCH = { x64: "x64", arm64: "arm64", arm: "arm" }[process.arch] ?? process.arch;

/** Where the one-file app is written. */
const OUTPUT = join(
  RELEASE,
  `zuno-${version}-${PLATFORM}-${ARCH}${process.platform === "win32" ? ".exe" : ""}`,
);

/** The fuse that says "this executable carries a single-file application". */
const SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

/** Runs a command and stops if it fails. */
function run(command, args, options = {}) {
  process.stdout.write(`[zuno] ${command} ${args.join(" ")}\n`);
  const result = spawnSync(command, args, { stdio: "inherit", cwd: ROOT, ...options });
  if (result.status !== 0) {
    throw new Error(`${command} failed with exit code ${result.status}`);
  }
}

/** Every file under a folder, as paths relative to it. */
function filesUnder(folder, prefix = "") {
  const out = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...filesUnder(path, name));
    else out.push(name);
  }
  return out;
}

async function main() {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error("the web bundle is missing — run `npm run web:build` first");
  }

  appVersion();

  mkdirSync(BUILD, { recursive: true });
  mkdirSync(RELEASE, { recursive: true });

  // -- 1. The server, as one file ---------------------------------------------
  const bundled = join(BUILD, "zuno.cjs");
  /*
   * The bundler is used through its own API rather than by running its command:
   * the command is a different file on every platform — a shell script, a `.cmd`
   * file, or the native program itself — and the API is the same everywhere.
   */
  await build({
    entryPoints: [join(ROOT, "server", "index.mjs")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    logLevel: "warning",
    // The server is told which version it is, so the app can say what it is running.
    define: { __ZUNO_VERSION__: JSON.stringify(version) },
    outfile: bundled,
  });
  console.log(`[zuno] the server, as one file: ${bundled}`);

  // -- 2. The web bundle, as assets --------------------------------------------
  const assets = {};
  for (const name of filesUnder(DIST)) {
    assets[`dist/${name}`] = join(DIST, name);
  }
  writeFileSync(
    join(BUILD, "sea-config.json"),
    JSON.stringify(
      {
        main: bundled,
        output: join(BUILD, "sea-prep.blob"),
        disableExperimentalSEAWarning: true,
        assets,
      },
      null,
      2,
    ),
  );
  console.log(`[zuno] ${Object.keys(assets).length} files go into the executable`);

  // -- 3. The blob -------------------------------------------------------------
  run(process.execPath, ["--experimental-sea-config", join(BUILD, "sea-config.json")]);

  // -- 4. A copy of Node with the blob in it ------------------------------------
  rmSync(OUTPUT, { force: true });
  /*
   * The executable is a copy of Node's own binary with the app attached.
   *
   * It is usually this machine's Node. It can be another one — `ZUNO_NODE_BINARY`
   * points at it — which is how a build for one machine is made on another.
   */
  copyFileSync(process.env.ZUNO_NODE_BINARY ?? process.execPath, OUTPUT);

  /*
   * The injection is done by running Postject's own script with Node, rather than the
   * command shim npm puts in `node_modules/.bin`: a `.cmd` file cannot be run
   * directly, and the script is the same thing either way.
   */
  run(process.execPath, [
    join(ROOT, "node_modules", "postject", "dist", "cli.js"),
    OUTPUT,
    "NODE_SEA_BLOB",
    join(BUILD, "sea-prep.blob"),
    "--sentinel-fuse",
    SEA_FUSE,
  ]);

  /*
   * macOS will not run a binary whose signature was broken by the injection, and an
   * unsigned one is killed on the spot. Signing it again with an ad-hoc signature is
   * enough for it to run.
   */
  if (process.platform === "darwin") {
    run("codesign", ["--sign", "-", "--force", OUTPUT]);
  }

  /*
   * A file that lost its permission to run is a file that cannot be run.
   *
   * The copy is made from Node, which can run, but the injection rewrites the file
   * and may leave it without the permission bit. On the systems that care, it is
   * put back.
   */
  if (process.platform !== "win32") {
    chmodSync(OUTPUT, 0o755);
  }

  const size = (statSync(OUTPUT).size / (1024 * 1024)).toFixed(1);
  console.log();
  console.log(`[zuno] ${OUTPUT} — ${size} MB`);
  console.log("[zuno] run it, and the app opens in your browser.");
  console.log("[zuno] the app and its server are both inside it; nothing is hosted.");
}

await main();
