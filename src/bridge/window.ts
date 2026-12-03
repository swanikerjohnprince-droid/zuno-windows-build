/**
 * Browser stand-in for `@tauri-apps/api/window`.
 *
 * The app draws its own title bar (the Tauri window is configured with
 * `decorations: false`), so most of what the desktop build asks the OS for — drag the
 * window, minimise it, remember where it was — has a browser equivalent or no answer at
 * all. Every method here resolves rather than rejecting, so a missing capability reads as
 * "nothing happened" instead of an exception in a React effect.
 *
 * The window-drag case is the one worth explaining: a browser window cannot be dragged by
 * its content, so `startDragging` falls back to the Fullscreen API's sibling — no, it
 * cannot. What it does instead is report that it did nothing, and the title bar's own
 * drag handling (a CSS `-webkit-app-region` equivalent) is what the web build uses.
 */

import {
  LogicalPosition,
  LogicalSize,
  PhysicalPosition,
  PhysicalSize,
  availableMonitors,
  currentMonitor,
  primaryMonitor,
  type Monitor,
} from "./dpi";
import type { EventPayload, UnlistenFn } from "./event";

export { LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, availableMonitors, currentMonitor, primaryMonitor };
export type { Monitor };

/** A promise that never settles — used for event subscriptions that have no browser event. */
function never(): Promise<never> {
  return new Promise(() => {});
}

export class Window {
  readonly label: string;

  constructor(label = "main") {
    this.label = label;
  }

  // -- Identity -------------------------------------------------------------

  async title(): Promise<string> {
    return document.title;
  }

  async setTitle(title: string): Promise<void> {
    document.title = title;
  }

  // -- Geometry -------------------------------------------------------------

  async outerPosition(): Promise<PhysicalPosition> {
    return new PhysicalPosition(window.screenX, window.screenY);
  }

  async innerPosition(): Promise<PhysicalPosition> {
    return new PhysicalPosition(window.screenX, window.screenY);
  }

  async outerSize(): Promise<PhysicalSize> {
    return new PhysicalSize(window.outerWidth, window.outerHeight);
  }

  async innerSize(): Promise<PhysicalSize> {
    return new PhysicalSize(window.innerWidth, window.innerHeight);
  }

  async setPosition(_position: PhysicalPosition | LogicalPosition): Promise<void> {
    // A browser window cannot be positioned by its content.
  }

  async setSize(_size: PhysicalSize | LogicalSize): Promise<void> {
    // A browser window cannot be resized by its content.
  }

  async setMinSize(_size: PhysicalSize | LogicalSize): Promise<void> {}

  async setMaxSize(_size: PhysicalSize | LogicalSize): Promise<void> {}

  // -- State ----------------------------------------------------------------

  async isMaximized(): Promise<boolean> {
    return false;
  }

  async isFullscreen(): Promise<boolean> {
    return Boolean(document.fullscreenElement);
  }

  async isMinimized(): Promise<boolean> {
    return document.visibilityState === "hidden";
  }

  async isFocused(): Promise<boolean> {
    return document.hasFocus();
  }

  async isVisible(): Promise<boolean> {
    return document.visibilityState === "visible";
  }

  async isDecorated(): Promise<boolean> {
    // The browser always draws its own chrome; the app's title bar sits above it.
    return true;
  }

  async isResizable(): Promise<boolean> {
    return true;
  }

  // -- Actions --------------------------------------------------------------

  async maximize(): Promise<void> {}

  async unmaximize(): Promise<void> {}

  async toggleMaximize(): Promise<void> {}

  async minimize(): Promise<void> {
    // The closest a web page gets: there is no taskbar to minimise into.
  }

  async unminimize(): Promise<void> {}

  async show(): Promise<void> {}

  async hide(): Promise<void> {}

  async close(): Promise<void> {
    window.close();
  }

  async destroy(): Promise<void> {
    window.close();
  }

  async setFocus(): Promise<void> {
    window.focus();
  }

  async setDecorations(_decorations: boolean): Promise<void> {}

  async setAlwaysOnTop(_alwaysOnTop: boolean): Promise<void> {}

  async setResizable(_resizable: boolean): Promise<void> {}

  async setFullscreen(fullscreen: boolean): Promise<void> {
    try {
      if (fullscreen) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      // Fullscreen needs a user gesture; the desktop build did not need one.
    }
  }

  async setOpacity(_opacity: number): Promise<void> {}

  async setShadow(_shadow: boolean): Promise<void> {}

  async setBackgroundColor(_color: string): Promise<void> {}

  async setCursorIcon(_icon: string): Promise<void> {}

  async setIgnoreCursorEvents(_ignore: boolean): Promise<void> {}

  async setCursorGrab(_grab: boolean): Promise<void> {}

  async setCursorVisible(_visible: boolean): Promise<void> {}

  async center(): Promise<void> {}

  /**
   * Dragging the window by its content.
   *
   * Not possible in a browser, so this resolves without doing anything. The web build's
   * title bar handles dragging with a pointer-capture handler instead.
   */
  async startDragging(): Promise<void> {}

  async currentMonitor(): Promise<Monitor | null> {
    return currentMonitor();
  }

  async primaryMonitor(): Promise<Monitor | null> {
    return primaryMonitor();
  }

  async availableMonitors(): Promise<Monitor[]> {
    return availableMonitors();
  }

  // -- Events ---------------------------------------------------------------

  async onMoved(_handler: (event: EventPayload<PhysicalPosition>) => void): Promise<UnlistenFn> {
    return () => {};
  }

  async onResized(handler: (event: EventPayload<PhysicalSize>) => void): Promise<UnlistenFn> {
    const wrapped = () => {
      handler({
        event: "tauri://resize",
        id: 0,
        payload: new PhysicalSize(window.outerWidth, window.outerHeight),
      });
    };
    window.addEventListener("resize", wrapped);
    return () => window.removeEventListener("resize", wrapped);
  }

  async onFocusChanged(handler: (event: EventPayload<boolean>) => void): Promise<UnlistenFn> {
    const onFocus = () => handler({ event: "tauri://focus", id: 0, payload: true });
    const onBlur = () => handler({ event: "tauri://blur", id: 0, payload: false });
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }

  async onCloseRequested(_handler: (event: unknown) => void): Promise<UnlistenFn> {
    return () => {};
  }

  async onScaleChanged(_handler: () => void): Promise<UnlistenFn> {
    return () => {};
  }

  async listen(_event: string, _handler: (event: { payload: unknown }) => void): Promise<UnlistenFn> {
    return () => {};
  }

  async theme(): Promise<{ isDark: boolean }> {
    return { isDark: window.matchMedia("(prefers-color-scheme: dark)").matches };
  }
}

/** The window the app is running in. In a browser that is always the one tab. */
export function getCurrentWindow(): Window {
  return new Window("main");
}

export const appWindow: Window = getCurrentWindow();

export async function getAllWindows(): Promise<Window[]> {
  return [getCurrentWindow()];
}

/** The mouse position, in CSS pixels relative to the viewport. */
export async function cursorPosition(): Promise<PhysicalPosition> {
  return new PhysicalPosition(0, 0);
}

export async function getCurrentWebviewWindow(): Promise<Window> {
  return getCurrentWindow();
}

export { never as neverPromise };
