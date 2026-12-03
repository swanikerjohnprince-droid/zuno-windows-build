/**
 * Browser stand-in for `@tauri-apps/plugin-process`.
 *
 * A browser tab cannot restart itself, so `relaunch` reloads the page — which is the
 * same observable effect for everything this app does with it (the settings page
 * restarts after a change that needs a fresh boot).
 */

export async function relaunch(): Promise<void> {
  window.location.reload();
}

export async function exit(_code = 0): Promise<void> {
  window.close();
}
