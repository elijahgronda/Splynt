import { invoke } from "@tauri-apps/api/core";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SongSummary } from "../types";
import { usePlayback } from "./usePlayback";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const track = {
  id: "track", title: "Song", artist: "Artist", album: "Album", albumId: "album",
  duration: 100, replayGain: { trackGain: -6, albumGain: -12, trackPeak: 1, albumPeak: 1 },
};
const other = {
  ...track, id: "other", albumId: "other-album",
  replayGain: { trackGain: -20, albumGain: -4 },
};
const settings = { mode: "track" as const, preampDB: 0, preventsClipping: true };
const options = { crossfadeSeconds: 0, gapless: true, autoplay: false };
const localMedia = "http://127.0.0.1/downloaded-audio";
const flush = () => act(async () => {});

describe("ReplayGain playback", () => {
  let elements: HTMLAudioElement[];

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    elements = [];
    vi.mocked(invoke).mockReset().mockImplementation((command) =>
      Promise.resolve(command === "media_url" ? localMedia : undefined));
    vi.stubGlobal("Audio", function () {
      const element = document.createElement("audio");
      elements.push(element);
      return element;
    });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ["off", undefined, undefined, 1],
    ["track", undefined, undefined, 10 ** (-6 / 20)],
    ["album", undefined, undefined, 10 ** (-12 / 20)],
    ["auto", "album", undefined, 10 ** (-12 / 20)],
    ["auto", undefined, undefined, 10 ** (-6 / 20)],
    ["album", undefined, { trackGain: -20 }, 0.1],
    ["track", undefined, { albumGain: -20 }, 0.1],
    ["track", undefined, { trackGain: 8, trackPeak: 2 }, 0.5],
    ["track", undefined, { trackGain: 8, trackPeak: 0.5 }, 1],
    ["track", undefined, { trackGain: -6, trackPeak: 0 }, 10 ** (-6 / 20)],
    ["track", undefined, { trackGain: -6, trackPeak: Number.NaN }, 10 ** (-6 / 20)],
    ["track", undefined, { trackGain: Number.NaN }, 1],
    ["track", undefined, {}, 1],
  ] as const)("uses %s mode (album context %s, tags %j)", async (mode, albumId, tags, scale) => {
    const { result } = renderHook(() => usePlayback("replaygain", { ...options, replayGain: { ...settings, mode } }));
    act(() => result.current.playQueue([{ ...track, replayGain: tags ?? track.replayGain }], 0, true, 0, "Album", albumId));
    await flush();
    expect(elements[0].volume).toBeCloseTo(0.8 * scale);
    expect(result.current.volume).toBe(0.8);
  });

  it("keeps Automatic album context across restore, but uses track gain for shuffle and a queued song from another album", async () => {
    const replayGain = { ...settings, mode: "auto" as const };
    const view = renderHook(() => usePlayback("replaygain", { ...options, replayGain }));
    act(() => view.result.current.playQueue([track], 0, true, 0, "Album", "album"));
    await flush();
    view.unmount();

    const { result } = renderHook(() => usePlayback("replaygain", { ...options, replayGain }));
    await flush();
    const active = elements[2];
    expect(active.volume).toBeCloseTo(0.8 * 10 ** (-12 / 20));
    act(() => result.current.setShuffle(true));
    expect(active.volume).toBeCloseTo(0.8 * 10 ** (-6 / 20));
    act(() => result.current.setShuffle(false));
    act(() => result.current.playNext(other));
    await flush();
    // A restored player starts paused, and a paused player ignores `ended`.
    await act(async () => { await result.current.toggle(); });
    act(() => active.dispatchEvent(new Event("ended")));
    expect(result.current.current?.id).toBe(other.id);
    expect(elements[3].volume).toBeCloseTo(0.08);
  });

  it("updates preamp, peak protection and the slider without reloading", async () => {
    const tagged = { ...track, replayGain: { trackGain: -6, trackPeak: 2 } };
    const { result, rerender } = renderHook(({ replayGain }) =>
      usePlayback("replaygain", { ...options, replayGain }), { initialProps: { replayGain: settings } });
    act(() => result.current.playQueue([tagged]));
    await flush();
    expect(elements[0].volume).toBeCloseTo(0.4);
    const loads = vi.mocked(HTMLMediaElement.prototype.load).mock.calls.length;
    rerender({ replayGain: { ...settings, preampDB: 3, preventsClipping: false } });
    expect(elements[0].volume).toBeCloseTo(0.8 * 10 ** (-3 / 20));
    act(() => result.current.setVolume(0.25));
    expect(elements[0].volume).toBeCloseTo(0.25 * 10 ** (-3 / 20));
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(loads);
    expect(invoke).toHaveBeenCalledWith("media_url", { kind: "stream", id: track.id });
  });

  it.each(["timer", "ended"])("scales both crossfade legs and keeps the incoming level at %s handoff", async (handoff) => {
    const audioContext = vi.fn();
    vi.stubGlobal("AudioContext", audioContext);
    const { result } = renderHook(() => usePlayback("replaygain", {
      ...options, gapless: false, crossfadeSeconds: 4, replayGain: settings,
    }));
    act(() => result.current.playQueue([track, other]));
    await flush();
    const [outgoing, incoming] = elements;
    Object.defineProperties(outgoing, { duration: { value: 100 }, paused: { value: false } });
    act(() => {
      outgoing.currentTime = 96;
      outgoing.dispatchEvent(new Event("timeupdate"));
      vi.advanceTimersByTime(2_000);
    });
    expect(outgoing.volume).toBeCloseTo(0.4 * 10 ** (-6 / 20));
    expect(incoming.volume).toBeCloseTo(0.04);
    act(() => result.current.setVolume(0.5));
    expect(outgoing.volume).toBeCloseTo(0.25 * 10 ** (-6 / 20));
    expect(incoming.volume).toBeCloseTo(0.025);
    act(() => {
      if (handoff === "timer") vi.advanceTimersByTime(2_000);
      else outgoing.dispatchEvent(new Event("ended"));
    });
    expect(result.current.current?.id).toBe(other.id);
    expect(incoming.volume).toBeCloseTo(0.05);
    expect(audioContext).not.toHaveBeenCalled();
  });

  it("does not start a crossfade when seeking near the end while paused", async () => {
    const { result } = renderHook(() => usePlayback("replaygain", {
      ...options, crossfadeSeconds: 4, replayGain: settings,
    }));
    act(() => result.current.playQueue([track, other], 0, false));
    await flush();
    const [outgoing, incoming] = elements;
    Object.defineProperty(outgoing, "duration", { value: 100 });
    act(() => {
      result.current.seek(96);
      outgoing.dispatchEvent(new Event("timeupdate"));
      vi.advanceTimersByTime(4_000);
    });
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(incoming.volume).toBe(0);
    expect(result.current.current?.id).toBe(track.id);
  });

  it("uses locally stored tags with a long offline queue, even when the next stream cannot load", async () => {
    const queue: SongSummary[] = Array.from({ length: 1_000 }, (_, index) => ({
      ...track, id: String(index), replayGain: index === 998 ? track.replayGain : undefined,
    }));
    localStorage.setItem("splice.playback.v2:replaygain", JSON.stringify({ queue, index: 998 }));
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "media_url") {
        return Promise.resolve((args as { id: string }).id === "998" ? localMedia : "http://127.0.0.1/unavailable");
      }
      return Promise.reject("Offline");
    });
    const { result } = renderHook(() => usePlayback("replaygain", { ...options, replayGain: settings }));
    await flush();
    const [active, idle] = elements;
    act(() => idle.dispatchEvent(new Event("error")));
    expect(result.current.queue).toHaveLength(1_000);
    expect(result.current.error).toBeUndefined();
    expect(active.src).toBe(localMedia);
    expect(active.volume).toBeCloseTo(0.8 * 10 ** (-6 / 20));
    expect(idle).not.toHaveAttribute("src");
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual(["media_url", "media_url", "scrobble"]);
  });
});
