/**
 * Registers the service worker.
 *
 * Only the web build has one: a Tauri window is not a web origin and has nothing to
 * install. The registration is also skipped when the page is served from a development
 * server, where the worker would only get in the way of the rebuilds.
 */

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  // The bundler folds this to `false` in a production build and `true` in the dev server.
  if (import.meta.env.DEV) return;

  const register = () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((error: unknown) => {
      // A failed registration is not fatal: the app still works, it just will not open
      // without a network.
      console.warn("[zuno] the service worker could not be registered", error);
    });
  };

  // The page may already have loaded by the time this runs — a script that is added
  // late, or a browser that had the page in the back-forward cache.
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
