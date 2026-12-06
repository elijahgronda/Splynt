import {
  AudioLines, Cloud, ListMusic, Maximize2, MicVocal, Minimize2, MonitorSpeaker, Moon, Pause, Play,
  PanelRightOpen, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume1, Volume2, VolumeX,
} from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useState } from "react";
import { usePlaybackPosition, type PlaybackController } from "../hooks/usePlayback";
import type { ContextPanelMode, SongSummary } from "../types";
import { parseExternalSource } from "../lib/externalSource";
import { LikeGlyph } from "./Catalog";
import { DeviceIcon } from "./DesktopPanels";
import { MediaArtwork } from "./MediaArtwork";
import { PlaybackProgress, SmoothRange } from "./RangeSlider";
import { TrackSlide } from "./TrackSlide";
import { ArtistLinks } from "./ArtistLinks";

function PlayerBarProgress({ disabled, duration, isPlaying, onSeek }: { disabled?: boolean; duration: number; isPlaying: boolean; onSeek: (value: number) => void }) {
  const position = usePlaybackPosition();
  return <PlaybackProgress disabled={disabled} duration={duration} isPlaying={isPlaying} onSeek={onSeek} position={position} />;
}

type PlayerBarProps = {
  playback: PlaybackController;
  panelMode?: ContextPanelMode;
  expanded: boolean;
  lyricsOpen: boolean;
  onOpenPanel: (mode: ContextPanelMode) => void;
  onOpenAlbum: (id: string) => void;
  onOpenArtist: (id: string) => void;
  onToggleExpanded: () => void;
  onToggleLike: () => void;
  onToggleLyrics: () => void;
  onOpenQuality?: () => void;
  qualityOpen?: boolean;
  liked: boolean;
  /// Set while this window is acting as a remote for another Splynt device.
  /// The transport it is handed already routes to that device; this is only
  /// how the bar says so.
  remoteDevice?: { id: string; name: string; platform?: string };
  onOpenDevices: () => void;
  onStartRadio: () => void;
  onContextMenu?: (song: SongSummary, event: ReactMouseEvent) => void;
  sleepRemaining?: number | "endOfTrack";
  sleepTimer?: { mode: "duration"; endsAt: number } | { mode: "endOfTrack" };
  onOpenSleepTimer?: (anchor: { x: number; y: number }) => void;
};

function iconClass(active: boolean) {
  return active ? "player-icon player-icon--active" : "player-icon";
}

