import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { SONG_DRAG_TYPE } from "./components/Catalog";
import { cacheConnectedLibrary, cacheLibraryOverview } from "./lib/persistence";
import type { PlaylistDetail } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connected = {
  server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
  albums: [],
};
const first = { id: "first", title: "First Song", artist: "Artist", album: "Album" };
const second = { ...first, id: "second", title: "Second Song" };
const third = { ...first, id: "third", title: "Third Song" };
const source: PlaylistDetail = { id: "source", name: "Source Mix", owner: "elijah", songs: [first, second, third] };
const target: PlaylistDetail = { id: "target", name: "Road Mix", owner: "elijah", songs: [first] };

function usePlaylists(initialSongs = target.songs, options: {
  readTarget?: () => Promise<PlaylistDetail>;
  write?: () => Promise<void>;
  unavailable?: boolean;
  offlineMode?: boolean;
} = {}) {
  const playlists = [source, { ...target, songs: initialSongs }];
  const overview = () => ({
    albums: [],
    artists: [],
    playlists: playlists.map(({ songs, ...playlist }) => ({ ...playlist, songCount: songs.length })),
    starredSongs: source.songs,
    starredAlbums: [],
    starredArtists: [],
  });
  if (options.unavailable || options.offlineMode) {
    cacheConnectedLibrary(connected);
    cacheLibraryOverview(connected, overview());
  }
  if (options.offlineMode) {
    localStorage.setItem("splice.settings.v1:music.example.test%7Celijah", JSON.stringify({ offlineMode: true }));
  }
  invoke.mockImplementation(async (command: string, args?: { id?: string; playlistId?: string; songIds?: string[]; name?: string }) => {
    if (command === "restore_session") {
      if (options.unavailable) throw "Server unavailable";
      return connected;
    }
    if (command === "load_home") return { newest: [], recent: [], frequent: [], random: [] };
    if (command === "load_library") return overview();
    if (command === "connect_snapshot") return new Promise(() => undefined);
    if (command === "get_playlist") {
      if (args?.id === target.id && options.readTarget) return options.readTarget();
      return playlists.find((playlist) => playlist.id === args?.id);
    }
    if (command === "create_playlist") {
      const created = { id: "created", name: args!.name!, owner: "elijah", songs: [] };
      playlists.push(created);
      return created;
    }
    if (command === "add_songs_to_playlist") {
      await options.write?.();
      const index = playlists.findIndex((playlist) => playlist.id === args?.playlistId);
      const playlist = playlists[index];
      const added = args!.songIds!.map((id) => source.songs.find((song) => song.id === id)!);
      playlists[index] = { ...playlist, songs: [...playlist.songs, ...added] };
    }
  });
}

async function sidebarPlaylist(playlist = target) {
  const sidebar = await screen.findByLabelText("Your library", { selector: ".sidebar-collections" });
  return within(sidebar).findByRole("button", { name: `Open ${playlist.name}` });
}

async function openPlaylist(playlist = source) {
  fireEvent.click(await sidebarPlaylist(playlist));
  await screen.findByRole("button", { name: "More options for First Song" });
}

function openAddMenu(song = first, keyboard = false) {
  const trigger = screen.getByRole("button", { name: `More options for ${song.title}` });
  trigger.focus();
  if (keyboard) {
    // jsdom skips native button activation. The key must reach the default click action.
    expect(fireEvent.keyDown(trigger, { key: " ", code: "Space" })).toBe(true);
    expect(fireEvent.keyDown(trigger, { key: "Enter", code: "Enter" })).toBe(true);
  }
  fireEvent.click(trigger);
  const add = screen.getByRole("menuitem", { name: "Add to playlist" });
  if (keyboard) fireEvent.keyDown(add, { key: "ArrowRight" });
  else fireEvent.click(add);
  return trigger;
}

function pickTarget() {
  fireEvent.click(screen.getByRole("menuitem", { name: target.name }));
}

function dropTracks(songIds: string[]) {
  const sidebar = screen.getByLabelText("Your library", { selector: ".sidebar-collections" });
  fireEvent.drop(within(sidebar).getByRole("button", { name: `Open ${target.name}` }), {
    dataTransfer: { getData: (type: string) => type === SONG_DRAG_TYPE ? JSON.stringify(songIds) : "" },
  });
}

function writes() {
  return invoke.mock.calls.filter(([command]) => command === "add_songs_to_playlist");
}

function targetReads() {
  return invoke.mock.calls.filter(([command, args]) => command === "get_playlist" && args.id === target.id);
}

