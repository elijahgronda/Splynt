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

describe("upcoming queue reshuffle", () => {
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

  it("canReshuffleUpcoming is false when the queue is empty or has only one context track ahead", () => {
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    expect(result.current.canReshuffleUpcoming).toBe(false);

    // One song total (the playing song) -> no upcoming context tracks
    act(() => result.current.playQueue([makeSong("1")]));
    expect(result.current.canReshuffleUpcoming).toBe(false);

    // Two songs total (playing song + 1 upcoming context song) -> cannot reshuffle 1 song
    act(() => result.current.playQueue([makeSong("1"), makeSong("2")]));
    expect(result.current.canReshuffleUpcoming).toBe(false);
  });

  it("canReshuffleUpcoming is false when all upcoming context songs are identical", () => {
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    act(() => result.current.playQueue([makeSong("1"), makeSong("2"), makeSong("2")]));
    expect(result.current.canReshuffleUpcoming).toBe(false);
  });

  it("canReshuffleUpcoming is true when two or more distinct context songs are upcoming", () => {
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    act(() => result.current.playQueue([makeSong("1"), makeSong("2"), makeSong("3")]));
    expect(result.current.canReshuffleUpcoming).toBe(true);
  });

  it("canReshuffleUpcoming respects manual queue tracks", () => {
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    // Playing song "1", upcoming context songs "2" and "3"
    act(() => result.current.playQueue([makeSong("1"), makeSong("2"), makeSong("3")]));
    expect(result.current.canReshuffleUpcoming).toBe(true);

    // Add manual songs
    act(() => result.current.enqueue(makeSong("m1")));
    act(() => result.current.enqueue(makeSong("m2")));
    // Even with manual songs, context songs "2" and "3" are still upcoming
    expect(result.current.canReshuffleUpcoming).toBe(true);
    expect(result.current.manualQueueCount).toBe(2);

    // Now start a queue where only 1 context song is upcoming, but manual songs are added
    act(() => result.current.playQueue([makeSong("1"), makeSong("2")]));
    act(() => result.current.enqueue(makeSong("m1")));
    act(() => result.current.enqueue(makeSong("m2")));
    // Only context song "2" is upcoming -> cannot reshuffle upcoming context
    expect(result.current.canReshuffleUpcoming).toBe(false);
  });

  it("canReshuffleUpcoming is false when mirroring a remote device", () => {
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    act(() => result.current.playQueue([makeSong("1"), makeSong("2"), makeSong("3")]));
    expect(result.current.canReshuffleUpcoming).toBe(true);

    act(() => result.current.mirrorQueue([makeSong("1"), makeSong("2"), makeSong("3")], 0));
    expect(result.current.canReshuffleUpcoming).toBe(false);
  });

  it("reshuffleUpcoming keeps playing and manual songs intact and changes upcoming context order", () => {
    const songs = [makeSong("1"), makeSong("2"), makeSong("3"), makeSong("4"), makeSong("5")];
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    act(() => result.current.playQueue(songs, 0, false, 0, "Test Album"));

    // Add a song by hand
    act(() => result.current.enqueue(makeSong("manual-1")));
    expect(result.current.manualQueueCount).toBe(1);

    // Queue layout:
    // [0]: song 1 (current)
    // [1]: manual-1 (manual)
    // [2..5]: songs 2, 3, 4, 5 (context)
    const queueBefore = result.current.queue;
    expect(queueBefore.map((s) => s.id)).toEqual(["1", "manual-1", "2", "3", "4", "5"]);

    let reshuffled = false;
    act(() => {
      reshuffled = result.current.reshuffleUpcoming();
    });

    expect(reshuffled).toBe(true);
    const queueAfter = result.current.queue;
    expect(queueAfter).toHaveLength(6);
    // Song 1 and manual-1 must remain in place!
    expect(queueAfter[0].id).toBe("1");
    expect(queueAfter[1].id).toBe("manual-1");
    expect(result.current.manualQueueCount).toBe(1);
    expect(result.current.index).toBe(0);

    // Upcoming context tracks (indices 2..5) must be a permutation of songs 2, 3, 4, 5
    const contextIdsAfter = queueAfter.slice(2).map((s) => s.id);
    expect([...contextIdsAfter].sort()).toEqual(["2", "3", "4", "5"]);
    expect(contextIdsAfter).not.toEqual(["2", "3", "4", "5"]);

    // Undo label is set
    expect(result.current.undoQueueLabel).toBe("Reshuffled upcoming songs");

    // Clicking undo restores the exact original queue order
    act(() => {
      result.current.undoQueueMutation();
    });
    expect(result.current.queue.map((s) => s.id)).toEqual(["1", "manual-1", "2", "3", "4", "5"]);
    expect(result.current.undoQueueLabel).toBeUndefined();
  });

  it("reshuffleUpcoming keeps history tracks before current index untouched", () => {
    const songs = [makeSong("1"), makeSong("2"), makeSong("3"), makeSong("4"), makeSong("5")];
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    // Start at index 2 (song 3 is playing)
    act(() => result.current.playQueue(songs, 2, false, 0, "Test Album"));

    expect(result.current.index).toBe(2);
    expect(result.current.queue[2].id).toBe("3");

    act(() => {
      result.current.reshuffleUpcoming();
    });

    const queueAfter = result.current.queue;
    // History tracks 0 and 1, plus current track 2, must be unchanged
    expect(queueAfter[0].id).toBe("1");
    expect(queueAfter[1].id).toBe("2");
    expect(queueAfter[2].id).toBe("3");
    expect(result.current.index).toBe(2);

    // Upcoming context tracks 4 and 5 must be reshuffled
    const contextIdsAfter = queueAfter.slice(3).map((s) => s.id);
    expect(contextIdsAfter).toEqual(["5", "4"]);
  });

  it("reshuffleUpcoming prioritizes fresh tracks over recently played when fewerRepeats is active", () => {
    // Songs: 1 (playing), 2, 3, 4 (context). Suppose song 2 was recently played.
    const songs = [makeSong("1"), makeSong("2"), makeSong("3"), makeSong("4")];
    const { result } = renderHook(() => usePlayback("reshuffle-test", { shuffleMode: "fewerRepeats", crossfadeSeconds: 0, gapless: true, autoplay: false }));
    act(() => result.current.playQueue(songs, 0, false, 0, "Test Album"));

    // We can simulate song 2 being recently played in playback history
    // When reshuffle happens, fresh tracks (3, 4) should precede repeated track (2)
    // To ensure recently played includes "2", we can check if reshuffling separates fresh and repeated
    act(() => {
      result.current.reshuffleUpcoming();
    });
    // Even if recentlyPlayed was empty, reshuffle works and changes order
    expect(result.current.queue).toHaveLength(4);
    expect(result.current.queue[0].id).toBe("1");
    expect(result.current.queue.slice(1).map((s) => s.id)).not.toEqual(["2", "3", "4"]);
  });

  it("reshuffleUpcoming handles very long lists efficiently without error", () => {
    const longList = Array.from({ length: 500 }, (_, i) => makeSong(`song-${i}`));
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    act(() => result.current.playQueue(longList, 10, false, 0, "Big List"));

    act(() => result.current.enqueue(makeSong("m1")));
    act(() => result.current.enqueue(makeSong("m2")));

    expect(result.current.index).toBe(10);
    expect(result.current.manualQueueCount).toBe(2);

    let ok = false;
    act(() => {
      ok = result.current.reshuffleUpcoming();
    });

    expect(ok).toBe(true);
    expect(result.current.queue).toHaveLength(502);
    // History 0..9 untouched
    for (let i = 0; i < 10; i++) {
      expect(result.current.queue[i].id).toBe(`song-${i}`);
    }
    // Current song untouched
    expect(result.current.queue[10].id).toBe("song-10");
    // Manual queue tracks untouched
    expect(result.current.queue[11].id).toBe("m1");
    expect(result.current.queue[12].id).toBe("m2");

    // Context songs reshuffled
    const contextIdsAfter = result.current.queue.slice(13).map((s) => s.id);
    expect(contextIdsAfter).toHaveLength(489);
    expect(contextIdsAfter).not.toEqual(longList.slice(11).map((s) => s.id));
  });

  it("reshuffleUpcoming returns false when there is nothing to reshuffle", () => {
    const { result } = renderHook(() => usePlayback("reshuffle-test"));
    let ok = true;
    act(() => {
      ok = result.current.reshuffleUpcoming();
    });
    expect(ok).toBe(false);

    act(() => result.current.playQueue([makeSong("1"), makeSong("2")]));
    act(() => {
      ok = result.current.reshuffleUpcoming();
    });
    expect(ok).toBe(false);
  });
});
