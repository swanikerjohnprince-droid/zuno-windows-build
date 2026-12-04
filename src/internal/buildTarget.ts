/**
 * Which build this is.
 *
 * The desktop build (`vite.config.ts`) resolves `@/internal/buildTarget` to this file;
 * the web build (`vite.config.web.ts`) aliases it to `src/bridge/buildTarget.ts`
 * instead. One flag, no `import.meta.env` guesswork, and the web build's value is a
 * compile-time constant that the bundler can fold away.
 */

/** True in the browser build, false in the Tauri build. */
export const IS_WEB_BUILD = false;

/** The app version, reported to the release-note and update-checker code. */
export const BUILD_VERSION = "1.4.1";

/** Where the releases live, and the API that says which one is the newest. */
export const RELEASES_URL = "https://github.com/noFAYZ/zuno/releases/tag";
export const RELEASES_API_URL = "https://api.github.com/repos/noFAYZ/zuno/releases/latest";

/** Where the downloads are — every release, newest first. */
export const RELEASES_PAGE_URL = "https://github.com/noFAYZ/zuno/releases";
