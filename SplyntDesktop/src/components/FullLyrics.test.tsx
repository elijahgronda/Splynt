import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlaybackController } from "../hooks/usePlayback";
import type { LyricsResult } from "../types";
import { FullPlayer } from "./DesktopPanels";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const clock = vi.hoisted(() => ({ position: 0, listeners: new Set<() => void>() }));
vi.mock("../hooks/usePlayback", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    clock.listeners.add(listener);
    return () => { clock.listeners.delete(listener); };
  };
  return { usePlaybackPosition: () => useSyncExternalStore(subscribe, () => clock.position) };
});

const lyrics = {
  synced: true,
  lines: [
    { start: 2, value: "Hold me", words: [{ start: 2, value: "Hold " }, { start: 2.25, value: "me" }] },
    { start: 3, value: "Tonight", words: [{ start: 3, value: "Tonight" }] },
  ],
};

function player(lyrics: LyricsResult, positionNow: () => number, seek = vi.fn(), isPlaying = false) {
  const playback = {
    current: { id: "song", title: "Song", artist: "Artist", duration: 120 },
    positionNow, seek, isPlaying,
  } as unknown as PlaybackController;
  return {
    liked: false, lyrics, lyricsAutoScroll: true, lyricsLoading: false, lyricsTextSize: "standard" as const,
    lyricsWordHighlight: true, lyricsWordHighlightStyle: "sungWords" as "sungWords" | "currentWord",
    onClose: vi.fn(), onOpenAlbum: vi.fn(), onOpenArtist: vi.fn(), onOpenPanel: vi.fn(),
    onSurface: vi.fn(), onToggleLike: vi.fn(), onToggleWindowFullscreen: vi.fn(),
    playback, surface: "lyrics" as const, windowFullscreen: false,
  };
}

const litWords = (line: HTMLElement) => [...line.querySelectorAll(".full-lyrics__word--lit")].map((word) => word.textContent?.trim());

describe("word highlighting in expanded lyrics", () => {
  afterEach(() => {
    clock.position = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lights exact word and line boundaries between position reports", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    render(<FullPlayer {...player(lyrics, () => 1.9 + Date.now() / 1000, vi.fn(), true)} />);
    const first = screen.getByRole("button", { name: "Hold me" });
    expect(litWords(first)).toEqual([]);
    act(() => vi.advanceTimersByTime(125));
    expect(litWords(first)).toEqual(["Hold"]);
    act(() => vi.advanceTimersByTime(250));
    expect(litWords(first)).toEqual(["Hold", "me"]);
    act(() => vi.advanceTimersByTime(800));
    const next = screen.getByRole("button", { name: "Tonight" });
    expect(next).toHaveAttribute("aria-current", "true");
    expect(litWords(next)).toEqual(["Tonight"]);
    expect(litWords(first)).toEqual([]);
  });

  it("recomputes the current word when seeking backward while paused", () => {
    let position = 2.6;
    const seek = vi.fn((target: number) => {
      position = clock.position = target;
      clock.listeners.forEach((listener) => listener());
    });
    const props = player(lyrics, () => position, seek);
    render(<FullPlayer {...props} lyricsAutoScroll={false} lyricsWordHighlightStyle="currentWord" />);
    const line = screen.getByRole("button", { name: "Hold me" });
    expect(litWords(line)).toEqual(["me"]);
    fireEvent.click(line);
    expect(seek).toHaveBeenCalledWith(2);
    expect(litWords(line)).toEqual(["Hold"]);
  });

  it("keeps the whole line readable with word highlighting disabled or reduced motion", () => {
    const props = player(lyrics, () => 2.6);
    const view = render(<FullPlayer {...props} lyricsWordHighlight={false} />);
    const line = screen.getByRole("button", { name: "Hold me" });
    expect(line).toHaveAttribute("aria-current", "true");
    expect(line.querySelector(".full-lyrics__word")).toBeNull();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    view.rerender(<FullPlayer {...props} />);
    expect(line.querySelector(".full-lyrics__word")).toBeNull();
  });

  it("keeps plain lyrics and older line-only results readable", () => {
    const view = render(<FullPlayer {...player({ synced: false, lines: lyrics.lines }, () => 2.6)} />);
    const pane = screen.getByRole("region", { name: "Lyrics" });
    expect(within(pane).queryByRole("button")).toBeNull();
    expect(pane).toHaveTextContent("Hold me");
    view.rerender(<FullPlayer {...player({ synced: true, lines: [{ start: 2, value: "Hold me" }] }, () => 2.6)} />);
    expect(within(pane).getByRole("button", { name: "Hold me" })).toHaveAttribute("aria-current", "true");
    expect(pane.querySelector(".full-lyrics__word")).toBeNull();
  });

  it("only renders word spans for the active line of a long sheet", () => {
    const longSheet = {
      synced: true,
      lines: Array.from({ length: 2000 }, (_, index) => ({
        start: index,
        value: `Verse ${index}`,
        words: [{ value: "Verse ", start: index }, { value: String(index), start: index + 0.8 }],
      })),
    };
    render(<FullPlayer {...player(longSheet, () => 1900.5)} />);
    const pane = screen.getByRole("region", { name: "Lyrics" });
    expect(pane.querySelector('[aria-current="true"]')).toHaveTextContent("Verse 1900");
    expect(pane.querySelectorAll(".full-lyrics__word")).toHaveLength(2);
  });

  it("stops scheduling lyric cues on pause or when showing artwork", () => {
    vi.useFakeTimers();
    const positionNow = vi.fn(() => 2.1);
    const props = player(lyrics, positionNow, vi.fn(), true);
    const view = render(<FullPlayer {...props} />);
    view.rerender(<FullPlayer {...props} playback={{ ...props.playback, isPlaying: false }} />);
    positionNow.mockClear();
    act(() => vi.advanceTimersByTime(2000));
    expect(positionNow).not.toHaveBeenCalled();
    view.rerender(<FullPlayer {...props} />);
    view.rerender(<FullPlayer {...props} surface="artwork" />);
    positionNow.mockClear();
    act(() => vi.advanceTimersByTime(2000));
    expect(positionNow).not.toHaveBeenCalled();
  });

  it("renders lyric lines as buttons without underline styling and supports keyboard focus", () => {
    const props = player(lyrics, () => 2.1);
    render(<FullPlayer {...props} />);
    const line = screen.getByRole("button", { name: "Hold me" });
    expect(line.tagName.toLowerCase()).toBe("button");
    expect(line.className).toContain("full-lyrics__line");
    expect(line.style.textDecoration).toBe("");
  });

  it("renders full player with container query host class and surface variants", () => {
    const props = player(lyrics, () => 2.1);
    const view = render(<FullPlayer {...props} surface="artwork" />);
    const section = screen.getByLabelText("Expanded player");
    expect(section.className).toContain("full-player");
    expect(section.className).toContain("full-player--artwork");
    view.rerender(<FullPlayer {...props} surface="lyrics" />);
    expect(section.className).toContain("full-player--lyrics");
  });
});
