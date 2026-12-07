import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { usePlayback } from "./usePlayback";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

const key = "splice.playback.v2:checkpoint-test";

describe("playback checkpoints", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("does not serialize or write an unchanged idle queue", () => {
    const write = vi.spyOn(Storage.prototype, "setItem");
    renderHook(() => usePlayback("checkpoint-test"));
    act(() => vi.advanceTimersByTime(300));
    write.mockClear();
    const serialize = vi.spyOn(JSON, "stringify");
    act(() => vi.advanceTimersByTime(60_000));
    expect(write).not.toHaveBeenCalled();
    expect(serialize).not.toHaveBeenCalled();
  });

  it("still saves changes while paused and flushes pending changes on close", () => {
    const { result } = renderHook(() => usePlayback("checkpoint-test"));
    act(() => result.current.setVolume(0.4));
    act(() => vi.advanceTimersByTime(300));
    expect(JSON.parse(localStorage.getItem(key)!).volume).toBe(0.4);
    act(() => result.current.setVolume(0.6));
    act(() => window.dispatchEvent(new Event("beforeunload")));
    expect(JSON.parse(localStorage.getItem(key)!).volume).toBe(0.6);
  });

  it("checkpoints an advancing playhead and stops repeated writes after pause", () => {
    const elements: HTMLAudioElement[] = [];
    vi.stubGlobal("Audio", function () {
      const element = document.createElement("audio");
      elements.push(element);
      return element;
    });
    const { result } = renderHook(() => usePlayback("checkpoint-test"));
    // Started by the app, since a `play` nobody asked for is paused again.
    // `restoreAllMocks` cleared the module mock's resolved value.
    vi.mocked(invoke).mockResolvedValue(undefined);
    act(() => result.current.playQueue([{ id: "song", title: "Song", artist: "Artist", album: "Album", duration: 200 }]));
    act(() => elements[0].dispatchEvent(new Event("play")));
    act(() => {
      elements[0].currentTime = 12;
      elements[0].dispatchEvent(new Event("timeupdate"));
    });
    act(() => vi.advanceTimersByTime(5_000));
    expect(JSON.parse(localStorage.getItem(key)!).position).toBe(12);
    act(() => {
      elements[0].currentTime = 14;
      elements[0].dispatchEvent(new Event("timeupdate"));
      elements[0].dispatchEvent(new Event("pause"));
    });
    expect(JSON.parse(localStorage.getItem(key)!).position).toBe(14);
    const write = vi.spyOn(Storage.prototype, "setItem");
    act(() => vi.advanceTimersByTime(60_000));
    expect(write).not.toHaveBeenCalled();
  });

  it("retries a failed checkpoint without losing the legacy snapshot", () => {
    localStorage.setItem("splice.playback.v2", JSON.stringify({ volume: 0.3 }));
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    const { result } = renderHook(() => usePlayback("checkpoint-test"));
    expect(() => act(() => vi.advanceTimersByTime(300))).not.toThrow();
    expect(localStorage.getItem("splice.playback.v2")).not.toBeNull();
    write.mockRestore();
    act(() => window.dispatchEvent(new Event("beforeunload")));
    expect(JSON.parse(localStorage.getItem(key)!).volume).toBe(0.3);
    act(() => result.current.setVolume(0.5));
    act(() => vi.advanceTimersByTime(300));
    expect(JSON.parse(localStorage.getItem(key)!).volume).toBe(0.5);
    expect(localStorage.getItem("splice.playback.v2")).toBeNull();
  });

  it("flushes pending edits and removes timers and the close listener on unmount", () => {
    const schedule = vi.spyOn(window, "setTimeout");
    const cancel = vi.spyOn(window, "clearTimeout");
    const { result, unmount } = renderHook(() => usePlayback("checkpoint-test"));
    act(() => result.current.setVolume(0.2));
    const checkpoint = schedule.mock.calls.map(([, delay]) => delay).lastIndexOf(250);
    const checkpointTimer = schedule.mock.results[checkpoint].value;
    unmount();
    expect(JSON.parse(localStorage.getItem(key)!).volume).toBe(0.2);
    expect(cancel).toHaveBeenCalledWith(checkpointTimer);
    const write = vi.spyOn(Storage.prototype, "setItem");
    act(() => window.dispatchEvent(new Event("beforeunload")));
    expect(write).not.toHaveBeenCalled();
  });

  it("passes started timestamp when scrobbling", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "media_url") return Promise.resolve("http://localhost/stream/123");
      return Promise.resolve(undefined);
    });
    const elements: HTMLAudioElement[] = [];
    vi.stubGlobal("Audio", function () {
      const element = document.createElement("audio");
      elements.push(element);
      return element;
    });
    const { result } = renderHook(() => usePlayback("scrobble-time-test"));
    const song = { id: "track-123", title: "Test Song", artist: "Artist", album: "Test Album", duration: 180 };
    act(() => result.current.playQueue([song]));
    await act(async () => { await Promise.resolve(); });
    expect(invoke).toHaveBeenCalledWith("scrobble", { id: "track-123", submission: false });

    act(() => {
      elements[0].dispatchEvent(new Event("ended"));
    });
    expect(invoke).toHaveBeenCalledWith("scrobble", expect.objectContaining({
      id: "track-123",
      submission: true,
      time: expect.any(Number),
    }));
  });
});
