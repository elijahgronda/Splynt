import { parseExternalSource, trackMetadataKey } from "./externalSource";
import type { ConnectedLibrary, SongSummary } from "../types";

function storageKey(library: ConnectedLibrary) {
  return `splice.taste-feedback.v1:${encodeURIComponent(`${library.server.displayHost}|${library.server.username}`.toLowerCase())}`;
}

export function readDislikedIds(library?: ConnectedLibrary): Set<string> {
  if (!library) return new Set();
  try {
    const raw = localStorage.getItem(storageKey(library));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

export function saveDislikedIds(library: ConnectedLibrary, ids: Set<string>) {
  try {
    localStorage.setItem(storageKey(library), JSON.stringify(Array.from(ids).slice(0, 10_000)));
  } catch {
    // Storage quota or restriction fallback
  }
}

export function songDislikeKey(song: SongSummary): string {
  return parseExternalSource(song.id) ? trackMetadataKey(song) : song.id;
}

export function isSongDisliked(library: ConnectedLibrary, dislikedIds: Set<string>, song: SongSummary): boolean {
  return dislikedIds.has(songDislikeKey(song));
}
