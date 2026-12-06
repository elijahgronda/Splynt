import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FullPlayer, SleepTimerMenu } from "./DesktopPanels";
import { PlayerBar } from "./PlayerBar";
import { shortcutRows } from "./DesktopViews";
import type { PlaybackController } from "../hooks/usePlayback";
import type { SongSummary } from "../types";

const sampleSong: SongSummary = {
  id: "song-1",
  title: "Midnight City",
  artist: "M83",
  album: "Hurry Up, We're Dreaming",
  duration: 243,
};

const mockPlayback = {
  current: sampleSong,
  duration: 243,
  isPlaying: true,
  buffering: false,
  error: undefined,
  failed: false,
  hasNext: true,
  repeat: "off",
  shuffle: false,
  volume: 0.8,
  trackDirection: 1,
  contextLabel: "Playing from Album",
  remote: undefined,
  cycleRepeat: vi.fn(),
  next: vi.fn(),
  playQueue: vi.fn(),
  previous: vi.fn(),
  seek: vi.fn(),
  setShuffle: vi.fn(),
  setVolume: vi.fn(),
  stopWithFade: vi.fn(),
  cancelSleepFade: vi.fn(),
  toggle: vi.fn(),
  retry: vi.fn(),
  continueAfterFailure: vi.fn(),
  positionNow: vi.fn().mockReturnValue(30),
  reloadCurrentSourcePreservingPosition: vi.fn(),
} as unknown as PlaybackController;

