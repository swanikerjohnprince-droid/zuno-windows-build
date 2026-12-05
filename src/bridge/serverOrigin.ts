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
 *
 * What somebody types in Settings is remembered in the same place, because a phone has no
 * address bar to put `?server=` in and no terminal to launch a server from: the page it was
 * served with is the only place the address can be entered, and it has to survive a relaunch.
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
 * The key the cloud server asks for, if the build shipped with one.
 *
 * It is in the bundle, so it is not a secret in the strict sense — it stops a stranger
 * who finds the address from using the server, not somebody who reads the bundle.
 */
const BUILD_SERVER_KEY = import.meta.env.VITE_ZUNO_SERVER_KEY ?? "";

/** Where the remembered answers are kept. */
const SERVER_BASE_KEY = "zuno.server.base";
const SERVER_KEY_KEY = "zuno.server.key";

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStored(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Not being able to remember it only costs one failed request next time.
  }
}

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

  const stored = readStored(SERVER_BASE_KEY);
  if (stored) return stored.replace(/\/$/, "");

  if (BUILD_SERVER_BASE) return BUILD_SERVER_BASE;
  return "";
}

/** Remembers the server origin that worked, so the next call goes straight there. */
export function rememberServerBase(base: string): void {
  writeStored(SERVER_BASE_KEY, base);
}

/** The key to send with server requests: what the person typed, else what the build has. */
export function serverKey(): string {
  return readStored(SERVER_KEY_KEY) || BUILD_SERVER_KEY;
}

/** Remembers the access key a server asked for. */
export function rememberServerKey(key: string): void {
  writeStored(SERVER_KEY_KEY, key);
}

/** The address in use, as the settings pane should show it. */
export function configuredServerBase(): string {
  return serverBase() || BUILD_SERVER_BASE;
}

/**
 * Whether this copy was built expecting a server somewhere else.
 *
 * A build with no `VITE_ZUNO_SERVER_URL` is the one-origin shape, where the address is
 * never wrong and never worth showing; the settings row hides itself in that case.
 */
export function hasConfigurableServer(): boolean {
  return Boolean(BUILD_SERVER_BASE) || Boolean(readStored(SERVER_BASE_KEY));
}

/** Whether a person (rather than the build) chose the server, so it can be handed back. */
export function hasStoredServerBase(): boolean {
  return Boolean(readStored(SERVER_BASE_KEY));
}

/**
 * Forgets a remembered server, so the app goes back to trying this origin.
 *
 * The key is kept: a person switching servers is usually keeping the same one, and losing
 * a typed-in key on a phone is a nuisance to retype.
 */
export function forgetServerBase(): void {
  writeStored(SERVER_BASE_KEY, "");
}
