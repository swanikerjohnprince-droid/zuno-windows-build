/**
 * Where the companion server lives.
 *
 * Two shapes are supported, and the app works in both without being told which it is in:
 *
 *  - **One origin.** The companion server serves the built frontend as well as its own
 *    API, so the page talks to `/__zuno/...` on its own origin. This is what `npm run web`
 *    gives you, and it needs no configuration at all.
 *
 *  - **Two origins.** The frontend is hosted somewhere free — Cloudflare Pages, GitHub
 *    Pages, any static host — and the companion server runs elsewhere: on the machine
 *    that plays the music, or on a small host of its own. The server downloads the audio
 *    and serves the bytes back, so it does not have to share an IP with the browser.
 *    The page then has to be told where the server is.
 *
 * In the second shape the page finds the server by trying the loopback address, and
 * remembers the answer. A `localStorage` key or the `ZUNO_SERVER` global overrides that
 * for anyone whose server is not on the default port.
 */

/** The loopback address the companion server listens on by default. */
export const LOCAL_SERVER_BASE = "http://127.0.0.1:8787";

/**
 * The cloud server the build was pointed at, if there is one.
 *
 * `VITE_ZUNO_SERVER_URL` is set when the bundle is built, so a published app already
 * knows where its backend is and an installed copy needs no setting at all. It is the
 * last thing tried: a person with their own server can point the app at it, and the
 * app will keep that answer across launches.
 */
const BUILD_SERVER_BASE = (import.meta.env.VITE_ZUNO_SERVER_URL ?? "").replace(/\/+$/, "");

/**
 * The key the cloud server asks for, if it asks for one.
 *
 * It is in the bundle, so it is not a secret in the strict sense — it stops a stranger
 * who finds the address from using the server, not somebody who reads the bundle.
 */
export const SERVER_ACCESS_KEY = import.meta.env.VITE_ZUNO_SERVER_KEY ?? "";

/** Where the remembered answer is kept. */
const SERVER_BASE_KEY = "zuno.server.base";

/** Reads the configured server origin, or an empty string for "same origin". */
export function serverBase(): string {
  const global = (globalThis as { ZUNO_SERVER?: string }).ZUNO_SERVER;
  if (typeof global === "string" && global) return global.replace(/\/$/, "");

  /*
   * A link may carry the server's address: `?server=http://127.0.0.1:8787`. The page
   * remembers it, so the address only has to be typed once — the installed app keeps
   * it across launches.
   */
  try {
    const fromUrl = new URLSearchParams(location.search).get("server");
    if (fromUrl) {
      const base = fromUrl.replace(/\/$/, "");
      rememberServerBase(base);
      return base;
    }
  } catch {
    // A page without a location, or a query the browser will not give us.
  }

  try {
    const stored = localStorage.getItem(SERVER_BASE_KEY);
    if (stored) return stored.replace(/\/$/, "");
  } catch {
    // Private browsing, or a storage the page may not touch.
  }

  if (BUILD_SERVER_BASE) return BUILD_SERVER_BASE;
  return "";
}

/** Remembers the server origin that worked, so the next call goes straight there. */
export function rememberServerBase(base: string): void {
  try {
    localStorage.setItem(SERVER_BASE_KEY, base);
  } catch {
    // Not being able to remember it only costs one failed request next time.
  }
}
