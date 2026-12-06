import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AudioMuseModal } from "./AudioMuseModal";
import { flatEqualizer } from "../lib/equalizer";
import { defaultSettings, type DesktopSettings } from "../lib/settings";
import type { SongSummary } from "../types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const baseSettings: DesktopSettings = {
  lyricsWordHighlight: defaultSettings.lyricsWordHighlight,
  lyricsWordHighlightStyle: defaultSettings.lyricsWordHighlightStyle,
  replayGain: defaultSettings.replayGain,
  shuffleMode: "fewerRepeats",
  libraryGridView: true,
  lyricsAutoScroll: true,
  lyricsTextSize: "standard",
  lyricsSource: "auto",
  hideExternalPlaylists: false,
  streamQuality: 0,
  streamFormat: "mp3",
  downloadQuality: 0,
  downloadFormat: "mp3",
  dataSaver: false,
  offlineMode: false,
  crossfadeSeconds: 0,
  gapless: true,
  autoplay: true,
  equalizer: flatEqualizer,
  hideExplicitContent: false,
  keepPlayingInBackground: false,
  showTrackQuality: false,
  homeRowOrder: [],
  hiddenHomeRows: [],
  audioMuseEnabled: true,
  audioMuseAddress: "https://audiomuse.test",
  audioMuseToken: "secret-token",
  audioMuseServerName: "navidrome",
  audioMuseSongCount: 25,
  audioMuseLimitArtists: true,
  audioMuseRadiusSimilarity: true,
  audioMuseAllowsSelfSignedCert: false,
};

const sampleSongs: SongSummary[] = [
  { id: "song-1", title: "Autumn Leaves", artist: "Bill Evans", album: "Portrait in Jazz", duration: 325, track: 1, year: 1960 },
  { id: "song-2", title: "Blue in Green", artist: "Miles Davis", album: "Kind of Blue", duration: 337, track: 3, year: 1959 },
  { id: "song-3", title: "My Funny Valentine", artist: "Chet Baker", album: "Sings", duration: 138, track: 2, year: 1954 },
];

