/**
 * Which build this is — the browser build.
 *
 * The web Vite config aliases `@/internal/buildTarget` here, so this file's values are
 * what the web bundle compiles against.
 */

/** True in the browser build, false in the Tauri build. */
export const IS_WEB_BUILD = true;

/** The app version, reported to the release-note and update-checker code. */
export const BUILD_VERSION = "1.4.1";

/**
 * Where the releases live, and the API that says which one is the newest.
 *
 * The browser build's releases are this repository's, not the desktop app's: the
 * one-file app is published here, and it is the one that checks them.
 */
export const RELEASES_URL = "https://github.com/swanikerjohnprince-droid/zuno-windows-build/releases/tag";
export const RELEASES_API_URL =
  "https://api.github.com/repos/swanikerjohnprince-droid/zuno-windows-build/releases/latest";

/** Where the downloads are — every release, newest first. */
export const RELEASES_PAGE_URL =
  "https://github.com/swanikerjohnprince-droid/zuno-windows-build/releases";
