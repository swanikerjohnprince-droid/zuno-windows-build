/// <reference types="vite/client" />

/**
 * The cloud server the web build talks to by default.
 *
 * Set at build time, so the bundle that gets published already knows where its
 * backend is and the installed app needs no setting at all:
 *
 * ```sh
 * VITE_ZUNO_SERVER_URL=https://zuno.example.com npm run web:build
 * ```
 *
 * A person who runs their own server can still point the app at it — the link's
 * `?server=` parameter and the remembered answer both win over this.
 */
interface ImportMetaEnv {
  readonly VITE_ZUNO_SERVER_URL?: string;
  /** The key the cloud server asks for. See `ZUNO_ACCESS_KEY` in `server/index.mjs`. */
  readonly VITE_ZUNO_SERVER_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
