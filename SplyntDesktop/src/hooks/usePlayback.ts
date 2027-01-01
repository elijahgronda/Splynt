import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { EqualizerGraph } from "../lib/equalizerGraph";
import { flatEqualizer, type EqualizerSettings } from "../lib/equalizer";
import { replayGainScale, type ReplayGainSettings } from "../lib/replayGain";
import type { RepeatMode, SongSummary } from "../types";

type PersistedPlayback = {
  queue: SongSummary[];
  index: number;
  position: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  contextLabel?: string;
  contextAlbumId?: string;
  contextKey?: string;
  manualQueueCount?: number;
  /// The playing list in its own order. `queue` is the play order, which
  /// shuffle and drags rearrange; turning shuffle off restores from this.
  context?: SongSummary[];
};

export type PlaybackOptions = {
  shuffleMode?: "fewerRepeats" | "random";
  crossfadeSeconds: number;
  equalizer?: EqualizerSettings;
  replayGain?: ReplayGainSettings;
  gapless: boolean;
  autoplay: boolean;
  onQueueExhausted?: (last: SongSummary) => void;
  /// Where the OS media keys go while this player mirrors another device.
  /// Without it they would act on audio elements that hold nothing.
  onMirrorAction?: (action: "play" | "pause" | "next" | "previous" | "seek", value?: number) => void;
  onPlaybackTime?: (position: number, duration: number) => void;
  sleepTimerMode?: "endOfTrack" | "duration";
  onSleepEnded?: () => void;
};

/// Another Splynt device's playback, shown here without playing it. See
/// `mirrorQueue`.
export type MirrorState = {
  isPlaying: boolean;
  position: number;
  duration: number;
  shuffle?: boolean;
  repeat?: RepeatMode;
  volume?: number;
  /// When `position` was true, for reading the playhead between updates.
  at: number;
};

/// Set on a controller that drives another device instead of local audio.
/// The player UI reads it to name the device and to disable what that device
/// cannot be told to do.
export type RemoteControl = {
  id: string;
  name: string;
  platform?: string;
  /// False for a v1 peer: no shuffle, repeat, volume or queue editing.
  controls: boolean;
};

const STORAGE_KEY = "splice.playback.v2";
const FADE_TICK_MS = 50;
/// How long the active element may say it is playing without moving before
/// the song is reloaded where it stopped. A stream that stops sending bytes
/// fires no `error`, so without this the bar claimed playback over silence
/// until someone chose the song again.
const STALL_RELOAD_MS = 8_000;

/// The element's own account of itself, for the log. `play()` rejections and
/// stalls carry no detail of their own.
function describeMedia(element: HTMLMediaElement) {
  const time = Number.isFinite(element.currentTime) ? element.currentTime.toFixed(1) : "?";
  return `error=${element.error?.code ?? "none"} network=${element.networkState} ready=${element.readyState} t=${time} paused=${element.paused}`;
}

function readPersisted(storageKey: string): PersistedPlayback {
  try {
    // Migrate the single-profile v2 key once; all subsequent recovery is
    // isolated to the signed-in server/account.
    const parsed = JSON.parse(localStorage.getItem(storageKey) ?? localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<PersistedPlayback>;
    let queue = Array.isArray(parsed.queue) ? parsed.queue.slice(0, 1000) : [];
    const index = queue.length ? Math.min(Math.max(0, Number(parsed.index) || 0), queue.length - 1) : -1;
    const shuffle = Boolean(parsed.shuffle);
    const manualQueueCount = Math.max(0, Math.min(queue.length, Number(parsed.manualQueueCount) || 0));
    const context = Array.isArray(parsed.context) ? parsed.context.slice(0, 1000) : queue;
    // A session saved before shuffle reordered the queue kept the list's own
    // order and shuffled only the choice of next index. Shuffle what is still
    // upcoming once, so the restored queue is the order that will play.
    if (shuffle && !Array.isArray(parsed.context) && index >= 0) {
      const contextStart = index + 1 + manualQueueCount;
      queue = [...queue.slice(0, contextStart), ...shuffledSongs(queue.slice(contextStart))];
    }
    return {
      queue,
      index,
      position: Math.max(0, Number(parsed.position) || 0),
      volume: Math.max(0, Math.min(1, Number(parsed.volume ?? 0.8))),
      shuffle,
      repeat: parsed.repeat === "all" || parsed.repeat === "one" ? parsed.repeat : "off",
      contextLabel: parsed.contextLabel,
      contextAlbumId: typeof parsed.contextAlbumId === "string" ? parsed.contextAlbumId : undefined,
      contextKey: typeof parsed.contextKey === "string" ? parsed.contextKey : undefined,
      manualQueueCount,
      context,
    };
  } catch {
    return { queue: [], index: -1, position: 0, volume: 0.8, shuffle: false, repeat: "off" };
  }
}

function shuffle<T>(items: T[]) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [items[index], items[swap]] = [items[swap], items[index]];
  }
  return items;
}

/// "Fewer repeats" is the iOS default: everything not played recently comes
/// first, each half shuffled, so a long queue stops replaying the same corner.
function shuffledIndexes(length: number, current: number, staleAt?: (index: number) => boolean) {
  const tail = Array.from({ length }, (_, index) => index).filter((index) => index !== current);
  const ordered = staleAt
    ? [...shuffle(tail.filter((index) => !staleAt(index))), ...shuffle(tail.filter(staleAt))]
    : shuffle(tail);
  return current >= 0 ? [current, ...ordered] : ordered;
}

function shuffledSongs(songs: SongSummary[], staleAt?: (song: SongSummary) => boolean) {
  return shuffledIndexes(songs.length, -1, staleAt && ((index) => staleAt(songs[index]))).map((index) => songs[index]);
}

/// Re-shuffles upcoming context songs while keeping songs added by hand in place.
/// Replicates iOS UpcomingQueueReshuffle.
function reshuffleUpcomingSongs(upcoming: SongSummary[], recent: Set<string> = new Set()) {
  if (upcoming.length < 2) return upcoming;
  if (new Set(upcoming.map((s) => s.id)).size <= 1) return upcoming;

  function shufflePartition(items: SongSummary[]) {
    const result = shuffle([...items]);
    if (result.length > 1 && new Set(result.map((s) => s.id)).size > 1 && result.every((item, idx) => item.id === items[idx].id)) {
      result.push(result.shift()!);
    }
    return result;
  }

  const fresh = shufflePartition(upcoming.filter((s) => !recent.has(s.id)));
  const repeated = shufflePartition(upcoming.filter((s) => recent.has(s.id)));
  const combined = [...fresh, ...repeated];

  if (combined.every((s, idx) => s.id === upcoming[idx].id) && new Set(upcoming.map((s) => s.id)).size > 1) {
    for (let i = 0; i < combined.length; i++) {
      combined.push(combined.shift()!);
      if (combined.some((s, idx) => s.id !== upcoming[idx].id)) break;
    }
  }

  return combined;
}

/// Where the play order sits in the list's own order: the current song, or
/// failing that the last song before it that came from the list, so a
/// hand-queued song playing does not lose the place.
function contextAnchor(queue: SongSummary[], index: number, context: SongSummary[]) {
  const positions = new Map<string, number>();
  context.forEach((song, position) => { if (!positions.has(song.id)) positions.set(song.id, position); });
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    const song = queue[cursor];
    const position = song && positions.get(song.id);
    if (position !== undefined) return position;
  }
  return -1;
}

function createElement() {
  if (typeof Audio === "undefined") return undefined;
  const element = new Audio();
  element.preload = "auto";
  // Set before any `src`, and unconditionally rather than only when the
  // equalizer is on: `crossOrigin` only takes effect on requests made after it
  // is assigned, so flipping it later would need a reload mid-track. Splynt's
  // own media proxy answers with `Access-Control-Allow-Origin: *` on both the
  // streamed and the downloaded path, so this changes nothing about what plays.
  // Without it, routing the element through Web Audio yields silence.
  element.crossOrigin = "anonymous";
  return element;
}

