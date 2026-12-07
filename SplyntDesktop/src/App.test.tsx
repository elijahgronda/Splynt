import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { TrackTable } from "./components/Catalog";
import type { StatsReport, StatsRequest } from "./lib/listeningStats";
import { logPlay } from "./lib/playLog";
import { cacheConnectedLibrary, cacheDetail, cacheLibraryOverview } from "./lib/persistence";
import type { ListeningSnapshot, PlaylistDetail, SongSummary } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
const wallpaperFiles = vi.hoisted(() => ({
  readPhoto: vi.fn().mockResolvedValue(undefined),
  writePhoto: vi.fn().mockResolvedValue(undefined),
  decodePhoto: vi.fn().mockResolvedValue("blob:wallpaper"),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./lib/wallpaperFiles", () => wallpaperFiles);
vi.mock("./lib/listeningStats.worker?worker", async () => {
  const { buildStatsReport } = await import("./lib/listeningStats");
  return {
    default: class {
      onmessage?: (event: { data: StatsReport }) => void;

      postMessage(request: StatsRequest) {
        queueMicrotask(() => this.onmessage?.({ data: buildStatsReport(request) }));
      }

      terminate() {
        this.onmessage = undefined;
      }
    },
  };
});

describe("Splynt Desktop authentication", () => {
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    invoke.mockImplementation((command: string) => command === "restore_session" ? Promise.resolve(null) : Promise.resolve(undefined));
  });

  it("opens on login with no sample library", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Connect to your server" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).not.toBeInTheDocument();
    expect(screen.queryByText("No track selected")).not.toBeInTheDocument();
  });

  it("lets people skip a stalled automatic sign-in", async () => {
    vi.useFakeTimers();
    invoke.mockImplementation((command: string) => command === "restore_session" ? new Promise(() => undefined) : Promise.resolve(undefined));
    const view = render(<App />);

    expect(screen.getByRole("main", { name: "Opening Splynt" })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(3_500);
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue without waiting" }));
    // The front door reads the saved servers before it picks a form.
    await act(async () => {
      for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    });

    expect(screen.getByRole("heading", { name: "Connect to your server" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Automatic sign-in was skipped");
    view.unmount();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("enters the real server shell only after a successful login", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [{ id: "server-album-1", title: "Server Album", artist: "Server Artist", year: 2026 }],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(null);
      if (command === "connect_server") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: connected.albums, artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "media_url") return Promise.resolve("splice-media://localhost/cover?id=cover");
      return Promise.resolve(undefined);
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Server address"), { target: { value: "https://music.example.test" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "elijah" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(screen.getByRole("navigation", { name: "Main navigation" })).toBeInTheDocument());
    expect(screen.getByText("Server Album")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("connect_server", {
      request: {
        server: "https://music.example.test",
        username: "elijah",
        password: "secret",
        allowsSelfSigned: false,
        rememberMe: true,
        headers: [],
      },
    });
  });

  it("opens the library rail at its default width on a fresh profile", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah" },
      albums: [{ id: "server-album-1", title: "Server Album", artist: "Server Artist" }],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(null);
      if (command === "connect_server") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [], genres: [] });
      if (command === "load_library") return Promise.resolve({ albums: connected.albums, artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      return Promise.resolve(undefined);
    });
    render(<App />);
    fireEvent.change(await screen.findByLabelText("Server address"), { target: { value: "https://music.example.test" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "elijah" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    // A missing width used to read back as 0 and collapse the rail to its 72px
    // minimum, hiding library search, filters and collection names.
    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
    expect(shell.style.getPropertyValue("--context-width")).toBe("340px");
    expect(screen.getByLabelText("Search your library")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    expect(screen.getByRole("menuitem", { name: /Sign out/ })).toBeInTheDocument();
  });

  it("opens Account and server in Settings to switch servers", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      return Promise.resolve(undefined);
    });
    render(<App />);

    await screen.findByRole("navigation", { name: "Main navigation" });
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Switch server" }));

    expect(await screen.findByRole("heading", { name: "Account and server" })).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("disconnect_server", expect.anything());
  });

  it("finds ReplayGain in Settings and uses Automatic album gain when playing an album card", async () => {
    const server = { displayHost: "music.example.test", username: "elijah" };
    const album = { id: "album", title: "Tagged Album", artist: "Artist" };
    const song = { id: "song", title: "Tagged Song", artist: "Artist", album: album.title, albumId: album.id,
      replayGain: { trackGain: -6, albumGain: -20 } };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve({ server, albums: [album] });
      if (command === "load_home") return Promise.resolve({ newest: [album], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [album], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_album") return Promise.resolve({ ...album, songs: [song] });
      if (command === "media_url") return Promise.resolve("http://127.0.0.1/stream");
      if (command === "connect_snapshot") return new Promise(() => undefined);
      return Promise.resolve(undefined);
    });
    const play = vi.spyOn(HTMLMediaElement.prototype, "play");
    try {
      render(<App />);
      const nav = await screen.findByRole("navigation", { name: "Main navigation" });
      fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
      fireEvent.change(await screen.findByRole("searchbox", { name: "Search settings" }), { target: { value: "replaygain" } });
      const mode = screen.getByRole("combobox", { name: "ReplayGain" });
      expect(mode).toHaveValue("off");
      expect(screen.queryByRole("slider", { name: "ReplayGain preamp" })).not.toBeInTheDocument();
      fireEvent.change(mode, { target: { value: "auto" } });
      expect(screen.getByRole("slider", { name: "ReplayGain preamp" })).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: /^Prevent clipping/ })).toBeChecked();
      const scope = encodeURIComponent(`${server.displayHost}|${server.username}`);
      expect(JSON.parse(localStorage.getItem(`splice.settings.v1:${scope}`)!).replayGain.mode).toBe("auto");

      fireEvent.click(within(nav).getByRole("button", { name: "Home" }));
      fireEvent.click(await screen.findByRole("button", { name: "Play Tagged Album" }));
      await waitFor(() => expect(play).toHaveBeenCalled());
      expect((play.mock.contexts[0] as HTMLMediaElement).volume).toBeCloseTo(0.08);
    } finally {
      play.mockRestore();
    }
  });

  it("shows plays waiting to sync in settings and flushes them when online", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      if (command === "pending_scrobble_count") return Promise.resolve(5);
      if (command === "flush_pending_scrobbles") return Promise.resolve(5);
      return Promise.resolve(undefined);
    });
    render(<App />);

    await screen.findByRole("navigation", { name: "Main navigation" });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("flush_pending_scrobbles"));

    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    expect(await screen.findByText("Plays waiting to sync")).toBeInTheDocument();
    expect(screen.getByText(/5 — sent when your server is reachable/)).toBeInTheDocument();
  });

  it("allows setting sleep timer to end of track from settings", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      return Promise.resolve(undefined);
    });
    render(<App />);

    await screen.findByRole("navigation", { name: "Main navigation" });
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    const select = await screen.findByLabelText("Sleep timer");
    fireEvent.change(select, { target: { value: "endOfTrack" } });

    expect(await screen.findByText("Playback stops when this track finishes.")).toBeInTheDocument();
    expect(screen.getByText("Playback stops at the end of this track")).toBeInTheDocument();
  });

  it("signs out without asking and keeps the saved server", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      return Promise.resolve(undefined);
    });
    render(<App />);

    await screen.findByRole("navigation", { name: "Main navigation" });
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("disconnect_server", { forgetSavedLogin: false }));
    expect(await screen.findByRole("heading", { name: "Connect to your server" })).toBeInTheDocument();
  });

  it("keeps login visible after a rejected connection", async () => {
    invoke.mockImplementation((command: string) => command === "restore_session" ? Promise.resolve(null) : Promise.reject("Wrong username or password."));
    render(<App />);
    fireEvent.change(await screen.findByLabelText("Server address"), { target: { value: "https://music.example.test" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "elijah" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong username or password.");
    expect(screen.getByRole("heading", { name: "Connect to your server" })).toBeInTheDocument();
  });

  it("opens the last cached library when a saved server is temporarily offline", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [{ id: "cached-album", title: "Cached Album", artist: "Cached Artist" }],
      connection: { status: "online" as const },
    };
    localStorage.setItem("splice.desktop.active-cache.v1", JSON.stringify({
      identity: "music.example.test|elijah",
      library: connected,
      savedAt: Date.now(),
    }));
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.reject("Could not reach music.example.test.");
      if (command === "load_home" || command === "load_library") return Promise.reject("Offline");
      if (command === "connect_snapshot") return Promise.resolve({ isAvailable: false, peers: [], commands: [] });
      return Promise.resolve(undefined);
    });

    render(<App />);

    expect(await screen.findByRole("navigation", { name: "Main navigation" })).toBeInTheDocument();
    expect(screen.getByText("Server unavailable")).toBeInTheDocument();
    expect(screen.getByText("Cached Album")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Connect to your server" })).not.toBeInTheDocument();
  });

  it("drives another device from the player bar once playback moves there", async () => {
    const song = { id: "server-song-1", title: "Server Song", artist: "Server Artist", album: "Server Album", duration: 200, coverArt: "cover" };
    const album = { id: "server-album-1", title: "Server Album", artist: "Server Artist", year: 2026 };
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [album],
    };
    // Paused, so this computer does not follow it on its own: the test is
    // about choosing it. It starts playing when the handoff reaches it.
    const peer = {
      id: "peer-tv", name: "Living Room", platform: "tvOS",
      playback: { trackID: "server-song-1", title: "Server Song", artist: "Server Artist", album: "Server Album", coverArtID: "cover", isPlaying: false, position: 12, duration: 200 },
      updatedAt: 0,
    };
    const sent: { peerId: string; command: { name: string; value?: number } }[] = [];
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) => {
      if (command === "restore_session") return Promise.resolve(null);
      if (command === "connect_server") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [album], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [album], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_album") return Promise.resolve({ ...album, songs: [song], duration: song.duration });
      if (command === "media_url") return Promise.resolve("splice-media://localhost/media?id=server-song-1");
      if (command === "connect_snapshot") return Promise.resolve({ isAvailable: true, localDeviceId: "this-desktop", peers: [peer], commands: [] });
      if (command === "send_connect_command") {
        const entry = args as { peerId: string; command: { name: string } };
        sent.push(entry);
        if (entry.command.name === "handoff") peer.playback.isPlaying = true;
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Server address"), { target: { value: "https://music.example.test" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "elijah" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByRole("navigation", { name: "Main navigation" });

    fireEvent.click(await screen.findByRole("button", { name: "Play Server Album" }));
    expect(await screen.findByText("Server Song")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Splynt Connect devices" }));
    const devices = await screen.findByRole("complementary", { name: "Devices" });
    fireEvent.click(await within(devices).findByRole("button", { name: "Play on Living Room" }));

    // The bar now says where the audio is, and its transport addresses that peer.
    const bar = screen.getByLabelText("Player");
    await within(bar).findByRole("button", { name: /Playing on Living Room/ });
    expect(sent.map((entry) => entry.command.name)).toContain("handoff");

    sent.length = 0;
    fireEvent.click(within(bar).getByRole("button", { name: "Next" }));
    fireEvent.click(within(bar).getByRole("button", { name: "Previous" }));
    await waitFor(() => expect(sent.map((entry) => entry.command.name)).toEqual(["next", "previous"]));
    expect(sent.every((entry) => entry.peerId === "peer-tv")).toBe(true);

    // Play state is the peer's, not this device's silent audio element.
    expect(await within(bar).findByRole("button", { name: "Pause" })).toBeInTheDocument();

    // Taking it back ends the mode. The button says which computer "here" is:
    // it used to sit beside "Play on Living Room" at equal weight, with the
    // two words pointing at different machines.
    fireEvent.click(within(devices).getByRole("button", { name: "Play on this computer" }));
    await waitFor(() => expect(within(bar).queryByRole("button", { name: /Playing on Living Room/ })).not.toBeInTheDocument());
  });

  it.each(["empty", "server error", "offline", "go offline with lyrics loaded"])("keeps lyrics usable with %s", async (mode) => {
    const server = { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" };
    const scope = encodeURIComponent(`${server.displayHost}|${server.username}`);
    const song = { id: "song", title: "Song", artist: "Artist", duration: 120 };
    localStorage.setItem(`splice.playback.v2:${scope}`, JSON.stringify({ queue: [song], index: 0, position: 2 }));
    localStorage.setItem(`splice.settings.v1:${scope}`, JSON.stringify({ offlineMode: mode === "offline" }));
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve({ server, albums: [] });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_lyrics") {
        if (mode === "server error") return Promise.reject("Server unavailable");
        if (mode === "go offline with lyrics loaded") {
          return Promise.resolve({ synced: true, lines: [{ start: 0, value: "Cached lyric", words: [{ start: 0, value: "Cached " }, { start: 1, value: "lyric" }] }] });
        }
        return Promise.resolve({ synced: false, lines: [] });
      }
      return Promise.resolve(undefined);
    });
    render(<App />);
    const bar = await screen.findByLabelText("Player");
    fireEvent.click(within(bar).getByRole("button", { name: "Lyrics" }));
    if (mode === "go offline with lyrics loaded") {
      const line = await screen.findByRole("button", { name: "Cached lyric" });
      expect(line.querySelectorAll(".full-lyrics__word")).toHaveLength(2);
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.keyDown(window, { key: ",", ctrlKey: true, metaKey: true });
      const offline = await screen.findByRole("checkbox", { name: /^Offline mode/ });
      fireEvent.click(offline);
      fireEvent.click(within(bar).getByRole("button", { name: "Lyrics" }));
      expect(await screen.findByRole("button", { name: "Cached lyric" })).toBeInTheDocument();
    } else {
      expect(await screen.findByText("Looks like we don't have the lyrics for this song.")).toBeInTheDocument();
    }
    expect(invoke.mock.calls.filter(([command]) => command === "get_lyrics")).toHaveLength(mode === "offline" ? 0 : 1);
    expect(bar).toBeInTheDocument();
  });

  it("keeps the persistent player mounted across panels and expanded playback", async () => {
    const album = { id: "server-album-1", title: "Server Album", artist: "Server Artist", year: 2026 };
    const song = { id: "server-song-1", title: "Server Song", artist: "Server Artist", album: album.title, albumId: album.id, duration: 225 };
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [album],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(null);
      if (command === "connect_server") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [album], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [album], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_album") return Promise.resolve({ ...album, songs: [song], duration: song.duration });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      if (command === "media_url") return Promise.resolve("splice-media://localhost/media?id=server-song-1");
      if (command === "get_lyrics") return Promise.resolve({ synced: true, lines: [{ start: 0, value: "First lyric" }, { start: 12, value: "Second lyric" }] });
      return Promise.resolve(undefined);
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Server address"), { target: { value: "https://music.example.test" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "elijah" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByRole("navigation", { name: "Main navigation" });

    fireEvent.click(await screen.findByRole("button", { name: "Play Server Album" }));
    expect(await screen.findByText("Server Song")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(screen.getByRole("complementary", { name: "Queue" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close Queue" }));
    expect(screen.queryByRole("complementary", { name: "Queue" })).not.toBeInTheDocument();
    const artworkToggle = screen.getAllByRole("button", { name: "Now playing view" })[0];
    fireEvent.click(artworkToggle);
    expect(screen.getByRole("complementary", { name: "Now Playing" })).toBeInTheDocument();
    expect(localStorage.getItem("splice.panel")).toBe("nowPlaying");
    fireEvent.click(artworkToggle);
    expect(screen.queryByRole("complementary", { name: "Now Playing" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open full player" }));
    const fullPlayer = screen.getByRole("region", { name: "Expanded player" });
    expect(fullPlayer).toBeInTheDocument();
    expect(screen.getByLabelText("Player")).toBeInTheDocument();
    expect(within(fullPlayer).queryByRole("button", { name: "Shuffle" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Shuffle" })).toBeInTheDocument();
    expect(within(fullPlayer).getByRole("button", { name: "Exit full player" })).toHaveFocus();
    fireEvent.click(within(fullPlayer).getByRole("button", { name: "More options" }));
    fireEvent.click(within(fullPlayer).getByRole("menuitem", { name: "Open queue" }));
    expect(screen.getByRole("complementary", { name: "Queue" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Expanded player" })).toBeInTheDocument();
    fireEvent.click(within(fullPlayer).getByRole("radio", { name: "Show lyrics" }));
    expect(within(fullPlayer).getByRole("region", { name: "Lyrics" })).toHaveTextContent("First lyric");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Expanded player" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Player")).toBeInTheDocument();

    // The player bar's mic opens the now-playing view with lyrics beside the
    // art, and a second press slides them back out.
    const bar = screen.getByLabelText("Player");
    fireEvent.click(within(bar).getByRole("button", { name: "Lyrics" }));
    const lyricsView = screen.getByRole("region", { name: "Expanded player" });
    expect(within(lyricsView).getByRole("radio", { name: "Show lyrics" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(bar).getByRole("button", { name: "Lyrics" }));
    expect(within(lyricsView).getByRole("radio", { name: "Show artwork" })).toHaveAttribute("aria-checked", "true");
  });

  it("opens audio signal path and quality sheet from player bar and switches stream quality", async () => {
    const album = { id: "album-q", title: "Quality Album", artist: "Quality Artist", year: 2026 };
    const song = {
      id: "song-q",
      title: "Quality Song",
      artist: "Quality Artist",
      album: album.title,
      albumId: album.id,
      duration: 200,
      suffix: "flac",
      bitDepth: 24,
      samplingRate: 96000,
      channelCount: 2,
      bitRate: 2840,
    };
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [album],
    };
    const invokedPrefs: Record<string, unknown>[] = [];
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) => {
      if (command === "restore_session") return Promise.resolve(null);
      if (command === "connect_server") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [album], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [album], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_album") return Promise.resolve({ ...album, songs: [song], duration: song.duration });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      if (command === "media_url") return Promise.resolve("splice-media://localhost/media?id=song-q");
      if (command === "set_playback_prefs") {
        invokedPrefs.push(args?.prefs as Record<string, unknown>);
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });

    render(<App />);

    fireEvent.change(await screen.findByLabelText("Server address"), { target: { value: "https://music.example.test" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "elijah" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByRole("navigation", { name: "Main navigation" });

    // Start playback
    fireEvent.click(await screen.findByRole("button", { name: "Play Quality Album" }));
    expect(await screen.findByText("Quality Song")).toBeInTheDocument();

    // Click Audio quality button in PlayerBar
    const qualityButton = screen.getByRole("button", { name: "Audio quality" });
    fireEvent.click(qualityButton);

    // Modal dialog is opened
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Audio Signal Path" })).toBeInTheDocument();
    expect(screen.getByText(/FLAC · 24-bit · 96 kHz · Stereo · 2840 kbps/)).toBeInTheDocument();
    expect(screen.getByText("Lossless")).toBeInTheDocument();

    // Switch streaming quality tier to High (320 kbps)
    const highTier = screen.getByRole("radio", { name: /High/i });
    fireEvent.click(highTier);

    // Dialog closes with Done
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Verify set_playback_prefs was called with streamBitRate 320
    await waitFor(() => {
      expect(invokedPrefs.some((p) => p.streamBitRate === 320)).toBe(true);
    });
  });
});

describe("advanced listening analytics", () => {
  const server = { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" };
  const scope = "music.example.test|elijah";
  const artist = { id: "night-shift", name: "The Night Shift", albums: [] };
  const album = { id: "night-music", title: "Night Music", artist: artist.name, artistId: artist.id };
  const late = { id: "late", title: "After Hours", artist: artist.name, artistId: artist.id, album: album.title, albumId: album.id, duration: 180 };
  const early = { ...late, id: "early", title: "First Light", duration: 120 };

  function mockStats(snapshot: ListeningSnapshot | null = null) {
    const load = vi.fn().mockResolvedValue(snapshot);
    const coverage = vi.fn().mockResolvedValue({ heard: 2, total: 4 });
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve({ server, albums: [] });
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "load_listening_snapshot") return load();
      if (command === "get_artist_listening_coverage") return coverage();
      if (command === "get_artist") return Promise.resolve(artist);
      if (command === "get_album") return Promise.resolve({ ...album, songs: [late, early] });
      if (command === "connect_snapshot") return new Promise(() => undefined);
      if (command === "media_url") return Promise.resolve("splice-media://localhost/media");
      return Promise.resolve(undefined);
    });
    return { load, coverage };
  }

  async function openStats() {
    const app = render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Stats" }));
    await screen.findByRole("heading", { name: "Stats" });
    return app;
  }

  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
  });

  it("shows the listening clock and opens artist and album stats within the selected period", async () => {
    const now = new Date();
    const night = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2, 2);
    const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 40, 8);
    const old = new Date(now.getFullYear() - 1, 0, 1, 16);
    const { load } = mockStats({
      plays: [
        { trackId: early.id, at: +old / 1000 },
        ...[0, 60, 120].map((seconds) => ({ trackId: late.id, at: +night / 1000 + seconds })),
        { trackId: early.id, at: +morning / 1000 },
      ],
      playedSongs: [{ ...late, playCount: 3 }, { ...early, playCount: 2 }],
    });
    await openStats();
    const period = screen.getByRole("radio", { name: "90 days" });
    period.focus();
    fireEvent.click(period);
    const clock = await screen.findByRole("figure", { name: "Plays by hour of the day" });
    expect(period).toHaveFocus();
    expect(within(clock).getAllByRole("img")).toHaveLength(24);
    const hour = night.toLocaleTimeString(undefined, { hour: "numeric" });
    expect(within(clock).getByRole("img", { name: `${hour}: 3 plays (busiest hour)` })).toBeInTheDocument();
    expect(screen.getByText(/Night Owl.*Busiest hour: 2 in the morning/)).toBeInTheDocument();

    fireEvent.click(within(await screen.findByRole("region", { name: "Top artists" })).getByRole("button", { name: /The Night Shift.*4 plays/ }));
    expect(await screen.findByRole("heading", { name: artist.name })).toBeInTheDocument();
    expect(screen.getByText("90 days · Artist stats")).toBeInTheDocument();
    expect(screen.getByText("First played")).toBeInTheDocument();
    expect(screen.getByText("Last played")).toBeInTheDocument();
    expect(screen.getByText("Biggest month")).toBeInTheDocument();
    expect(screen.getByText("Biggest day")).toBeInTheDocument();
    expect(screen.getByText("11 min")).toBeInTheDocument();
    const monthly = screen.getByRole("figure", { name: "Plays by month" });
    expect(within(monthly).getByRole("img", { name: /3 plays \(busiest month\)/ })).toBeInTheDocument();
    expect(await screen.findByRole("progressbar", { name: "Artist catalogue heard" })).toHaveAttribute("value", "2");
    expect(invoke).toHaveBeenCalledWith("get_artist_listening_coverage", expect.objectContaining({ artistId: artist.id, heardIds: expect.arrayContaining([early.id, late.id]) }));
    expect(invoke).not.toHaveBeenCalledWith("get_artist", expect.anything());

    fireEvent.click(screen.getByRole("button", { name: /Play First Light/ }));
    expect(within(screen.getByLabelText("Player")).getByText("First Light")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("radio", { name: "90 days" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(await screen.findByRole("heading", { name: artist.name })).toBeInTheDocument();
    expect(within(screen.getByLabelText("Player")).getByText("First Light")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: /Night Music.*4 plays/ }));
    expect(await screen.findByText("90 days · Album stats")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Album page" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("get_album", { id: album.id }));
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    expect(await screen.findByText("90 days · Album stats")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Player")).getByText("First Light")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it.each(["offline", "snapshot error", "coverage error"] as const)("keeps artist stats usable with %s", async (mode) => {
    const song = mode === "offline" ? { ...late, artistId: undefined } : late;
    logPlay(scope, song);
    if (mode === "offline") localStorage.setItem(`splice.settings.v1:${encodeURIComponent(scope)}`, JSON.stringify({ offlineMode: true }));
    const { load, coverage } = mockStats();
    if (mode === "snapshot error") load.mockRejectedValue("Server unavailable");
    if (mode === "coverage error") coverage.mockRejectedValue("Catalogue unavailable");

    await openStats();
    expect(screen.getByText("From this computer")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("region", { name: "Top artists" })).getByRole("button", { name: /The Night Shift.*1 play/ }));
    expect(await screen.findByRole("heading", { name: artist.name })).toBeInTheDocument();
    expect(screen.getByText("First played")).toBeInTheDocument();
    if (mode === "offline") {
      expect(load).not.toHaveBeenCalled();
      expect(coverage).not.toHaveBeenCalled();
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Artist page" })).not.toBeInTheDocument();
    }
    if (mode === "snapshot error") {
      expect(await screen.findByRole("progressbar", { name: "Artist catalogue heard" })).toBeInTheDocument();
    }
    if (mode === "coverage error") {
      // The request is async, and GitHub's Windows runner can reach this line first.
      await waitFor(() => expect(coverage).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Play After Hours/ })).toBeInTheDocument();
    }
  });

  it("leaves the listening clock out of empty and lifetime-only results", async () => {
    mockStats();
    const { unmount } = await openStats();
    expect(await screen.findByRole("heading", { name: "No plays in this period" })).toBeInTheDocument();
    expect(screen.queryByRole("figure", { name: "Plays by hour of the day" })).not.toBeInTheDocument();
    unmount();

    mockStats({ plays: null, playedSongs: [{ ...late, playCount: 3 }] });
    await openStats();
    expect(screen.queryByRole("figure", { name: "Plays by hour of the day" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Night Music.*3 plays/ }));
    expect(await screen.findByText("All time · Album stats")).toBeInTheDocument();
    expect(screen.queryByText("First played")).not.toBeInTheDocument();
    expect(screen.queryByText("Biggest day")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Play After Hours.*3 plays/ })).toBeInTheDocument();
  });

  it("limits detail rows to the top 25 while playing the full ranking from the header", async () => {
    const playedSongs = Array.from({ length: 800 }, (_, index) => ({
      ...late, id: `track-${index}`, title: `Song ${index + 1}`, playCount: 800 - index,
    }));
    mockStats({ plays: null, playedSongs });
    await openStats();
    fireEvent.click(screen.getByRole("button", { name: /Night Music/ }));
    const top = await screen.findByRole("region", { name: "Top songs" });
    expect(within(top).getAllByRole("button")).toHaveLength(25);
    expect(within(top).getByText("25 of 800 songs")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Play Night Music" }));
    const player = screen.getByLabelText("Player");
    expect(within(player).getByText("Song 1")).toBeInTheDocument();
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem(`splice.playback.v2:${encodeURIComponent(scope)}`) ?? "{}");
      expect(saved.queue).toHaveLength(800);
    });
  });
});

describe("recommended playlist songs", () => {
  const connected = { server: { displayHost: "music.example.test", username: "elijah" }, albums: [] };
  const settingsKey = "splice.settings.v1:music.example.test%7Celijah";
  const existing: SongSummary = { id: "seed", title: "Original song", artist: "Artist", album: "Album" };
  const candidates = Array.from({ length: 40 }, (_, index): SongSummary => ({
    id: `pick-${index + 1}`, title: `Pick ${index + 1}`, artist: "Artist", album: "Album",
  }));

  function mockPlaylist(overrides: Partial<PlaylistDetail> = {}) {
    let playlist: PlaylistDetail = { id: "list", name: "Road trip", owner: "elijah", songs: [existing], ...overrides };
    const getPlaylist = vi.fn(() => Promise.resolve(playlist));
    const getSuggestions = vi.fn().mockResolvedValue(candidates);
    const add = vi.fn((songId: string) => {
      playlist = { ...playlist, songs: [...playlist.songs, candidates.find((song) => song.id === songId)!] };
      return Promise.resolve(playlist);
    });
    invoke.mockImplementation((command: string, args?: { songId: string }) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [], genres: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [playlist], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_playlist") return getPlaylist();
      if (command === "get_playlist_suggestions") return getSuggestions();
      if (command === "add_suggested_playlist_track") return add(args!.songId);
      if (command === "media_url") return Promise.resolve("http://localhost/song");
      return Promise.resolve(undefined);
    });
    return { add, getPlaylist, getSuggestions, playlist };
  }

  async function openPlaylist() {
    render(<App />);
    const sidebar = await screen.findByRole("complementary");
    fireEvent.click(await within(sidebar).findByRole("button", { name: "Open Road trip" }));
    await screen.findByRole("heading", { name: "Road trip" });
  }

  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
  });

  it("keeps a pending row until the server confirms, then replaces it without changing selection or playback", async () => {
    const { add, getSuggestions, playlist } = mockPlaylist();
    let confirm!: (playlist: PlaylistDetail) => void;
    add.mockImplementationOnce(() => new Promise((resolve) => { confirm = resolve; }));
    await openPlaylist();
    const shelf = await screen.findByRole("region", { name: "Recommended songs" });
    const original = screen.getByRole("row", { name: /Original song/ });
    expect(original.compareDocumentPosition(shelf) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(shelf).getAllByRole("button", { name: /^Add / })).toHaveLength(10);
    fireEvent.click(original);
    const plus = within(shelf).getByRole("button", { name: "Add Pick 1 to Road trip" });
    plus.focus();
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(plus).toHaveAttribute("aria-disabled", "true");
    expect(add).toHaveBeenCalledExactlyOnceWith("pick-1");
    await act(async () => confirm({ ...playlist, songs: [existing, candidates[0]] }));

    expect(screen.getByRole("row", { name: /Pick 1/ })).toBeInTheDocument();
    expect(original).toHaveAttribute("aria-selected", "true");
    expect(within(shelf).queryByRole("button", { name: "Add Pick 1 to Road trip" })).not.toBeInTheDocument();
    expect(within(shelf).getAllByRole("button", { name: /^Add / })[0]).toHaveAccessibleName("Add Pick 11 to Road trip");
    expect(within(shelf).getByRole("button", { name: "Add Pick 11 to Road trip" })).toHaveFocus();
    expect(getSuggestions).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalledWith("media_url", expect.anything());
  });

  it("uses the same shelf on an empty playlist and plays just the selected suggestion", async () => {
    const { add } = mockPlaylist({ songs: [] });
    await openPlaylist();
    const shelf = await screen.findByRole("region", { name: "Recommended songs" });
    expect(within(shelf).queryByText("Based on the songs in this playlist")).not.toBeInTheDocument();
    fireEvent.click(within(shelf).getByRole("button", { name: "Play Pick 1" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("media_url", expect.objectContaining({ id: "pick-1" })));
    const player = screen.getByLabelText("Player");
    expect(within(player).getByText("Pick 1")).toBeInTheDocument();
    expect(add).not.toHaveBeenCalled();
  });

  it("refreshes using the IDs already shown and keeps the old rows while waiting", async () => {
    const { getSuggestions } = mockPlaylist();
    let resolve!: (songs: SongSummary[]) => void;
    getSuggestions.mockImplementationOnce(async () => candidates).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await openPlaylist();
    const shelf = await screen.findByRole("region", { name: "Recommended songs" });
    const refresh = await within(shelf).findByRole("button", { name: "Refresh" });
    fireEvent.click(refresh);
    expect(refresh).toBeDisabled();
    expect(within(shelf).getByRole("button", { name: "Add Pick 1 to Road trip" })).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("get_playlist_suggestions", {
      playlistId: "list", hideExplicit: false, avoiding: candidates.slice(0, 10).map((song) => song.id), refresh: 1,
    });
    await act(async () => resolve(candidates.slice(10)));
    expect(within(shelf).getByRole("button", { name: "Add Pick 11 to Road trip" })).toBeInTheDocument();
    expect(within(shelf).queryByRole("button", { name: "Add Pick 1 to Road trip" })).not.toBeInTheDocument();
  });

  it("keeps errors local and lets a failed load or add be retried", async () => {
    const { add, getSuggestions } = mockPlaylist();
    getSuggestions.mockRejectedValueOnce("Unavailable");
    add.mockRejectedValueOnce("Unavailable");
    await openPlaylist();
    const shelf = await screen.findByRole("region", { name: "Recommended songs" });
    fireEvent.click(await within(shelf).findByRole("button", { name: "Retry" }));
    const plus = await within(shelf).findByRole("button", { name: "Add Pick 1 to Road trip" });
    fireEvent.click(plus);
    expect(await within(shelf).findByRole("alert")).toHaveTextContent("Couldn't add Pick 1");
    expect(screen.getByRole("row", { name: /Original song/ })).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /Pick 1/ })).not.toBeInTheDocument();
    fireEvent.click(plus);
    expect(await screen.findByRole("row", { name: /Pick 1/ })).toBeInTheDocument();
  });

  it("hides an empty result and passes the explicit filter to the ranker", async () => {
    const { getSuggestions } = mockPlaylist({ songs: [] });
    localStorage.setItem(settingsKey, JSON.stringify({ hideExplicitContent: true }));
    getSuggestions.mockResolvedValue([]);
    await openPlaylist();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("get_playlist_suggestions", expect.objectContaining({ hideExplicit: true })));
    expect(screen.queryByRole("region", { name: "Recommended songs" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Let's find something for your playlist" })).toBeInTheDocument();
  });

  it("paints a cached playlist and waits for its live track list before asking for recommendations", async () => {
    const { getPlaylist, getSuggestions, playlist } = mockPlaylist();
    let finish!: (playlist: PlaylistDetail) => void;
    getPlaylist.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    cacheConnectedLibrary(connected);
    cacheDetail(connected, "playlist", playlist.id, playlist);
    await openPlaylist();
    expect(screen.getByRole("row", { name: /Original song/ })).toBeInTheDocument();
    expect(getSuggestions).not.toHaveBeenCalled();
    await act(async () => finish(playlist));
    expect(await screen.findByRole("region", { name: "Recommended songs" })).toBeInTheDocument();
    expect(getSuggestions).toHaveBeenCalledTimes(1);
  });

  it.each([{ owner: "someone-else" }, { readOnly: true }])("skips playlists the listener cannot edit (%j)", async (overrides) => {
    const { getSuggestions } = mockPlaylist(overrides);
    await openPlaylist();
    expect(screen.queryByRole("region", { name: "Recommended songs" })).not.toBeInTheDocument();
    expect(getSuggestions).not.toHaveBeenCalled();
  });

  it("leaves the cached playlist usable offline without asking for recommendations or updates", async () => {
    const { getSuggestions, add, playlist } = mockPlaylist();
    localStorage.setItem(settingsKey, JSON.stringify({ offlineMode: true }));
    cacheConnectedLibrary(connected);
    cacheLibraryOverview(connected, { albums: [], artists: [], playlists: [playlist], starredSongs: [], starredAlbums: [], starredArtists: [] });
    cacheDetail(connected, "playlist", playlist.id, playlist);
    await openPlaylist();
    expect(screen.getByText("Offline mode", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Original song/ })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recommended songs" })).not.toBeInTheDocument();
    expect(getSuggestions).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
});

describe("desktop appearance", () => {
  const connected = { server: { displayHost: "music.example.test", username: "elijah" }, albums: [] };
  const settingsKey = "splice.settings.v1:music.example.test%7Celijah";
  const photo = new File(["photo"], "mountains.jpg", { type: "image/jpeg" });
  const artwork = () => document.querySelector<HTMLImageElement>(".desktop-workspace .wallpaper-image");
  const shell = () => document.querySelector<HTMLElement>(".desktop-shell")!;

  function mockLibrary({ unavailable = false, large = false } = {}) {
    const albums = large ? Array.from({ length: 250 }, (_, index) => ({ id: `album-${index}`, title: `Album ${index}`, artist: "Artist" })) : [];
    invoke.mockImplementation(async (command: string) => {
      if (command === "restore_session") return connected;
      if (command === "load_home" || command === "load_library") {
        if (unavailable) throw new Error("Server unreachable");
        return command === "load_home"
          ? { newest: [], recent: [], frequent: [], random: [], genres: [] }
          : { albums, artists: [], playlists: [], starredSongs: [], starredAlbums: albums, starredArtists: [] };
      }
      if (command === "connect_snapshot") return new Promise(() => undefined);
    });
  }

  async function openSettings() {
    await screen.findByRole("navigation", { name: "Main navigation" });
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    return screen.findByRole("searchbox", { name: "Search settings" });
  }

  function choosePhoto(file: File) {
    fireEvent.change(screen.getByLabelText(/Choose photo|Replace photo/), { target: { files: [file] } });
  }

  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    wallpaperFiles.readPhoto.mockReset().mockResolvedValue(undefined);
    wallpaperFiles.writePhoto.mockReset().mockResolvedValue(undefined);
    wallpaperFiles.decodePhoto.mockReset().mockResolvedValue("blob:wallpaper");
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    mockLibrary();
  });

  it("keeps the default look and makes the current iOS swatches searchable and persistent", async () => {
    const view = render(<App />);
    const search = await openSettings();
    expect(shell().style.getPropertyValue("--green")).toBe("");
    expect(artwork()).toBeNull();
    fireEvent.change(search, { target: { value: "appearance accent" } });
    const swatches = await screen.findByRole("group", { name: "Accent color" });
    expect(within(swatches).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Green", "Blue", "Violet", "Rose", "Orange", "White"]);
    expect(within(swatches).getByRole("button", { name: "Green" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(swatches).getByRole("button", { name: "Violet" }));
    expect(shell().style.getPropertyValue("--green")).toBe("#bc9aff");
    view.unmount();
    render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });
    expect(shell().style.getPropertyValue("--green")).toBe("#bc9aff");
  });

  it("imports and adjusts a photo offline, honors screen choices, and resets without remounting the player", async () => {
    localStorage.setItem(settingsKey, JSON.stringify({ offlineMode: true }));
    const view = render(<App />);
    await openSettings();
    const player = screen.getByLabelText("Player");
    expect(screen.getByRole("button", { name: "Go online" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("App background"), { target: { value: "photo" } });
    expect(screen.queryByRole("slider", { name: "Background blur" })).not.toBeInTheDocument();
    choosePhoto(photo);
    const brightness = await screen.findByRole("slider", { name: "Background brightness" });
    const blur = screen.getByRole("slider", { name: "Background blur" });
    expect(brightness).toHaveValue("60");
    expect(brightness).toHaveAttribute("min", "20");
    expect(brightness).toHaveAttribute("max", "100");
    expect(blur).toHaveValue("3");
    expect(blur).toHaveAttribute("min", "0");
    expect(blur).toHaveAttribute("max", "20");
    fireEvent.input(brightness, { target: { value: "80" } });
    fireEvent.input(blur, { target: { value: "9" } });
    fireEvent.input(screen.getByRole("slider", { name: "Horizontal position" }), { target: { value: "30" } });
    fireEvent.click(within(screen.getByRole("group", { name: "Show on" })).getByRole("checkbox", { name: "Your Library" }));
    fireEvent.click(screen.getByRole("button", { name: "Blue" }));
    expect(wallpaperFiles.writePhoto).toHaveBeenCalledExactlyOnceWith(photo);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(artwork()).toHaveAttribute("src", "blob:wallpaper");
    expect(artwork()).toHaveStyle({ filter: "blur(9px) brightness(0.2)", objectPosition: "30% 50%" });
    fireEvent.click(screen.getByRole("button", { name: "Show Your Library page" }));
    expect(artwork()).toBeNull();
    const globalSearch = screen.getByPlaceholderText("What do you want to play?");
    fireEvent.focus(globalSearch);
    fireEvent.change(globalSearch, { target: { value: "nothing" } });
    expect(artwork()).toBeNull();
    fireEvent.blur(globalSearch);
    await waitFor(() => expect(artwork()).toBeInTheDocument());
    expect(screen.getByLabelText("Player")).toBe(player);
    expect(invoke).not.toHaveBeenCalledWith("load_home");
    expect(invoke).not.toHaveBeenCalledWith("load_library");

    view.unmount();
    wallpaperFiles.readPhoto.mockResolvedValue(photo);
    render(<App />);
    await waitFor(() => expect(artwork()).toHaveStyle({ filter: "blur(9px) brightness(0.2)" }));
    expect(shell().style.getPropertyValue("--green")).toBe("#76b5ff");
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Reset all settings?" })).getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(wallpaperFiles.writePhoto).toHaveBeenLastCalledWith(undefined));
    expect(shell().style.getPropertyValue("--green")).toBe("");
    expect(screen.getByLabelText("App background")).toHaveValue("default");
  });

  it("keeps the previous photo when a replacement fails while the server is unavailable", async () => {
    mockLibrary({ unavailable: true });
    render(<App />);
    await screen.findByText("Server unavailable", { selector: "strong" });
    await openSettings();
    fireEvent.change(screen.getByLabelText("App background"), { target: { value: "photo" } });
    fireEvent.change(screen.getByLabelText("Choose photo"), { target: { files: [] } });
    expect(wallpaperFiles.decodePhoto).not.toHaveBeenCalled();
    choosePhoto(photo);
    await screen.findByRole("button", { name: "Remove photo" });

    wallpaperFiles.decodePhoto.mockRejectedValueOnce(new Error("Unsupported photo"));
    choosePhoto(new File(["bad"], "bad.png", { type: "image/png" }));
    expect(await screen.findByText("Unsupported photo")).toBeInTheDocument();
    expect(wallpaperFiles.writePhoto).toHaveBeenCalledTimes(1);

    wallpaperFiles.decodePhoto.mockResolvedValueOnce("blob:replacement");
    wallpaperFiles.writePhoto.mockRejectedValueOnce(new Error("Disk full"));
    choosePhoto(new File(["another photo"], "new.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText("Couldn't save the background. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Photo preview" })).toHaveAttribute("src", "blob:wallpaper");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:replacement");
    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    await waitFor(() => expect(screen.queryByRole("img", { name: "Photo preview" })).not.toBeInTheDocument());
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:wallpaper");
  });

  it("keeps a single wallpaper outside the library scroller even when the library is long", async () => {
    mockLibrary({ large: true });
    render(<App />);
    await openSettings();
    fireEvent.change(screen.getByLabelText("App background"), { target: { value: "photo" } });
    choosePhoto(photo);
    await screen.findByRole("button", { name: "Remove photo" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show Your Library page" })));
    const scroller = document.querySelector<HTMLElement>(".desktop-content")!;
    const image = artwork();
    expect(image).toBeInTheDocument();
    expect(scroller).not.toContainElement(image);
    const showMore = await within(scroller).findByRole("button", { name: "Show more" });
    expect(scroller).toHaveTextContent("240 of 250");
    fireEvent.click(showMore);
    expect(within(scroller).queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
    fireEvent.scroll(scroller, { target: { scrollTop: 1500 } });
    expect(artwork()).toBe(image);
    expect(document.querySelectorAll(".wallpaper-image")).toHaveLength(1);
    // Renders 250 rows. GitHub's Intel Mac runner took 20 s.
  }, 60_000);
});

describe("multidisc-album-dividers", () => {
  const multiDiscSongs: SongSummary[] = [
    { id: "s1", title: "Disc 1 Track 1", artist: "Artist", album: "Double Album", discNumber: 1, track: 1, duration: 180 },
    { id: "s2", title: "Disc 1 Track 2", artist: "Artist", album: "Double Album", discNumber: 1, track: 2, duration: 200 },
    { id: "s3", title: "Disc 2 Track 1", artist: "Artist", album: "Double Album", discNumber: 2, track: 1, duration: 210 },
    { id: "s4", title: "Disc 2 Track 2", artist: "Artist", album: "Double Album", discNumber: 2, track: 2, duration: 220 },
  ];

  it("renders Disc 1 and Disc 2 dividers with per-disc numbering for multi-disc albums", () => {
    const onPlay = vi.fn();
    render(<TrackTable songs={multiDiscSongs} showDiscDividers onPlay={onPlay} />);

    expect(screen.getByRole("heading", { name: "Disc 1" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Disc 2" })).toBeInTheDocument();

    const rows = screen.getAllByRole("row").filter((row) => row.hasAttribute("tabindex"));
    expect(rows).toHaveLength(4);

    expect(within(rows[0]).getByRole("button", { name: "Play Disc 1 Track 1" })).toHaveTextContent("1");
    expect(within(rows[1]).getByRole("button", { name: "Play Disc 1 Track 2" })).toHaveTextContent("2");
    expect(within(rows[2]).getByRole("button", { name: "Play Disc 2 Track 1" })).toHaveTextContent("1");
    expect(within(rows[3]).getByRole("button", { name: "Play Disc 2 Track 2" })).toHaveTextContent("2");
  });

  it("falls back to disc-relative index starting at 1 if track property is missing", () => {
    const untaggedMultiDisc: SongSummary[] = [
      { id: "s1", title: "D1 Song A", artist: "Artist", album: "Double Album", discNumber: 1, duration: 180 },
      { id: "s2", title: "D1 Song B", artist: "Artist", album: "Double Album", discNumber: 1, duration: 200 },
      { id: "s3", title: "D2 Song A", artist: "Artist", album: "Double Album", discNumber: 2, duration: 210 },
      { id: "s4", title: "D2 Song B", artist: "Artist", album: "Double Album", discNumber: 2, duration: 220 },
    ];
    render(<TrackTable songs={untaggedMultiDisc} showDiscDividers onPlay={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Disc 1" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Disc 2" })).toBeInTheDocument();

    const rows = screen.getAllByRole("row").filter((row) => row.hasAttribute("tabindex"));
    expect(within(rows[0]).getByRole("button", { name: "Play D1 Song A" })).toHaveTextContent("1");
    expect(within(rows[1]).getByRole("button", { name: "Play D1 Song B" })).toHaveTextContent("2");
    expect(within(rows[2]).getByRole("button", { name: "Play D2 Song A" })).toHaveTextContent("1");
    expect(within(rows[3]).getByRole("button", { name: "Play D2 Song B" })).toHaveTextContent("2");
  });

  it("renders single-disc albums with flat numbering and no dividers", () => {
    const singleDisc: SongSummary[] = [
      { id: "s1", title: "Track 1", artist: "Artist", album: "Single Album", discNumber: 1, track: 1, duration: 180 },
      { id: "s2", title: "Track 2", artist: "Artist", album: "Single Album", discNumber: 1, track: 2, duration: 200 },
    ];
    render(<TrackTable songs={singleDisc} showDiscDividers onPlay={vi.fn()} />);

    expect(screen.queryByRole("heading", { name: /Disc/ })).not.toBeInTheDocument();

    const rows = screen.getAllByRole("row").filter((row) => row.hasAttribute("tabindex"));
    expect(within(rows[0]).getByRole("button", { name: "Play Track 1" })).toHaveTextContent("1");
    expect(within(rows[1]).getByRole("button", { name: "Play Track 2" })).toHaveTextContent("2");
  });

  it("keeps flat numbering and no dividers for playlists and liked songs", () => {
    render(<TrackTable songs={multiDiscSongs} showDiscDividers={false} onPlay={vi.fn()} />);

    expect(screen.queryByRole("heading", { name: /Disc/ })).not.toBeInTheDocument();

    const rows = screen.getAllByRole("row").filter((row) => row.hasAttribute("tabindex"));
    expect(within(rows[0]).getByRole("button", { name: "Play Disc 1 Track 1" })).toHaveTextContent("1");
    expect(within(rows[1]).getByRole("button", { name: "Play Disc 1 Track 2" })).toHaveTextContent("2");
    expect(within(rows[2]).getByRole("button", { name: "Play Disc 2 Track 1" })).toHaveTextContent("3");
    expect(within(rows[3]).getByRole("button", { name: "Play Disc 2 Track 2" })).toHaveTextContent("4");
  });

  it("maintains correct collection indices for play, select, keyboard navigation, and drag", () => {
    const onPlay = vi.fn();
    const onSelect = vi.fn();
    render(<TrackTable songs={multiDiscSongs} showDiscDividers onPlay={onPlay} onSelect={onSelect} />);

    const rows = screen.getAllByRole("row").filter((row) => row.hasAttribute("tabindex"));

    // Click play on Disc 2 Track 1 -> index must be 2 (3rd item in collection)
    fireEvent.click(within(rows[2]).getByRole("button", { name: "Play Disc 2 Track 1" }));
    expect(onPlay).toHaveBeenCalledWith(2);

    // Double-click row on Disc 2 Track 2 -> index must be 3 (4th item in collection)
    fireEvent.doubleClick(rows[3]);
    expect(onPlay).toHaveBeenCalledWith(3);

    // Select row on Disc 2 Track 1 -> onSelect called with (song, index=2, event)
    fireEvent.click(rows[2]);
    expect(onSelect).toHaveBeenCalledWith(multiDiscSongs[2], 2, expect.anything());

    // Keyboard navigation: focus Disc 1 Track 2 (row index 1)
    rows[1].focus();
    expect(rows[1]).toHaveFocus();

    // Arrow down must skip the Disc 2 divider and focus Disc 2 Track 1 (row index 2)
    fireEvent.keyDown(rows[1], { key: "ArrowDown" });
    expect(rows[2]).toHaveFocus();

    // Press Enter on Disc 2 Track 1 -> plays index 2
    fireEvent.keyDown(rows[2], { key: "Enter" });
    expect(onPlay).toHaveBeenCalledWith(2);

    // Drag start on Disc 2 Track 1 carries correct song ID
    const dataTransfer = { setData: vi.fn(), effectAllowed: "" };
    fireEvent.dragStart(rows[2], { dataTransfer });
    expect(dataTransfer.setData).toHaveBeenCalledWith("application/x-splice-songs", JSON.stringify(["s3"]));
    expect(dataTransfer.setData).toHaveBeenCalledWith("text/plain", "Disc 2 Track 1");
  });

  it("rates a track from the action context menu and syncs to the server", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [{ id: "album-1", title: "Test Album", artist: "Test Artist" }],
    };
    const albumDetail = {
      id: "album-1",
      title: "Test Album",
      artist: "Test Artist",
      songs: [
        { id: "song-101", title: "Test Track 1", artist: "Test Artist", album: "Test Album", duration: 180, userRating: 3 },
      ],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: connected.albums, artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_album") return Promise.resolve(albumDetail);
      if (command === "set_rating") return Promise.resolve();
      return Promise.resolve(undefined);
    });

    render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });

    const albumCards = await screen.findAllByText("Test Album");
    fireEvent.click(albumCards[0]);
    expect(await screen.findByText("Test Track 1")).toBeInTheDocument();

    const trackRow = screen.getByText("Test Track 1").closest(".track-row")!;
    fireEvent.contextMenu(trackRow);

    expect(await screen.findByText("Rating: 3/5")).toBeInTheDocument();

    const star5 = screen.getByRole("menuitem", { name: "Rate 5 stars" });
    fireEvent.click(star5);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("set_rating", { id: "song-101", rating: 5 });
    });
    expect(await screen.findByText("Rated 5 stars")).toBeInTheDocument();
  });

  it("marks a track as disliked from the action context menu and clears its rating", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [{ id: "album-1", title: "Test Album", artist: "Test Artist" }],
    };
    const albumDetail = {
      id: "album-1",
      title: "Test Album",
      artist: "Test Artist",
      songs: [
        { id: "song-102", title: "Test Track 2", artist: "Test Artist", album: "Test Album", duration: 200, userRating: 4 },
      ],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: connected.albums, artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_album") return Promise.resolve(albumDetail);
      if (command === "set_rating") return Promise.resolve();
      return Promise.resolve(undefined);
    });

    render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });

    const albumCards = await screen.findAllByText("Test Album");
    fireEvent.click(albumCards[0]);
    expect(await screen.findByText("Test Track 2")).toBeInTheDocument();

    const trackRow = screen.getByText("Test Track 2").closest(".track-row")!;
    fireEvent.contextMenu(trackRow);

    const dislikeBtn = await screen.findByRole("menuitem", { name: "Don't recommend this song" });
    fireEvent.click(dislikeBtn);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("set_rating", { id: "song-102", rating: 0 });
    });
    expect(await screen.findByText("Removed from future recommendations")).toBeInTheDocument();

    fireEvent.contextMenu(trackRow);
    expect(await screen.findByRole("menuitem", { name: "Remove dislike" })).toBeInTheDocument();
    expect(screen.getByText("Rate song")).toBeInTheDocument();
  });

  it("handles server errors when setting ratings without crashing", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [{ id: "album-1", title: "Test Album", artist: "Test Artist" }],
    };
    const albumDetail = {
      id: "album-1",
      title: "Test Album",
      artist: "Test Artist",
      songs: [
        { id: "song-103", title: "Test Track 3", artist: "Test Artist", album: "Test Album", duration: 200 },
      ],
    };
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: connected.albums, artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "get_album") return Promise.resolve(albumDetail);
      if (command === "set_rating") return Promise.reject(new Error("Server offline"));
      return Promise.resolve(undefined);
    });

    render(<App />);
    await screen.findByRole("navigation", { name: "Main navigation" });

    const albumCards = await screen.findAllByText("Test Album");
    fireEvent.click(albumCards[0]);
    const trackRow = (await screen.findByText("Test Track 3")).closest(".track-row")!;
    fireEvent.contextMenu(trackRow);

    const star2 = await screen.findByRole("menuitem", { name: "Rate 2 stars" });
    fireEvent.click(star2);

    expect(await screen.findByRole("alert")).toHaveTextContent("Rating could not be updated.");
  });

  it("opens AudioMuse builder modal when clicking Create with AudioMuse in sidebar", async () => {
    const connected = {
      server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
      albums: [],
    };
    localStorage.setItem(
      "splice.settings.v1:music.example.test%7Celijah",
      JSON.stringify({ audioMuseEnabled: true, audioMuseAddress: "https://audiomuse.test" })
    );
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") return Promise.resolve({ albums: [], artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "list_downloads") return Promise.resolve([]);
      if (command === "connect_snapshot") return Promise.resolve({ devices: [] });
      if (command === "pending_scrobble_count") return Promise.resolve(0);
      return Promise.resolve(undefined);
    });

    render(<App />);
    const museButton = await screen.findByRole("button", { name: "Create with AudioMuse" });
    expect(museButton).toBeInTheDocument();
    fireEvent.click(museButton);

    expect(await screen.findByRole("heading", { name: "Create with AudioMuse" })).toBeInTheDocument();
  });
});