export function PlayerBar({ expanded, playback, panelMode, lyricsOpen, onOpenAlbum, onOpenArtist, onOpenDevices, onOpenPanel, onOpenQuality, onToggleExpanded, onToggleLike, onToggleLyrics, qualityOpen, liked, remoteDevice, onStartRadio, onContextMenu, sleepRemaining, sleepTimer, onOpenSleepTimer }: PlayerBarProps) {
  const [hoverRemaining, setHoverRemaining] = useState<number | undefined>();
  const VolumeIcon = playback.volume === 0 ? VolumeX : playback.volume < 0.55 ? Volume1 : Volume2;
  const external = Boolean(parseExternalSource(playback.current?.id));
  const repeatLabel = playback.repeat === "off" ? "Enable repeat" : playback.repeat === "all" ? "Enable repeat one" : "Disable repeat";
  // A device on a Splynt release from before the remote control extension
  // cannot be told to change these, and pretending to change them here would
  // be a control that does nothing.
  const locked = playback.remote && !playback.remote.controls;
  const lockedTitle = locked ? `Update Splynt on ${playback.remote?.name} to change this from here` : undefined;

  const activeRemaining = hoverRemaining !== undefined ? hoverRemaining : sleepRemaining;
  const sleepLabel = (() => {
    if (activeRemaining === undefined) return undefined;
    if (activeRemaining === "endOfTrack") return "Sleep timer, end of track";
    const minutes = Math.max(1, Math.ceil(activeRemaining / 60_000));
    return `Sleep timer, ${minutes} ${minutes === 1 ? "minute" : "minutes"} left`;
  })();

  return (
    <footer className={remoteDevice ? "desktop-player desktop-player--remote" : "desktop-player"} aria-label="Player">
      <div
        className="player-identity"
        onContextMenu={(event) => {
          if (!playback.current) return;
          event.preventDefault();
          onContextMenu?.(playback.current, event);
        }}
      >
        <TrackSlide className="player-identity__slide" direction={playback.trackDirection} slideKey={playback.current?.id ?? "empty"}>
          <button aria-label="Now playing view" aria-pressed={panelMode === "nowPlaying"} className="player-art-button" disabled={!playback.current} onClick={() => onOpenPanel("nowPlaying")} title="Now playing view" type="button">
            <MediaArtwork className="desktop-player__art" alt={playback.current ? `${playback.current.title} cover` : "No track selected"} coverArt={playback.current?.coverArt} />
          </button>
          <span className="player-identity__copy">
            <strong>
              {playback.current?.albumId ? <button className="player-identity__link player-identity__title" onClick={() => onOpenAlbum(playback.current!.albumId!)} type="button">{playback.current.title}{external && <Cloud aria-label="External source" size={11} />}</button> : <>{playback.current?.title ?? "No track selected"}{external && <Cloud aria-label="External source" size={11} />}</>}
            </strong>
            <small>
              {playback.current ? (
                <ArtistLinks
                  artist={playback.current.artist}
                  artistId={playback.current.artistId}
                  artists={playback.current.artists}
                  className="player-identity__artists"
                  displayArtist={playback.current.displayArtist}
                  fallback="Choose music from your server"
                  linkClassName="player-identity__link player-identity__artist"
                  onOpenArtist={onOpenArtist}
                />
              ) : (
                "Choose music from your server"
              )}
            </small>
          </span>
        </TrackSlide>
        {playback.current && (
          <button className={liked ? "player-like player-like--active" : "player-like"} aria-label={liked ? "Remove from Liked Songs" : "Save to Liked Songs"} onClick={onToggleLike} title={liked ? "Remove from Liked Songs" : "Save to Liked Songs"} type="button">
            <LikeGlyph liked={liked} />
          </button>
        )}
      </div>

      <div className="player-transport">
        <div className="player-transport__buttons">
          <button className={iconClass(playback.shuffle)} aria-label="Shuffle" disabled={locked} title={lockedTitle ?? (playback.shuffle ? "Disable shuffle" : "Enable shuffle")} aria-pressed={playback.shuffle} onClick={() => playback.setShuffle((value) => !value)} type="button"><Shuffle size={16} /></button>
          <button className="player-icon" aria-label="Previous" title="Previous" disabled={!playback.current} onClick={playback.previous} type="button"><SkipBack fill="currentColor" size={16} /></button>
          <button className="player-play" aria-label={playback.isPlaying ? "Pause" : "Play"} disabled={!playback.current} onClick={playback.toggle} title={playback.isPlaying ? "Pause" : "Play"} type="button">
            {playback.isPlaying ? <Pause fill="currentColor" size={16} /> : <Play fill="currentColor" size={16} />}
          </button>
          <button className="player-icon" aria-label="Next" title="Next" disabled={!playback.current} onClick={playback.next} type="button"><SkipForward fill="currentColor" size={16} /></button>
          <button className={iconClass(playback.repeat !== "off")} aria-label={`Repeat ${playback.repeat}`} disabled={locked} title={lockedTitle ?? repeatLabel} onClick={playback.cycleRepeat} type="button">
            {playback.repeat === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
          </button>
        </div>
        {playback.failed ? (
          <div className="player-failure" role="alert">
            <span>{playback.error}</span>
            <button className="player-failure__primary" onClick={playback.retry} type="button">Retry</button>
            {playback.hasNext && <button onClick={playback.continueAfterFailure} type="button">Continue</button>}
            <button onClick={onStartRadio} type="button">Start Radio</button>
          </div>
        ) : (
          <>
            <PlayerBarProgress disabled={!playback.current} duration={playback.duration} isPlaying={playback.isPlaying && !playback.buffering} onSeek={playback.seek} />
            {playback.error && <span className="player-error" role="status">{playback.error}</span>}
          </>
        )}
      </div>

      <div className="player-actions">
        <button className={iconClass(panelMode === "nowPlaying")} aria-label="Now playing view" title="Now playing view" aria-pressed={panelMode === "nowPlaying"} onClick={() => onOpenPanel("nowPlaying")} type="button"><PanelRightOpen size={16} /></button>
        <button className={iconClass(lyricsOpen)} aria-label="Lyrics" title="Lyrics" aria-pressed={lyricsOpen} disabled={!playback.current} onClick={onToggleLyrics} type="button"><MicVocal size={16} /></button>
        <button className={iconClass(panelMode === "queue")} aria-label="Queue" title="Queue" aria-pressed={panelMode === "queue"} onClick={() => onOpenPanel("queue")} type="button"><ListMusic size={16} /></button>
        <button className={iconClass(panelMode === "connect" || Boolean(remoteDevice))} aria-label="Splynt Connect devices" title="Connect to a device" aria-pressed={panelMode === "connect"} onClick={() => onOpenPanel("connect")} type="button"><MonitorSpeaker size={16} /></button>
        <button className="player-icon" aria-label={playback.volume === 0 ? "Unmute" : "Mute"} disabled={locked} title={lockedTitle ?? (playback.volume === 0 ? "Unmute" : "Mute")} onClick={() => playback.setVolume(playback.volume === 0 ? 0.8 : 0)} type="button"><VolumeIcon size={16} /></button>
        <SmoothRange aria-label="Volume" disabled={locked} max={1} min={0} onChange={playback.setVolume} step={0.005} title={lockedTitle} value={playback.volume} />
        {sleepLabel && (
          <button
            aria-label={sleepLabel}
            className="player-icon player-icon--sleep"
            data-sleep-timer-trigger
            onClick={(e) => {
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              onOpenSleepTimer?.({ x: rect.left, y: rect.top });
            }}
            onPointerEnter={() => {
              if (sleepTimer?.mode === "duration") {
                setHoverRemaining(Math.max(0, sleepTimer.endsAt - Date.now()));
              }
            }}
            onPointerLeave={() => setHoverRemaining(undefined)}
            style={{ color: "var(--green)" }}
            title={sleepLabel}
            type="button"
          >
            <Moon size={16} />
          </button>
        )}
        <button className={iconClass(Boolean(qualityOpen))} aria-label="Audio quality" title="Audio quality and signal path" aria-pressed={qualityOpen} disabled={!playback.current} onClick={onOpenQuality} type="button"><AudioLines size={16} /></button>
        <button aria-label={expanded ? "Exit full player" : "Open full player"} aria-pressed={expanded} className="player-icon" data-full-player-toggle disabled={!playback.current} onClick={onToggleExpanded} title={expanded ? "Exit full screen" : "Full screen"} type="button">{expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
      </div>
      {/* Spotify's strip: the whole width of the window says where the audio
          is, because a small pill in the corner was easy to miss and the bar
          above it looks exactly like local playback. */}
      {remoteDevice && (
        <button aria-label={`Playing on ${remoteDevice.name}`} className="player-remote-strip" onClick={onOpenDevices} title="Open devices" type="button">
          <DeviceIcon platform={remoteDevice.platform ?? ""} size={14} />
          <span>Playing on {remoteDevice.name}</span>
        </button>
      )}
    </footer>
  );
}
