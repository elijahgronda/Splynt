import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { PlaylistDetail } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("Playlist description and public visibility toggle", () => {
  const mockPlaylist: PlaylistDetail = {
    id: "p1",
    name: "Night Grooves",
    comment: "Late night study session",
    owner: "elijah",
    public: true,
    songCount: 1,
    duration: 180,
    songs: [
      { id: "s1", title: "Midnight Sun", artist: "Luna", album: "After Hours", duration: 180 },
    ],
  };

  const connected = {
    server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
    albums: [],
  };

  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    invoke.mockImplementation((command: string, args?: any) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") {
        return Promise.resolve({
          albums: [],
          artists: [],
          playlists: [mockPlaylist],
          starredSongs: [],
          starredAlbums: [],
          starredArtists: [],
        });
      }
      if (command === "get_playlist") {
        if (args?.id === "p1") return Promise.resolve(mockPlaylist);
      }
      if (command === "connect_snapshot") return new Promise(() => undefined);
      if (command === "update_playlist") return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });
  });

  it("displays playlist description and public status, and edits them via update_playlist", async () => {
    render(<App />);

    // Wait for the library and sidebar to mount
    const playlistItems = await screen.findAllByText("Night Grooves");
    expect(playlistItems.length).toBeGreaterThan(0);

    // Click the sidebar playlist item to open the playlist detail page
    fireEvent.click(playlistItems[0]);

    // Verify playlist header shows description and "Public Playlist"
    expect(await screen.findByRole("heading", { name: "Night Grooves" })).toBeInTheDocument();
    expect(screen.getByText("Public Playlist")).toBeInTheDocument();
    expect(screen.getByText("Late night study session")).toBeInTheDocument();

    // Open context menu (or More actions) to click "Edit details"
    const moreButton = screen.getByRole("button", { name: "More options for Night Grooves" });
    fireEvent.click(moreButton);

    const editButton = await screen.findByRole("menuitem", { name: "Edit details" });
    fireEvent.click(editButton);

    // Edit details dialog should open
    expect(await screen.findByRole("heading", { name: "Edit details" })).toBeInTheDocument();

    const nameInput = screen.getByLabelText("Name");
    const descInput = screen.getByLabelText("Description");
    const publicCheckbox = screen.getByRole("checkbox", { name: /Public playlist/i });

    expect(nameInput).toHaveValue("Night Grooves");
    expect(descInput).toHaveValue("Late night study session");
    expect(publicCheckbox).toBeChecked();

    // Change description and toggle to private
    fireEvent.change(descInput, { target: { value: "Deep focus beats" } });
    fireEvent.click(publicCheckbox);
    expect(publicCheckbox).not.toBeChecked();

    // Save changes
    const saveButton = screen.getByRole("button", { name: "Save" });
    fireEvent.click(saveButton);

    // Verify update_playlist was called with the updated description and public=false
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("update_playlist", {
        playlistId: "p1",
        name: "Night Grooves",
        comment: "Deep focus beats",
        public: false,
      });
    });

    // Header updates to reflect Private Playlist and new description
    await waitFor(() => {
      expect(screen.getByText("Private Playlist")).toBeInTheDocument();
      expect(screen.getByText("Deep focus beats")).toBeInTheDocument();
    });
  });

  it("allows clearing description and making private playlist public", async () => {
    const privatePlaylist: PlaylistDetail = {
      id: "p2",
      name: "Secret Beats",
      comment: "Existing description to clear",
      owner: "elijah",
      public: false,
      songCount: 1,
      duration: 120,
      songs: [
        { id: "s2", title: "Secret Track", artist: "Anon", album: "Classified", duration: 120 },
      ],
    };

    invoke.mockImplementation((command: string, args?: any) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") {
        return Promise.resolve({
          albums: [],
          artists: [],
          playlists: [privatePlaylist],
          starredSongs: [],
          starredAlbums: [],
          starredArtists: [],
        });
      }
      if (command === "get_playlist") return Promise.resolve(privatePlaylist);
      if (command === "update_playlist") return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    render(<App />);

    const playlistItems = await screen.findAllByText("Secret Beats");
    fireEvent.click(playlistItems[0]);

    expect(await screen.findByRole("heading", { name: "Secret Beats" })).toBeInTheDocument();
    expect(screen.getByText("Private Playlist")).toBeInTheDocument();
    expect(screen.getByText("Existing description to clear")).toBeInTheDocument();

    const moreButton = await screen.findByRole("button", { name: "More options for Secret Beats" });
    fireEvent.click(moreButton);

    const editButton = await screen.findByRole("menuitem", { name: "Edit details" });
    fireEvent.click(editButton);

    const descInput = await screen.findByLabelText("Description");
    const publicCheckbox = screen.getByRole("checkbox", { name: /Public playlist/i });

    expect(descInput).toHaveValue("Existing description to clear");
    expect(publicCheckbox).not.toBeChecked();

    // Clear description and check public
    fireEvent.change(descInput, { target: { value: "" } });
    fireEvent.click(publicCheckbox);
    expect(publicCheckbox).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("update_playlist", {
        playlistId: "p2",
        name: "Secret Beats",
        comment: "",
        public: true,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Public Playlist")).toBeInTheDocument();
      expect(screen.queryByText("Existing description to clear")).not.toBeInTheDocument();
    });
  });

  it("disables saving when playlist name is empty", async () => {
    render(<App />);

    const playlistItems = await screen.findAllByText("Night Grooves");
    fireEvent.click(playlistItems[0]);

    const moreButton = await screen.findByRole("button", { name: "More options for Night Grooves" });
    fireEvent.click(moreButton);

    const editButton = await screen.findByRole("menuitem", { name: "Edit details" });
    fireEvent.click(editButton);

    const nameInput = await screen.findByLabelText("Name");
    const saveButton = screen.getByRole("button", { name: "Save" });

    // Clear name
    fireEvent.change(nameInput, { target: { value: "   " } });
    expect(saveButton).toBeDisabled();
  });

  it("handles server errors when updating playlist details", async () => {
    invoke.mockImplementation((command: string, args?: any) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: [], recent: [], frequent: [], random: [] });
      if (command === "load_library") {
        return Promise.resolve({
          albums: [],
          artists: [],
          playlists: [mockPlaylist],
          starredSongs: [],
          starredAlbums: [],
          starredArtists: [],
        });
      }
      if (command === "get_playlist") return Promise.resolve(mockPlaylist);
      if (command === "update_playlist") return Promise.reject("Server update failed");
      return Promise.resolve(undefined);
    });

    render(<App />);

    const playlistItems = await screen.findAllByText("Night Grooves");
    fireEvent.click(playlistItems[0]);

    const moreButton = await screen.findByRole("button", { name: "More options for Night Grooves" });
    fireEvent.click(moreButton);

    const editButton = await screen.findByRole("menuitem", { name: "Edit details" });
    fireEvent.click(editButton);

    const descInput = await screen.findByLabelText("Description");
    fireEvent.change(descInput, { target: { value: "Something new" } });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // Verify error toast or error notification appears
    expect(await screen.findByText("Server update failed")).toBeInTheDocument();
  });
});