describe("Duplicate track warning", () => {
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
  });

  it("asks before adding a duplicate and refreshes the open playlist after Add Anyway", async () => {
    usePlaylists();
    render(<App />);
    await openPlaylist(target);
    openAddMenu();
    expect(screen.getByRole("menuitem", { name: "Remove from this playlist" })).toBeInTheDocument();
    pickTarget();

    const dialog = await screen.findByRole("alertdialog", { name: "Already in Road Mix. Add anyway?" });
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Anyway" }));

    expect(await screen.findByText("Added to Road Mix")).toBeInTheDocument();
    expect(writes()).toEqual([["add_songs_to_playlist", { playlistId: target.id, songIds: [first.id] }]]);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "More options for First Song" })).toHaveLength(2));
  });

  it("focuses Cancel first and supports Escape without changing the playlist or selection", async () => {
    usePlaylists();
    render(<App />);
    await openPlaylist();
    const trigger = openAddMenu(first, true);
    pickTarget();

    const dialog = await screen.findByRole("alertdialog");
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.keyDown(cancel, { key: "Escape" });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    expect(trigger).toHaveFocus();
    expect(trigger.closest('[role="row"]')).toHaveAttribute("aria-selected", "true");
  });

  it("skips matching IDs in a selected batch and adds the rest in order", async () => {
    usePlaylists([first, { ...second, id: "another-recording" }]);
    render(<App />);
    await openPlaylist();
    fireEvent.click(screen.getByText(first.title));
    fireEvent.click(screen.getByText(third.title), { shiftKey: true });
    openAddMenu();
    pickTarget();

    const dialog = await screen.findByRole("alertdialog", { name: "1 of these are already in Road Mix." });
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Skip Duplicates" }));

    expect(await screen.findByText("Added 2 songs to Road Mix")).toBeInTheDocument();
    expect(writes()).toEqual([["add_songs_to_playlist", { playlistId: target.id, songIds: [second.id, third.id] }]]);
    expect(screen.queryAllByRole("row", { selected: true })).toHaveLength(0);
  });

  it("offers Add All on a sidebar drop and keeps repeated entries in order", async () => {
    usePlaylists();
    render(<App />);
    await sidebarPlaylist();
    const songIds = [second.id, first.id, second.id];
    dropTracks(songIds);

    const dialog = await screen.findByRole("alertdialog", { name: "1 of these are already in Road Mix." });
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Add All" }));

    expect(await screen.findByText("Added 3 songs to Road Mix")).toBeInTheDocument();
    expect(writes()).toEqual([["add_songs_to_playlist", { playlistId: target.id, songIds }]]);
  });

  it("finds a duplicate at the end of a long destination and makes an all-duplicate skip a no-op", async () => {
    const existing = Array.from({ length: 20_000 }, (_, index) => ({ ...third, id: `existing-${index}` }));
    usePlaylists([...existing, first, second]);
    render(<App />);
    await sidebarPlaylist();
    dropTracks([second.id, first.id]);

    const dialog = await screen.findByRole("alertdialog", { name: "2 of these are already in Road Mix." });
    fireEvent.click(within(dialog).getByRole("button", { name: "Skip Duplicates" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    expect(targetReads()).toHaveLength(1);
  });

  it("ignores an empty drop and adds directly to an empty destination", async () => {
    usePlaylists([]);
    render(<App />);
    await openPlaylist();
    dropTracks([]);
    expect(targetReads()).toHaveLength(0);
    expect(writes()).toHaveLength(0);
    openAddMenu();
    pickTarget();

    expect(await screen.findByText("Added to Road Mix")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(targetReads()).toHaveLength(1);
    expect(writes()).toEqual([["add_songs_to_playlist", { playlistId: target.id, songIds: [first.id] }]]);
  });

  it.each([
    ["offline mode is on", { offlineMode: true }],
    ["the server is unavailable", { unavailable: true }],
  ] as const)("makes no membership request when %s", async (_label, options) => {
    usePlaylists(target.songs, options);
    render(<App />);
    await sidebarPlaylist();
    dropTracks([first.id]);

    expect(await screen.findByRole("alert")).toHaveTextContent("Connect to your server to add songs.");
    expect(targetReads()).toHaveLength(0);
    expect(writes()).toHaveLength(0);
  });

  it("reports a failed membership lookup and allows retry without a blind add", async () => {
    const readTarget = vi.fn<() => Promise<PlaylistDetail>>()
      .mockRejectedValueOnce("Could not load the playlist.")
      .mockResolvedValue(target);
    usePlaylists(target.songs, { readTarget });
    render(<App />);
    await openPlaylist();
    openAddMenu();
    pickTarget();

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the playlist.");
    expect(writes()).toHaveLength(0);
    openAddMenu();
    pickTarget();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  });

  it("holds the write until the membership check finishes and reports a rejected add", async () => {
    let resolveTarget!: (playlist: PlaylistDetail) => void;
    usePlaylists([], {
      readTarget: () => new Promise((resolve) => { resolveTarget = resolve; }),
      write: () => Promise.reject("Playlist update was refused."),
    });
    render(<App />);
    await sidebarPlaylist();
    dropTracks([first.id]);
    dropTracks([second.id]);
    expect(writes()).toHaveLength(0);
    expect(targetReads()).toHaveLength(1);

    await act(async () => resolveTarget({ ...target, songs: [] }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Playlist update was refused.");
    expect(screen.queryByText("Added to Road Mix")).not.toBeInTheDocument();
    expect(writes()).toEqual([["add_songs_to_playlist", { playlistId: target.id, songIds: [first.id] }]]);
  });

  it("still creates a new playlist with the selected track", async () => {
    usePlaylists();
    render(<App />);
    await openPlaylist();
    openAddMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "New playlist" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "New Mix" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByRole("heading", { name: "New Mix" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(writes()).toEqual([["add_songs_to_playlist", { playlistId: "created", songIds: [first.id] }]]);
  });
});
