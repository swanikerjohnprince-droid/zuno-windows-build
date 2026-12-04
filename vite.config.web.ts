import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error node builtin types are not included for the Vite config
import { fileURLToPath } from "node:url";
// @ts-expect-error node builtin types are not included for the Vite config
import { dirname, resolve } from "node:path";
// @ts-expect-error process is a nodejs global
import { readFileSync } from "node:fs";
// @ts-expect-error node builtin types are not included for the Vite config
import { createServiceWorker } from "./scripts/service-worker.mjs";

const resolveEntry = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const pkg = JSON.parse(readFileSync(resolveEntry("./package.json"), "utf8")) as { version: string };

/**
 * Writes the service worker with the built asset names in it.
 *
 * The assets carry hashed names, so only the bundler knows what to precache. The worker
 * is emitted last, after every chunk it names exists.
 */
function serviceWorkerPlugin(): Plugin {
  return {
    name: "zuno-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      /*
       * The precache list is relative.
       *
       * A relative path is resolved against the worker's own URL, so the list is correct
       * wherever the app is served from: at the root of a domain, or under a subpath,
       * which is what GitHub Pages does with a project site. An absolute path would point
       * at the root of the domain and 404.
       */
      const assets = Object.keys(bundle)
        // The audio DSP test page is a development tool, not part of the app.
        .filter((name) => !name.startsWith("audio-dsp-test"))
        .filter((name) => !name.endsWith(".map"));

      const precache = Array.from(
        new Set([
          "./",
          "index.html",
          "manifest.webmanifest",
          "icon-192.png",
          "icon-512.png",
          "icon-maskable-512.png",
          ...assets,
        ]),
      );

      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: createServiceWorker(precache),
      });
    },
  };
}

/**
 * Swaps a module for its browser-build counterpart.
 *
 * The alias below catches the `@/internal/buildTarget` spelling. A relative import of the
 * same file — `"../../internal/buildTarget"` — is a different string and would sail
 * straight past it, so the web build would quietly compile against the desktop build's
 * file and believe it was running in Tauri. That is a silent failure: nothing breaks,
 * the app just behaves as if it had a backend it does not have.
 *
 * Resolving the *path* rather than the spelling catches every way of writing the
 * import, so there is no spelling that can get this wrong.
 */
function swapModulePlugin(internalPath: string, browserPath: string): Plugin {
  const internal = resolveEntry(internalPath);
  const internalWithoutExtension = internal.replace(/\.ts$/, "");
  return {
    name: `zuno-swap:${internalPath}`,
    enforce: "pre",
    resolveId(source, importer) {
      if (!importer) return null;
      let resolved: string;
      try {
        resolved = resolve(dirname(importer), source);
      } catch {
        return null;
      }
      if (resolved === internal || resolved === internalWithoutExtension) {
        return browserPath;
      }
      return null;
    },
  };
}

/**
 * The web build.
 *
 * The whole port is in the alias block below: every `@tauri-apps/*` import in the
 * frontend resolves to a browser stand-in in `src/bridge/`, so the ~50 files that
 * import them need no changes at all. The desktop build (`vite.config.ts`) is
 * untouched and still uses the real Tauri packages.
 */
export default defineConfig({
  /*
   * The base is relative.
   *
   * The app is served from the root of a domain by the companion server, and from a
   * subpath by GitHub Pages, which serves a project site from `/<repo>/`. A relative
   * base works in both, and so does everything built on top of it: the service worker
   * registers against the page's own address, and the manifest's paths are relative to
   * the manifest's own address.
   */
  base: "./",

  plugins: [
    react(),
    tailwindcss(),
    serviceWorkerPlugin(),
    // The two modules that say which build this is. Both are also aliased below, so the
    // `@/internal/...` spelling works; these catch every other spelling.
    swapModulePlugin("./src/internal/buildTarget.ts", resolveEntry("./src/bridge/buildTarget.ts")),
    swapModulePlugin(
      "./src/internal/serviceWorkerEntry.ts",
      resolveEntry("./src/bridge/serviceWorkerEntry.ts"),
    ),
  ],

  resolve: {
    alias: [
      /*
       * The specific aliases come first.
       *
       * An alias matches an import that *starts with* it, so a general `@` would swallow
       * `@/internal/buildTarget` and `@/internal/serviceWorkerEntry` before either of them
       * was ever looked at — and the web build would quietly compile against the desktop
       * build's files.
       */
      { find: "@/internal/buildTarget", replacement: resolveEntry("./src/bridge/buildTarget.ts") },
      {
        find: "@/internal/serviceWorkerEntry",
        replacement: resolveEntry("./src/bridge/serviceWorkerEntry.ts"),
      },

      { find: "@", replacement: resolveEntry("./src") },

      // -- Tauri core ------------------------------------------------------
      { find: /^@tauri-apps\/api\/core$/, replacement: resolveEntry("./src/bridge/core.ts") },
      { find: /^@tauri-apps\/api\/event$/, replacement: resolveEntry("./src/bridge/event.ts") },
      { find: /^@tauri-apps\/api\/window$/, replacement: resolveEntry("./src/bridge/window.ts") },
      { find: /^@tauri-apps\/api\/dpi$/, replacement: resolveEntry("./src/bridge/dpi.ts") },
      { find: /^@tauri-apps\/api\/webviewWindow$/, replacement: resolveEntry("./src/bridge/webviewWindow.ts") },
      { find: /^@tauri-apps\/api\/app$/, replacement: resolveEntry("./src/bridge/app.ts") },

      // -- Tauri plugins ----------------------------------------------------
      { find: /^@tauri-apps\/plugin-process$/, replacement: resolveEntry("./src/bridge/pluginProcess.ts") },
      { find: /^@tauri-apps\/plugin-updater$/, replacement: resolveEntry("./src/bridge/pluginUpdater.ts") },
      { find: /^@tauri-apps\/plugin-opener$/, replacement: resolveEntry("./src/bridge/pluginOpener.ts") },
      { find: /^@tauri-apps\/plugin-dialog$/, replacement: resolveEntry("./src/bridge/pluginDialog.ts") },
      { find: /^@tauri-apps\/plugin-autostart$/, replacement: resolveEntry("./src/bridge/pluginAutostart.ts") },
    ],
  },

  define: {
    __ZUNO_VERSION__: JSON.stringify(pkg.version),
  },

  build: {
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      input: {
        main: resolveEntry("./index.html"),
        mini: resolveEntry("./mini.html"),
        // The audio DSP test page. A separate entry so it can be opened — or run
        // headless — without the app around it.
        audioTest: resolveEntry("./audio-dsp-test.html"),
      },
      output: {
        manualChunks: {
          "vendor-react": ["react", "react-dom", "react/jsx-runtime"],
          motion: ["motion/react"],
          youtubei: ["youtubei.js"],
        },
      },
    },
  },

  server: {
    port: 5174,
    strictPort: false,
    proxy: {
      // The companion server. Same-origin from the page's point of view, so there is
      // no CORS between the app and its own backend.
      "/__zuno": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
        // Server-Sent Events must not be buffered by the dev proxy.
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes) => {
            if (proxyRes.headers["content-type"]?.includes("text/event-stream")) {
              proxyRes.headers["cache-control"] = "no-cache";
            }
          });
        },
      },
    },
  },
});
