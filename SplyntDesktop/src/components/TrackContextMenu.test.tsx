import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TrackContextMenu } from "./DesktopPanels";
import type { PlaylistSummary, SongSummary } from "../types";

const sampleSong: SongSummary = {
  id: "song-1",
  title: "Midnight City",
  artist: "M83",
  album: "Hurry Up, We're Dreaming",
  duration: 243,
};

const defaultProps = {
  downloaded: false,
  liked: false,
  menu: { song: sampleSong, index: 0, x: 100, y: 100 },
  onAddToPlaylist: vi.fn(),
  onClose: vi.fn(),
  onCreatePlaylist: vi.fn(),
  playlists: [] as PlaylistSummary[],
  onDownload: vi.fn(),
  onEnqueue: vi.fn(),
  onOpenAlbum: vi.fn(),
  onOpenArtist: vi.fn(),
  onPlayNext: vi.fn(),
  onRadio: vi.fn(),
  onRemoveDownload: vi.fn(),
  onToggleLike: vi.fn(),
  targetCount: 1,
};

describe("TrackContextMenu ratings and dislike", () => {
  it("displays the current rating when rated", () => {
    render(
      <TrackContextMenu
        {...defaultProps}
        rating={4}
        onSetRating={vi.fn()}
      />
    );

    expect(screen.getByText("Rating: 4/5")).toBeInTheDocument();
    const starButtons = screen.getAllByRole("menuitem", { name: /^Rate \d stars?$/ });
    expect(starButtons).toHaveLength(5);
    // 4 stars active
    expect(starButtons[0]).toHaveClass("context-menu__star-btn--active");
    expect(starButtons[1]).toHaveClass("context-menu__star-btn--active");
    expect(starButtons[2]).toHaveClass("context-menu__star-btn--active");
    expect(starButtons[3]).toHaveClass("context-menu__star-btn--active");
    expect(starButtons[4]).not.toHaveClass("context-menu__star-btn--active");
  });

  it("displays unrated state when track has no rating", () => {
    render(
      <TrackContextMenu
        {...defaultProps}
        rating={0}
        onSetRating={vi.fn()}
      />
    );

    expect(screen.getByText("Rate song")).toBeInTheDocument();
    const starButtons = screen.getAllByRole("menuitem", { name: /^Rate \d stars?$/ });
    expect(starButtons).toHaveLength(5);
    starButtons.forEach((btn) => {
      expect(btn).not.toHaveClass("context-menu__star-btn--active");
    });
  });

  it("calls onSetRating with the selected rating and closes menu", () => {
    const onSetRating = vi.fn();
    const onClose = vi.fn();
    render(
      <TrackContextMenu
        {...defaultProps}
        onClose={onClose}
        rating={0}
        onSetRating={onSetRating}
      />
    );

    const star5 = screen.getByRole("menuitem", { name: "Rate 5 stars" });
    fireEvent.click(star5);

    expect(onSetRating).toHaveBeenCalledWith(5);
    expect(onClose).toHaveBeenCalled();
  });

  it("clears rating when clicking the currently active rating", () => {
    const onSetRating = vi.fn();
    const onClose = vi.fn();
    render(
      <TrackContextMenu
        {...defaultProps}
        onClose={onClose}
        rating={3}
        onSetRating={onSetRating}
      />
    );

    const star3 = screen.getByRole("menuitem", { name: "Rate 3 stars" });
    fireEvent.click(star3);

    // Clicking star 3 when already 3 stars sets rating to 0 (clearing it)
    expect(onSetRating).toHaveBeenCalledWith(0);
    expect(onClose).toHaveBeenCalled();
  });

  it("renders dislike action and calls onToggleDislike", () => {
    const onToggleDislike = vi.fn();
    const onClose = vi.fn();
    render(
      <TrackContextMenu
        {...defaultProps}
        onClose={onClose}
        disliked={false}
        onToggleDislike={onToggleDislike}
      />
    );

    const dislikeBtn = screen.getByRole("menuitem", { name: "Don't recommend this song" });
    expect(dislikeBtn).toBeInTheDocument();
    fireEvent.click(dislikeBtn);

    expect(onToggleDislike).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("shows active dislike state when track is disliked", () => {
    const onToggleDislike = vi.fn();
    render(
      <TrackContextMenu
        {...defaultProps}
        disliked={true}
        onToggleDislike={onToggleDislike}
      />
    );

    const dislikeBtn = screen.getByRole("menuitem", { name: "Remove dislike" });
    expect(dislikeBtn).toBeInTheDocument();
    const icon = dislikeBtn.querySelector("svg");
    expect(icon).toHaveClass("context-menu__dislike--active");
  });

  it("handles empty or minimal song metadata gracefully", () => {
    const minimalSong: SongSummary = {
      id: "song-empty",
      title: "",
      artist: "",
      album: "",
    };
    render(
      <TrackContextMenu
        {...defaultProps}
        menu={{ song: minimalSong, index: 0, x: 0, y: 0 }}
        rating={undefined}
        disliked={false}
        onSetRating={vi.fn()}
        onToggleDislike={vi.fn()}
      />
    );

    expect(screen.getByText("Rate song")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Don't recommend this song" })).toBeInTheDocument();
  });

  it("supports multi-target selections", () => {
    const onSetRating = vi.fn();
    const onToggleDislike = vi.fn();
    render(
      <TrackContextMenu
        {...defaultProps}
        targetCount={42}
        rating={2}
        disliked={false}
        onSetRating={onSetRating}
        onToggleDislike={onToggleDislike}
      />
    );

    expect(screen.getByRole("menu", { name: "42 songs" })).toBeInTheDocument();
    expect(screen.getByText("Rating: 2/5")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rate 4 stars" }));
    expect(onSetRating).toHaveBeenCalledWith(4);
  });

  it("renders Sleep timer item when onSleepTimer is provided", () => {
    const onSleepTimer = vi.fn();
    const onClose = vi.fn();
    render(
      <TrackContextMenu
        {...defaultProps}
        onClose={onClose}
        onSleepTimer={onSleepTimer}
      />
    );

    const sleepItem = screen.getByRole("menuitem", { name: "Sleep timer" });
    expect(sleepItem).toBeInTheDocument();

    fireEvent.click(sleepItem);
    expect(onSleepTimer).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not render Sleep timer item when onSleepTimer is omitted", () => {
    render(<TrackContextMenu {...defaultProps} />);
    expect(screen.queryByRole("menuitem", { name: "Sleep timer" })).not.toBeInTheDocument();
  });
});
