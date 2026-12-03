/**
 * Browser stand-in for `@tauri-apps/plugin-updater`.
 *
 * The desktop build checks GitHub Releases for a signed update and installs it. A web
 * build has nothing to install: the browser's own service worker handles the app
 * shell, and a new release is a new deployment.
 *
 * The shape of the `Update` object is kept so the update-checker code compiles and
 * behaves — it just never finds anything.
 */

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

export async function check(): Promise<Update | null> {
  return null;
}
