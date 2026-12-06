import { describe, expect, it } from "vitest";
import { resolveArtistCredits } from "./artistCredits";
import type { ArtistSummary } from "../types";

describe("resolveArtistCredits", () => {
  const knownArtists: ArtistSummary[] = [
    { id: "art-daft", name: "Daft Punk" },
    { id: "art-pharrell", name: "Pharrell Williams" },
    { id: "art-nile", name: "Nile Rodgers" },
    { id: "art-julian", name: "Julian Casablancas" },
  ];

  it("handles empty or missing artist data gracefully", () => {
    expect(resolveArtistCredits({ artist: "" })).toEqual([]);
    expect(resolveArtistCredits({ artist: "   " })).toEqual([]);
    expect(resolveArtistCredits({ artist: "", artists: [] })).toEqual([]);
  });

  it("returns single artist credit when no structured artists or delimiters exist", () => {
    const credits = resolveArtistCredits({
      artist: "Daft Punk",
      artistId: "art-daft",
    });
    expect(credits).toEqual([
      { id: "art-daft", name: "Daft Punk" },
    ]);
  });

  it("prefers structured artists array when provided with multiple artists", () => {
    const credits = resolveArtistCredits({
      artist: "Daft Punk feat. Pharrell Williams",
      artistId: "art-daft",
      artists: [
        { id: "art-daft", name: "Daft Punk" },
        { id: "art-pharrell", name: "Pharrell Williams" },
      ],
      displayArtist: "Daft Punk feat. Pharrell Williams",
    });
    expect(credits).toEqual([
      { id: "art-daft", name: "Daft Punk" },
      { id: "art-pharrell", name: "Pharrell Williams" },
    ]);
  });

  it("resolves missing artist IDs in structured credits from known artists", () => {
    const credits = resolveArtistCredits(
      {
        artist: "Daft Punk & Nile Rodgers",
        artists: [
          { id: "art-daft", name: "Daft Punk" },
          { id: "", name: "Nile Rodgers" },
        ],
      },
      knownArtists,
    );
    expect(credits).toEqual([
      { id: "art-daft", name: "Daft Punk" },
      { id: "art-nile", name: "Nile Rodgers" },
    ]);
  });

  it("splits artist string by delimiters and resolves IDs when structured artists are absent", () => {
    const credits = resolveArtistCredits(
      {
        artist: "Daft Punk, Pharrell Williams & Nile Rodgers",
        artistId: "art-daft",
      },
      knownArtists,
    );
    expect(credits).toEqual([
      { id: "art-daft", name: "Daft Punk" },
      { id: "art-pharrell", name: "Pharrell Williams" },
      { id: "art-nile", name: "Nile Rodgers" },
    ]);
  });

  it("handles 'feat.' and 'ft.' delimiters in artist string", () => {
    const credits = resolveArtistCredits(
      {
        artist: "Daft Punk feat. Julian Casablancas",
        artistId: "art-daft",
      },
      knownArtists,
    );
    expect(credits).toEqual([
      { id: "art-daft", name: "Daft Punk" },
      { id: "art-julian", name: "Julian Casablancas" },
    ]);
  });

  it("handles very long list of artists", () => {
    const longArtists = [
      { id: "a1", name: "Artist 1" },
      { id: "a2", name: "Artist 2" },
      { id: "a3", name: "Artist 3" },
      { id: "a4", name: "Artist 4" },
      { id: "a5", name: "Artist 5" },
      { id: "a6", name: "Artist 6" },
    ];
    const credits = resolveArtistCredits({
      artist: "Various Artists",
      artists: longArtists,
    });
    expect(credits).toHaveLength(6);
    expect(credits.map((c) => c.name)).toEqual([
      "Artist 1", "Artist 2", "Artist 3", "Artist 4", "Artist 5", "Artist 6",
    ]);
  });

  it("leaves ID undefined if an artist cannot be resolved", () => {
    const credits = resolveArtistCredits(
      {
        artist: "Daft Punk & Unknown Guest",
        artistId: "art-daft",
      },
      knownArtists,
    );
    expect(credits).toEqual([
      { id: "art-daft", name: "Daft Punk" },
      { id: undefined, name: "Unknown Guest" },
    ]);
  });
});