const positionListeners = new Set<() => void>();
let currentStorePosition = 0;

function updatePositionStore(pos: number) {
  if (currentStorePosition !== pos) {
    currentStorePosition = pos;
    positionListeners.forEach((fn) => fn());
  }
}

function subscribePosition(callback: () => void) {
  positionListeners.add(callback);
  return () => { positionListeners.delete(callback); };
}

function getPositionSnapshot() {
  return currentStorePosition;
}

export function usePlaybackPosition(): number {
  return useSyncExternalStore(subscribePosition, getPositionSnapshot);
}

export function usePlayback(storageScope = "default", options: PlaybackOptions = { crossfadeSeconds: 0, gapless: true, autoplay: true }) {
  const storageKey = `${STORAGE_KEY}:${encodeURIComponent(storageScope)}`;
  const initialRef = useRef<PersistedPlayback | undefined>(undefined);
  if (!initialRef.current) initialRef.current = readPersisted(storageKey);
  const initial = initialRef.current;

  // Two elements so a natural transition can overlap or butt up against the
  // next track. Manual skips always hard cut on the active element.
  const elementsRef = useRef<Array<HTMLAudioElement | undefined>>([undefined, undefined]);
  const slotSongs = useRef<[SongSummary?, SongSummary?]>([]);
  if (!elementsRef.current[0]) elementsRef.current = [createElement(), createElement()];
  const activeSlot = useRef<0 | 1>(0);
  const audio = useCallback(() => elementsRef.current[activeSlot.current], []);
  const partner = useCallback(() => elementsRef.current[activeSlot.current === 0 ? 1 : 0], []);

  // The equalizer owns both elements, not just the active one: a crossfade has
  // two of them audible at once, and only hearing the filters on one would be
  // worse than not having them at all. The graph itself stays dormant until the
  // curve is doing something, and once it is flat again freshElement below
  // takes each element back off it. See lib/equalizerGraph.ts.
  const equalizerRef = useRef<EqualizerGraph | undefined>(undefined);
  if (!equalizerRef.current) equalizerRef.current = new EqualizerGraph();
  useEffect(() => {
    const graph = equalizerRef.current;
    elementsRef.current.forEach((element) => graph?.register(element));
    return () => graph?.dispose();
  }, []);
  useEffect(() => {
    equalizerRef.current?.apply(options.equalizer ?? flatEqualizer);
  }, [options.equalizer]);

  const [queue, setQueue] = useState<SongSummary[]>(initial.queue);
  const [index, setIndex] = useState(initial.index);
  const [loadToken, setLoadToken] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(initial.queue[initial.index]?.duration ?? 0);
  const [volume, setVolumeState] = useState(initial.volume);
  const [shuffle, setShuffleState] = useState(initial.shuffle);
  const [repeat, setRepeat] = useState<RepeatMode>(initial.repeat);
  const [contextLabel, setContextLabel] = useState(initial.contextLabel ?? "Queue");
  const [manualQueueCount, setManualQueueCount] = useState(initial.manualQueueCount ?? 0);
  const [undoQueue, setUndoQueue] = useState<{ label: string; queue: SongSummary[]; index: number; manualQueueCount: number; context: SongSummary[] }>();
  const [error, setError] = useState<string>();
  // Set once the automatic retry has also failed. Playback stops on the
  // failed song and waits for Retry, Continue or Start Radio, as on iOS.
  const [failed, setFailed] = useState(false);
  /// Set while this player shows another device's playback. Audio stays
  /// untouched: nothing loads, nothing scrobbles, and the elements stay paused.
  const [mirror, setMirror] = useState<MirrorState>();
  const mirrorRef = useRef(mirror);
  mirrorRef.current = mirror;
  const shouldAutoplay = useRef(false);
  /// Whether this app asked for sound. `shouldAutoplay` cannot answer that,
  /// because a pause never clears it. WebKit replays a stale Playing state
  /// when a hidden window comes back, and a paused element moved to its end
  /// fires `ended`, which used to start the next song. Both played music
  /// nobody asked for, so a `play` or `ended` without this is refused.
  const playIntent = useRef(false);
  const pendingPosition = useRef(initial.position);
  const contextRef = useRef<SongSummary[]>(initial.context ?? initial.queue);
  const contextAlbumId = useRef(initial.contextAlbumId);
  const contextKeyRef = useRef(initial.contextKey);
  const [contextKey, setContextKeyState] = useState(initial.contextKey);
  const setContextKey = useCallback((key: string | undefined) => {
    contextKeyRef.current = key;
    setContextKeyState(key);
  }, []);
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const completedTrack = useRef<string | undefined>(undefined);
  const trackStartedAt = useRef(Date.now());
  const publishedSecond = useRef(-1);
  const failures = useRef(new Map<string, number>());
  const recoveryTimer = useRef<number | undefined>(undefined);
  /// Set while the active element waits for data. Splynt Connect sends it as
  /// `buffering`, so a phone following this computer holds its bar still
  /// instead of running ahead and snapping back to the stuck position.
  const [buffering, setBuffering] = useState(false);
  /// Bumped when the active element finishes a seek, so the Now Playing
  /// position below is resent. Position no longer re-renders this hook, and
  /// macOS projects the scrubber from the last state it was given.
  const [seekRevision, setSeekRevision] = useState(0);
  const bufferingRef = useRef(false);
  const stallTimer = useRef<number | undefined>(undefined);
  const current = queue[index];
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const indexRef = useRef(index);
  indexRef.current = index;
  const positionRef = useRef(initial.position);
  if (!mirrorRef.current && currentStorePosition !== positionRef.current) {
    currentStorePosition = positionRef.current;
  }
  const positionNow = useCallback(() => {
    const shown = mirrorRef.current;
    if (shown) {
      if (!shown.isPlaying) return shown.position;
      const moved = shown.position + (Date.now() - shown.at) / 1000;
      return shown.duration > 0 ? Math.min(moved, shown.duration) : moved;
    }
    const element = audio();
    if (element && element.readyState > 0 && Number.isFinite(element.currentTime)) {
      return Math.max(0, element.currentTime);
    }
    // Mid-load the element has no meaningful time yet; the last published
    // anchor is closer to the truth than zero.
    return positionRef.current;
  }, [audio]);
  const manualQueueCountRef = useRef(manualQueueCount);
  manualQueueCountRef.current = manualQueueCount;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Which way the last track change moved through the queue. The UI reads this
  // to decide whether the outgoing track leaves to the left or the right; it is
  // a ref because every write is immediately followed by the `setIndex` that
  // re-renders, and shuffle makes the raw index delta meaningless.
  const skipDirection = useRef<1 | -1>(1);

  const preloaded = useRef<{ index: number; songId: string } | undefined>(undefined);
  const fade = useRef<{ timer: number; progress: number } | undefined>(undefined);
  const sleepFadeTimer = useRef<number | undefined>(undefined);
  // Scales every slot while a sleep timer fades playback out.
  const sleepFadeLevel = useRef(1);
  const rateTimer = useRef<number | undefined>(undefined);
  // True only while a transition is stopping the outgoing element, so its
  // "pause" event is not mistaken for the user pausing playback.
  const adopting = useRef(false);
  // Set when audio for an index is already playing on an element, so the load
  // effect leaves it alone instead of restarting it from the network.
  const alreadyPlaying = useRef<number | undefined>(undefined);

  const recentlyPlayed = useRef<string[]>([]);
  const notePlayed = useCallback((song?: SongSummary) => {
    if (!song) return;
    recentlyPlayed.current = [song.id, ...recentlyPlayed.current.filter((id) => id !== song.id)].slice(0, 200);
  }, []);
  const shuffleSongs = useCallback((songs: SongSummary[]) => {
    if (optionsRef.current.shuffleMode === "random") return shuffledSongs(songs);
    const stale = new Set(recentlyPlayed.current);
    return shuffledSongs(songs, (song) => stale.has(song.id));
  }, []);

  // Shuffle reorders `queue` itself, so the queue is always the play order and
  // the next track is simply the next row.
  const nextIndex = useCallback((direction: 1 | -1) => {
    if (!queue.length) return -1;
    const candidate = index + direction;
    if (candidate >= 0 && candidate < queue.length) return candidate;
    return repeat === "all" ? (candidate < 0 ? queue.length - 1 : 0) : -1;
  }, [index, queue, repeat]);

  const nextIndexRef = useRef(nextIndex);
  nextIndexRef.current = nextIndex;

  const setSlotVolume = useCallback((slot: 0 | 1, fraction: number) => {
    const element = elementsRef.current[slot];
    if (!element) return;
    const albumId = shuffleRef.current ? undefined : contextAlbumId.current;
    // ReplayGain stays on the media element's volume path. Each fade leg
    // uses its own track's gain while the slider keeps the user's volume.
    const scale = replayGainScale(slotSongs.current[slot], optionsRef.current.replayGain, albumId);
    element.volume = volumeRef.current * scale * fraction * sleepFadeLevel.current;
  }, []);

  const applyVolume = useCallback(() => {
    const progress = fade.current?.progress ?? 0;
    setSlotVolume(activeSlot.current, 1 - progress);
    setSlotVolume(activeSlot.current === 0 ? 1 : 0, progress);
  }, [setSlotVolume]);

  useEffect(() => {
    applyVolume();
  }, [applyVolume, options.replayGain, shuffle]);

  const clearFade = useCallback(() => {
    if (!fade.current) return;
    window.clearInterval(fade.current.timer);
    fade.current = undefined;
  }, []);

  const cancelFade = useCallback(() => {
    if (!fade.current) return;
    clearFade();
    partner()?.pause();
    applyVolume();
  }, [applyVolume, clearFade, partner]);

  const cancelSleepFade = useCallback(() => {
    if (sleepFadeTimer.current !== undefined) {
      window.clearInterval(sleepFadeTimer.current);
      sleepFadeTimer.current = undefined;
    }
    if (sleepFadeLevel.current !== 1) {
      sleepFadeLevel.current = 1;
      applyVolume();
    }
  }, [applyVolume]);

  const stopWithFade = useCallback((fadeSeconds = 5) => {
    const element = audio();
    playIntent.current = false;
    if (!element || !isPlaying) {
      if (element) element.pause();
      cancelSleepFade();
      setIsPlaying(false);
      optionsRef.current.onSleepEnded?.();
      return;
    }
    if (sleepFadeTimer.current !== undefined) {
      window.clearInterval(sleepFadeTimer.current);
      sleepFadeTimer.current = undefined;
    }
    const startedAt = Date.now();
    const durationMs = Math.max(100, fadeSeconds * 1000);
    sleepFadeTimer.current = window.setInterval(() => {
      const ratio = Math.min(1, (Date.now() - startedAt) / durationMs);
      sleepFadeLevel.current = 1 - ratio;
      applyVolume();
      if (ratio >= 1) {
        element.pause();
        cancelSleepFade();
        setIsPlaying(false);
        optionsRef.current.onSleepEnded?.();
      }
    }, FADE_TICK_MS);
  }, [applyVolume, audio, cancelSleepFade, isPlaying]);

  // A new track or a changed sleep mode starts from full level again.
  useEffect(() => {
    if (sleepFadeTimer.current === undefined && sleepFadeLevel.current !== 1) {
      sleepFadeLevel.current = 1;
      applyVolume();
    }
  }, [applyVolume, current?.id, options.sleepTimerMode]);

  /// Stops whatever the idle element was holding. Every manual transition goes
  /// through here so a skip is a hard cut, never a fade.
  const releasePartner = useCallback(() => {
    cancelFade();
    cancelSleepFade();
    const idle = partner();
    if (idle) {
      idle.pause();
      idle.removeAttribute("src");
      idle.load();
    }
    slotSongs.current[activeSlot.current === 0 ? 1 : 0] = undefined;
    preloaded.current = undefined;
  }, [cancelFade, cancelSleepFade, partner]);

  const submitScrobble = useCallback((song?: SongSummary) => {
    if (!song || completedTrack.current === song.id) return;
    completedTrack.current = song.id;
    void invoke("scrobble", { id: song.id, submission: true, time: trackStartedAt.current }).catch(() => undefined);
  }, []);

  /// Hands playback to the element that already holds the next track. Used by
  /// both the gapless join and the end of a crossfade.
  const adoptPartner = useCallback((targetIndex: number) => {
    clearFade();
    const outgoing = audio();
    submitScrobble(queueRef.current[indexRef.current]);
    if (outgoing) {
      adopting.current = true;
      outgoing.pause();
      adopting.current = false;
      outgoing.removeAttribute("src");
      outgoing.load();
    }
    slotSongs.current[activeSlot.current] = undefined;
    activeSlot.current = activeSlot.current === 0 ? 1 : 0;
    applyVolume();
    const incoming = audio();
    if (incoming) {
      setIsPlaying(!incoming.paused);
    }
    preloaded.current = undefined;
    completedTrack.current = undefined;
    trackStartedAt.current = Date.now();
    publishedSecond.current = -1;
    pendingPosition.current = 0;
    alreadyPlaying.current = targetIndex;
    shouldAutoplay.current = true;
    playIntent.current = true;
    skipDirection.current = 1;
    notePlayed(queueRef.current[targetIndex]);
    positionRef.current = 0;
    updatePositionStore(0);
    setDuration(queueRef.current[targetIndex]?.duration ?? 0);
    if (manualQueueCountRef.current > 0) setManualQueueCount((count) => Math.max(0, count - 1));
    setIndex(targetIndex);
    const song = queueRef.current[targetIndex];
    if (song) void invoke("scrobble", { id: song.id, submission: false }).catch(() => undefined);
  }, [applyVolume, audio, clearFade, notePlayed, submitScrobble]);

  const advance = useCallback((direction: 1 | -1) => {
    const candidate = nextIndexRef.current(direction);
    if (candidate < 0) {
      playIntent.current = false;
      audio()?.pause();
      releasePartner();
      setIsPlaying(false);
      const last = queueRef.current[indexRef.current];
      if (direction === 1 && optionsRef.current.autoplay && last) optionsRef.current.onQueueExhausted?.(last);
      return;
    }
    releasePartner();
    shouldAutoplay.current = true;
    playIntent.current = true;
    skipDirection.current = direction;
    pendingPosition.current = 0;
    if (direction === 1 && manualQueueCountRef.current > 0) {
      setManualQueueCount((count) => Math.max(0, count - 1));
    }
    setIndex(candidate);
    setLoadToken((value) => value + 1);
  }, [audio, releasePartner]);

  const advanceRef = useRef(advance);
  advanceRef.current = advance;
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;
  const currentRef = useRef(current);
  currentRef.current = current;
  const persistedRef = useRef<PersistedPlayback>(initial);
  persistedRef.current = { queue, index, position: Math.floor(positionRef.current), volume, shuffle, repeat, contextLabel, contextAlbumId: contextAlbumId.current, contextKey: contextKeyRef.current, manualQueueCount, context: contextRef.current };

  /// One automatic retry from where the song stopped, then a halt with the
  /// recovery actions on screen. Skipping on by itself hid the failure and
  /// could run through a whole queue of songs the server would not play.
  const recoverPlayback = useCallback((message: string) => {
    const track = currentRef.current;
    if (!track || recoveryTimer.current !== undefined) return;
    const element = audio();
    const at = element?.currentTime ?? persistedRef.current.position;
    const total = track.duration || (element && Number.isFinite(element.duration) ? element.duration : 0);
    // This close to the end, retrying replays the tail and ends again at
    // once. Moving on sounds the same as the song finishing.
    if (total > 0 && total - at <= 1.5) {
      advanceRef.current(1);
      return;
    }
    const count = (failures.current.get(track.id) ?? 0) + 1;
    failures.current.set(track.id, count);
    pendingPosition.current = at;
    if (count <= 1) {
      setError(`${message} Retrying…`);
      recoveryTimer.current = window.setTimeout(() => {
        recoveryTimer.current = undefined;
        shouldAutoplay.current = true;
        playIntent.current = true;
        setLoadToken((value) => value + 1);
      }, 800);
      return;
    }
    playIntent.current = false;
    element?.pause();
    setIsPlaying(false);
    setError(message);
    setFailed(true);
  }, [audio]);

  const beginCrossfade = useCallback((seconds: number, targetIndex: number) => {
    const incoming = partner();
    if (!audio() || !incoming || fade.current) return;
    const startedAt = performance.now();
    const transition = {
      progress: 0,
      timer: window.setInterval(() => {
        transition.progress = Math.min(1, (performance.now() - startedAt) / (seconds * 1000));
        if (transition.progress >= 1) adoptPartner(targetIndex);
        else applyVolume();
      }, FADE_TICK_MS),
    };
    fade.current = transition;
    applyVolume();
    incoming.currentTime = 0;
    void incoming.play().catch(() => {
      if (fade.current === transition) releasePartner();
    });
  }, [adoptPartner, applyVolume, audio, partner, releasePartner]);

  // Listeners live on both elements; everything but the active one is ignored,
  // so a crossfade partner cannot drive shell state while it ramps up. Binding
  // is a function rather than effect body so freshElement can move them onto
  // a replacement element synchronously, with no window for a missed event.
  const unbinders = useRef(new Map<HTMLAudioElement, () => void>());
  const bindElement = useCallback((element: HTMLAudioElement) => {
    const isActive = (target: HTMLAudioElement) => target === elementsRef.current[activeSlot.current];
    const onTime = () => {
      if (!isActive(element)) return;
      const seconds = Math.floor(element.currentTime || 0);
      if (seconds !== publishedSecond.current) {
        publishedSecond.current = seconds;
        const currentSeconds = element.currentTime || 0;
        positionRef.current = currentSeconds;
        updatePositionStore(currentSeconds);
        persistedRef.current.position = seconds;
        optionsRef.current.onPlaybackTime?.(currentSeconds, element.duration || 0);
      }
      if (optionsRef.current.sleepTimerMode === "endOfTrack") {
        const total = Number.isFinite(element.duration) ? element.duration : 0;
        if (total > 10) {
          const remaining = total - element.currentTime;
          if (remaining > 0 && remaining <= 5) {
            sleepFadeLevel.current = Math.max(0, Math.min(1, remaining / 5));
            applyVolume();
          }
        }
      }
      const crossfade = optionsRef.current.crossfadeSeconds;
      if (crossfade <= 0 || element.paused || fade.current || sleepFadeTimer.current !== undefined || repeatRef.current === "one" || optionsRef.current.sleepTimerMode === "endOfTrack") return;
      const total = Number.isFinite(element.duration) ? element.duration : 0;
      if (!total) return;
      const remaining = total - element.currentTime;
      if (remaining > crossfade || remaining <= 0) return;
      const target = nextIndexRef.current(1);
      if (target < 0 || preloaded.current?.index !== target) return;
      beginCrossfade(Math.min(crossfade, remaining), target);
    };
    const onDuration = () => {
      if (!isActive(element)) return;
      setDuration(Number.isFinite(element.duration) ? element.duration : currentRef.current?.duration ?? 0);
    };
    const clearStall = () => {
      if (stallTimer.current !== undefined) {
        window.clearTimeout(stallTimer.current);
        stallTimer.current = undefined;
      }
      if (bufferingRef.current) {
        bufferingRef.current = false;
        setBuffering(false);
      }
    };
    // `waiting` means the element has run out of data, so it marks the
    // player as buffering. `stalled` only means the network went quiet,
    // which a full buffer can ride out, so it starts the check without
    // claiming buffering. Either way the timer only exists while something
    // is wrong.
    const onStarved = (event: Event) => {
      if (!isActive(element) || element.paused) return;
      if (event.type === "waiting" && !bufferingRef.current) {
        bufferingRef.current = true;
        setBuffering(true);
      }
      if (event.type === "stalled") console.warn(`playback stalled · ${describeMedia(element)}`);
      if (stallTimer.current !== undefined) return;
      const startedAt = element.currentTime;
      // A skip loads the next song into this same element, so the check is
      // tied to the song that stalled, not to the element.
      const trackId = currentRef.current?.id;
      stallTimer.current = window.setTimeout(() => {
        stallTimer.current = undefined;
        if (!isActive(element) || element.paused || currentRef.current?.id !== trackId) return;
        if (element.currentTime > startedAt + 0.5) return;
        console.warn(`playback stuck ${STALL_RELOAD_MS / 1000} s, reloading · ${describeMedia(element)}`);
        clearStall();
        recoverPlayback("The stream stopped.");
      }, STALL_RELOAD_MS);
    };
    const onPlay = () => {
      // A crossfade plays the idle element on purpose, with `fade` set.
      if (!playIntent.current && (isActive(element) || !fade.current)) {
        console.warn(`playback_unrequested_blocked · ${describeMedia(element)}`);
        element.pause();
        return;
      }
      if (!isActive(element)) return;
      setIsPlaying(true);
    };
    const onSeeked = () => {
      if (isActive(element)) setSeekRevision((value) => value + 1);
    };
    // A retry only counts as recovered once audio actually flows. Clearing
    // the failure count on `play` let a song that never produced sound
    // retry forever, eight seconds at a time.
    const onPlaying = () => {
      if (!isActive(element)) return;
      clearStall();
      if (currentRef.current) failures.current.delete(currentRef.current.id);
    };
    const onPause = () => {
      if (!isActive(element) || adopting.current || element.ended) return;
      cancelFade();
      clearStall();
      setIsPlaying(false);
    };
    const onError = () => {
      if (!isActive(element)) {
        if (preloaded.current) releasePartner();
        return;
      }
      cancelFade();
      console.warn(`playback error · ${describeMedia(element)}`);
      clearStall();
      recoverPlayback("This track could not be played.");
    };
    const onEnded = () => {
      if (!isActive(element)) return;
      if (!playIntent.current) {
        console.warn(`playback_unrequested_ended · ${describeMedia(element)}`);
        return;
      }
      if (optionsRef.current.sleepTimerMode === "endOfTrack" || sleepFadeTimer.current !== undefined) {
        submitScrobble(currentRef.current);
        completedTrack.current = undefined;
        playIntent.current = false;
        element.pause();
        cancelSleepFade();
        setIsPlaying(false);
        optionsRef.current.onSleepEnded?.();
        return;
      }
      if (repeatRef.current === "one") {
        submitScrobble(currentRef.current);
        completedTrack.current = undefined;
        trackStartedAt.current = Date.now();
        element.currentTime = 0;
        void element.play();
        return;
      }
      const target = nextIndexRef.current(1);
      if (target >= 0 && preloaded.current?.index === target) {
        if (fade.current) {
          adoptPartner(target);
          return;
        }
        const incoming = partner();
        if (optionsRef.current.gapless && incoming) {
          setSlotVolume(activeSlot.current === 0 ? 1 : 0, 1);
          incoming.currentTime = 0;
          void incoming.play().catch(() => undefined);
          adoptPartner(target);
          return;
        }
      }
      submitScrobble(currentRef.current);
      advanceRef.current(1);
    };
    element.addEventListener("timeupdate", onTime);
    element.addEventListener("durationchange", onDuration);
    element.addEventListener("loadedmetadata", onDuration);
    element.addEventListener("play", onPlay);
    element.addEventListener("playing", onPlaying);
    element.addEventListener("seeked", onSeeked);
    element.addEventListener("waiting", onStarved);
    element.addEventListener("stalled", onStarved);
    element.addEventListener("pause", onPause);
    element.addEventListener("error", onError);
    element.addEventListener("ended", onEnded);
    return () => {
      element.removeEventListener("timeupdate", onTime);
      element.removeEventListener("durationchange", onDuration);
      element.removeEventListener("loadedmetadata", onDuration);
      element.removeEventListener("play", onPlay);
      element.removeEventListener("playing", onPlaying);
      element.removeEventListener("seeked", onSeeked);
      element.removeEventListener("waiting", onStarved);
      element.removeEventListener("stalled", onStarved);
      element.removeEventListener("pause", onPause);
      element.removeEventListener("error", onError);
      element.removeEventListener("ended", onEnded);
    };
  }, [adoptPartner, applyVolume, beginCrossfade, cancelFade, cancelSleepFade, partner, recoverPlayback, releasePartner, setSlotVolume, submitScrobble]);

  useEffect(() => {
    const unbind = unbinders.current;
    for (const element of elementsRef.current) {
      if (!element) continue;
      unbind.set(element, bindElement(element));
    }
    return () => {
      unbind.forEach((dispose) => dispose());
      unbind.clear();
    };
  }, [bindElement]);

  /// The element for `slot`, swapped for a fresh one first if the equalizer
  /// left it routed through Web Audio and is now off. Only called where the
  /// element is about to take a new `src` anyway, so the swap has no seam to
  /// hear. A gapless or crossfading listener never hits a hard load, which is
  /// why the preload path calls this too: both elements are back on the plain
  /// path within two tracks either way.
  const freshElement = useCallback((slot: 0 | 1) => {
    const old = elementsRef.current[slot];
    const graph = equalizerRef.current;
    if (!old || !graph?.shouldReplace(old)) return old;
    const fresh = createElement();
    if (!fresh) return old;
    // Pause while still bound, so a playing element reports the pause the
    // same way an in-place reload would.
    old.pause();
    unbinders.current.get(old)?.();
    unbinders.current.delete(old);
    old.removeAttribute("src");
    old.load();
    elementsRef.current[slot] = fresh;
    unbinders.current.set(fresh, bindElement(fresh));
    graph.replace(old, fresh);
    return fresh;
  }, [bindElement]);

  useEffect(() => {
    if (!audio() || !current || mirrorRef.current) return;
    if (alreadyPlaying.current === index) {
      alreadyPlaying.current = undefined;
      // The audio for this index is the element we just adopted, or the song
      // a handoff started. A handoff swaps in its full queue a moment later,
      // and if the queue arrived before the stream URL, this re-run cancelled
      // the load still in flight. Nothing played, and pressing play then
      // reloaded the song from 0:00. So skip only when the element holds it.
      if (slotSongs.current[activeSlot.current]?.id === current.id) {
        setError(undefined);
        return;
      }
    }
    const slot = activeSlot.current;
    const element = freshElement(slot);
    if (!element) return;
    let active = true;
    if (recoveryTimer.current !== undefined) {
      window.clearTimeout(recoveryTimer.current);
      recoveryTimer.current = undefined;
    }
    setError(undefined);
    setFailed(false);
    completedTrack.current = undefined;
    publishedSecond.current = -1;
    positionRef.current = pendingPosition.current;
    updatePositionStore(pendingPosition.current);
    setDuration(current.duration ?? 0);
    invoke<string>("media_url", { kind: "stream", id: current.id })
      .then(async (url) => {
        if (!active) return;
        slotSongs.current[slot] = current;
        applyVolume();
        element.src = url;
        const startPosition = pendingPosition.current;
        if (startPosition > 0) {
          element.addEventListener("loadedmetadata", () => {
            // A second short of the end at most. At the end itself a paused
            // element fires `ended` at once.
            element.currentTime = Math.min(startPosition, Number.isFinite(element.duration) ? Math.max(0, element.duration - 1) : startPosition);
            positionRef.current = element.currentTime;
            updatePositionStore(element.currentTime);
          }, { once: true });
        }
        element.load();
        trackStartedAt.current = Date.now();
        notePlayed(current);
        void invoke("scrobble", { id: current.id, submission: false }).catch(() => undefined);
        if (shouldAutoplay.current) await element.play();
      })
      .catch((reason) => {
        if (active) recoverPlayback(typeof reason === "string" ? reason : "Could not prepare this track.");
      });
    return () => { active = false };
  }, [applyVolume, audio, current?.id, freshElement, index, loadToken, notePlayed, recoverPlayback]);

  const mirroring = mirror !== undefined;

  // Stage the next track on the idle element. This is what makes the join
  // gapless and what a crossfade ramps into.
  useEffect(() => {
    if (mirroring || (!options.gapless && options.crossfadeSeconds <= 0)) {
      if (preloaded.current || fade.current) releasePartner();
      return;
    }
    const target = nextIndex(1);
    const song = target >= 0 ? queue[target] : undefined;
    if (!song || repeat === "one") {
      if (preloaded.current || fade.current) releasePartner();
      return;
    }
    if (preloaded.current?.index === target && preloaded.current.songId === song.id) return;
    if (preloaded.current || fade.current) releasePartner();
    let active = true;
    void invoke<string>("media_url", { kind: "stream", id: song.id })
      .then((url) => {
        if (!active) return;
        const slot = activeSlot.current === 0 ? 1 : 0;
        const idle = freshElement(slot);
        if (!idle) return;
        slotSongs.current[slot] = song;
        idle.volume = 0;
        idle.src = url;
        idle.load();
        preloaded.current = { index: target, songId: song.id };
      })
      .catch(() => undefined);
    return () => { active = false };
  }, [freshElement, index, mirroring, nextIndex, options.crossfadeSeconds, options.gapless, queue, releasePartner, repeat]);

  const lastCheckpoint = useRef<{ key: string; snapshot: PersistedPlayback } | undefined>(undefined);
  const persist = useCallback(() => {
    persistedRef.current.position = Math.floor(positionNow());
    const snapshot = persistedRef.current;
    const previous = lastCheckpoint.current;
    // Queue and context edits replace their arrays. Compare references and
    // scalar values before serializing a potentially thousand-song queue.
    if (previous?.key === storageKey && Object.entries(snapshot).every(
      ([key, value]) => Object.is(value, previous.snapshot[key as keyof PersistedPlayback]),
    )) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(snapshot));
      localStorage.removeItem(STORAGE_KEY);
      lastCheckpoint.current = { key: storageKey, snapshot: { ...snapshot } };
    } catch {
      // Keep the previous checkpoint so the next save can retry.
    }
  }, [positionNow, storageKey]);

  useEffect(() => {
    const timeout = window.setTimeout(persist, 250);
    return () => window.clearTimeout(timeout);
  }, [contextLabel, index, manualQueueCount, queue, repeat, shuffle, persist, volume]);

  useEffect(() => {
    // Only advancing local playback needs periodic checkpoints. Pausing
    // saves immediately; queue and settings edits use the debounce above.
    if (!isPlaying || mirroring) {
      persist();
      return;
    }
    const interval = window.setInterval(persist, 5_000);
    return () => window.clearInterval(interval);
  }, [isPlaying, mirroring, persist]);

  useEffect(() => {
    window.addEventListener("beforeunload", persist);
    return () => {
      window.removeEventListener("beforeunload", persist);
      persist();
    };
  }, [persist]);

  // The elements are `new Audio()`, never in the document, so unmounting the
  // shell on Sign out or a server switch did not stop them. A switch would
  // have kept the old server's song playing under the new one's library.
  useEffect(() => () => {
    for (const element of elementsRef.current) element?.pause();
  }, []);

  const playQueue = useCallback((songs: SongSummary[], startIndex = 0, autoplay = true, startPosition = 0, label = "Queue", albumId?: string, nextContextKey?: string, initialShuffle?: boolean) => {
    if (!songs.length) return;
    const safeIndex = Math.min(Math.max(0, startIndex), songs.length - 1);
    // Playing here is the end of mirroring anywhere else.
    mirrorRef.current = undefined;
    setMirror(undefined);
    releasePartner();
    alreadyPlaying.current = undefined;
    shouldAutoplay.current = autoplay;
    playIntent.current = autoplay;
    skipDirection.current = 1;
    pendingPosition.current = Math.max(0, startPosition);
    // Replaying the queue already loaded, as a Group Session does to seek
    // into it, keeps its order. A new list starts from the chosen song and,
    // with shuffle on, shuffles the rest behind it.
    let ordered = songs;
    let start = safeIndex;
    if (songs !== queueRef.current) {
      contextRef.current = songs;
      contextAlbumId.current = albumId;
      contextKeyRef.current = nextContextKey;
      setContextKeyState(nextContextKey);
      const shouldShuffle = initialShuffle !== undefined ? initialShuffle : shuffleRef.current;
      if (shouldShuffle !== shuffleRef.current) {
        shuffleRef.current = shouldShuffle;
        setShuffleState(shouldShuffle);
      }
      if (shouldShuffle && songs.length > 1) {
        ordered = [songs[safeIndex], ...shuffleSongs(songs.filter((_, position) => position !== safeIndex))];
        start = 0;
      }
    }
    setQueue(ordered);
    setIndex(start);
    setManualQueueCount(0);
    setUndoQueue(undefined);
    setContextLabel(label);
    setLoadToken((value) => value + 1);
  }, [releasePartner, shuffleSongs]);

  /// Plays a row of the queue without rebuilding it. Rows the playhead passes
  /// become history, and songs added by hand stay next in line.
  const jumpTo = useCallback((target: number) => {
    const items = queueRef.current;
    const at = indexRef.current;
    const count = manualQueueCountRef.current;
    if (target <= at || target >= items.length) return;
    const manual = items.slice(at + 1, at + 1 + count);
    let next: SongSummary[];
    let playhead: number;
    let nextCount: number;
    if (target <= at + count) {
      const picked = target - at - 1;
      next = [...items.slice(0, at + 1), manual[picked], ...manual.filter((_, position) => position !== picked), ...items.slice(at + 1 + count)];
      playhead = at + 1;
      nextCount = count - 1;
    } else {
      next = [...items.slice(0, at + 1), ...items.slice(at + 1 + count, target), items[target], ...manual, ...items.slice(target + 1)];
      playhead = target - count;
      nextCount = count;
    }
    releasePartner();
    alreadyPlaying.current = undefined;
    shouldAutoplay.current = true;
    playIntent.current = true;
    skipDirection.current = 1;
    pendingPosition.current = 0;
    setQueue(next);
    setIndex(playhead);
    setManualQueueCount(nextCount);
    setLoadToken((value) => value + 1);
  }, [releasePartner]);

  /// Tries the failed song again from where it stopped.
  const retry = useCallback(() => {
    const track = currentRef.current;
    if (!track) return;
    failures.current.delete(track.id);
    if (recoveryTimer.current !== undefined) {
      window.clearTimeout(recoveryTimer.current);
      recoveryTimer.current = undefined;
    }
    setFailed(false);
    setError(undefined);
    shouldAutoplay.current = true;
    playIntent.current = true;
    setLoadToken((value) => value + 1);
  }, []);

  const toggle = useCallback(async () => {
    const element = audio();
    if (!element || !current || mirrorRef.current) return;
    if (failed) {
      retry();
      return;
    }
    if (element.paused) {
      shouldAutoplay.current = true;
      playIntent.current = true;
      await element.play().catch((reason: unknown) => {
        const name = reason instanceof DOMException ? reason.name : "Error";
        console.warn(`play() rejected: ${name} · ${describeMedia(element)}`);
        // Only the autoplay policy needs a fresh click. Anything else is the
        // element itself, and reloading the song where it stopped is what
        // choosing it again used to do by hand.
        if (name === "NotAllowedError") setError("Playback was blocked. Choose the track again.");
        else recoverPlayback("This track could not be played.");
      });
    } else {
      playIntent.current = false;
      cancelFade();
      element.pause();
    }
  }, [audio, cancelFade, current, failed, recoverPlayback, retry]);

  const seek = useCallback((seconds: number) => {
    const element = audio();
    if (!element) return;
    cancelFade();
    const target = Math.max(0, Math.min(seconds, duration || seconds));
    element.currentTime = target;
    positionRef.current = target;
    publishedSecond.current = Math.floor(target);
    updatePositionStore(target);
    persistedRef.current.position = Math.floor(target);
    optionsRef.current.onPlaybackTime?.(target, element.duration || duration || 0);
  }, [audio, cancelFade, duration]);

  /// Nudges the audio clock instead of jumping it, for Splynt Connect group
  /// drift correction.
  ///
  /// `preservesPitch` is on by default in both webviews Splynt ships against,
  /// but it is set here anyway: a 2% correction that shifts pitch is a
  /// correction the listener can hear, which is the whole thing this avoids.
  /// The restore has its own deadline because the leader can go quiet
  /// mid-convergence, and a follower left at 98% walks away from the room at
  /// exactly the rate meant to catch it up.
  const convergeRate = useCallback((rate: number, seconds: number) => {
    const element = audio();
    if (!element || element.paused) return;
    if (rateTimer.current !== undefined) window.clearTimeout(rateTimer.current);
    element.preservesPitch = true;
    element.playbackRate = rate;
    rateTimer.current = window.setTimeout(() => {
      rateTimer.current = undefined;
      const current = audio();
      if (current) current.playbackRate = 1;
    }, Math.max(0, seconds) * 1000);
  }, [audio]);

  /// Returns to normal speed. Safe when nothing is converging.
  const endConvergence = useCallback(() => {
    if (rateTimer.current !== undefined) {
      window.clearTimeout(rateTimer.current);
      rateTimer.current = undefined;
    }
    const element = audio();
    if (element && element.playbackRate !== 1) element.playbackRate = 1;
  }, [audio]);

  const setVolume = useCallback((value: number) => {
    const safe = Math.max(0, Math.min(1, value));
    volumeRef.current = safe;
    applyVolume();
    setVolumeState(safe);
  }, [applyVolume]);

  /// Like iOS, shuffle acts on what is already queued. On shuffles the whole
  /// list, songs above the current one too, into the rows behind the songs
  /// added by hand. Off puts the list back in its own order from where the
  /// current song sits in it. The current song never moves or restarts.
  const setShuffle = useCallback((value: boolean | ((current: boolean) => boolean)) => {
    const was = shuffleRef.current;
    const on = typeof value === "function" ? value(was) : value;
    if (on === was) return;
    shuffleRef.current = on;
    setShuffleState(on);
    const items = queueRef.current;
    const at = indexRef.current;
    const playing = items[at];
    if (!playing) return;
    const context = contextRef.current;
    const anchor = contextAnchor(items, at, context);
    let upcoming: SongSummary[];
    if (on) {
      upcoming = shuffleSongs(context.filter((_, position) => position !== anchor));
    } else {
      if (anchor < 0) return;
      upcoming = context.slice(anchor + 1);
    }
    setQueue([...items.slice(0, at + 1 + manualQueueCountRef.current), ...upcoming]);
    preloaded.current = undefined;
  }, [shuffleSongs]);

  const cycleRepeat = useCallback(() => setRepeat((value) => value === "off" ? "all" : value === "all" ? "one" : "off"), []);
  /// An absolute mode, for a Splynt Connect controller.
  const setRepeatMode = useCallback((mode: RepeatMode) => setRepeat(mode), []);
  const recordUndo = useCallback((label: string) => {
    setUndoQueue({
      label,
      queue: queueRef.current,
      index: indexRef.current,
      manualQueueCount: manualQueueCountRef.current,
      context: contextRef.current,
    });
  }, []);
  const enqueue = useCallback((song: SongSummary) => {
    recordUndo(`Added ${song.title} to the queue`);
    const target = Math.max(0, indexRef.current + manualQueueCountRef.current + 1);
    setQueue((items) => [...items.slice(0, target), song, ...items.slice(target)]);
    setManualQueueCount((count) => count + 1);
  }, [recordUndo]);
  const playNext = useCallback((song: SongSummary) => {
    recordUndo(`Added ${song.title} next`);
    setQueue((items) => {
      const target = Math.max(0, indexRef.current + 1);
      return [...items.slice(0, target), song, ...items.slice(target)];
    });
    setManualQueueCount((count) => count + 1);
  }, [recordUndo]);
  const removeQueueItem = useCallback((target: number) => {
    if (target === index) return;
    const removed = queueRef.current[target];
    recordUndo(removed ? `Removed ${removed.title}` : "Changed the queue");
    if (target > index && target <= index + manualQueueCountRef.current) {
      setManualQueueCount((count) => Math.max(0, count - 1));
    }
    setQueue((items) => items.filter((_, itemIndex) => itemIndex !== target));
    if (target < index) setIndex((value) => value - 1);
    preloaded.current = undefined;
  }, [index, recordUndo]);
  /// Moves an upcoming row anywhere in Up Next, as iOS does. `to` is the
  /// row's index after the move, and where it lands decides its kind: above
  /// the line it counts as added by hand, below it as part of the list. A row
  /// dropped exactly on the line keeps the kind it had.
  const moveQueueItem = useCallback((from: number, to: number) => {
    const items = queueRef.current;
    const at = indexRef.current;
    if (from === to || from <= at || to <= at || from >= items.length || to >= items.length) return;
    const count = manualQueueCountRef.current;
    const fromAdded = from <= at + count;
    const addedAfterRemoval = fromAdded ? count - 1 : count;
    const landing = to - at - 1;
    const toAdded = landing < addedAfterRemoval || (landing === addedAfterRemoval && fromAdded);
    recordUndo("Reordered the queue");
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setQueue(next);
    setManualQueueCount(addedAfterRemoval + (toAdded ? 1 : 0));
    preloaded.current = undefined;
  }, [recordUndo]);
  const clearUpcoming = useCallback(() => {
    if (!current) return;
    recordUndo("Cleared the upcoming queue");
    releasePartner();
    contextRef.current = [current];
    setQueue([current]);
    setIndex(0);
    setManualQueueCount(0);
  }, [current, recordUndo, releasePartner]);
  const clearManualQueue = useCallback(() => {
    const count = manualQueueCountRef.current;
    if (!count) return;
    recordUndo("Cleared the manual queue");
    const start = indexRef.current + 1;
    setQueue((items) => [...items.slice(0, start), ...items.slice(start + count)]);
    setManualQueueCount(0);
    preloaded.current = undefined;
  }, [recordUndo]);
  const reshuffleUpcoming = useCallback(() => {
    const items = queueRef.current;
    const at = indexRef.current;
    const count = manualQueueCountRef.current;
    const start = at + 1 + count;
    if (start < 0 || start >= items.length - 1) return false;
    const upcoming = items.slice(start);
    if (new Set(upcoming.map((s) => s.id)).size <= 1) return false;

    const recent = optionsRef.current.shuffleMode === "random"
      ? new Set<string>()
      : new Set([...recentlyPlayed.current, ...items.slice(0, at + 1).map((s) => s.id)]);

    const shuffled = reshuffleUpcomingSongs(upcoming, recent);
    if (shuffled.every((s, idx) => s.id === upcoming[idx].id)) return false;

    recordUndo("Reshuffled upcoming songs");
    setQueue([...items.slice(0, start), ...shuffled]);
    preloaded.current = undefined;
    return true;
  }, [recordUndo]);
  const undoQueueMutation = useCallback(() => {
    if (!undoQueue) return;
    setQueue(undoQueue.queue);
    setIndex(undoQueue.index);
    setManualQueueCount(undoQueue.manualQueueCount);
    contextRef.current = undoQueue.context;
    setUndoQueue(undefined);
    preloaded.current = undefined;
  }, [undoQueue]);
  /// Keeps the playing element untouched while the surrounding queue is
  /// replaced — used by a Connect handoff once the full track list arrives.
  const replaceQueuePreservingCurrent = useCallback((songs: SongSummary[]) => {
    const active = currentRef.current;
    if (!active || !songs.length) return;
    const activeIndex = songs.findIndex((song) => song.id === active.id);
    if (activeIndex < 0) return;
    // The sender's list is already in the order it plays, so it is taken as
    // given and not reshuffled.
    alreadyPlaying.current = activeIndex;
    contextRef.current = songs;
    setQueue(songs);
    setIndex(activeIndex);
    setManualQueueCount(0);
    preloaded.current = undefined;
  }, []);

  /// Shows another device's queue without playing it.
  ///
  /// A desktop following an iPhone used to keep its own track identity while
  /// borrowing only the phone's play state, so a skip on the phone left the
  /// bar, lyrics, like state and queue all on the old song. Mirroring into
  /// this controller means every one of those follows by reading `current`,
  /// as they already do. The audio elements are paused and left alone, so
  /// following can never make this computer audible.
  const mirrorQueue = useCallback((songs: SongSummary[], startIndex: number, label?: string) => {
    if (!songs.length) return;
    if (!mirrorRef.current) {
      releasePartner();
      playIntent.current = false;
      for (const element of elementsRef.current) element?.pause();
      const entering: MirrorState = { isPlaying: false, position: 0, duration: 0, at: Date.now() };
      mirrorRef.current = entering;
      setMirror(entering);
    }
    const safeIndex = Math.min(Math.max(0, startIndex), songs.length - 1);
    alreadyPlaying.current = undefined;
    setQueue(songs);
    setIndex(safeIndex);
    setManualQueueCount(0);
    setUndoQueue(undefined);
    contextRef.current = songs;
    contextAlbumId.current = undefined;
    if (label !== undefined) setContextLabel(label);
  }, [releasePartner]);

  /// The followed device's clock, play state and modes. Only fields given
  /// change; the rest keep what the last update said.
  const mirrorState = useCallback((state: Partial<Omit<MirrorState, "at">>) => {
    const previous = mirrorRef.current;
    if (!previous) return;
    const next: MirrorState = { ...previous, ...state, at: state.position !== undefined ? Date.now() : previous.at };
    if (state.position === undefined && state.isPlaying !== undefined && state.isPlaying !== previous.isPlaying) {
      // A play state flip keeps the playhead where it had reached.
      next.position = positionNow();
      next.at = Date.now();
    }
    if (next.position !== undefined) {
      positionRef.current = next.position;
      updatePositionStore(next.position);
    }
    mirrorRef.current = next;
    setMirror(next);
  }, [positionNow]);

  /// Stops mirroring and loads the current track here at `position`,
  /// playing only when `play` is true. Used when the listener picks this
  /// computer, and when the followed device leaves the network.
  const endMirror = useCallback(({ play, position }: { play: boolean; position: number }) => {
    if (!mirrorRef.current) return;
    mirrorRef.current = undefined;
    setMirror(undefined);
    alreadyPlaying.current = undefined;
    shouldAutoplay.current = play;
    playIntent.current = play;
    pendingPosition.current = Math.max(0, position);
    positionRef.current = Math.max(0, position);
    updatePositionStore(Math.max(0, position));
    setLoadToken((value) => value + 1);
  }, []);

  /// Whether this player mirrors another device right now, read from the ref
  /// rather than render state. Snapshot handling runs between renders, so
  /// `mirroring` from the last render can be a step behind a `mirrorQueue`
  /// call made a line earlier.
  const isMirroring = useCallback(() => mirrorRef.current !== undefined, []);

  /// Plays a row of the queue, as the Queue panel's rows do: an upcoming row
  /// through `jumpTo`, so songs added by hand stay queued, and an earlier one
  /// by replaying the loaded queue in its own order.
  const skipTo = useCallback((target: number) => {
    if (target > indexRef.current) jumpTo(target);
    else playQueue(queueRef.current, target, true, 0, contextLabel);
  }, [contextLabel, jumpTo, playQueue]);

  /// Appends without disturbing what is playing, which is how autoplay
  /// extends a queue before it runs out. `playFirst` also starts the first
  /// appended song, for a queue that already ended.
  const appendToQueue = useCallback((songs: SongSummary[], playFirst = false) => {
    const items = queueRef.current;
    const known = new Set(items.map((item) => item.id));
    const fresh = songs.filter((song) => !known.has(song.id));
    if (!fresh.length) return;
    const listed = new Set(contextRef.current.map((song) => song.id));
    contextRef.current = [...contextRef.current, ...fresh.filter((song) => !listed.has(song.id))];
    setQueue([...items, ...fresh]);
    preloaded.current = undefined;
    if (!playFirst) return;
    releasePartner();
    alreadyPlaying.current = undefined;
    shouldAutoplay.current = true;
    playIntent.current = true;
    skipDirection.current = 1;
    pendingPosition.current = 0;
    setIndex(items.length);
    setLoadToken((value) => value + 1);
  }, [releasePartner]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    const remote = optionsRef.current.onMirrorAction;
    if (mirroring && remote) {
      session.setActionHandler("play", () => remote("play"));
      session.setActionHandler("pause", () => remote("pause"));
      session.setActionHandler("previoustrack", () => remote("previous"));
      session.setActionHandler("nexttrack", () => remote("next"));
      session.setActionHandler("seekto", (details) => details.seekTime !== undefined && remote("seek", details.seekTime));
    } else {
      session.setActionHandler("play", () => {
        const element = audio();
        if (!element?.paused) return;
        playIntent.current = true;
        void element.play();
      });
      session.setActionHandler("pause", () => {
        playIntent.current = false;
        audio()?.pause();
      });
      session.setActionHandler("previoustrack", () => positionNow() > 4 ? seek(0) : advance(-1));
      session.setActionHandler("nexttrack", () => advance(1));
      session.setActionHandler("seekto", (details) => details.seekTime !== undefined && seek(details.seekTime));
    }
    return () => {
      for (const action of ["play", "pause", "previoustrack", "nexttrack", "seekto"] as MediaSessionAction[]) {
        session.setActionHandler(action, null);
      }
    };
  }, [advance, audio, mirroring, positionNow, seek]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || !current) return;
    let active = true;
    const publish = (artwork?: string) => {
      if (!active) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: current.title,
        artist: current.artist,
        album: current.album,
        artwork: artwork ? [{ src: artwork }] : undefined,
      });
    };
    if (current.coverArt) void invoke<string>("media_url", { kind: "cover", id: current.coverArt })?.then?.(publish).catch(() => publish());
    else publish();
    return () => { active = false };
  }, [current]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const playing = mirror ? mirror.isPlaying : isPlaying;
    navigator.mediaSession.playbackState = current ? (playing ? "playing" : "paused") : "none";
  }, [current, isPlaying, mirror]);

  useEffect(() => {
    const shownDuration = mirror ? mirror.duration : duration;
    const shownPosition = mirror ? mirror.position : positionNow();
    if (!("mediaSession" in navigator) || !current || !Number.isFinite(shownDuration) || shownDuration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: shownDuration,
        playbackRate: mirror ? 1 : audio()?.playbackRate ?? 1,
        position: Math.max(0, Math.min(shownPosition, shownDuration)),
      });
    } catch {
      // Some webviews expose Media Session before position updates are supported.
    }
  }, [audio, current, duration, isPlaying, mirror, positionNow, seekRevision]);

  useEffect(() => () => {
    if (recoveryTimer.current !== undefined) window.clearTimeout(recoveryTimer.current);
    clearFade();
    if (sleepFadeTimer.current !== undefined) window.clearInterval(sleepFadeTimer.current);
    if (rateTimer.current !== undefined) window.clearTimeout(rateTimer.current);
    for (const element of elementsRef.current) {
      if (!element) continue;
      element.pause();
      element.removeAttribute("src");
      element.load();
    }
  }, [clearFade]);

  const canReshuffleUpcoming = useMemo(() => {
    if (mirror) return false;
    const start = index + 1 + manualQueueCount;
    if (start < 0 || start >= queue.length - 1) return false;
    return new Set(queue.slice(start).map((s) => s.id)).size > 1;
  }, [index, manualQueueCount, mirror, queue]);

  const reloadCurrentSourcePreservingPosition = useCallback(() => {
    if (!current) return;
    const pos = positionNow();
    pendingPosition.current = pos;
    shouldAutoplay.current = isPlaying;
    playIntent.current = isPlaying;
    preloaded.current = undefined;
    setLoadToken((token) => token + 1);
  }, [current, isPlaying, positionNow]);

  // While mirroring, the state a listener sees is the followed device's.
  // `rendering` is always this computer's own audio, which is what Splynt
  // Connect publishes and what decides whether this computer may follow.
  return useMemo(() => ({
    current, queue, index,
    isPlaying: mirror ? mirror.isPlaying : isPlaying,
    get position() { return positionNow(); },
    duration: mirror ? mirror.duration || current?.duration || 0 : duration,
    volume: mirror?.volume ?? volume,
    shuffle: mirror?.shuffle ?? shuffle,
    repeat: mirror?.repeat ?? repeat,
    contextLabel, error: mirror ? undefined : error, failed: mirror ? false : failed,
    hasNext: nextIndex(1) >= 0, retry, continueAfterFailure: () => advance(1),
    rendering: !mirror && isPlaying,
    buffering: !mirror && isPlaying && buffering,
    mirroring,
    remote: undefined as RemoteControl | undefined,
    trackDirection: skipDirection.current,
    manualQueueCount, undoQueueLabel: undoQueue?.label,
    canReshuffleUpcoming,
    contextKey, setContextKey,
    playQueue, jumpTo, toggle, next: () => advance(1), previous: () => positionNow() > 4 ? seek(0) : advance(-1),
    seek, setVolume, setShuffle, cycleRepeat, enqueue, playNext, removeQueueItem, moveQueueItem, clearUpcoming, clearManualQueue, undoQueueMutation,
    reshuffleUpcoming,
    replaceQueuePreservingCurrent, appendToQueue, positionNow, convergeRate, endConvergence,
    skipTo, mirrorQueue, mirrorState, endMirror, setRepeatMode, isMirroring, reloadCurrentSourcePreservingPosition,
    stopWithFade, cancelSleepFade,
  }), [advance, appendToQueue, buffering, failed, nextIndex, retry, canReshuffleUpcoming, clearManualQueue, clearUpcoming, contextKey, setContextKey, contextLabel, convergeRate, current, cycleRepeat, duration, endConvergence, endMirror, enqueue, error, index, isMirroring, isPlaying, jumpTo,
    manualQueueCount, mirror, mirrorQueue, mirrorState, mirroring, moveQueueItem, playNext, playQueue, positionNow, queue, reloadCurrentSourcePreservingPosition, removeQueueItem, repeat, replaceQueuePreservingCurrent, reshuffleUpcoming, seek, setShuffle, setVolume,
    setRepeatMode, shuffle, skipTo, toggle, undoQueue, undoQueueMutation, volume, stopWithFade, cancelSleepFade]);
}

export type PlaybackController = ReturnType<typeof usePlayback>;