describe("AudioMuseModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders modes and allows switching between Describe, Song Path, and Similar songs", () => {
    render(
      <AudioMuseModal
        offline={false}
        onAddToQueue={vi.fn()}
        onCancel={vi.fn()}
        onPlay={vi.fn()}
        onSavePlaylist={vi.fn()}
        settings={baseSettings}
      />
    );

    expect(screen.getByRole("heading", { name: "Create with AudioMuse" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Describe" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Song Path" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Similar songs" })).toBeInTheDocument();

    // Default is Describe mode
    expect(screen.getByPlaceholderText("Describe the music")).toBeInTheDocument();
    expect(screen.getByText("Rainy day jazz")).toBeInTheDocument();

    // Switch to Song Path
    fireEvent.click(screen.getByRole("button", { name: "Song Path" }));
    expect(screen.getByText("Pick a first and a last song. AudioMuse fills in songs that move from one sound to the other.")).toBeInTheDocument();

    // Switch to Similar songs
    fireEvent.click(screen.getByRole("button", { name: "Similar songs" }));
    expect(screen.getByText("Pick up to five songs. AudioMuse finds songs that sound like them.")).toBeInTheDocument();
  });

  it("disables generate button when prompt is empty and enables when filled", () => {
    render(
      <AudioMuseModal
        offline={false}
        onAddToQueue={vi.fn()}
        onCancel={vi.fn()}
        onPlay={vi.fn()}
        onSavePlaylist={vi.fn()}
        settings={baseSettings}
      />
    );

    const generateBtn = screen.getByRole("button", { name: "Generate" });
    expect(generateBtn).toBeDisabled();

    // Click an example chip
    fireEvent.click(screen.getByText("Rainy day jazz"));
    expect(generateBtn).not.toBeDisabled();

    // Clear input
    const input = screen.getByPlaceholderText("Describe the music");
    fireEvent.change(input, { target: { value: "   " } });
    expect(generateBtn).toBeDisabled();
  });

  it("adjusts song count using minus and plus buttons within 5 to 100", () => {
    render(
      <AudioMuseModal
        offline={false}
        onAddToQueue={vi.fn()}
        onCancel={vi.fn()}
        onPlay={vi.fn()}
        onSavePlaylist={vi.fn()}
        settings={{ ...baseSettings, audioMuseSongCount: 10 }}
      />
    );

    expect(screen.getByText("10 songs")).toBeInTheDocument();

    const minusBtn = screen.getByRole("button", { name: "Fewer songs" });
    const plusBtn = screen.getByRole("button", { name: "More songs" });

    fireEvent.click(minusBtn);
    expect(screen.getByText("5 songs")).toBeInTheDocument();
    expect(minusBtn).toBeDisabled(); // 5 is lower bound

    fireEvent.click(plusBtn);
    expect(screen.getByText("10 songs")).toBeInTheDocument();
    expect(minusBtn).not.toBeDisabled();
  });

  it("shows offline warning and disables generate when offline", () => {
    render(
      <AudioMuseModal
        offline={true}
        onAddToQueue={vi.fn()}
        onCancel={vi.fn()}
        onPlay={vi.fn()}
        onSavePlaylist={vi.fn()}
        settings={baseSettings}
      />
    );

    fireEvent.click(screen.getByText("Rainy day jazz"));
    expect(screen.getByText("Connect to generate or save a playlist.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
  });

  it("generates a playlist, displays preview, and allows play, queue, and save", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "audiomuse_generate") {
        return Promise.resolve([
          { id: "song-1", title: "Autumn Leaves", artist: "Bill Evans" },
          { id: "song-2", title: "Blue in Green", artist: "Miles Davis" },
        ]);
      }
      if (command === "get_songs_by_ids") {
        return Promise.resolve(sampleSongs.slice(0, 2));
      }
      return Promise.resolve(undefined);
    });

    const onPlay = vi.fn();
    const onAddToQueue = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <AudioMuseModal
        offline={false}
        onAddToQueue={onAddToQueue}
        onCancel={vi.fn()}
        onPlay={onPlay}
        onSavePlaylist={onSave}
        settings={baseSettings}
      />
    );

    fireEvent.click(screen.getByText("Rainy day jazz"));
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));

    // Preview view should appear
    expect(await screen.findByText("Rainy day jazz")).toBeInTheDocument();
    expect(screen.getByText(/AudioMuse • 2 songs/)).toBeInTheDocument();
    expect(screen.getByText("Autumn Leaves")).toBeInTheDocument();
    expect(screen.getByText("Blue in Green")).toBeInTheDocument();

    // Play action
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(onPlay).toHaveBeenCalledWith(sampleSongs.slice(0, 2), false);

    // Shuffle action
    fireEvent.click(screen.getByRole("button", { name: "Shuffle play" }));
    expect(onPlay).toHaveBeenCalledWith(expect.any(Array), true);

    // Queue action
    fireEvent.click(screen.getByRole("button", { name: "Add to queue" }));
    expect(onAddToQueue).toHaveBeenCalledWith(sampleSongs.slice(0, 2));

    // Remove a song from preview
    const removeBtns = screen.getAllByRole("button", { name: /Remove/ });
    fireEvent.click(removeBtns[0]);
    expect(screen.queryByText("Autumn Leaves")).not.toBeInTheDocument();
    expect(screen.getByText(/AudioMuse • 1 songs/)).toBeInTheDocument();

    // Save action
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith("Rainy day jazz", [sampleSongs[1]]);
  });

  it("handles Song Path journey generation between two songs", async () => {
    invoke.mockImplementation((command: string, args: any) => {
      if (command === "audiomuse_search_tracks") {
        return Promise.resolve([
          { id: "song-1", title: "Autumn Leaves", artist: "Bill Evans" },
          { id: "song-2", title: "Blue in Green", artist: "Miles Davis" },
        ]);
      }
      if (command === "audiomuse_generate") {
        return Promise.resolve([
          { id: "song-1", title: "Autumn Leaves", artist: "Bill Evans" },
          { id: "song-3", title: "My Funny Valentine", artist: "Chet Baker" },
          { id: "song-2", title: "Blue in Green", artist: "Miles Davis" },
        ]);
      }
      if (command === "get_songs_by_ids") {
        return Promise.resolve(sampleSongs);
      }
      return Promise.resolve(undefined);
    });

    render(
      <AudioMuseModal
        offline={false}
        onAddToQueue={vi.fn()}
        onCancel={vi.fn()}
        onPlay={vi.fn()}
        onSavePlaylist={vi.fn()}
        playingTrack={sampleSongs[0]}
        settings={baseSettings}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Song Path" }));

    // Pick currently playing track as Start song
    expect(screen.getByText(/Playing now • Bill Evans/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Autumn Leaves"));

    // "From" is now picked, now search and pick "To" song
    expect(screen.getByText("From")).toBeInTheDocument();
    const searchInput = screen.getByPlaceholderText("Find the last song");
    fireEvent.change(searchInput, { target: { value: "Blue" } });

    await waitFor(() => {
      expect(screen.getByText("Blue in Green")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("Blue in Green"));

    // Both start and end songs picked -> generate enabled
    const generateBtn = screen.getByRole("button", { name: "Generate" });
    expect(generateBtn).not.toBeDisabled();
    fireEvent.click(generateBtn);

    expect(await screen.findByText("Autumn Leaves to Blue in Green")).toBeInTheDocument();
    expect(screen.getByText(/AudioMuse • 3 songs/)).toBeInTheDocument();
  });

  it("displays server error message when generation fails", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "audiomuse_generate") {
        return Promise.reject("AudioMuse found no matching songs. Try another song or description.");
      }
      return Promise.resolve(undefined);
    });

    render(
      <AudioMuseModal
        offline={false}
        onAddToQueue={vi.fn()}
        onCancel={vi.fn()}
        onPlay={vi.fn()}
        onSavePlaylist={vi.fn()}
        settings={baseSettings}
      />
    );

    fireEvent.click(screen.getByText("Rainy day jazz"));
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));

    expect(await screen.findByText("AudioMuse found no matching songs. Try another song or description.")).toBeInTheDocument();
  });
});
