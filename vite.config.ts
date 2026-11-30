import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error node builtin types are not included for the Vite config
import { fileURLToPath } from "node:url";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
const resolveEntry = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolveEntry("./src"),
    },
  },
  build: {
    // Surface a chunk growing past this in the build output instead of discovering it in the app.
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      input: {
        main: resolveEntry("./index.html"),
        mini: resolveEntry("./mini.html"),
      },
      output: {
        /*
         * Vendor libs in their own chunks: they change rarely, so the browser parses them once and
         * reuses the cache across app deploys, and the main chunk stays small enough to parse fast
         * on startup. youtubei.js is the big one (7+ MB of dist) — keeping it out of the app chunk
         * keeps first paint from waiting on its parse.
         */
        manualChunks: {
          "vendor-react": ["react", "react-dom", "react/jsx-runtime"],
          motion: ["motion/react"],
          youtubei: ["youtubei.js"],
        },
      },
    },
  },
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
