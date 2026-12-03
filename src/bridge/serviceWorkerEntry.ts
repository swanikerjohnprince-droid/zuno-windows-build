/**
 * The service worker's entry point.
 *
 * The web Vite config aliases `@/internal/serviceWorkerEntry` to
 * `src/bridge/serviceWorkerEntry.ts`, so the browser build gets the real registration and
 * the desktop build gets the no-op beside it.
 */

import { registerServiceWorker as register } from "./serviceWorker";

export function registerServiceWorker(): void {
  register();
}
