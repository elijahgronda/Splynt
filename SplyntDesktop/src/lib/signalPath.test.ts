import { describe, expect, it } from "vitest";
import { formatKhz, isLosslessSource, resolveSignalPath, sourceQualityDescription } from "./signalPath";
import { defaultSettings } from "./settings";
import type { SongSummary } from "../types";

describe("signalPath utilities", () => {
  it("formats sample rates to kilohertz accurately", () => {
    expect(formatKhz(44100)).toBe("44.1 kHz");
    expect(formatKhz(48000)).toBe("48 kHz");
    expect(formatKhz(88200)).toBe("88.2 kHz");
    expect(formatKhz(96000)).toBe("96 kHz");
    expect(formatKhz(192000)).toBe("192 kHz");
    expect(formatKhz(0)).toBe("0 kHz");
  });

  it("identifies lossless audio formats correctly", () => {
    expect(isLosslessSource({ id: "1", title: "T", artist: "A", album: "B", suffix: "flac" })).toBe(true);
    expect(isLosslessSource({ id: "2", title: "T", artist: "A", album: "B", suffix: "alac" })).toBe(true);
    expect(isLosslessSource({ id: "3", title: "T", artist: "A", album: "B", suffix: "wav" })).toBe(true);
    expect(isLosslessSource({ id: "4", title: "T", artist: "A", album: "B", suffix: "m4a", bitDepth: 24 })).toBe(true);
    expect(isLosslessSource({ id: "5", title: "T", artist: "A", album: "B", suffix: "mp3" })).toBe(false);
    expect(isLosslessSource({ id: "6", title: "T", artist: "A", album: "B", suffix: "aac" })).toBe(false);
    expect(isLosslessSource({ id: "7", title: "T", artist: "A", album: "B", suffix: "opus" })).toBe(false);
    expect(isLosslessSource({ id: "8", title: "T", artist: "A", album: "B" })).toBeUndefined();
  });

  it("formats source quality descriptions with bit depth, sample rate, channels, and bitrate", () => {
    const fullTrack: SongSummary = {
      id: "s1",
      title: "Song",
      artist: "Artist",
      album: "Album",
      suffix: "flac",
      bitDepth: 24,
      samplingRate: 96000,
      channelCount: 2,
      bitRate: 2840,
    };
    expect(sourceQualityDescription(fullTrack)).toBe("FLAC · 24-bit · 96 kHz · Stereo · 2840 kbps");

    const monoTrack: SongSummary = {
      id: "s2",
      title: "Mono Song",
      artist: "Artist",
      album: "Album",
      suffix: "mp3",
      samplingRate: 44100,
      channelCount: 1,
      bitRate: 192,
    };
    expect(sourceQualityDescription(monoTrack)).toBe("MP3 · 44.1 kHz · Mono · 192 kbps");

    const multichannelTrack: SongSummary = {
      id: "s3",
      title: "Surround",
      artist: "Artist",
      album: "Album",
      suffix: "flac",
      channelCount: 6,
    };
    expect(sourceQualityDescription(multichannelTrack)).toBe("FLAC · 6 channels");

    const emptyTrack: SongSummary = {
      id: "s4",
      title: "Unknown",
      artist: "Artist",
      album: "Album",
    };
    expect(sourceQualityDescription(emptyTrack)).toBe("The server didn't report this file's format.");
  });

  describe("resolveSignalPath path resolution", () => {
    const losslessTrack: SongSummary = {
      id: "l1",
      title: "Lossless Track",
      artist: "Artist",
      album: "Album",
      suffix: "flac",
      bitDepth: 24,
      samplingRate: 96000,
      channelCount: 2,
      bitRate: 2840,
    };

    const lossyTrack: SongSummary = {
      id: "m1",
      title: "MP3 Track",
      artist: "Artist",
      album: "Album",
      suffix: "mp3",
      samplingRate: 44100,
      channelCount: 2,
      bitRate: 320,
    };

    it("resolves original lossless streaming without transcode", () => {
      const path = resolveSignalPath({
        song: losslessTrack,
        settings: { ...defaultSettings, streamQuality: 0 },
      });
      expect(path.headline).toBe("Lossless");
      expect(path.summary).toBe("The file plays as stored, with nothing lossy before the decode.");
      expect(path.transcode).toBe("Original file, no transcode.");
      expect(path.processing).toBe("Bypassed");
      expect(path.decode).toContain("FLAC");
      expect(path.output).toBe("System audio output");
    });

    it("resolves lossy transcode from lossless source", () => {
      const path = resolveSignalPath({
        song: losslessTrack,
        settings: { ...defaultSettings, streamQuality: 320, streamFormat: "mp3" },
      });
      expect(path.headline).toBe("Lossy transcode");
      expect(path.summary).toBe("The server converts the lossless file to a smaller lossy stream.");
      expect(path.transcode).toBe("Converted to MP3 320 kbps.");
    });

    it("resolves lossless transcode to WAV", () => {
      const path = resolveSignalPath({
        song: losslessTrack,
        settings: { ...defaultSettings, streamQuality: 320, streamFormat: "wav" },
      });
      expect(path.headline).toBe("Lossless transcode");
      expect(path.summary).toBe("The server converts the file to uncompressed audio. Nothing is lost past the source.");
      expect(path.transcode).toBe("Converted to WAV.");
    });

    it("resolves untouched lossy source when playing as-is", () => {
      const path = resolveSignalPath({
        song: lossyTrack,
        settings: { ...defaultSettings, streamQuality: 0 },
      });
      expect(path.headline).toBe("Lossy source");
      expect(path.summary).toBe("The file itself is lossy. Splynt plays it as stored.");
      expect(path.transcode).toBe("Original file, no transcode.");
    });

    it("resolves untouched lossy source when format and bitrate already match tier cap", () => {
      const path = resolveSignalPath({
        song: lossyTrack,
        settings: { ...defaultSettings, streamQuality: 320, streamFormat: "mp3" },
      });
      expect(path.headline).toBe("Lossy source");
      expect(path.summary).toBe("The file itself is lossy. Splynt plays it as stored.");
      expect(path.transcode).toBe("Original file. It is already MP3 within the High cap.");
    });

    it("resolves downloaded offline copy", () => {
      const path = resolveSignalPath({
        song: losslessTrack,
        settings: defaultSettings,
        isDownloaded: true,
      });
      expect(path.headline).toBe("Downloaded copy");
      expect(path.summary).toBe("Playing a downloaded copy of the original file.");
      expect(path.transcode).toBe("Playing a downloaded copy of the original file.");
    });

    it("reflects EQ and crossfade in Splynt processing stage", () => {
      const withEQ = resolveSignalPath({
        song: losslessTrack,
        settings: defaultSettings,
        equalizerActive: true,
        crossfadeSeconds: 0,
      });
      expect(withEQ.processing).toBe("EQ");

      const withCrossfade = resolveSignalPath({
        song: losslessTrack,
        settings: defaultSettings,
        equalizerActive: false,
        crossfadeSeconds: 4,
      });
      expect(withCrossfade.processing).toBe("Crossfade 4s");

      const withBoth = resolveSignalPath({
        song: losslessTrack,
        settings: defaultSettings,
        equalizerActive: true,
        crossfadeSeconds: 6,
      });
      expect(withBoth.processing).toBe("EQ · Crossfade 6s");
    });
  });
});
