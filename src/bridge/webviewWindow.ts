/**
 * Browser stand-in for `@tauri-apps/api/webviewWindow`.
 *
 * The desktop build opens a second OS window for the mini player. In the browser the
 * equivalent is a popup window, which is a real separate `window` with its own
 * `BroadcastChannel` participation — so the `mini-player:*` protocol works across it
 * exactly as it did across the OS window boundary.
 *
 * `getByLabel` resolves `null` rather than throwing when nothing matches, mirroring the
 * Tauri behaviour the app already relies on.
 */

import { Window as TauriWindow } from "./window";
import type { EventPayload, UnlistenFn } from "./event";

export { TauriWindow as Window };

export type WebviewWindowOptions = {
  url?: string;
  title?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  alwaysOnTop?: boolean;
  decorations?: boolean;
  transparent?: boolean;
  resizable?: boolean;
  skipTaskbar?: boolean;
  shadow?: boolean;
  focus?: boolean;
  visible?: boolean;
  center?: boolean;
};

/** Open popups, by label, so `getByLabel` can find them again. */
const openWindows = new Map<string, WebviewWindow>();

export class WebviewWindow extends TauriWindow {
  /** The popup handle, when this window was opened by the web build. */
  private popup: globalThis.Window | null = null;

  constructor(label: string, options: WebviewWindowOptions = {}) {
    super(label);

    const width = options.width ?? 900;
    const height = options.height ?? 600;
    const features = [
      "popup=yes",
      `width=${width}`,
      `height=${height}`,
      options.x !== undefined ? `left=${options.x}` : "",
      options.y !== undefined ? `top=${options.y}` : "",
      options.resizable === false ? "resizable=no" : "",
    ].filter(Boolean).join(",");

    // The mini player is a separate HTML entry in the desktop build, so it is a separate
    // entry here too: `/mini.html` rather than a route on the main page.
    const target = options.url ?? (label === "mini-player" ? "/mini.html" : "/");
    this.popup = globalThis.window.open(target, label, features);

    if (this.popup) {
      openWindows.set(label, this);
      if (options.focus !== false) this.popup.focus();
      this.popup.addEventListener("beforeunload", () => {
        openWindows.delete(label);
      });
    }
  }

  /** The popup's DOM, when there is one. */
  get nativeHandle(): unknown {
    return this.popup;
  }

  async close(): Promise<void> {
    this.popup?.close();
    openWindows.delete(this.label);
  }

  async destroy(): Promise<void> {
    await this.close();
  }

  async show(): Promise<void> {
    this.popup?.focus();
  }

  async hide(): Promise<void> {
    // A browser popup cannot be hidden without closing it, so it is left alone.
  }

  async setFocus(): Promise<void> {
    this.popup?.focus();
  }

  async setAlwaysOnTop(_alwaysOnTop: boolean): Promise<void> {}

  async setDecorations(_decorations: boolean): Promise<void> {}

  async setPosition(_position: unknown): Promise<void> {
    // A popup's position can actually be moved, but only a window the user has focused.
    if (!this.popup || !this.popup.document.hasFocus()) return;
  }

  async setSize(_size: unknown): Promise<void> {}

  async outerPosition(): Promise<{ x: number; y: number }> {
    return { x: this.popup?.screenX ?? 0, y: this.popup?.screenY ?? 0 };
  }

  async outerSize(): Promise<{ width: number; height: number }> {
    return {
      width: this.popup?.outerWidth ?? globalThis.window.outerWidth,
      height: this.popup?.outerHeight ?? globalThis.window.outerHeight,
    };
  }

  async isFocused(): Promise<boolean> {
    return Boolean(this.popup?.document.hasFocus());
  }

  async onFocusChanged(handler: (event: EventPayload<boolean>) => void): Promise<UnlistenFn> {
    if (!this.popup) return () => {};
    const onFocus = () => handler({ event: "tauri://focus", id: 0, payload: true });
    const onBlur = () => handler({ event: "tauri://blur", id: 0, payload: false });
    this.popup.addEventListener("focus", onFocus);
    this.popup.addEventListener("blur", onBlur);
    return () => {
      this.popup?.removeEventListener("focus", onFocus);
      this.popup?.removeEventListener("blur", onBlur);
    };
  }

  async once(event: string, handler: (event: EventPayload<unknown>) => void): Promise<UnlistenFn> {
    const { listen } = await import("./event");
    return listen(event, handler);
  }

  /** The popup for a label, or null when nothing is open under it. */
  static async getByLabel(label: string): Promise<WebviewWindow | null> {
    return openWindows.get(label) ?? null;
  }

  static async getAllWebviewWindows(): Promise<WebviewWindow[]> {
    return [...openWindows.values()];
  }
}

export async function getByLabel(label: string): Promise<WebviewWindow | null> {
  return WebviewWindow.getByLabel(label);
}

export async function getAllWebviewWindows(): Promise<WebviewWindow[]> {
  return WebviewWindow.getAllWebviewWindows();
}
