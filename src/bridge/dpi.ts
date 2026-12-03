/**
 * Browser stand-in for `@tauri-apps/api/dpi`.
 *
 * A browser window has no physical-pixel coordinate space the app can query, so the
 * geometry types are carried through unchanged and the monitor queries report the
 * browser's own viewport.
 */

export class PhysicalPosition {
  x: number;
  y: number;

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

export class PhysicalSize {
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
}

export class LogicalPosition {
  x: number;
  y: number;

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

export class LogicalSize {
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
}

export type Monitor = {
  name: string | null;
  size: PhysicalSize;
  position: PhysicalPosition;
};

/**
 * The browser's viewport, dressed up as a monitor.
 *
 * There is no multi-monitor concept in a web page, so the app's "is this window on a
 * monitor that still exists" check reduces to "does it fit on the current viewport".
 */
function currentViewportMonitor(): Monitor {
  return {
    name: "browser",
    size: new PhysicalSize(window.screen.width, window.screen.height),
    position: new PhysicalPosition(0, 0),
  };
}

export async function availableMonitors(): Promise<Monitor[]> {
  return [currentViewportMonitor()];
}

export async function currentMonitor(): Promise<Monitor | null> {
  return currentViewportMonitor();
}

export async function primaryMonitor(): Promise<Monitor | null> {
  return currentViewportMonitor();
}
