import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "../App";
import { ShuffleToggle } from "./DesktopViews";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

describe("per-list shuffle", () => {
  const scope = "music.example.test|elijah";
  const connected = {
    server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
    albums: [{ id: "album-1", title: "Test Album", artist: "Test Artist", coverArt: "art-1" }],
    artists: [],
    playlists: [],
    starredSongs: [],
    starredAlbums: [],
    starredArtists: [],
  };

  const albumDetail = {
    id: "album-1",
    title: "Test Album",
    artist: "Test Artist",
    coverArt: "art-1",
    songs: [
      { id: "song-1", title: "Track 1", artist: "Test Artist", album: "Test Album", duration: 180 },
      { id: "song-2", title: "Track 2", artist: "Test Artist", album: "Test Album", duration: 200 },
      { id: "song-3", title: "Track 3", artist: "Test Artist", album: "Test Album", duration: 220 },
    ],
  };

  beforeEach(() => {
    localStorage.clear();
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve(connected);
      if (command === "get_album") return Promise.resolve(albumDetail);
      if (command === "list_downloads") return Promise.resolve([]);
      if (command === "connect_snapshot") return Promise.resolve({ devices: [] });
      if (command === "pending_scrobble_count") return Promise.resolve(0);
      if (command === "stream_url") return Promise.resolve("http://localhost/stream");
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ShuffleToggle button renders the active class for styling the dot when armed", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<ShuffleToggle armed={false} onToggle={onToggle} />);
    const button = screen.getByRole("button", { name: "Enable shuffle" });
    expect(button).toHaveClass("collection-icon-action");
    expect(button).not.toHaveClass("collection-icon-action--active");
    expect(button).toHaveAttribute("aria-pressed", "false");

    rerender(<ShuffleToggle armed={true} onToggle={onToggle} />);
    const activeBtn = screen.getByRole("button", { name: "Disable shuffle" });
    expect(activeBtn).toHaveClass("collection-icon-action", "collection-icon-action--active");
    expect(activeBtn).toHaveAttribute("aria-pressed", "true");
  });

  it("toggles saved shuffle preference on an unplayed detail page without altering playback", async () => {
    render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });

    // Open Album 1
    const albumCard = (await screen.findAllByText("Test Album"))[0];
    fireEvent.click(albumCard);
    expect(await screen.findByText("Track 1")).toBeInTheDocument();

    // The detail page shuffle button starts unarmed (preference off)
    const detailShuffleBtn = screen.getByRole("button", { name: "Enable shuffle" });
    expect(detailShuffleBtn).toHaveAttribute("aria-pressed", "false");

    // Player bar shuffle starts off
    const playerBarShuffleBtn = screen.getAllByRole("button", { name: "Shuffle" })[0];
    expect(playerBarShuffleBtn).toHaveAttribute("aria-pressed", "false");

    // Click shuffle on the detail page: sets saved preference for album-1
    fireEvent.click(detailShuffleBtn);

    // Detail page button turns armed
    expect(detailShuffleBtn).toHaveAttribute("aria-pressed", "true");
    expect(detailShuffleBtn).toHaveClass("collection-icon-action--active");

    // Saved in localStorage under profile scope
    const saved = JSON.parse(localStorage.getItem(`splice.shuffled-lists.v1:${encodeURIComponent(scope)}`) ?? "[]");
    expect(saved).toContain("album-album-1");

    // Player bar remains unchanged (playback was not touched)
    expect(playerBarShuffleBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("Track 1")).toBeInTheDocument();
  });

  it("starts the list shuffled when played with a saved shuffle preference", async () => {
    // Pre-seed album-1 as shuffled in localStorage
    localStorage.setItem(
      `splice.shuffled-lists.v1:${encodeURIComponent(scope)}`,
      JSON.stringify(["album-album-1"])
    );

    render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });

    // Open Album 1
    const albumCard = (await screen.findAllByText("Test Album"))[0];
    fireEvent.click(albumCard);
    expect(await screen.findByText("Track 1")).toBeInTheDocument();

    // Detail page shuffle button displays armed
    const detailShuffleBtn = screen.getByRole("button", { name: "Disable shuffle" });
    expect(detailShuffleBtn).toHaveAttribute("aria-pressed", "true");

    // Player bar still shows live playback is not shuffled
    const playerBarShuffleBtn = screen.getAllByRole("button", { name: "Shuffle" })[0];
    expect(playerBarShuffleBtn).toHaveAttribute("aria-pressed", "false");

    // Play album using track row or play button
    const trackRow = screen.getByText("Track 1");
    fireEvent.doubleClick(trackRow);

    // Live playback should now engage shuffle
    await waitFor(() => {
      expect(playerBarShuffleBtn).toHaveAttribute("aria-pressed", "true");
    });

    // Now that Album 1 is playing, toggling shuffle on its page controls the live queue
    fireEvent.click(detailShuffleBtn);
    await waitFor(() => {
      expect(playerBarShuffleBtn).toHaveAttribute("aria-pressed", "false");
    });
  });

  it("turns shuffle off when autoplay appends similar songs at the end of the queue", async () => {
    const singleSongAlbum = {
      ...albumDetail,
      songs: [albumDetail.songs[0]],
    };
    const radioSongs = [
      { id: "radio-1", title: "Radio 1", artist: "Test Artist", album: "Test Album", duration: 180 },
    ];
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve(connected);
      if (command === "get_album") return Promise.resolve(singleSongAlbum);
      if (command === "get_radio") return Promise.resolve({ songs: radioSongs });
      if (command === "list_downloads") return Promise.resolve([]);
      if (command === "connect_snapshot") return Promise.resolve({ devices: [] });
      if (command === "pending_scrobble_count") return Promise.resolve(0);
      if (command === "stream_url") return Promise.resolve("http://localhost/stream");
      return Promise.resolve(undefined);
    });

    localStorage.setItem(
      `splice.shuffled-lists.v1:${encodeURIComponent(scope)}`,
      JSON.stringify(["album-album-1"])
    );

    render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });

    const albumCard = (await screen.findAllByText("Test Album"))[0];
    fireEvent.click(albumCard);
    expect(await screen.findByText("Track 1")).toBeInTheDocument();

    const trackRow = screen.getByText("Track 1");
    fireEvent.doubleClick(trackRow);

    const playerBarShuffleBtn = screen.getAllByRole("button", { name: "Shuffle" })[0];
    await waitFor(() => {
      expect(playerBarShuffleBtn).toHaveAttribute("aria-pressed", "true");
    });

    const nextBtn = screen.getByRole("button", { name: "Next" });
    fireEvent.click(nextBtn);

    await waitFor(() => {
      expect(playerBarShuffleBtn).toHaveAttribute("aria-pressed", "false");
    });
  });
});
