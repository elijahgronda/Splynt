import type { AlbumSummary, ArtistSummary, SearchResults, SongSummary } from "../types";

export type ExternalSource = {
  provider: string;
  type: "track" | "album" | "artist" | "playlist" | string;
  sourceId: string;
};

export function parseExternalSource(id?: string): ExternalSource | undefined {
  if (!id?.startsWith("ext-")) return undefined;
  const segments = id.split("-");
  if (segments.length < 4 || !segments[1] || !segments[2] || !segments.slice(3).join("-")) return undefined;
  return {
    provider: segments[1],
    type: segments[2],
    sourceId: segments.slice(3).join("-"),
  };
}

export function externalProviderLabel(id?: string) {
  const source = parseExternalSource(id);
  if (!source) return undefined;
  return source.provider
    .split(/[_.\s]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

export function trackMetadataKey(track: Pick<SongSummary, "title" | "artist" | "album">) {
  return [track.title, track.artist, track.album].map(normalize).join("|");
}

export function dedupeSearchResults(results: SearchResults): SearchResults {
  return {
    songs: preferNative(results.songs, trackMetadataKey),
    albums: preferNative(results.albums, albumMetadataKey),
    artists: preferNative(results.artists, (artist) => normalize(artist.name)),
  };
}

function albumMetadataKey(album: AlbumSummary) {
  return [album.title, album.artist].map(normalize).join("|");
}

function preferNative<T extends { id: string }>(items: T[], key: (item: T) => string) {
  const nativeKeys = new Set(items.filter((item) => !parseExternalSource(item.id)).map(key));
  const seen = new Set<string>();
  return items.filter((item) => {
    const itemKey = key(item);
    if (parseExternalSource(item.id) && nativeKeys.has(itemKey)) return false;
    const identity = `${parseExternalSource(item.id) ? "external" : "native"}:${itemKey}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function normalize(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .toLowerCase();
}

export function dedupeAlbums(albums: AlbumSummary[]) {
  return preferNative(albums, albumMetadataKey);
}

export function dedupeArtists(artists: ArtistSummary[]) {
  return preferNative(artists, (artist) => normalize(artist.name));
}

export type PrimaryReleaseType = "album" | "ep" | "single" | "release";

export type ReleaseClassification = {
  primaryType: PrimaryReleaseType;
  descriptors: string[];
  isCompilation: boolean;
};

export function releaseClassification(album: Pick<AlbumSummary, "title" | "releaseTypes" | "isCompilation">): ReleaseClassification {
  const raw = album.releaseTypes ?? [];
  const normalized = raw.map((t) => t.trim().toLowerCase());
  let primary: PrimaryReleaseType;
  if (normalized.includes("album")) {
    primary = "album";
  } else if (normalized.includes("ep") || normalized.includes("extended play")) {
    primary = "ep";
  } else if (normalized.includes("single")) {
    primary = "single";
  } else {
    const lowerTitle = (album.title ?? "").trim().toLowerCase();
    if (lowerTitle.endsWith(" - single") || lowerTitle.endsWith(" (single)")) {
      primary = "single";
    } else if (lowerTitle.endsWith(" - ep") || lowerTitle.endsWith(" (ep)")) {
      primary = "ep";
    } else {
      primary = "release";
    }
  }

  const descriptors: string[] = [];
  const add = (val: string) => {
    if (!descriptors.includes(val)) descriptors.push(val);
  };

  for (let i = 0; i < normalized.length; i++) {
    const tag = normalized[i];
    switch (tag) {
      case "album":
      case "ep":
      case "extended play":
      case "single":
        break;
      case "live":
      case "live album":
      case "concert":
        add("Live");
        break;
      case "compilation":
      case "compilations":
        add("Compilation");
        break;
      case "remix":
      case "remixes":
      case "remixed":
        add("Remix");
        break;
      case "soundtrack":
      case "soundtracks":
      case "score":
        add("Soundtrack");
        break;
      default: {
        const val = raw[i].trim();
        if (val) add(val);
      }
    }
  }

  if (album.isCompilation) {
    add("Compilation");
  }

  const isCompilation = descriptors.includes("Compilation") || Boolean(album.isCompilation);

  return {
    primaryType: primary,
    descriptors,
    isCompilation,
  };
}

export type ArtistDiscographySections = {
  albums: AlbumSummary[];
  singles: AlbumSummary[];
  compilations: AlbumSummary[];
};

export function splitArtistDiscography(albums: AlbumSummary[]): ArtistDiscographySections {
  const result: ArtistDiscographySections = {
    albums: [],
    singles: [],
    compilations: [],
  };

  for (const album of albums) {
    const classification = releaseClassification(album);
    if (classification.isCompilation) {
      result.compilations.push(album);
    } else if (classification.primaryType === "single" || classification.primaryType === "ep") {
      result.singles.push(album);
    } else {
      result.albums.push(album);
    }
  }

  return result;
}

