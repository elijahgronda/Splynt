import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "./SettingsView";
import { defaultSettings } from "../lib/settings";
import type { ConnectedLibrary } from "../types";
import type { AppearanceController } from "../hooks/useAppearance";
import type { DownloadsController } from "../hooks/useDownloads";
import type { ServerActions } from "./ServerSettings";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn().mockResolvedValue("1.2.0") }));

const mockLibrary: ConnectedLibrary = {
  server: { displayHost: "music.example.test", username: "elijah", serverType: "navidrome" },
  albums: [],
};

const mockDownloads: DownloadsController = {
  items: [],
  progress: {},
  failures: [],
  loading: false,
  downloadedIds: new Set(),
  totalBytes: 0,
  refresh: vi.fn(),
  download: vi.fn(),
  downloadMany: vi.fn(),
  stopBatch: vi.fn(),
  retryFailed: vi.fn(),
  pause: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
};

const mockServers: ServerActions = {
  switchToProfile: vi.fn(),
  switchToRequest: vi.fn(),
  removeProfile: vi.fn(),
  signOut: vi.fn(),
  refreshLibrary: vi.fn(),
};

const mockAppearance = {
  preferences: { accent: "Green", background: "default", brightness: 60, blur: 3, focalX: 50, focalY: 50, screens: ["home", "library", "search"] },
  busy: false,
  photoUrl: undefined,
  error: undefined,
  update: vi.fn(),
  changePhoto: vi.fn(),
  reset: vi.fn(),
} as unknown as AppearanceController;

describe("SettingsView - AudioMuse integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "pending_scrobble_count") return Promise.resolve(0);
      if (cmd === "diagnostics_path") return Promise.resolve("/tmp/diag.log");
      if (cmd === "cache_stats") return Promise.resolve({ files: 0, bytes: 0 });
      return Promise.resolve(undefined);
    });
  });

  it("renders AudioMuse controls and settings section", () => {
    render(
      <SettingsView
        appearance={mockAppearance}
        downloads={mockDownloads}
        library={mockLibrary}
        offline={false}
        onClearDownloads={vi.fn()}
        onIndexLyrics={vi.fn()}
        onManageDownloads={vi.fn()}
        onOpenPanel={vi.fn()}
        onResetLayout={vi.fn()}
        onResetPreferences={vi.fn()}
        onShowShortcuts={vi.fn()}
        onSleep={vi.fn()}
        servers={mockServers}
        settings={defaultSettings}
        updateSetting={vi.fn()}
      />
    );

    expect(screen.getByRole("heading", { name: "AudioMuse" })).toBeInTheDocument();
    expect(screen.getByText("Enable AudioMuse")).toBeInTheDocument();
    expect(screen.getByText("Server address")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("https://audiomuse.example.com")).toBeInTheDocument();
    expect(screen.getByText("API token")).toBeInTheDocument();
    expect(screen.getByLabelText("AudioMuse music server name")).toBeInTheDocument();
    expect(screen.getByText("Allow self-signed certificate")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeInTheDocument();
    expect(screen.getByText("Limit songs per artist")).toBeInTheDocument();
    expect(screen.getByText("Radius similarity")).toBeInTheDocument();
  });

  it("tests connection and displays status message when clicked", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "audiomuse_test_connection") {
        return Promise.resolve({ ok: true, hasAiModel: true });
      }
      return Promise.resolve(undefined);
    });

    const updateSetting = vi.fn();
    render(
      <SettingsView
        appearance={mockAppearance}
        downloads={mockDownloads}
        library={mockLibrary}
        offline={false}
        onClearDownloads={vi.fn()}
        onIndexLyrics={vi.fn()}
        onManageDownloads={vi.fn()}
        onOpenPanel={vi.fn()}
        onResetLayout={vi.fn()}
        onResetPreferences={vi.fn()}
        onShowShortcuts={vi.fn()}
        onSleep={vi.fn()}
        servers={mockServers}
        settings={{ ...defaultSettings, audioMuseAddress: "https://audiomuse.local:8000" }}
        updateSetting={updateSetting}
      />
    );

    const testBtn = screen.getByRole("button", { name: "Test connection" });
    fireEvent.click(testBtn);

    expect(await screen.findByText("Connected.")).toBeInTheDocument();
  });
});
