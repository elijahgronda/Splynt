import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Minus, Play, Plus, RefreshCw, Search, Shuffle, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DesktopSettings } from "../lib/settings";
import type { SongSummary } from "../types";
import { MediaArtwork } from "./MediaArtwork";

export type AudioMuseSong = {
  id: string;
  title: string;
  artist: string;
};

type Mode = "prompt" | "journey" | "similar";

const EXAMPLES = [
  "Rainy day jazz",
  "Upbeat songs for a run",
  "Calm piano to focus",
  "Late night drive",
];

const MODE_HINTS: Record<Mode, string> = {
  prompt: "Describe a sound, a mood or a moment in your own words.",
  journey: "Pick a first and a last song. AudioMuse fills in songs that move from one sound to the other.",
  similar: "Pick up to five songs. AudioMuse finds songs that sound like them.",
};

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) {
    const hrs = Math.floor(minutes / 60);
    const rem = minutes % 60;
    return `${hrs} hr ${rem} min`;
  }
  return `${minutes} min`;
}

function formatSongDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

export type AudioMuseModalProps = {
  offline: boolean;
  onAddToQueue: (songs: SongSummary[]) => void;
  onCancel: () => void;
  onPlay: (songs: SongSummary[], shuffle?: boolean) => void;
  onSavePlaylist: (name: string, songs: SongSummary[]) => Promise<void>;
  onUpdateSetting?: <K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) => void;
  playingTrack?: SongSummary;
  seedSong?: SongSummary;
  settings: DesktopSettings;
};

