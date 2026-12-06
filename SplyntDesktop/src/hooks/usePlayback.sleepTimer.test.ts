import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlayback } from "./usePlayback";
import type { SongSummary } from "../types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((command: string) => {
    if (command === "media_url") return Promise.resolve("splice-media://localhost/audio?id=track");
    return Promise.resolve(undefined);
  }),
}));

const song1: SongSummary = { id: "song-1", title: "Song 1", artist: "Artist 1", album: "Album 1", duration: 180 };
const song2: SongSummary = { id: "song-2", title: "Song 2", artist: "Artist 2", album: "Album 2", duration: 200 };

describe("playback sleep timer", () => {
  let elements: HTMLAudioElement[];

  beforeEach(() => {
    localStorage.clear();
    elements = [];
    vi.stubGlobal("Audio", function () {
      const element = document.createElement("audio");
      elements.push(element);
      return element;
    });
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("stops playback at the end of the current song without advancing when sleepTimerMode is endOfTrack", async () => {
    const onSleepEnded = vi.fn();
    const { result } = renderHook(() =>
      usePlayback("sleep-test", {
        autoplay: true,
        crossfadeSeconds: 0,
        gapless: false,
        onSleepEnded,
        sleepTimerMode: "endOfTrack",
      })
    );

    act(() => {
      result.current.playQueue([song1, song2], 0);
    });

    const active = elements[0];
    expect(active).toBeDefined();

    act(() => {
      active.dispatchEvent(new Event("play"));
    });
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.index).toBe(0);

    // Track finishes naturally
    act(() => {
      active.dispatchEvent(new Event("ended"));
    });

    // Playback must stop, not advance to song2
    expect(active.pause).toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
    expect(result.current.index).toBe(0);
    expect(onSleepEnded).toHaveBeenCalledTimes(1);
  });

  it("bypasses crossfade advance into the next track when sleepTimerMode is endOfTrack", () => {
    const onSleepEnded = vi.fn();
    const { result } = renderHook(() =>
      usePlayback("sleep-test-cf", {
        autoplay: true,
        crossfadeSeconds: 10,
        gapless: false,
        onSleepEnded,
        sleepTimerMode: "endOfTrack",
      })
    );

    act(() => {
      result.current.playQueue([song1, song2], 0);
    });

    const active = elements[0];
    act(() => {
      active.dispatchEvent(new Event("play"));
      Object.defineProperty(active, "duration", { value: 180, configurable: true });
      active.currentTime = 175; // 5 seconds remaining, within 10s crossfade window
      active.dispatchEvent(new Event("timeupdate"));
    });

    // Crossfade must not have adopted or begun crossfading to index 1
    expect(result.current.index).toBe(0);
  });

  it("does not repeat when repeat mode is one and sleepTimerMode is endOfTrack", () => {
    const onSleepEnded = vi.fn();
    const { result } = renderHook(() =>
      usePlayback("sleep-test-repeat", {
        autoplay: true,
        crossfadeSeconds: 0,
        gapless: false,
        onSleepEnded,
        sleepTimerMode: "endOfTrack",
      })
    );

    act(() => {
      result.current.playQueue([song1, song2], 0);
      result.current.setRepeatMode("one");
    });

    const active = elements[0];
    act(() => {
      active.dispatchEvent(new Event("play"));
    });

    active.play = vi.fn().mockResolvedValue(undefined);

    act(() => {
      active.dispatchEvent(new Event("ended"));
    });

    // Must stop and not call play again
    expect(active.pause).toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
    expect(active.play).not.toHaveBeenCalled();
    expect(onSleepEnded).toHaveBeenCalledTimes(1);
  });

  it("fades volume gradually to 0 when stopWithFade is called, pauses, and restores base volume", () => {
    const onSleepEnded = vi.fn();
    const { result } = renderHook(() =>
      usePlayback("sleep-test-fade", {
        autoplay: true,
        crossfadeSeconds: 0,
        gapless: false,
        onSleepEnded,
      })
    );

    act(() => {
      result.current.playQueue([song1], 0);
      result.current.setVolume(0.8);
    });

    const active = elements[0];
    act(() => {
      active.volume = 0.8;
      active.dispatchEvent(new Event("play"));
    });

    expect(result.current.isPlaying).toBe(true);
    vi.mocked(active.pause).mockClear();

    // Call stopWithFade with 5 second duration
    act(() => {
      result.current.stopWithFade(5);
    });

    // Advance 2.5 seconds (halfway)
    act(() => {
      vi.advanceTimersByTime(2500);
    });

    expect(active.volume).toBeLessThan(0.8);
    expect(active.volume).toBeGreaterThan(0.2);
    expect(active.pause).not.toHaveBeenCalled();

    // Advance to completion (another 2.6 seconds)
    act(() => {
      vi.advanceTimersByTime(2600);
    });

    expect(active.pause).toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
    // Base volume must be restored on the element so next playback is not silent
    expect(active.volume).toBe(0.8);
    expect(onSleepEnded).toHaveBeenCalledTimes(1);
  });

  it("restores volume immediately if sleep fade is cancelled mid-fade", () => {
    const onSleepEnded = vi.fn();
    const { result } = renderHook(() =>
      usePlayback("sleep-test-cancel", {
        autoplay: true,
        crossfadeSeconds: 0,
        gapless: false,
        onSleepEnded,
      })
    );

    act(() => {
      result.current.playQueue([song1], 0);
      result.current.setVolume(0.8);
    });

    const active = elements[0];
    act(() => {
      active.volume = 0.8;
      active.dispatchEvent(new Event("play"));
    });
    vi.mocked(active.pause).mockClear();

    act(() => {
      result.current.stopWithFade(5);
    });

    // Advance 2.5 seconds
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(active.volume).toBeLessThan(0.7);

    // Cancel the fade
    act(() => {
      result.current.cancelSleepFade();
    });

    // Volume immediately restored
    expect(active.volume).toBe(0.8);

    // Advance past original fade deadline: element is not paused
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(active.pause).not.toHaveBeenCalled();
    expect(onSleepEnded).not.toHaveBeenCalled();
  });

  it("smoothly fades volume over the last 5 seconds of the track when sleepTimerMode is endOfTrack", () => {
    const onSleepEnded = vi.fn();
    const { result } = renderHook(() =>
      usePlayback("sleep-test-end-fade", {
        autoplay: true,
        crossfadeSeconds: 0,
        gapless: false,
        onSleepEnded,
        sleepTimerMode: "endOfTrack",
      })
    );

    act(() => {
      result.current.playQueue([song1], 0);
      result.current.setVolume(1.0);
    });

    const active = elements[0];
    Object.defineProperty(active, "duration", { value: 180, configurable: true });

    act(() => {
      active.volume = 1.0;
      active.dispatchEvent(new Event("play"));
      active.currentTime = 170; // 10s remaining (before 5s fade window)
      active.dispatchEvent(new Event("timeupdate"));
    });
    expect(active.volume).toBe(1.0);

    act(() => {
      active.currentTime = 177.5; // 2.5s remaining (halfway through 5s fade window)
      active.dispatchEvent(new Event("timeupdate"));
    });
    expect(active.volume).toBeCloseTo(0.5, 1);

    // Song ends
    act(() => {
      active.dispatchEvent(new Event("ended"));
    });

    expect(active.pause).toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
    expect(active.volume).toBe(1.0); // Restored
    expect(onSleepEnded).toHaveBeenCalledTimes(1);
  });
});
