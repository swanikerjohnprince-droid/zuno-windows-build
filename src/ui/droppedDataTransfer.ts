/**
 * Reading external drags through the HTML5 `DataTransfer` of a drop on the DJ queue panel.
 *
 * The webview's own drag-drop handler is switched off (`dragDropEnabled: false` in
 * tauri.conf.json): with it on, wry registers an IDropTarget that only understands CF_HDROP,
 * so a drag out of a browser — which carries text/uri-list, not files — is swallowed with
 * DROPEFFECT_NONE before any HTML5 event fires. With it off, WebView2 runs its native HTML5
 * drag-and-drop and the page sees both link drags and OS file drops.
 */

/**
 * Chromium roots `FileSystemEntry.fullPath` at "/", so a Windows path arrives as "/C:/...".
 * The local-file scanner wants the plain "C:/..." form.
 */
export function normalizeDroppedPath(fullPath: string): string {
  return fullPath.replace(/^\/([A-Za-z]:[\\/])/, "$1");
}

/**
 * The URL a drag carries: text/uri-list first (its comment lines start with "#"), then a
 * single-line text/plain, then the href of the anchor in the text/html payload.
 */
export function droppedUrl(dataTransfer: DataTransfer): string | null {
  const fromUriList = dataTransfer
    .getData("text/uri-list")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));
  if (fromUriList) return fromUriList;

  const plain = dataTransfer.getData("text/plain").trim();
  if (plain.length > 0 && !/\s/.test(plain)) return plain;

  const anchor = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(dataTransfer.getData("text/html"));
  return anchor ? anchor[1] : null;
}

/**
 * Absolute paths of the OS files and folders in a drop. `webkitGetAsEntry` is the only route
 * to a dropped file's real path — the `File` objects carry none — and it covers folders too,
 * which the scanner accepts just like the file dialog does.
 */
export function droppedPaths(dataTransfer: DataTransfer): string[] {
  const paths: string[] = [];
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry();
    if (entry?.fullPath) {
      paths.push(normalizeDroppedPath(entry.fullPath));
      continue;
    }
    const file = item.getAsFile() as (File & { path?: string }) | null;
    if (file?.path) paths.push(file.path);
  }
  if (paths.length === 0) {
    for (const file of Array.from(dataTransfer.files)) {
      const path = (file as File & { path?: string }).path;
      if (path) paths.push(path);
    }
  }
  return paths;
}
