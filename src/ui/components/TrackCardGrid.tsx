import type { MouseEvent } from "react";
import type { Track } from "../../datasource/types";
import { AlbumCard } from "./AlbumCard";
import { ArtistLinks } from "./ArtistLinks";

interface TrackCardGridProps {
  tracks: readonly Track[];
  onSelect: (track: Track) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>, track: Track) => void;
}

/**
 * The home page's content shelf, shared by the pages that show a wall of tracks outside the
 * main library: a responsive grid of artwork cards in the exact "Listen again" /
 * "More recommendations" layout — `repeat(auto-fill,minmax(9.5rem,1fr))` columns of
 * `AlbumCard`s. Click plays, right-click opens the track menu, like on Home.
 */
export function TrackCardGrid({ tracks, onSelect, onContextMenu }: TrackCardGridProps) {
  return (
    <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(9.5rem,1fr))]">
      {tracks.map((track) => (
        <AlbumCard
          key={track.id}
          artworkUrl={track.artworkUrl}
          title={track.title}
          subtitleContent={<ArtistLinks artists={track.artists} fallback={track.artist} />}
          onClick={() => onSelect(track)}
          onContextMenu={
            onContextMenu ? (event) => onContextMenu(event, track) : undefined
          }
        />
      ))}
    </div>
  );
}
