/**
 * Browser stand-in for `@tauri-apps/api/event`.
 *
 * The desktop build uses Tauri events for two different things, and the browser has a
 * good answer for each:
 *
 *  - **Between the main window and the mini player.** Those are two OS windows in the
 *    desktop build and two browser tabs in the web build. `BroadcastChannel` is exactly
 *    the same shape — a named channel every tab on the origin can hear — so the
 *    `mini-player:*` and `player-*-sync` protocols carry over unchanged.
 *
 *  - **From the backend to the page** (download progress). The companion server pushes
 *    those over Server-Sent Events, which are forwarded into the same bus.
 *
 * Tauri delivers an emitted event to the emitter as well as to every other window, so
 * `emit` dispatches locally *and* broadcasts. `BroadcastChannel` does not deliver to the
 * posting context, so there is no double-delivery.
 */

import { serverBase, SERVER_ACCESS_KEY } from "./serverOrigin";

export type UnlistenFn = () => void;

export type EventPayload<T> = {
  event: string;
  id: number;
  payload: T;
};

const CHANNEL_NAME = "zuno-events";

/** Same-tab delivery. */
const localBus = new EventTarget();

/** Cross-tab delivery. */
let channel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  if (channel) return channel;
  if (typeof BroadcastChannel === "undefined") return null;
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.addEventListener("message", (event) => {
    const data = event.data as { event: string; payload: unknown } | undefined;
    if (!data?.event) return;
    dispatchLocal(data.event, data.payload);
  });
  return channel;
}

let eventId = 0;
function nextId(): number {
  eventId += 1;
  return eventId;
}

function dispatchLocal(event: string, payload: unknown): void {
  const detail = { event, id: nextId(), payload } satisfies EventPayload<unknown>;
  localBus.dispatchEvent(new CustomEvent(event, { detail }));
}

/** Sends an event to every window, including this one. */
export async function emit<T>(event: string, payload?: T): Promise<void> {
  dispatchLocal(event, payload ?? null);
  getChannel()?.postMessage({ event, payload: payload ?? null });
}

/** Subscribes to an event. Returns the unsubscribe function. */
export async function listen<T>(
  event: string,
  handler: (event: EventPayload<T>) => void,
): Promise<UnlistenFn> {
  const wrapped = ((event: Event) => {
    const detail = (event as CustomEvent<EventPayload<unknown>>).detail;
    handler(detail as EventPayload<T>);
  }) as EventListener;

  localBus.addEventListener(event, wrapped);
  getChannel();

  return () => {
    localBus.removeEventListener(event, wrapped);
  };
}

/** Subscribes to an event and unsubscribes after the first delivery. */
export async function once<T>(
  event: string,
  handler: (event: EventPayload<T>) => void,
): Promise<UnlistenFn> {
  const unlisten = await listen<T>(event, (payload) => {
    void unlisten();
    handler(payload);
  });
  return unlisten;
}

/**
 * Forwards the companion server's event stream into the same bus.
 *
 * Started once, lazily, the first time anything subscribes to an event. The server only
 * pushes download progress, so an idle app holds an idle connection.
 */
/** How long to wait before opening the stream again after it dropped. */
const STREAM_RETRY_MS = 3_000;

let serverEventsStarted = false;
let serverEventsRetry: ReturnType<typeof setTimeout> | null = null;

function startServerEventStream(): void {
  /*
   * One stream at a time, and no new one while a retry is pending.
   *
   * The stream is opened lazily by the first command that needs it, and every command
   * asks for it. Without this guard a server that is down would get a fresh
   * `EventSource` for every command — each one failing, each one asking for another —
   * and the page would drown in connections it can never make.
   */
  if (serverEventsStarted || serverEventsRetry !== null) return;
  if (typeof EventSource === "undefined") return;
  serverEventsStarted = true;

  // The stream has to come from the companion server, which may be on another origin
  // when the frontend is hosted separately.
  //
  // An `EventSource` cannot send a header of its own, so a server that asks for a key
  // gets it in the query string — the one endpoint where that is allowed.
  const key = SERVER_ACCESS_KEY;
  const address = `${serverBase()}/__zuno/events${key ? `?key=${encodeURIComponent(key)}` : ""}`;
  const source = new EventSource(address);
  const forward = (event: MessageEvent) => {
    let payload: unknown = null;
    try {
      payload = JSON.parse(event.data);
    } catch {
      payload = null;
    }
    dispatchLocal(event.type, payload);
  };

  for (const name of [
    "offline-download-progress",
    "audio-download-progress",
    "local-audio-changed",
    "native-audio-position",
    "native-audio-ended",
    "native-audio-standby-ended",
    "native-audio-output-changed",
  ]) {
    source.addEventListener(name, forward as EventListener);
  }

  source.addEventListener("error", () => {
    /*
     * The stream can drop when the server restarts, and it also fails outright when the
     * frontend is hosted on another origin and the server's address is not known yet.
     * Either way, trying again in a moment is the right answer: by then the address may
     * have been found.
     */
    serverEventsStarted = false;
    source.close();
    if (serverEventsRetry) return;
    serverEventsRetry = setTimeout(() => {
      serverEventsRetry = null;
      startServerEventStream();
    }, STREAM_RETRY_MS);
  });
}

/** Called by the bridge so any event subscription also opens the server stream. */
export function ensureServerEventStream(): void {
  startServerEventStream();
}
