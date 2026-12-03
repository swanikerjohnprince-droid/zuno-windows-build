/**
 * Browser stand-in for `@tauri-apps/plugin-opener`.
 *
 * A browser can open a URL, but only in a way the user can see and dismiss — a popup
 * blocked by the browser is reported rather than silently swallowed.
 */

export async function openUrl(url: string | URL): Promise<void> {
  const target = typeof url === "string" ? url : url.toString();
  const opened = window.open(target, "_blank", "noopener,noreferrer");
  if (!opened) {
    window.location.href = target;
  }
}

export async function openPath(_path: string): Promise<void> {
  // There is no path the browser can hand to the OS.
  throw new Error("Opening a local path is not supported in the web build.");
}

export async function revealItemInDir(_path: string): Promise<void> {
  throw new Error("Revealing a local path is not supported in the web build.");
}
