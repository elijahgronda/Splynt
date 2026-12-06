import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { cacheConnectedLibrary, cachedDataFor, cachedDetail, cacheLibraryOverview } from "./lib/persistence";
import { drawPlaylistCover, playlistCoverSize } from "./lib/playlistCoverImage";
import { readRecentCollections } from "./lib/recentCollections";
import type { ConnectedLibrary, PlaylistDetail } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const playlist: PlaylistDetail = { id: "p1", name: "Night Grooves", owner: "elijah", songs: [] };
const connected: ConnectedLibrary = {
  server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome", serverVersion: "0.61.0" },
  albums: [],
};
const jpeg = new Uint8Array([255, 216, 255, 217]).buffer;
const encode = vi.fn();

function usePlaylist({
  detail = playlist, server = connected.server, offline = false, upload = async () => "new-cover",
}: {
  detail?: PlaylistDetail;
  server?: ConnectedLibrary["server"];
  offline?: boolean;
  upload?: () => Promise<string | null>;
} = {}) {
  const library = { ...connected, server };
  const { songs, ...summary } = detail;
  const overview = {
    albums: [], artists: [], playlists: [{ ...summary, songCount: songs.length }],
    starredSongs: [], starredAlbums: [], starredArtists: [],
  };
  if (offline) {
    cacheConnectedLibrary(library);
    cacheLibraryOverview(library, overview);
    localStorage.setItem("splice.settings.v1:music.example.test%7Celijah", JSON.stringify({ offlineMode: true }));
  }
  invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
    if (command === "restore_session") return library;
    if (command === "load_home") return { newest: [], recent: [], frequent: [], random: [] };
    if (command === "load_library") return overview;
    if (command === "get_playlist") return detail;
    if (command === "media_url") return `http://127.0.0.1/cover/${args?.id}`;
    if (command === "connect_snapshot") return new Promise(() => undefined);
    if (command === "upload_playlist_cover") return upload();
  });
}

async function sidebarPlaylist() {
  return within(await screen.findByLabelText("Your library", { selector: ".sidebar-collections" }))
    .findByRole("button", { name: `Open ${playlist.name}` });
}

async function openEditor(fromDetail = false) {
  const row = await sidebarPlaylist();
  if (fromDetail) {
    fireEvent.click(row);
    const more = await waitFor(() => {
      const button = document.querySelector(`.collection-icon-action[aria-label="More options for ${playlist.name}"]`);
      expect(button).toBeInTheDocument();
      return button!;
    });
    fireEvent.click(more);
  } else {
    fireEvent.contextMenu(row);
  }
  const menu = within(document.querySelector<HTMLElement>(".context-menu")!);
  fireEvent.click(menu.getByRole("menuitem", { name: "Edit details" }));
  return document.querySelector<HTMLElement>(".playlist-edit-dialog")!;
}

function chooseImage(dialog: HTMLElement, files = [new File(["image"], "cover.png", { type: "image/png" })]) {
  fireEvent.change(dialog.querySelector('input[type="file"]')!, { target: { files } });
}

