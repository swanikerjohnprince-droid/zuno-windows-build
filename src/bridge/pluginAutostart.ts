/**
 * Browser stand-in for `@tauri-apps/plugin-autostart`.
 *
 * Launching at login is an OS registration, which a web page cannot make. The
 * setting is kept in localStorage so the preference survives, and the app is installed
 * as a PWA — which is the browser's own equivalent of "starts when you log in", under
 * the user's control in the OS's app settings.
 */

const STORAGE_KEY = "zuno.durable.autostart-enabled";

export async function isEnabled(): Promise<boolean> {
  return localStorage.getItem(STORAGE_KEY) === "true";
}

export async function enable(): Promise<void> {
  localStorage.setItem(STORAGE_KEY, "true");
}

export async function disable(): Promise<void> {
  localStorage.setItem(STORAGE_KEY, "false");
}
