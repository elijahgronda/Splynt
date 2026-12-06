import { describe, expect, it } from "vitest";
import type { AlbumSummary } from "../types";
import { releaseClassification, splitArtistDiscography } from "./externalSource";

describe("artist discography release classification and sections", () => {
  it("classifies standard albums as album primary type", () => {
    const album: AlbumSummary = {
      id: "alb-1",
      title: "Parachutes",
      artist: "Coldplay",
      releaseTypes: ["Album"],
    };
    const classification = releaseClassification(album);
    expect(classification.primaryType).toBe("album");
    expect(classification.isCompilation).toBe(false);
  });

  it("classifies singles and EPs correctly", () => {
    const single: AlbumSummary = {
      id: "alb-2",
      title: "Yellow",
      artist: "Coldplay",
      releaseTypes: ["Single"],
    };
    const ep: AlbumSummary = {
      id: "alb-3",
      title: "Safety",
      artist: "Coldplay",
      releaseTypes: ["EP"],
    };
    const extendedPlay: AlbumSummary = {
      id: "alb-4",
      title: "Blue Room",
      artist: "Coldplay",
      releaseTypes: ["Extended Play"],
    };

    expect(releaseClassification(single).primaryType).toBe("single");
    expect(releaseClassification(single).isCompilation).toBe(false);

    expect(releaseClassification(ep).primaryType).toBe("ep");
    expect(releaseClassification(ep).isCompilation).toBe(false);

    expect(releaseClassification(extendedPlay).primaryType).toBe("ep");
    expect(releaseClassification(extendedPlay).isCompilation).toBe(false);
  });

  it("identifies compilations from isCompilation flag and releaseTypes", () => {
    const comp1: AlbumSummary = {
      id: "alb-5",
      title: "Greatest Hits",
      artist: "Coldplay",
      isCompilation: true,
      releaseTypes: ["Album"],
    };
    const comp2: AlbumSummary = {
      id: "alb-6",
      title: "The Singles Collection",
      artist: "Coldplay",
      releaseTypes: ["Compilation", "Album"],
    };

    expect(releaseClassification(comp1).isCompilation).toBe(true);
    expect(releaseClassification(comp2).isCompilation).toBe(true);
  });

  it("handles title-based heuristics when releaseTypes is missing", () => {
    const single: AlbumSummary = {
      id: "alb-7",
      title: "Midnight - Single",
      artist: "Coldplay",
    };
    const singleParens: AlbumSummary = {
      id: "alb-8",
      title: "Magic (Single)",
      artist: "Coldplay",
    };
    const ep: AlbumSummary = {
      id: "alb-9",
      title: "Kaleidoscope - EP",
      artist: "Coldplay",
    };

    expect(releaseClassification(single).primaryType).toBe("single");
    expect(releaseClassification(singleParens).primaryType).toBe("single");
    expect(releaseClassification(ep).primaryType).toBe("ep");
  });

  it("splits an artist's releases into Albums, EPs and Singles, and Compilations", () => {
    const albums: AlbumSummary[] = [
      { id: "1", title: "A Rush of Blood to the Head", artist: "Coldplay", year: 2002, releaseTypes: ["Album"] },
      { id: "2", title: "Yellow - Single", artist: "Coldplay", year: 2000 },
      { id: "3", title: "Speed of Sound", artist: "Coldplay", year: 2005, releaseTypes: ["Single"] },
      { id: "4", title: "Prospekt's March", artist: "Coldplay", year: 2008, releaseTypes: ["EP"] },
      { id: "5", title: "The Best of Coldplay", artist: "Coldplay", year: 2012, isCompilation: true },
      { id: "6", title: "Live 2012", artist: "Coldplay", year: 2012, releaseTypes: ["Live", "Album"] },
    ];

    const sections = splitArtistDiscography(albums);

    expect(sections.albums.map((a) => a.id)).toEqual(["1", "6"]);
    expect(sections.singles.map((a) => a.id)).toEqual(["2", "3", "4"]);
    expect(sections.compilations.map((a) => a.id)).toEqual(["5"]);
  });

  it("handles edge cases: empty list, untagged releases, and very long lists", () => {
    // Empty data
    expect(splitArtistDiscography([])).toEqual({
      albums: [],
      singles: [],
      compilations: [],
    });

    // Untagged releases default to albums
    const untagged: AlbumSummary[] = [
      { id: "u1", title: "Unknown Format", artist: "Artist" },
    ];
    const untaggedSections = splitArtistDiscography(untagged);
    expect(untaggedSections.albums.map((a) => a.id)).toEqual(["u1"]);
    expect(untaggedSections.singles).toEqual([]);
    expect(untaggedSections.compilations).toEqual([]);

    // Very long list (1000 items)
    const longList: AlbumSummary[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `item-${i}`,
      title: `Release ${i}`,
      artist: "Busy Artist",
      releaseTypes: i % 3 === 0 ? ["Album"] : i % 3 === 1 ? ["Single"] : ["Compilation"],
      isCompilation: i % 3 === 2,
    }));

    const longSections = splitArtistDiscography(longList);
    expect(longSections.albums.length).toBe(334);
    expect(longSections.singles.length).toBe(333);
    expect(longSections.compilations.length).toBe(333);
  });
});
