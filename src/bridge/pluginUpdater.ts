/**
 * Browser stand-in for `@tauri-apps/plugin-updater`.
 *
 * The desktop build checks GitHub Releases for a signed update and installs it. A web
 * build has nothing to install: the browser's own service worker handles the app
 * shell, and a new release is a new deployment.
 *
 * There is one exception — the **one-file app**. That is a downloaded executable, and
 * a new version of it is a new file to download. So when the companion server says it
 * is running as one file, this checks the releases and offers the download.
 *
 * The shape of the `Update` object is kept so the update-checker code compiles and
 * behaves — it just never finds anything.
 */

import { invokeServer } from "./core";
import { BUILD_VERSION, RELEASES_API_URL, RELEASES_URL } from "./buildTarget";

/**
 * The download lifecycle, as Tauri reports it.
 *
 * A discriminated union rather than one loose object, because the app reads
 * `event.data.chunkLength` on a `Progress` event and expects it to be a number — a
 * loose type would make that read optional and the update toast would not compile.
 */
export type DownloadEvent =
  | { event: "Started"; data: { contentLength?: number } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

export type Update = {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  downloadAndInstall: (onEvent?: (event: DownloadEvent) => void) => Promise<void>;
  close?: () => void;
};

/** Compares two versions, the way the desktop updater does. */
function isNewerVersion(installed: string, candidate: string): boolean {
  const parse = (version: string) =>
    version.replace(/^v/, "").split(".").map((piece) => Number(piece) || 0);
  const a = parse(installed);
  const b = parse(candidate);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (right > left) return true;
    if (right < left) return false;
  }
  return false;
}

/**
 * Whether the server is the one-file app.
 *
 * A hosted page is replaced by a new deployment and the service worker picks it up,
 * so there is nothing to check. The server knows which it is.
 */
async function isDownloadableApp(): Promise<boolean> {
  try {
    const info = await invokeServer<{ singleFile?: boolean }>("app_runtime_info");
    return info?.singleFile === true;
  } catch {
    // No server, so no way to know. Nothing to offer.
    return false;
  }
}

export async function check(): Promise<Update | null> {
  if (!(await isDownloadableApp())) return null;

  let release: { tag_name?: string; body?: string; published_at?: string };
  try {
    const response = await fetch(RELEASES_API_URL, {
      headers: { accept: "application/vnd.github+json" },
    });
    if (!response.ok) return null;
    release = (await response.json()) as typeof release;
  } catch {
    // No network, no update.
    return null;
  }

  const tag = release.tag_name ?? "";
  const latest = tag.replace(/^v/, "");
  if (!latest || !isNewerVersion(BUILD_VERSION, latest)) return null;

  const releasePage = `${RELEASES_URL}/${encodeURIComponent(tag || latest)}`;

  return {
    version: latest,
    currentVersion: BUILD_VERSION,
    date: release.published_at,
    body: release.body,
    /*
     * The file cannot be replaced while it is running, so the update is a download.
     *
     * The release page is opened in the browser: it has the file for this platform,
     * and it is the only place the download can come from.
     */
    downloadAndInstall: async () => {
      window.open(releasePage, "_blank", "noopener,noreferrer");
    },
  };
}
