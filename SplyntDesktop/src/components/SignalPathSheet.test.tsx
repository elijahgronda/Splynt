import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SignalPathSheet } from "./SignalPathSheet";
import { defaultSettings } from "../lib/settings";
import type { SongSummary } from "../types";

describe("SignalPathSheet", () => {
  const mockTrack: SongSummary = {
    id: "s1",
    title: "Airbag",
    artist: "Radiohead",
    album: "OK Computer",
    suffix: "flac",
    bitDepth: 24,
    samplingRate: 96000,
    channelCount: 2,
    bitRate: 2840,
  };

  it("renders the signal path stages and quality tiers for a lossless track", () => {
    const onClose = vi.fn();
    const onSelectTier = vi.fn();

    render(
      <SignalPathSheet
        onClose={onClose}
        onSelectTier={onSelectTier}
        settings={defaultSettings}
        track={mockTrack}
      />
    );

    // Modal accessibility
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Audio Signal Path" })).toBeInTheDocument();

    // Signal path stages
    expect(screen.getByText("Source")).toBeInTheDocument();
    expect(screen.getByText(/FLAC · 24-bit · 96 kHz · Stereo · 2840 kbps/)).toBeInTheDocument();
    expect(screen.getByText("Server transcode")).toBeInTheDocument();
    expect(screen.getByText("Original file, no transcode.")).toBeInTheDocument();
    expect(screen.getByText("Splynt processing")).toBeInTheDocument();
    expect(screen.getByText("Bypassed")).toBeInTheDocument();
    expect(screen.getByText("Decode")).toBeInTheDocument();
    expect(screen.getByText("Output")).toBeInTheDocument();
    expect(screen.getByText("System audio output")).toBeInTheDocument();

    // Streaming quality tiers
    expect(screen.getByText("Streaming Quality")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Low/i })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Medium/i })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /High/i })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Original/i })).toBeInTheDocument();

    // Original tier should be selected by default
    const originalBtn = screen.getByRole("radio", { name: /Original/i });
    expect(originalBtn).toHaveAttribute("aria-checked", "true");
  });

  it("switches stream quality tier on selection", () => {
    const onClose = vi.fn();
    const onSelectTier = vi.fn();
    const reload = vi.fn();

    render(
      <SignalPathSheet
        onClose={onClose}
        onReloadSource={reload}
        onSelectTier={onSelectTier}
        settings={{ ...defaultSettings, streamQuality: 0, dataSaver: true }}
        track={mockTrack}
      />
    );

    // Click High tier
    const highBtn = screen.getByRole("radio", { name: /High/i });
    fireEvent.click(highBtn);

    expect(onSelectTier).toHaveBeenCalledWith(320);
    expect(reload).toHaveBeenCalled();
  });

  it("handles missing track metadata gracefully without throwing", () => {
    const emptyTrack: SongSummary = {
      id: "empty1",
      title: "Unknown",
      artist: "Unknown",
      album: "Unknown",
    };

    render(
      <SignalPathSheet
        onClose={vi.fn()}
        onSelectTier={vi.fn()}
        settings={defaultSettings}
        track={emptyTrack}
      />
    );

    expect(screen.getByText("The server didn't report this file's format.")).toBeInTheDocument();
    expect(screen.getAllByText("As stored").length).toBeGreaterThanOrEqual(1);
  });

  it("renders without a current track showing stream quality switcher", () => {
    render(
      <SignalPathSheet
        onClose={vi.fn()}
        onSelectTier={vi.fn()}
        settings={defaultSettings}
      />
    );

    expect(screen.getAllByText("Streaming Quality").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Audio Signal Path")).not.toBeInTheDocument();
  });

  it("shows preparing state when reload is underway", () => {
    render(
      <SignalPathSheet
        isReloading={true}
        onClose={vi.fn()}
        onSelectTier={vi.fn()}
        settings={defaultSettings}
        track={mockTrack}
      />
    );

    expect(screen.getByText("Preparing without stopping playback…")).toBeInTheDocument();
  });

  it("closes when Done button or Escape is triggered", () => {
    const onClose = vi.fn();
    render(
      <SignalPathSheet
        onClose={onClose}
        onSelectTier={vi.fn()}
        settings={defaultSettings}
        track={mockTrack}
      />
    );

    const doneButton = screen.getByRole("button", { name: "Done" });
    fireEvent.click(doneButton);
    expect(onClose).toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
