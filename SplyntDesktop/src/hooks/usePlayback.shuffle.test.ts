import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { SongSummary } from "../types";
import { usePlayback } from "./usePlayback";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve("http://localhost/stream")),
}));

function makeSong(id: string, title = `Song ${id}`): SongSummary {
  return { id, title, artist: "Test Artist", album: "Test Album", duration: 180 };
}

describe("shuffle behavior and per-list state", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(invoke).mockImplementation(() => Promise.resolve("http://localhost/stream"));
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("excludes the interrupted context song when turning shuffle on during a hand-queued song", () => {
    const songs = [makeSong("c1"), makeSong("c2"), makeSong("c3"), makeSong("c4")];
    const { result } = renderHook(() => usePlayback("shuffle-test"));

    // Start playing context songs in order (unshuffled)
    act(() => result.current.playQueue(songs, 0, false, 0, "Test Album", "album-1", "album-album-1", false));
    expect(result.current.current?.id).toBe("c1");
    expect(result.current.shuffle).toBe(false);

    // Enqueue a song next by hand
    const manualSong = makeSong("m1");
    act(() => result.current.playNext(manualSong));
    expect(result.current.manualQueueCount).toBe(1);

    // Advance to the hand-queued song (c1 is now played history, m1 is currently playing)
    act(() => result.current.next());
    expect(result.current.current?.id).toBe("m1");
    expect(result.current.index).toBe(1);

    // Turning shuffle on while the hand-queued song is playing must resolve
    // contextAnchor to c1 and exclude c1 from the upcoming shuffled context
    act(() => result.current.setShuffle(true));
    expect(result.current.shuffle).toBe(true);

    // Queue structure should be:
    // [0]: c1 (history)
    // [1]: m1 (currently playing hand-queued song)
    // [2..4]: c2, c3, c4 shuffled (c1 MUST NOT be present in upcoming rows!)
    const currentQueue = result.current.queue;
    expect(currentQueue[0].id).toBe("c1");
    expect(currentQueue[1].id).toBe("m1");

    const upcomingIds = currentQueue.slice(2).map((s) => s.id);
    expect(upcomingIds).toHaveLength(3);
    expect(upcomingIds).not.toContain("c1");
    expect(new Set(upcomingIds)).toEqual(new Set(["c2", "c3", "c4"]));
  });

  it("playQueue honors initialShuffle parameter when starting a new list", () => {
    const songs = [makeSong("1"), makeSong("2"), makeSong("3")];
    const { result } = renderHook(() => usePlayback("shuffle-test"));

    // Start with initialShuffle: true
    act(() => result.current.playQueue(songs, 0, false, 0, "Album 1", "album-1", "album-album-1", true));
    expect(result.current.shuffle).toBe(true);
    expect(result.current.contextKey).toBe("album-album-1");

    // Start another list with initialShuffle: false
    const songs2 = [makeSong("a"), makeSong("b"), makeSong("c")];
    act(() => result.current.playQueue(songs2, 0, false, 0, "Album 2", "album-2", "album-album-2", false));
    expect(result.current.shuffle).toBe(false);
    expect(result.current.contextKey).toBe("album-album-2");
    expect(result.current.queue.map((s) => s.id)).toEqual(["a", "b", "c"]);
  });
});