export function AudioMuseModal({
  offline,
  onAddToQueue,
  onCancel,
  onPlay,
  onSavePlaylist,
  onUpdateSetting,
  playingTrack,
  seedSong,
  settings,
}: AudioMuseModalProps) {
  const [mode, setMode] = useState<Mode>(seedSong ? "similar" : "prompt");
  const [prompt, setPrompt] = useState("");
  const [songCount, setSongCount] = useState(settings.audioMuseSongCount || 25);

  // Journey mode
  const [startSong, setStartSong] = useState<AudioMuseSong | SongSummary | null>(null);
  const [endSong, setEndSong] = useState<AudioMuseSong | SongSummary | null>(null);

  // Similar mode seeds
  const [seeds, setSeeds] = useState<(AudioMuseSong | SongSummary)[]>(() =>
    seedSong ? [seedSong] : []
  );

  // Search in modal
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<AudioMuseSong[]>([]);
  const [searching, setSearching] = useState(false);

  // Generation & preview state
  const [generating, setGenerating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [previewSongs, setPreviewSongs] = useState<SongSummary[] | null>(null);
  const [previewTitle, setPreviewTitle] = useState("");
  const [saving, setSaving] = useState(false);

  const modalRef = useRef<HTMLDivElement>(null);

  // Trap escape key
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel]);

  // Handle stepping song count
  const stepCount = (delta: number) => {
    const next = Math.max(5, Math.min(100, songCount + delta));
    setSongCount(next);
    onUpdateSetting?.("audioMuseSongCount", next);
  };

  // Search AudioMuse index
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed || offline) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timeout = setTimeout(async () => {
      try {
        const config = {
          enabled: settings.audioMuseEnabled,
          address: settings.audioMuseAddress,
          token: settings.audioMuseToken,
          serverName: settings.audioMuseServerName,
          songCount,
          limitArtists: settings.audioMuseLimitArtists,
          radiusSimilarity: settings.audioMuseRadiusSimilarity,
          allowsSelfSignedCert: settings.audioMuseAllowsSelfSignedCert,
        };
        const results = await invoke<AudioMuseSong[]>("audiomuse_search_tracks", {
          config,
          query: trimmed,
          count: 20,
        });
        if (!cancelled) {
          setSearchResults(results ?? []);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [searchQuery, offline, settings, songCount]);

  const canGenerate = useMemo(() => {
    if (offline || generating) return false;
    if (mode === "prompt") return prompt.trim().length > 0;
    if (mode === "journey") return Boolean(startSong && endSong);
    if (mode === "similar") return seeds.length > 0;
    return false;
  }, [offline, generating, mode, prompt, startSong, endSong, seeds]);

  const generate = async () => {
    if (!canGenerate) return;
    setGenerating(true);
    setProblem(null);

    const config = {
      enabled: settings.audioMuseEnabled,
      address: settings.audioMuseAddress,
      token: settings.audioMuseToken,
      serverName: settings.audioMuseServerName,
      songCount,
      limitArtists: settings.audioMuseLimitArtists,
      radiusSimilarity: settings.audioMuseRadiusSimilarity,
      allowsSelfSignedCert: settings.audioMuseAllowsSelfSignedCert,
    };

    let title = "";
    if (mode === "prompt") {
      title = prompt.trim().length > 60 ? `${prompt.trim().slice(0, 57)}...` : prompt.trim();
    } else if (mode === "journey") {
      title = `${startSong?.title ?? ""} to ${endSong?.title ?? ""}`;
    } else if (mode === "similar") {
      if (seeds.length === 1) title = `Similar to ${seeds[0].title}`;
      else if (seeds.length === 2) title = `Similar to ${seeds[0].title} and ${seeds[1].title}`;
      else title = `Similar to ${seeds[0]?.title ?? ""} and ${seeds.length - 1} more`;
    }

    try {
      const museSongs = await invoke<AudioMuseSong[]>("audiomuse_generate", {
        request: {
          config,
          mode,
          prompt: mode === "prompt" ? prompt.trim() : undefined,
          startSongId: mode === "journey" ? startSong?.id : undefined,
          endSongId: mode === "journey" ? endSong?.id : undefined,
          seedSongIds: mode === "similar" ? seeds.map((s) => s.id) : undefined,
        },
      });

      if (!museSongs?.length) {
        throw new Error("AudioMuse found no matching songs. Try another song or description, and check that analysis has finished.");
      }

      const ids = museSongs.map((s) => s.id);
      const resolved = await invoke<SongSummary[]>("get_songs_by_ids", { ids });
      if (!resolved?.length) {
        throw new Error("None of the generated songs could be found on your music server.");
      }

      setPreviewTitle(title || "AudioMuse Playlist");
      setPreviewSongs(resolved);
    } catch (err: unknown) {
      setProblem(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const totalDuration = useMemo(
    () => previewSongs?.reduce((acc, song) => acc + (song.duration || 0), 0) ?? 0,
    [previewSongs]
  );

  const removePreviewSong = (index: number) => {
    if (!previewSongs) return;
    const next = [...previewSongs];
    next.splice(index, 1);
    setPreviewSongs(next);
  };

  const handleSave = async () => {
    if (!previewSongs?.length || saving) return;
    setSaving(true);
    try {
      await onSavePlaylist(previewTitle, previewSongs);
      onCancel();
    } catch (err) {
      setProblem(typeof err === "string" ? err : "Failed to save playlist.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-scrim" onClick={onCancel}>
      <div
        aria-labelledby="audiomuse-modal-title"
        aria-modal="true"
        className="desktop-modal audiomuse-modal"
        onClick={(e) => e.stopPropagation()}
        ref={modalRef}
        role="dialog"
      >
        {previewSongs ? (
          /* PREVIEW VIEW */
          <div className="audiomuse-preview">
            <header className="audiomuse-preview__header">
              <button
                aria-label="Back to inputs"
                className="audiomuse-back-button"
                onClick={() => setPreviewSongs(null)}
                type="button"
              >
                <ArrowLeft size={18} />
                <span>Edit inputs</span>
              </button>

              <div className="audiomuse-preview__meta">
                <h2 id="audiomuse-modal-title">{previewTitle}</h2>
                <p className="audiomuse-preview__stats">
                  AudioMuse • {previewSongs.length} songs, {formatDuration(totalDuration)}
                </p>
              </div>

              <div className="audiomuse-preview__actions">
                <button
                  aria-label="Play"
                  className="audiomuse-action-button audiomuse-action-button--primary"
                  disabled={previewSongs.length === 0}
                  onClick={() => onPlay(previewSongs, false)}
                  type="button"
                >
                  <Play fill="currentColor" size={18} />
                  <span>Play</span>
                </button>
                <button
                  aria-label="Shuffle play"
                  className="audiomuse-action-button"
                  disabled={previewSongs.length === 0}
                  onClick={() => onPlay(previewSongs, true)}
                  type="button"
                >
                  <Shuffle size={16} />
                  <span>Shuffle</span>
                </button>
                <button
                  aria-label="Add to queue"
                  className="audiomuse-action-button"
                  disabled={previewSongs.length === 0}
                  onClick={() => onAddToQueue(previewSongs)}
                  type="button"
                >
                  <span>Queue</span>
                </button>
                <button
                  aria-label="Generate again"
                  className="audiomuse-action-button"
                  disabled={generating || offline}
                  onClick={generate}
                  type="button"
                >
                  <RefreshCw className={generating ? "spin" : undefined} size={15} />
                </button>
                <button
                  aria-label="Save"
                  className="modal-primary"
                  disabled={previewSongs.length === 0 || offline || saving}
                  onClick={handleSave}
                  type="button"
                >
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>
            </header>

            {problem && <div className="audiomuse-problem">{problem}</div>}

            <div className="audiomuse-preview__list">
              {previewSongs.map((song, index) => (
                <div className="audiomuse-song-row" key={`${song.id}-${index}`}>
                  <span className="audiomuse-song-row__index">{index + 1}</span>
                  <MediaArtwork
                    alt=""
                    className="track-row__art"
                    coverArt={song.coverArt}
                  />
                  <div className="audiomuse-song-row__text">
                    <strong className="audiomuse-song-row__title">{song.title}</strong>
                    <span className="audiomuse-song-row__artist">{song.artist}</span>
                  </div>
                  <span className="audiomuse-song-row__duration">
                    {formatSongDuration(song.duration || 0)}
                  </span>
                  <button
                    aria-label={`Remove ${song.title}`}
                    className="audiomuse-song-row__remove"
                    onClick={() => removePreviewSong(index)}
                    type="button"
                  >
                    <X size={15} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          /* INPUT BUILDER VIEW */
          <div className="audiomuse-builder">
            <div className="audiomuse-builder__header">
              <h2 id="audiomuse-modal-title">Create with AudioMuse</h2>
              <button aria-label="Close" className="audiomuse-close-button" onClick={onCancel} type="button">
                <X size={20} />
              </button>
            </div>

            {/* Mode selection chips */}
            <div className="audiomuse-modes" role="tablist">
              <button
                className={mode === "prompt" ? "chip chip--active" : "chip"}
                onClick={() => { setMode("prompt"); setProblem(null); }}
                type="button"
              >
                Describe
              </button>
              <button
                className={mode === "journey" ? "chip chip--active" : "chip"}
                onClick={() => { setMode("journey"); setProblem(null); }}
                type="button"
              >
                Song Path
              </button>
              <button
                className={mode === "similar" ? "chip chip--active" : "chip"}
                onClick={() => { setMode("similar"); setProblem(null); }}
                type="button"
              >
                Similar songs
              </button>
            </div>

            <p className="audiomuse-hint">{MODE_HINTS[mode]}</p>

            {/* Prompt Mode */}
            {mode === "prompt" && (
              <div className="audiomuse-prompt-pane">
                <textarea
                  className="audiomuse-prompt-input"
                  disabled={generating}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Describe the music"
                  rows={3}
                  value={prompt}
                />
                <div className="audiomuse-examples">
                  {EXAMPLES.map((example) => (
                    <button
                      className="chip chip--example"
                      disabled={generating}
                      key={example}
                      onClick={() => setPrompt(example)}
                      type="button"
                    >
                      {example}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Journey Mode */}
            {mode === "journey" && (
              <div className="audiomuse-journey-pane">
                <div className="audiomuse-picked-slots">
                  {startSong ? (
                    <div className="audiomuse-picked-card">
                      <span className="audiomuse-slot-label">From</span>
                      <div className="audiomuse-slot-info">
                        <strong>{startSong.title}</strong>
                        <small>{startSong.artist}</small>
                      </div>
                      <button
                        aria-label="Remove start song"
                        className="audiomuse-remove-slot"
                        onClick={() => setStartSong(null)}
                        type="button"
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ) : null}

                  {endSong ? (
                    <div className="audiomuse-picked-card">
                      <span className="audiomuse-slot-label">To</span>
                      <div className="audiomuse-slot-info">
                        <strong>{endSong.title}</strong>
                        <small>{endSong.artist}</small>
                      </div>
                      <button
                        aria-label="Remove end song"
                        className="audiomuse-remove-slot"
                        onClick={() => setEndSong(null)}
                        type="button"
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ) : null}
                </div>

                {(!startSong || !endSong) && (
                  <div className="audiomuse-picker">
                    <label className="sidebar-search audiomuse-search-field">
                      <Search size={14} />
                      <input
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={!startSong ? "Find the first song" : "Find the last song"}
                        value={searchQuery}
                      />
                      {searchQuery && (
                        <button onClick={() => setSearchQuery("")} type="button">
                          <X size={13} />
                        </button>
                      )}
                    </label>

                    {/* Playing track option */}
                    {playingTrack && !searchQuery && (
                      <button
                        className="audiomuse-search-row"
                        onClick={() => {
                          if (!startSong) setStartSong(playingTrack);
                          else if (playingTrack.id !== startSong.id) setEndSong(playingTrack);
                        }}
                        type="button"
                      >
                        <div className="audiomuse-search-row__text">
                          <strong>{playingTrack.title}</strong>
                          <small>Playing now • {playingTrack.artist}</small>
                        </div>
                      </button>
                    )}

                    {/* Search results */}
                    <div className="audiomuse-search-results">
                      {searchResults.map((song) => (
                        <button
                          className="audiomuse-search-row"
                          key={song.id}
                          onClick={() => {
                            if (!startSong) setStartSong(song);
                            else if (song.id !== startSong.id) setEndSong(song);
                            setSearchQuery("");
                          }}
                          type="button"
                        >
                          <div className="audiomuse-search-row__text">
                            <strong>{song.title}</strong>
                            <small>{song.artist}</small>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Similar Mode */}
            {mode === "similar" && (
              <div className="audiomuse-similar-pane">
                <div className="audiomuse-picked-slots">
                  {seeds.map((song) => (
                    <div className="audiomuse-picked-card" key={song.id}>
                      <div className="audiomuse-slot-info">
                        <strong>{song.title}</strong>
                        <small>{song.artist}</small>
                      </div>
                      <button
                        aria-label={`Remove ${song.title}`}
                        className="audiomuse-remove-slot"
                        onClick={() => setSeeds((prev) => prev.filter((s) => s.id !== song.id))}
                        type="button"
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ))}
                </div>

                {seeds.length < 5 && (
                  <div className="audiomuse-picker">
                    <label className="sidebar-search audiomuse-search-field">
                      <Search size={14} />
                      <input
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={seeds.length === 0 ? "Find a song" : "Add another song"}
                        value={searchQuery}
                      />
                      {searchQuery && (
                        <button onClick={() => setSearchQuery("")} type="button">
                          <X size={13} />
                        </button>
                      )}
                    </label>

                    {playingTrack && !searchQuery && !seeds.some((s) => s.id === playingTrack.id) && (
                      <button
                        className="audiomuse-search-row"
                        onClick={() => {
                          setSeeds((prev) => [...prev, playingTrack]);
                        }}
                        type="button"
                      >
                        <div className="audiomuse-search-row__text">
                          <strong>{playingTrack.title}</strong>
                          <small>Playing now • {playingTrack.artist}</small>
                        </div>
                      </button>
                    )}

                    <div className="audiomuse-search-results">
                      {searchResults
                        .filter((song) => !seeds.some((s) => s.id === song.id))
                        .map((song) => (
                          <button
                            className="audiomuse-search-row"
                            key={song.id}
                            onClick={() => {
                              setSeeds((prev) => [...prev, song]);
                              setSearchQuery("");
                            }}
                            type="button"
                          >
                            <div className="audiomuse-search-row__text">
                              <strong>{song.title}</strong>
                              <small>{song.artist}</small>
                            </div>
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Offline and error banners */}
            {offline && (
              <p className="audiomuse-note">Connect to generate or save a playlist.</p>
            )}
            {problem && <div className="audiomuse-problem">{problem}</div>}

            {/* Footer controls: song count + generate */}
            <div className="audiomuse-builder__footer">
              <div className="audiomuse-count-stepper">
                <button
                  aria-label="Fewer songs"
                  disabled={songCount <= 5 || generating}
                  onClick={() => stepCount(-5)}
                  type="button"
                >
                  <Minus size={14} />
                </button>
                <span>{songCount} songs</span>
                <button
                  aria-label="More songs"
                  disabled={songCount >= 100 || generating}
                  onClick={() => stepCount(5)}
                  type="button"
                >
                  <Plus size={14} />
                </button>
              </div>

              <div className="audiomuse-footer-actions">
                <button onClick={onCancel} type="button">
                  Cancel
                </button>
                <button
                  className="modal-primary"
                  disabled={!canGenerate}
                  onClick={generate}
                  type="button"
                >
                  {generating ? "Generating..." : "Generate"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
