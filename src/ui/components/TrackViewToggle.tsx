import { GridIcon, ListIcon } from "@/ui/icons";
import { useTrackListView } from "../settings/trackListView";

/**
 * File-explorer style view switch for the track-browser pages (Shemen, Files): artwork cards
 * (the home-page shelf) vs. rows. Shows the icon of the view you will switch *to*; the choice
 * is persisted and shared by both pages (see `trackListView`).
 */
export function TrackViewToggle() {
  const [view, setView] = useTrackListView();
  const switchToList = view === "grid";
  return (
    <button
      type="button"
      onClick={() => setView(switchToList ? "list" : "grid")}
      aria-label={switchToList ? "Switch to list view" : "Switch to grid view"}
      title={switchToList ? "List view" : "Grid view"}
      className="grid size-9 shrink-0 place-items-center rounded-full bg-card text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {switchToList ? (
        <ListIcon size={16} aria-hidden="true" />
      ) : (
        <GridIcon size={16} aria-hidden="true" />
      )}
    </button>
  );
}
