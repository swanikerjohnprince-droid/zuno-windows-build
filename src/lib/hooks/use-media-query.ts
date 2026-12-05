"use client";

import { useSyncExternalStore } from "react";
import { IS_WEB_BUILD } from "@/internal/buildTarget";

/**
 * A `matchMedia` query as React state.
 *
 * `useSyncExternalStore` rather than state-plus-effect: it reads the real answer during the
 * first render, so a layout that decides whether to mount the sidebar does it once instead of
 * painting the desktop arrangement and then throwing it away. One `MediaQueryList` per query
 * string, shared across every caller — the drawer, the title bar and the player bar all ask
 * the same question, and three listeners for it would be three.
 */
const queries = new Map<string, MediaQueryList | null>();

function queryList(query: string): MediaQueryList | null {
  if (typeof window === "undefined" || !window.matchMedia) return null;
  const existing = queries.get(query);
  if (existing) return existing;
  const created = window.matchMedia(query);
  queries.set(query, created);
  return created;
}

function subscribe(query: string) {
  return (callback: () => void) => {
    const list = queryList(query);
    if (!list) return () => {};
    list.addEventListener("change", callback);
    return () => list.removeEventListener("change", callback);
  };
}

export function useMediaQuery(query: string): boolean {
  const list = queryList(query);
  return useSyncExternalStore(
    subscribe(query),
    () => list?.matches ?? false,
    // No window at all (the prerender path) is the desktop answer, which is what the app
    // has always rendered — a phone browser still corrects it on the first frame.
    () => false,
  );
}

/**
 * The phone breakpoint.
 *
 * 768px is Tailwind's `md`, and the width below which the app stops being a desktop window
 * and starts being a page: the library rail no longer fits beside the content, the title bar
 * runs out of room for its toolbar, and the player bar's three-column grid has nowhere to
 * put the transport. Every one of those is decided from this single answer.
 *
 * Height counts too, but only in the browser. A phone held sideways is 844 wide — wider than
 * the breakpoint — and would otherwise get the desktop arrangement in a 390px-tall window.
 * A desktop build is left out on purpose: someone shrinking a Tauri window to half a screen
 * would lose their sidebar, and that is not a phone.
 */
export const PHONE_QUERY = IS_WEB_BUILD
  ? "(max-width: 767px), (max-height: 500px) and (pointer: coarse)"
  : "(max-width: 767px)";

export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_QUERY);
}

/**
 * The player-bar breakpoint, which is lower than the phone one.
 *
 * A 900px tablet has room for the sidebar and the transport side by side, so it keeps the
 * desktop arrangement; a 600px window does not, and stacking the bar there is what stops the
 * seek handle from being narrower than a finger.
 */
export const NARROW_QUERY = "(max-width: 640px)";

export function useIsNarrow(): boolean {
  return useMediaQuery(NARROW_QUERY);
}