describe("SleepTimerMenu popover", () => {
  it("renders duration options, End of track, and no Turn off timer when timer is not running", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <SleepTimerMenu
        anchor={{ x: 200, y: 300 }}
        isRunning={false}
        onClose={onClose}
        onSelect={onSelect}
      />
    );

    expect(screen.getByRole("menu", { name: "Sleep timer" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "5 minutes" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "15 minutes" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "30 minutes" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "45 minutes" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "1 hour" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "End of track" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Turn off timer" })).not.toBeInTheDocument();
  });

  it("renders Turn off timer when a timer is running and calls onSelect(undefined) on click", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <SleepTimerMenu
        anchor={{ x: 200, y: 300 }}
        isRunning={true}
        onClose={onClose}
        onSelect={onSelect}
      />
    );

    const turnOff = screen.getByRole("menuitem", { name: "Turn off timer" });
    expect(turnOff).toBeInTheDocument();

    fireEvent.click(turnOff);
    expect(onSelect).toHaveBeenCalledWith(undefined);
    expect(onClose).toHaveBeenCalled();
  });

  it("calls onSelect with chosen duration and closes menu", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <SleepTimerMenu
        anchor={{ x: 200, y: 300 }}
        isRunning={false}
        onClose={onClose}
        onSelect={onSelect}
      />
    );

    fireEvent.click(screen.getByRole("menuitem", { name: "30 minutes" }));
    expect(onSelect).toHaveBeenCalledWith(30);
    expect(onClose).toHaveBeenCalled();
  });

  it("calls onSelect('endOfTrack') when End of track is clicked", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <SleepTimerMenu
        anchor={{ x: 200, y: 300 }}
        isRunning={false}
        onClose={onClose}
        onSelect={onSelect}
      />
    );

    fireEvent.click(screen.getByRole("menuitem", { name: "End of track" }));
    expect(onSelect).toHaveBeenCalledWith("endOfTrack");
    expect(onClose).toHaveBeenCalled();
  });

  it("closes when clicking the scrim or pressing Escape", () => {
    const onClose = vi.fn();

    const { rerender } = render(
      <SleepTimerMenu
        anchor={{ x: 200, y: 300 }}
        isRunning={false}
        onClose={onClose}
        onSelect={vi.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText("Close sleep timer menu"));
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    rerender(
      <SleepTimerMenu
        anchor={{ x: 200, y: 300 }}
        isRunning={false}
        onClose={onClose}
        onSelect={vi.fn()}
      />
    );
    const firstItem = screen.getByRole("menuitem", { name: "5 minutes" });
    firstItem.focus();
    fireEvent.keyDown(firstItem, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("PlayerBar sleep timer moon icon", () => {
  it("does not render moon icon when no timer is running", () => {
    render(
      <PlayerBar
        expanded={false}
        liked={false}
        lyricsOpen={false}
        onOpenAlbum={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenDevices={vi.fn()}
        onOpenPanel={vi.fn()}
        onStartRadio={vi.fn()}
        onToggleExpanded={vi.fn()}
        onToggleLike={vi.fn()}
        onToggleLyrics={vi.fn()}
        playback={mockPlayback}
      />
    );

    expect(screen.queryByLabelText(/Sleep timer/)).not.toBeInTheDocument();
  });

  it("renders moon icon tinted with accent color and formatted tooltip for duration timer", () => {
    const onOpenSleepTimer = vi.fn();
    render(
      <PlayerBar
        expanded={false}
        liked={false}
        lyricsOpen={false}
        onOpenAlbum={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenDevices={vi.fn()}
        onOpenPanel={vi.fn()}
        onOpenSleepTimer={onOpenSleepTimer}
        onStartRadio={vi.fn()}
        onToggleExpanded={vi.fn()}
        onToggleLike={vi.fn()}
        onToggleLyrics={vi.fn()}
        playback={mockPlayback}
        sleepRemaining={12 * 60_000}
        sleepTimer={{ mode: "duration", endsAt: Date.now() + 12 * 60_000 }}
      />
    );

    const moonBtn = screen.getByRole("button", { name: "Sleep timer, 12 minutes left" });
    expect(moonBtn).toBeInTheDocument();
    expect(moonBtn).toHaveAttribute("title", "Sleep timer, 12 minutes left");
    expect(moonBtn).toHaveStyle({ color: "var(--green)" });

    fireEvent.click(moonBtn);
    expect(onOpenSleepTimer).toHaveBeenCalled();
  });

  it("renders singular '1 minute left' when remaining time is 1 minute", () => {
    render(
      <PlayerBar
        expanded={false}
        liked={false}
        lyricsOpen={false}
        onOpenAlbum={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenDevices={vi.fn()}
        onOpenPanel={vi.fn()}
        onStartRadio={vi.fn()}
        onToggleExpanded={vi.fn()}
        onToggleLike={vi.fn()}
        onToggleLyrics={vi.fn()}
        playback={mockPlayback}
        sleepRemaining={60_000}
        sleepTimer={{ mode: "duration", endsAt: Date.now() + 60_000 }}
      />
    );

    expect(screen.getByRole("button", { name: "Sleep timer, 1 minute left" })).toBeInTheDocument();
  });

  it("renders 'Sleep timer, end of track' when endOfTrack timer is running", () => {
    render(
      <PlayerBar
        expanded={false}
        liked={false}
        lyricsOpen={false}
        onOpenAlbum={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenDevices={vi.fn()}
        onOpenPanel={vi.fn()}
        onStartRadio={vi.fn()}
        onToggleExpanded={vi.fn()}
        onToggleLike={vi.fn()}
        onToggleLyrics={vi.fn()}
        playback={mockPlayback}
        sleepRemaining="endOfTrack"
        sleepTimer={{ mode: "endOfTrack" }}
      />
    );

    expect(screen.getByRole("button", { name: "Sleep timer, end of track" })).toBeInTheDocument();
  });

  it("triggers onContextMenu when right-clicking the currently playing song in player bar", () => {
    const onContextMenu = vi.fn();
    render(
      <PlayerBar
        expanded={false}
        liked={false}
        lyricsOpen={false}
        onContextMenu={onContextMenu}
        onOpenAlbum={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenDevices={vi.fn()}
        onOpenPanel={vi.fn()}
        onStartRadio={vi.fn()}
        onToggleExpanded={vi.fn()}
        onToggleLike={vi.fn()}
        onToggleLyrics={vi.fn()}
        playback={mockPlayback}
      />
    );

    const trackTitle = screen.getByText(sampleSong.title);
    fireEvent.contextMenu(trackTitle);

    expect(onContextMenu).toHaveBeenCalledWith(sampleSong, expect.any(Object));
  });
});

describe("FullPlayer More options sleep timer", () => {
  it("renders Sleep timer in More options menu and calls onOpenSleepTimer", () => {
    const onOpenSleepTimer = vi.fn();
    render(
      <FullPlayer
        liked={false}
        lyrics={{ lines: [], synced: false }}
        lyricsAutoScroll={true}
        lyricsLoading={false}
        lyricsTextSize="standard"
        lyricsWordHighlight={false}
        lyricsWordHighlightStyle="sungWords"
        onClose={vi.fn()}
        onOpenAlbum={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenPanel={vi.fn()}
        onOpenSleepTimer={onOpenSleepTimer}
        onSurface={vi.fn()}
        onToggleLike={vi.fn()}
        onToggleWindowFullscreen={vi.fn()}
        playback={mockPlayback}
        surface="artwork"
        windowFullscreen={false}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    const sleepMenuItem = screen.getByRole("menuitem", { name: "Sleep timer" });
    expect(sleepMenuItem).toBeInTheDocument();

    fireEvent.click(sleepMenuItem);
    expect(onOpenSleepTimer).toHaveBeenCalledWith(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
  });
});

describe("Keyboard shortcuts list", () => {
  it("contains Sleep timer with Alt Shift T", () => {
    expect(shortcutRows).toContainEqual(["Sleep timer", "Alt Shift T"]);
  });
});
