import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  acceptsBitRateCap, defaultSettings, effectiveStreamQuality, homeRows, readSettings, transcodes,
} from "./settings";

describe("desktop settings", () => {
  beforeEach(() => localStorage.clear());

  it("falls back to the defaults for an unset profile", () => {
    expect(readSettings("nobody@nowhere")).toEqual(defaultSettings);
  });

  it("keeps Original as no transcode and no bitrate cap", () => {
    expect(transcodes(0)).toBe(false);
    expect(transcodes(320)).toBe(true);
    // Asking for wav plus a cap is the combination that yields no audio.
    expect(acceptsBitRateCap("wav")).toBe(false);
    expect(acceptsBitRateCap("opus")).toBe(true);
  });

  it("lets data saver override the chosen tier without editing it", () => {
    const settings = { ...defaultSettings, streamQuality: 320 as const, dataSaver: true };
    expect(effectiveStreamQuality(settings)).toBe(128);
    expect(effectiveStreamQuality({ ...settings, dataSaver: false })).toBe(320);
  });

  it("rejects a stored quality tier the app does not offer", () => {
    localStorage.setItem("splice.settings.v1:one", JSON.stringify({ streamQuality: 192, streamFormat: "flac" }));
    const settings = readSettings("one");
    expect(settings.streamQuality).toBe(defaultSettings.streamQuality);
    expect(settings.streamFormat).toBe(defaultSettings.streamFormat);
  });

  it("drops unknown home rows and appends ones added since the order was saved", () => {
    localStorage.setItem("splice.settings.v1:two", JSON.stringify({ homeRowOrder: ["discover", "discover", "dailyMixes"], hiddenHomeRows: ["onRepeat", "onRepeat"] }));
    const settings = readSettings("two");
    expect(settings.homeRowOrder[0]).toBe("discover");
    expect(settings.homeRowOrder).not.toContain("dailyMixes");
    expect([...settings.homeRowOrder].sort()).toEqual([...homeRows].sort());
    expect(settings.hiddenHomeRows).toEqual(["onRepeat"]);
  });

  it("clamps crossfade to the supported range", () => {
    localStorage.setItem("splice.settings.v1:three", JSON.stringify({ crossfadeSeconds: 99 }));
    expect(readSettings("three").crossfadeSeconds).toBe(12);
  });

  it("defaults ReplayGain to off and restores only valid ReplayGain preferences per profile", () => {
    expect(readSettings("old").replayGain).toEqual({ mode: "off", preampDB: 0, preventsClipping: true });
    localStorage.setItem("splice.settings.v1:album", JSON.stringify({
      replayGain: { mode: "album", preampDB: 99, preventsClipping: false },
    }));
    expect(readSettings("album").replayGain).toEqual({ mode: "album", preampDB: 15, preventsClipping: false });
    localStorage.setItem("splice.settings.v1:invalid", JSON.stringify({
      replayGain: { mode: "invalid", preampDB: "invalid", preventsClipping: "invalid" },
    }));
    expect(readSettings("invalid").replayGain).toEqual(readSettings("old").replayGain);
  });

  it("defaults invalid lyric sources to server-first automatic lookup", () => {
    localStorage.setItem("splice.settings.v1:lyrics", JSON.stringify({ lyricsSource: "unknown" }));
    expect(readSettings("lyrics").lyricsSource).toBe("auto");
  });

  it("defaults older profiles to sung words and restores the saved highlight style", () => {
    localStorage.setItem("splice.settings.v1:legacy", JSON.stringify({ lyricsAutoScroll: false }));
    expect(readSettings("legacy")).toMatchObject({ lyricsWordHighlight: true, lyricsWordHighlightStyle: "sungWords" });
    localStorage.setItem("splice.settings.v1:current", JSON.stringify({ lyricsWordHighlight: false, lyricsWordHighlightStyle: "currentWord" }));
    expect(readSettings("current")).toMatchObject({ lyricsWordHighlight: false, lyricsWordHighlightStyle: "currentWord" });
  });

  it("loads AudioMuse defaults and clamps song count between 5 and 100", () => {
    const fresh = readSettings("audiomuse-fresh");
    expect(fresh.audioMuseEnabled).toBe(false);
    expect(fresh.audioMuseAddress).toBe("");
    expect(fresh.audioMuseSongCount).toBe(25);
    expect(fresh.audioMuseLimitArtists).toBe(true);
    expect(fresh.audioMuseRadiusSimilarity).toBe(true);

    localStorage.setItem("splice.settings.v1:audiomuse-custom", JSON.stringify({
      audioMuseEnabled: true,
      audioMuseAddress: "https://audiomuse.example.com",
      audioMuseToken: "token123",
      audioMuseSongCount: 150, // exceeds max 100
    }));
    const loaded = readSettings("audiomuse-custom");
    expect(loaded.audioMuseEnabled).toBe(true);
    expect(loaded.audioMuseAddress).toBe("https://audiomuse.example.com");
    expect(loaded.audioMuseToken).toBe("token123");
    expect(loaded.audioMuseSongCount).toBe(100);
  });
});
