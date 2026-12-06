import React, { type MouseEvent } from "react";
import type { ArtistCredit, ArtistSummary } from "../types";
import { resolveArtistCredits } from "../lib/artistCredits";

export type ArtistLinksProps = {
  artist: string;
  artistId?: string;
  artists?: ArtistCredit[];
  displayArtist?: string;
  knownArtists?: ArtistSummary[];
  onOpenArtist?: (id: string) => void;
  className?: string;
  linkClassName?: string;
  separator?: string;
  fallback?: string;
  stopPropagation?: boolean;
};

export function ArtistLinks({
  artist,
  artistId,
  artists,
  displayArtist,
  knownArtists,
  onOpenArtist,
  className = "artist-links",
  linkClassName,
  separator = ", ",
  fallback = "Unknown Artist",
  stopPropagation = false,
}: ArtistLinksProps) {
  const credits = resolveArtistCredits(
    { artist, artistId, artists, displayArtist },
    knownArtists,
  );

  if (credits.length === 0) {
    return <span className={className}>{fallback}</span>;
  }

  const handleClick = (id: string, event: MouseEvent) => {
    if (stopPropagation) {
      event.stopPropagation();
    }
    onOpenArtist?.(id);
  };

  return (
    <span className={className}>
      {credits.map((credit, index) => {
        const canClick = Boolean(credit.id && onOpenArtist);
        return (
          <React.Fragment key={`${credit.id ?? "text"}:${credit.name}:${index}`}>
            {index > 0 && <span className="artist-links__separator">{separator}</span>}
            {canClick ? (
              <button
                className={linkClassName ? `artist-links__link ${linkClassName}` : "artist-links__link"}
                onClick={(event) => handleClick(credit.id!, event)}
                title={credit.name}
                type="button"
              >
                {credit.name}
              </button>
            ) : (
              <span className="artist-links__text" title={credit.name}>
                {credit.name}
              </span>
            )}
          </React.Fragment>
        );
      })}
    </span>
  );
}
