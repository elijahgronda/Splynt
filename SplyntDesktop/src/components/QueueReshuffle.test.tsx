import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlaybackController } from "../hooks/usePlayback";
import type { SongSummary } from "../types";
import { DesktopContextPanel } from "./DesktopPanels";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockImplementation(() => Promise.resolve("http://localhost/stream")) }));

function makeSong(id: string, title = `Song ${id}`): SongSummary {
  return { id, title, artist: "Artist", album: "Album", duration: 180 };
}

function createMockPlayback(overrides: Partial<PlaybackController> = {}): PlaybackController {
  return {
    current: makeSong("1", "Song 1"),
    queue: [makeSong("1", "Song 1"), makeSong("2", "Song 2"), makeSong("3", "Song 3")],
    index: 0,
    isPlaying: true,
    position: 10,
    duration: 180,
    volume: 0.8,
    shuffle: false,
    repeat: "off",
    contextLabel: "Album One",
    error: undefined,
    failed: false,
    hasNext: true,
    retry: vi.fn(),
    continueAfterFailure: vi.fn(),
    rendering: true,
    buffering: false,
    remote: undefined,
    manualQueueCount: 0,
    undoQueueLabel: undefined,
    canReshuffleUpcoming: true,
    reshuffleUpcoming: vi.fn(),
    toggle: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    next: vi.fn(),
    previous: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setShuffle: vi.fn(),
    cycleRepeat: vi.fn(),
    enqueue: vi.fn(),
    playNext: vi.fn(),
    removeQueueItem: vi.fn(),
    moveQueueItem: vi.fn(),
    clearUpcoming: vi.fn(),
    clearManualQueue: vi.fn(),
    undoQueueMutation: vi.fn(),
    replaceQueuePreservingCurrent: vi.fn(),
    appendToQueue: vi.fn(),
    positionNow: vi.fn().mockReturnValue(10),
    convergeRate: vi.fn(),
    endConvergence: vi.fn(),
    skipTo: vi.fn(),
    mirrorQueue: vi.fn(),
    mirrorState: vi.fn(),
    endMirror: vi.fn(),
    setRepeatMode: vi.fn(),
    isMirroring: false,
    playQueue: vi.fn(),
    ...overrides,
  } as unknown as PlaybackController;
}

function renderPanel(playback: PlaybackController) {
  return render(
    <DesktopContextPanel
      artistFollowed={false}
      autoplay={undefined}
      connect={{ isAvailable: false, localDeviceId: "local", peers: [], commands: [] }}
      liked={false}
      mode="queue"
      onClose={vi.fn()}
      onMoveHere={vi.fn()}
      onMoveToDevice={vi.fn()}
      onOpenAlbum={vi.fn()}
      onOpenArtist={vi.fn()}
      onOpenQueue={vi.fn()}
      onPlayHere={vi.fn()}
      onResize={vi.fn()}
      onResizeKey={vi.fn()}
      onSaveQueue={vi.fn()}
      onSend={vi.fn()}
      onStartGroup={vi.fn()}
      onStopGroup={vi.fn()}
      onToggleFollow={vi.fn()}
      onToggleLike={vi.fn()}
      playback={playback}
      recentlyPlayed={[]}
      width={350}
    />
  );
}

describe("Queue panel reshuffle UI", () => {
  it("renders the Reshuffle button in the context section header when canReshuffleUpcoming is true", () => {
    const playback = createMockPlayback({ canReshuffleUpcoming: true });
    renderPanel(playback);

    const reshuffleBtn = screen.getByRole("button", { name: "Reshuffle" });
    expect(reshuffleBtn).toBeInTheDocument();

    fireEvent.click(reshuffleBtn);
    expect(playback.reshuffleUpcoming).toHaveBeenCalledTimes(1);
  });

  it("does not render the Reshuffle button when canReshuffleUpcoming is false", () => {
    const playback = createMockPlayback({ canReshuffleUpcoming: false });
    renderPanel(playback);

    expect(screen.queryByRole("button", { name: "Reshuffle" })).not.toBeInTheDocument();
  });

  it("offers Reshuffle upcoming in the More options menu when canReshuffleUpcoming is true", () => {
    const playback = createMockPlayback({ canReshuffleUpcoming: true });
    renderPanel(playback);

    fireEvent.click(screen.getByRole("button", { name: "More options for the queue" }));
    const reshuffleItem = screen.getByRole("menuitem", { name: "Reshuffle upcoming" });
    expect(reshuffleItem).toBeInTheDocument();

    fireEvent.click(reshuffleItem);
    expect(playback.reshuffleUpcoming).toHaveBeenCalledTimes(1);
  });

  it("renders the undo banner when undoQueueLabel is present and triggers undo on click", () => {
    const playback = createMockPlayback({
      undoQueueLabel: "Reshuffled upcoming songs",
      canReshuffleUpcoming: true,
    });
    renderPanel(playback);

    expect(screen.getByText("Reshuffled upcoming songs")).toBeInTheDocument();
    const undoBtn = screen.getByRole("button", { name: "Undo" });
    expect(undoBtn).toBeInTheDocument();

    fireEvent.click(undoBtn);
    expect(playback.undoQueueMutation).toHaveBeenCalledTimes(1);
  });
});
