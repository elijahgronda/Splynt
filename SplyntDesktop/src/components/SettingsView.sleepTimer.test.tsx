import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SettingsView } from "./SettingsView";
import type { ServerActions } from "./ServerSettings";
import { defaultSettings } from "../lib/settings";
import type { AppearanceController } from "../hooks/useAppearance";
import type { DownloadsController } from "../hooks/useDownloads";
import type { ConnectedLibrary } from "../types";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("1.2.0"),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

const mockDownloads = {
  download: vi.fn(),
  downloadCollection: vi.fn(),
  remove: vi.fn(),
  removeCollection: vi.fn(),
  clear: vi.fn(),
  downloadedIds: new Set(),
  items: [],
  active: [],
  storageUsedBytes: 0,
  failures: [],
  loading: false,
  progress: {},
  statusFor: vi.fn(),
} as unknown as DownloadsController;

const mockLibrary: ConnectedLibrary = {
  server: { displayHost: "test.server", username: "user", serverType: "navidrome" },
  albums: [],
};

const mockServers: ServerActions = {
  switchToProfile: vi.fn().mockResolvedValue(undefined),
  switchToRequest: vi.fn().mockResolvedValue(undefined),
  removeProfile: vi.fn().mockResolvedValue(undefined),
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

describe("SettingsView sleep timer", () => {
  it("renders sleep timer dropdown with End of track option and duration options", () => {
    const onSleep = vi.fn();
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
        onSleep={onSleep}
        servers={mockServers}
        settings={defaultSettings}
        updateSetting={vi.fn()}
      />
    );

    const select = screen.getByLabelText("Sleep timer");
    expect(select).toBeInTheDocument();

    const options = Array.from(select.querySelectorAll("option")).map((o) => o.textContent);
    expect(options).toContain("End of track");
    expect(options).toContain("15 min");
    expect(options).toContain("1 hour");
    const sleepRow = select.closest(".setting-row") as HTMLElement;
    expect(within(sleepRow).getByText("Off")).toBeInTheDocument();
  });

  it("calls onSleep with 'endOfTrack' when End of track is selected", () => {
    const onSleep = vi.fn();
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
        onSleep={onSleep}
        servers={mockServers}
        settings={defaultSettings}
        updateSetting={vi.fn()}
      />
    );

    const select = screen.getByLabelText("Sleep timer");
    fireEvent.change(select, { target: { value: "endOfTrack" } });

    expect(onSleep).toHaveBeenCalledWith("endOfTrack");
  });

  it("displays 'Playback stops when this track finishes.' when sleepRemaining is endOfTrack", () => {
    const onSleep = vi.fn();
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
        onSleep={onSleep}
        servers={mockServers}
        settings={defaultSettings}
        sleepRemaining="endOfTrack"
        updateSetting={vi.fn()}
      />
    );

    expect(screen.getByText("Playback stops when this track finishes.")).toBeInTheDocument();
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    expect(cancelButton).toBeInTheDocument();

    fireEvent.click(cancelButton);
    expect(onSleep).toHaveBeenCalledWith(undefined);
  });

  it("displays remaining minutes when a duration sleep timer is active", () => {
    const onSleep = vi.fn();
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
        onSleep={onSleep}
        servers={mockServers}
        settings={defaultSettings}
        sleepRemaining={15 * 60 * 1000}
        updateSetting={vi.fn()}
      />
    );

    expect(screen.getByText("Playback stops in 15 min.")).toBeInTheDocument();
  });
});
