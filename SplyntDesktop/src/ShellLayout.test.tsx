import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { StatsReport, StatsRequest } from "./lib/listeningStats";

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

class MockPointerEvent extends MouseEvent {
  constructor(type: string, init?: MouseEventInit) {
    super(type, init);
  }
}
// @ts-expect-error test polyfill
window.PointerEvent = MockPointerEvent;

function setWindowWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    writable: true,
    configurable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

describe("Desktop shell layout and responsiveness", () => {
  const connected = {
    server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
    albums: [{ id: "server-album-1", title: "Server Album", artist: "Server Artist", year: 2026 }],
  };

  beforeEach(() => {
    localStorage.clear();
    setWindowWidth(1600);
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "restore_session") return Promise.resolve(connected);
      if (command === "load_home") return Promise.resolve({ newest: connected.albums, recent: [], frequent: [], random: [], genres: [] });
      if (command === "load_library") return Promise.resolve({ albums: connected.albums, artists: [], playlists: [], starredSongs: [], starredAlbums: [], starredArtists: [] });
      if (command === "media_url") return Promise.resolve("splice-media://localhost/cover?id=cover");
      if (command === "get_album") return Promise.resolve({ ...connected.albums[0], songs: [{ id: "server-song-1", title: "Server Song", artist: "Server Artist", album: connected.albums[0].title, albumId: connected.albums[0].id, duration: 225 }], duration: 225 });
      return Promise.resolve(undefined);
    });
  });

  it("keeps sidebar expanded and docks context panel at 1600px", async () => {
    setWindowWidth(1600);
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;

    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");

    // Open Queue panel
    const queueBtn = screen.getByRole("button", { name: "Queue" });
    fireEvent.click(queueBtn);

    expect(shell).toHaveClass("desktop-shell--panel");
    expect(screen.getByRole("complementary", { name: "Queue" })).toBeInTheDocument();
    // Context panel resizer is present and docked
    expect(screen.getByRole("separator", { name: "Resize context panel" })).toBeInTheDocument();

    // At 1600px with 340px panel, workspace is >= 480px, so sidebar stays expanded
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
  });

  it("keeps sidebar expanded and docks context panel at 1280px", async () => {
    setWindowWidth(1280);
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;

    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");

    // Open Queue panel
    const queueBtn = screen.getByRole("button", { name: "Queue" });
    fireEvent.click(queueBtn);

    expect(shell).toHaveClass("desktop-shell--panel");
    expect(screen.getByRole("complementary", { name: "Queue" })).toBeInTheDocument();

    // At 1280px: 1280 - 280 - 340 - 32 = 628 >= 480, so sidebar stays expanded
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
  });

  it("automatically collapses sidebar when context panel opens at 1000px without altering saved width", async () => {
    setWindowWidth(1000);
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;

    // With no panel, 1000 - 280 - 24 = 696 >= 480, so sidebar is expanded
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");

    // Open Queue panel
    const queueBtn = screen.getByRole("button", { name: "Queue" });
    fireEvent.click(queueBtn);

    expect(shell).toHaveClass("desktop-shell--panel");
    const panel = screen.getByRole("complementary", { name: "Queue" });
    expect(panel).toBeInTheDocument();

    // With panel open at 1000px: 1000 - 280 - 340 - 32 = 348 < 480, so sidebar auto-collapses
    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");

    // The user's saved preference in localStorage is NOT overwritten to 72px
    expect(localStorage.getItem("splice.sidebar.width")).not.toBe("72");

    // Closing panel restores the sidebar to its 280px width
    const closeBtn = screen.getByRole("button", { name: "Close Queue" });
    fireEvent.click(closeBtn);

    expect(shell).not.toHaveClass("desktop-shell--panel");
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
  });

  it("auto-collapses and expands sidebar on window resize while panel is open", async () => {
    setWindowWidth(1600);
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;

    // Open Queue panel
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");

    // Resize down to 1000px
    act(() => {
      setWindowWidth(1000);
    });

    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");

    // Resize back up to 1600px
    act(() => {
      setWindowWidth(1600);
    });

    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");
  });

  it("renders the floating player bar with all expected controls", async () => {
    render(<App />);

    await screen.findByRole("navigation", { name: "Main navigation" });
    const playerBar = screen.getByRole("contentinfo", { name: "Player" });
    expect(playerBar).toBeInTheDocument();
    expect(playerBar).toHaveClass("desktop-player");

    // Contains transport buttons, sliders, action buttons
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Shuffle" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Repeat off" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Volume" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open full player" })).toBeInTheDocument();
  });

  it("keeps context panel container mounted and preserves identity on mode switch (Finding 3)", async () => {
    setWindowWidth(1600);
    render(<App />);

    await screen.findByRole("navigation", { name: "Main navigation" });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    const queuePanel = screen.getByRole("complementary", { name: "Queue" });
    expect(queuePanel).toBeInTheDocument();

    // Switch mode to Devices
    fireEvent.click(screen.getByRole("button", { name: "Splynt Connect devices" }));
    const devicesPanel = screen.getByRole("complementary", { name: "Devices" });
    expect(devicesPanel).toBeInTheDocument();
    // Element identity preserved (no remount of aside container)
    expect(devicesPanel).toBe(queuePanel);
  });

  it("switching context panel modes preserves manually expanded library override (Finding 4)", async () => {
    setWindowWidth(1000);
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;

    // Open Queue panel -> auto-collapses
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");

    // Manually expand library
    const expandBtn = screen.getByRole("button", { name: "Open Your Library" });
    fireEvent.click(expandBtn);
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");

    // Switch context panel mode to Devices
    fireEvent.click(screen.getByRole("button", { name: "Splynt Connect devices" }));
    expect(screen.getByRole("complementary", { name: "Devices" })).toBeInTheDocument();

    // Sidebar remains expanded because user override is preserved across mode switches
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");

    // Closing panel resets the override
    fireEvent.click(screen.getByRole("button", { name: "Close Devices" }));
    expect(shell).not.toHaveClass("desktop-shell--panel");

    // Reopening Queue at 1000px auto-collapses again since panel was closed
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");
  });

  it("sidebar resizer expands library from auto-collapsed state via keyboard and drag (Finding 5)", async () => {
    setWindowWidth(1000);
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;

    // Open Queue panel -> auto-collapses
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");

    const resizer = screen.getByRole("separator", { name: "Resize library sidebar" });

    // Keyboard resize right expands library
    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");

    // Keyboard resize left collapses back
    fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");

    // Drag resize right expands library
    fireEvent.pointerDown(resizer, { clientX: 72 });
    act(() => {
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: 300 }));
      window.dispatchEvent(new PointerEvent("pointerup"));
    });
    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
    expect(Number.parseInt(shell.style.getPropertyValue("--sidebar-width"))).toBeGreaterThanOrEqual(280);
  });

  it("toggles full player using keyboard shortcut and updates toggle button icon (Findings 6 and 8)", async () => {
    render(<App />);

    await screen.findByRole("navigation", { name: "Main navigation" });
    const playerBar = screen.getByRole("contentinfo", { name: "Player" });

    // Start playback
    fireEvent.click(await screen.findByRole("button", { name: "Play Server Album" }));
    await screen.findByText("Server Song");

    // Finding 8: Initially, full player toggle button has "Open full player" and aria-pressed false
    const toggleBtnBefore = within(playerBar).getByRole("button", { name: "Open full player" });
    expect(toggleBtnBefore).toBeInTheDocument();
    expect(toggleBtnBefore).toHaveAttribute("aria-pressed", "false");

    // Finding 6: Press Ctrl+Shift+F to open full player
    fireEvent.keyDown(window, { key: "f", shiftKey: true, ctrlKey: true });
    expect(screen.getByRole("region", { name: "Expanded player" })).toBeInTheDocument();

    // Finding 8: When full player is open, player bar toggle switches to "Exit full player" and aria-pressed true
    const toggleBtnAfter = within(playerBar).getByRole("button", { name: "Exit full player" });
    expect(toggleBtnAfter).toBeInTheDocument();
    expect(toggleBtnAfter).toHaveAttribute("aria-pressed", "true");

    // Finding 6: Press Cmd+Shift+F (metaKey) to exit full player
    fireEvent.keyDown(window, { key: "f", shiftKey: true, metaKey: true });
    expect(screen.queryByRole("region", { name: "Expanded player" })).not.toBeInTheDocument();
    expect(within(playerBar).getByRole("button", { name: "Open full player" })).toHaveAttribute("aria-pressed", "false");
  });

  it("defaults library rail to compact 72px mode at 720 to 959 px window width (Finding 10)", async () => {
    setWindowWidth(850);
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    const shell = nav.closest(".desktop-shell") as HTMLElement;

    // At 850px without context panel, library rail defaults to compact 72px mode
    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");

    // User can manually expand library via header toggle
    const expandBtn = screen.getByRole("button", { name: "Open Your Library" });
    fireEvent.click(expandBtn);

    expect(shell).not.toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("280px");

    // User can collapse it back
    const collapseBtn = screen.getByRole("button", { name: "Collapse Your Library" });
    fireEvent.click(collapseBtn);

    expect(shell).toHaveClass("desktop-shell--compact-sidebar");
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("72px");
  });
});
