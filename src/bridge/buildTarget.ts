/**
 * Which build this is — the browser build.
 *
 * The web Vite config aliases `@/internal/buildTarget` here, so this file's values are
 * what the web bundle compiles against.
 */

/** True in the browser build, false in the Tauri build. */
export const IS_WEB_BUILD = true;

/** The app version, reported to the release-note and update-checker code. */
export const BUILD_VERSION = "1.4.0";
