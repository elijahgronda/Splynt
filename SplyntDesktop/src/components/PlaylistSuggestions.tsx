import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Pause, Play, Plus } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PlaylistDetail, SongSummary } from "../types";
import { MediaArtwork } from "./MediaArtwork";

const visibleCount = 10;
const rankedCount = 30;

export function PlaylistSuggestions({ currentId, hideExplicit, isPlaying, onConfirmedAdd, onPlay, onTogglePlayback, playlist }: {
  currentId?: string;
  hideExplicit: boolean;
  isPlaying: boolean;
  onConfirmedAdd: (playlist: PlaylistDetail) => void;
  onPlay: (song: SongSummary) => void;
  onTogglePlayback: () => void;
  playlist: PlaylistDetail;
}) {
  const headingId = useId();
  const [ranked, setRanked] = useState<SongSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [addError, setAddError] = useState<string>();
  const [pendingId, setPendingId] = useState<string>();
  const pending = useRef<string | undefined>(undefined);
  const mounted = useRef(false);
  const seed = useRef<Set<string> | undefined>(undefined);
  const shown = useRef(new Set<string>());
  const refresh = useRef(0);
  const request = useRef(0);

  const load = useCallback(async () => {
    const generation = ++request.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const songs = await invoke<SongSummary[]>("get_playlist_suggestions", {
        playlistId: playlist.id, hideExplicit, avoiding: [...shown.current], refresh: refresh.current,
      });
      if (generation === request.current) setRanked(songs.slice(0, rankedCount));
    } catch {
      if (generation === request.current) setLoadFailed(true);
    } finally {
      if (generation === request.current) setLoading(false);
    }
  }, [hideExplicit, playlist.id]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      seed.current = undefined;
      request.current += 1;
    };
  }, []);

  useEffect(() => {
    if (pending.current) return;
    const ids = new Set(playlist.songs.map((song) => song.id));
    const previous = seed.current;
    if (previous?.size === ids.size && playlist.songs.every((song) => previous.has(song.id))) return;
    seed.current = ids;
    setRanked((value) => value.filter((song) => !ids.has(song.id)));
    shown.current.clear();
    // In development React immediately replays mount effects. Commit only
    // the request from the effect that survives that replay.
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; };
  }, [load, pendingId, playlist.songs]);

  const rows = ranked.slice(0, visibleCount);
  function refreshRows() {
    for (const song of rows) shown.current.add(song.id);
    refresh.current += 1;
    setAddError(undefined);
    void load();
  }

  async function add(song: SongSummary, index: number) {
    if (pending.current || loading) return;
    pending.current = song.id;
    setPendingId(song.id);
    setAddError(undefined);
    try {
      const updated = await invoke<PlaylistDetail>("add_suggested_playlist_track", { playlistId: playlist.id, songId: song.id });
      if (!mounted.current) {
        onConfirmedAdd(updated);
        return;
      }
      const ids = new Set(updated.songs.map((item) => item.id));
      seed.current = ids;
      onConfirmedAdd(updated);

      const reserve = ranked.slice(visibleCount).filter((item) => !ids.has(item.id));
      // Keep the same row and button in place when a reserve song slides in.
      const next = rows.flatMap((item, rowIndex) => {
        if (rowIndex === index || ids.has(item.id)) return reserve.splice(0, 1);
        return [item];
      });
      setRanked([...next, ...reserve]);
      if (playlist.songs.length === 0 || next.length < visibleCount) void load();
    } catch {
      if (mounted.current) setAddError(`Couldn't add ${song.title}. Try again.`);
    } finally {
      pending.current = undefined;
      if (mounted.current) setPendingId(undefined);
    }
  }

  if (!loading && !loadFailed && !rows.length) return null;
  return (
    <section aria-labelledby={headingId} className="catalog-shelf playlist-suggestions" onClick={(event) => event.stopPropagation()}>
      <h2 id={headingId}>Recommended songs</h2>
      {playlist.songs.length > 0 && <p>Based on the songs in this playlist</p>}
      {rows.length > 0 && <ul>
        {rows.map((song, index) => {
          const playing = isPlaying && currentId === song.id;
          const playLabel = `${playing ? "Pause" : "Play"} ${song.title}`;
          const addLabel = `Add ${song.title} to ${playlist.name}`;
          return (
            <li className="playlist-suggestions__row" key={index}>
              <button aria-label={playLabel} className="playlist-suggestions__play track-row__title" onClick={() => playing ? onTogglePlayback() : onPlay(song)} type="button">
                <span className="playlist-suggestions__cover">
                  <MediaArtwork alt="" className="track-row__art" coverArt={song.coverArt} />
                  {playing ? <Pause fill="currentColor" size={15} /> : <Play fill="currentColor" size={15} />}
                </span>
                <span className="track-row__copy">
                  <strong className={currentId === song.id ? "playlist-suggestions__current" : undefined}>{song.title}</strong>
                  <span className="track-row__subtitle">
                    {song.explicitStatus && song.explicitStatus !== "clean" && <span aria-label="Explicit" className="explicit-badge">E</span>}
                    <small>{song.displayArtist ?? song.artist}</small>
                  </span>
                </span>
              </button>
              <button aria-disabled={loading || pendingId !== undefined} aria-label={addLabel} className="playlist-suggestions__add" data-tooltip={addLabel} onClick={() => void add(song, index)} type="button">
                {pendingId === song.id ? <LoaderCircle className="loading-spinner" size={20} /> : <Plus size={20} />}
              </button>
            </li>
          );
        })}
      </ul>}
      {loading && !rows.length && <p className="playlist-suggestions__status" role="status"><LoaderCircle className="loading-spinner" size={18} /> Finding songs</p>}
      {addError && <p className="playlist-suggestions__status" role="alert">{addError}</p>}
      {loadFailed && <p className="playlist-suggestions__status" role="status">Recommendations could not be loaded.</p>}
      {(rows.length > 0 || loadFailed) && <button className="pill-button" disabled={loading || pendingId !== undefined} onClick={() => loadFailed ? void load() : refreshRows()} type="button">{loadFailed ? "Retry" : "Refresh"}</button>}
    </section>
  );
}