describe("Playlist cover upload", () => {
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    encode.mockReset().mockResolvedValue(jpeg);
    vi.stubGlobal("OffscreenCanvas", class {});
    vi.stubGlobal("Worker", class {
      onmessage?: (event: { data: ArrayBuffer | null }) => void;
      async postMessage(file: File) { this.onmessage?.({ data: await encode(file) }); }
      terminate() {}
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("crops to the center and bounds the output size without upscaling", () => {
    const drawImage = vi.fn();
    const context = { drawImage } as unknown as CanvasRenderingContext2D;
    const image = document.createElement("img");
    drawPlaylistCover(context, image, 3000, 2000, playlistCoverSize(3000, 2000));
    expect(drawImage).toHaveBeenLastCalledWith(image, 500, 0, 2000, 2000, 0, 0, 1600, 1600);
    drawPlaylistCover(context, image, 300, 500, playlistCoverSize(300, 500));
    expect(drawImage).toHaveBeenLastCalledWith(image, 0, 100, 300, 300, 0, 0, 300, 300);
  });

  it("uploads for an empty playlist immediately and keeps the cover when cancelling details", async () => {
    usePlaylist();
    render(<App />);
    const dialog = await openEditor(true);
    const picker = vi.spyOn(dialog.querySelector('input[type="file"]') as HTMLInputElement, "click");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Unsaved name" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Change cover" }));
    expect(picker).toHaveBeenCalledOnce();
    chooseImage(dialog);

    await waitFor(() => expect(dialog.querySelector('img[src$="/new-cover"]')).toBeInTheDocument());
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Unsaved name");
    expect(invoke).toHaveBeenCalledWith("upload_playlist_cover", jpeg, {
      headers: { "x-splynt-playlist": "id=p1&profile=music.example.test%7Celijah" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { name: playlist.name })).toBeInTheDocument();
    expect(document.querySelector('.collection-header img[src$="/new-cover"]')).toBeInTheDocument();
    expect((await sidebarPlaylist()).querySelector('img[src$="/new-cover"]')).toBeInTheDocument();
    expect(cachedDetail(connected, "playlist", playlist.id)?.coverArt).toBe("new-cover");
    expect(readRecentCollections("music.example.test|elijah")[0]?.coverArt).toBe("new-cover");
    expect(invoke).not.toHaveBeenCalledWith("update_playlist", expect.anything());
  });

  it("replaces the cover of a 10,000-track playlist without loading or editing its tracks", async () => {
    const songs = Array.from({ length: 10_000 }, (_, index) => ({ id: `s${index}`, title: `Track ${index}`, artist: "Artist", album: "Album" }));
    usePlaylist({ detail: { ...playlist, coverArt: "old-cover", songs } });
    render(<App />);
    const dialog = await openEditor();
    chooseImage(dialog);
    await screen.findByText("Playlist cover updated");
    expect(cachedDataFor(connected)?.overview?.playlists[0]).toMatchObject({ coverArt: "new-cover", songCount: 10_000 });
    expect(invoke.mock.calls.some(([command]) => ["get_playlist", "update_playlist", "set_playlist_songs"].includes(command))).toBe(false);
  });

  it.each([
    [true, undefined, "Connect to your server to change the cover."],
    [false, "Custom covers need Navidrome 0.61 or newer. Your server runs 0.60.3.", "Custom covers need Navidrome 0.61 or newer."],
  ])("checks cover support before opening the picker (offline: %s)", async (offline, playlistCoverIssue, message) => {
    const server = { ...connected.server, playlistCoverIssue };
    usePlaylist({ offline, server });
    render(<App />);
    const dialog = await openEditor();
    const picker = vi.spyOn(dialog.querySelector('input[type="file"]') as HTMLInputElement, "click");
    fireEvent.click(within(dialog).getByRole("button", { name: "Change cover" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(message);
    expect(picker).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
    expect(invoke.mock.calls.some(([command]) => command === "upload_playlist_cover")).toBe(false);
  });

  it("ignores a cancelled picker and reports empty or unreadable files without uploading", async () => {
    usePlaylist();
    render(<App />);
    const dialog = await openEditor();
    chooseImage(dialog, []);
    expect(encode).not.toHaveBeenCalled();
    chooseImage(dialog, [new File([], "empty.png", { type: "image/png" })]);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Choose a readable image file.");
    encode.mockResolvedValueOnce(null);
    chooseImage(dialog);
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose a readable image file."));
    expect(encode).toHaveBeenCalledOnce();
    expect(invoke.mock.calls.some(([command]) => command === "upload_playlist_cover")).toBe(false);
  });

  it("keeps the old cover after a refusal and allows the same file to be retried", async () => {
    const upload = vi.fn<() => Promise<string | null>>()
      .mockRejectedValueOnce("Your server refused the cover upload.")
      .mockResolvedValueOnce("new-cover");
    usePlaylist({ detail: { ...playlist, coverArt: "old-cover" }, upload });
    render(<App />);
    const dialog = await openEditor();
    const files = [new File(["image"], "cover.jpg", { type: "image/jpeg" })];
    chooseImage(dialog, files);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Your server refused the cover upload.");
    expect(dialog.querySelector('img[src$="/old-cover"]')).toBeInTheDocument();
    chooseImage(dialog, files);
    await waitFor(() => expect(dialog.querySelector('img[src$="/new-cover"]')).toBeInTheDocument());
    expect(upload).toHaveBeenCalledTimes(2);
  });
});
