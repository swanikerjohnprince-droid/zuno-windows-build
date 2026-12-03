/**
 * The service worker's entry point.
 *
 * The desktop build has no service worker: a Tauri window is not a web origin and has
 * nothing to install. The web Vite config aliases `@/internal/serviceWorkerEntry` to
 * `src/bridge/serviceWorkerEntry.ts`, which does register one.
 */

export function registerServiceWorker(): void {
  // Nothing to do in the desktop build.
}
