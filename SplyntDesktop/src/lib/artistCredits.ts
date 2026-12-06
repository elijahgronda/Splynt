import type { ArtistCredit, ArtistSummary } from "../types";

export type ArtistCreditInput = {
  artist: string;
  artistId?: string;
  artists?: ArtistCredit[];
  displayArtist?: string;
};

const ARTIST_DELIMITER_REGEX = /\s+(?:feat\.?|ft\.?|featuring|with|and|&)\s+|\s*[,;/]\s*/i;

/**
 * Resolves artist credits for a song or album into discrete artist objects.
 * When structured `artists` are present, they are preferred.
 * Otherwise, common artist credit delimiters are split and matched against known library artists.
 */
export function resolveArtistCredits(
  input: ArtistCreditInput,
  knownArtists?: ArtistSummary[],
): ArtistCredit[] {
  // If structured artists are provided, use them.
  if (input.artists && input.artists.length > 0) {
    const valid = input.artists
      .map((credit) => ({
        id: credit.id && credit.id.trim() !== "" ? credit.id : undefined,
        name: credit.name.trim(),
      }))
      .filter((credit) => credit.name !== "");

    if (valid.length > 0) {
      return valid.map((credit, index) => {
        if (credit.id) return credit;
        const matched = knownArtists?.find(
          (a) => a.name.trim().toLowerCase() === credit.name.toLowerCase(),
        );
        if (matched) return { ...credit, id: matched.id };
        if (index === 0 && input.artistId) return { ...credit, id: input.artistId };
        return credit;
      });
    }
  }

  const raw = (input.displayArtist || input.artist || "").trim();
  if (!raw) return [];

  // Try splitting by delimiter
  const parts = raw
    .split(ARTIST_DELIMITER_REGEX)
    .map((p) => p.trim())
    .filter((p) => p !== "");

  if (parts.length > 1) {
    return parts.map((name, index) => {
      const matched = knownArtists?.find(
        (a) => a.name.trim().toLowerCase() === name.toLowerCase(),
      );
      if (matched) return { id: matched.id, name };
      if (index === 0 && input.artistId) return { id: input.artistId, name };
      return { id: undefined, name };
    });
  }

  return [{ id: input.artistId, name: raw }];
}
