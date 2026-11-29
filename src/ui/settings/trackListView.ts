import { useSyncExternalStore } from "react";
import {
  hydrateLocalJsonSetting,
  readLocalJsonSetting,
  writeLocalJsonSetting,
} from "../../internal/durableLocalSetting";

/** How the track-browser tabs (Shemen, Files) render their tracks. */
export type TrackListView = "grid" | "list";

/*
 * One shared choice for both pages, like a file explorer's global view setting: the pages are
 * the same kind of browser, so flipping the view on one should flip it on the other.
 * "grid" (the home-page card shelf) is the default; "list" is the row list they had before.
 */
const TRACK_LIST_VIEW_KEY = "track-list-view";
const CHANGE_EVENT = "track-list-view-change";

function isTrackListView(value: unknown): value is TrackListView {
  return value === "grid" || value === "list";
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  // Another window writes the same key.
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function readTrackListView(): TrackListView {
  return readLocalJsonSetting(TRACK_LIST_VIEW_KEY, isTrackListView) ?? "grid";
}

export function setTrackListView(view: TrackListView): void {
  writeLocalJsonSetting(TRACK_LIST_VIEW_KEY, view);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useTrackListView(): [TrackListView, (view: TrackListView) => void] {
  const view = useSyncExternalStore(subscribe, readTrackListView, () => "grid" as TrackListView);
  return [view, setTrackListView];
}

export async function hydrateTrackListView(): Promise<void> {
  await hydrateLocalJsonSetting(TRACK_LIST_VIEW_KEY, isTrackListView);
}
