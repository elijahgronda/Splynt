import type { SongSummary } from "../types";

export const replayGainModes = ["off", "auto", "track", "album"] as const;

export type ReplayGainSettings = {
  mode: (typeof replayGainModes)[number];
  preampDB: number;
  preventsClipping: boolean;
};

export const maxReplayGainPreampDB = 15;
export const defaultReplayGain: ReplayGainSettings = { mode: "off", preampDB: 0, preventsClipping: true };

function finite(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function readReplayGainSettings(saved?: Partial<ReplayGainSettings>): ReplayGainSettings {
  return {
    mode: saved?.mode && replayGainModes.includes(saved.mode) ? saved.mode : defaultReplayGain.mode,
    preampDB: Math.max(-maxReplayGainPreampDB, Math.min(maxReplayGainPreampDB, finite(saved?.preampDB) ?? 0)),
    preventsClipping: typeof saved?.preventsClipping === "boolean" ? saved.preventsClipping : true,
  };
}

export function replayGainScale(song: SongSummary | undefined, settings?: ReplayGainSettings, contextAlbumId?: string) {
  const tags = song?.replayGain;
  if (!tags || !settings || settings.mode === "off") return 1;
  const useAlbum = settings.mode === "album" ||
    (settings.mode === "auto" && contextAlbumId !== undefined && song.albumId === contextAlbumId);
  const albumGain = finite(tags.albumGain);
  const trackGain = finite(tags.trackGain) ?? albumGain;
  const gain = (useAlbum ? albumGain : undefined) ?? trackGain;
  if (gain === undefined) return 1;

  const albumPeak = finite(tags.albumPeak);
  const trackPeak = finite(tags.trackPeak) ?? albumPeak;
  const peak = (useAlbum ? albumPeak : undefined) ?? trackPeak;
  const peakLimit = settings.preventsClipping && peak !== undefined && peak > 0 ? 1 / peak : 1;
  // Use iOS's -40 dB floor for gain tags. Peak protection can lower the
  // result further, and the audio element only carries the attenuation.
  const db = Math.max(-40, Math.min(0, gain + settings.preampDB));
  return Math.min(10 ** (db / 20), peakLimit);
}
