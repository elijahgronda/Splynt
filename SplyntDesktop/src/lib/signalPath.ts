import type { SongSummary } from "../types";
import {
  effectiveStreamQuality,
  tierLabel,
  transcodes,
  type DesktopSettings,
} from "./settings";

export function formatKhz(hertz: number): string {
  if (hertz <= 0) return "0 kHz";
  const khz = hertz / 1000;
  return Math.round(khz) === khz ? `${Math.round(khz)} kHz` : `${khz.toFixed(1)} kHz`;
}

export function sourceCodecLabel(track: SongSummary): string | undefined {
  const raw =
    track.suffix?.toLowerCase() ??
    track.contentType?.split("/").pop()?.toLowerCase();
  if (!raw) return undefined;
  switch (raw) {
    case "mpeg":
      return "MP3";
    case "m4a":
    case "mp4":
    case "x-m4a":
      return "AAC";
    case "wave":
      return "WAV";
    default:
      return raw.toUpperCase();
  }
}

export function isLosslessSource(track: SongSummary): boolean | undefined {
  if (track.bitDepth && track.bitDepth > 0) return true;
  const codec = sourceCodecLabel(track);
  if (!codec) return undefined;
  if (["FLAC", "ALAC", "WAV", "AIF", "AIFF", "APE", "WV", "DSF", "DFF"].includes(codec)) {
    return true;
  }
  if (["MP3", "AAC", "OGG", "OPUS", "WMA", "M4A"].includes(codec)) {
    return false;
  }
  return undefined;
}

export function sourceQualityDescription(track: SongSummary): string {
  const parts: string[] = [];
  const codec = sourceCodecLabel(track);
  if (codec) parts.push(codec);
  if (track.bitDepth && track.bitDepth > 0) parts.push(`${track.bitDepth}-bit`);
  if (track.samplingRate && track.samplingRate > 0) parts.push(formatKhz(track.samplingRate));
  if (track.channelCount === 1) parts.push("Mono");
  else if (track.channelCount === 2) parts.push("Stereo");
  else if (track.channelCount && track.channelCount > 2) parts.push(`${track.channelCount} channels`);
  if (track.bitRate && track.bitRate > 0) parts.push(`${track.bitRate} kbps`);
  return parts.length ? parts.join(" · ") : "The server didn't report this file's format.";
}

export type ResolvedSignalPath = {
  headline: string;
  summary: string;
  source: string;
  transcode: string;
  processing: string;
  decode: string;
  output: string;
  note: string;
};

export function resolveSignalPath({
  song,
  settings,
  isDownloaded,
  equalizerActive,
  crossfadeSeconds,
}: {
  song: SongSummary;
  settings: DesktopSettings;
  isDownloaded?: boolean;
  equalizerActive?: boolean;
  crossfadeSeconds?: number;
}): ResolvedSignalPath {
  const lossless = isLosslessSource(song);

  let converted: boolean | undefined = false;
  let targetIsLossless = false;
  let transcodeDetail = "Original file, no transcode.";

  if (isDownloaded) {
    converted = undefined;
    targetIsLossless = false;
    transcodeDetail = "Playing a downloaded copy of the original file.";
  } else {
    const tier = effectiveStreamQuality(settings);
    const format = settings.streamFormat;
    if (!transcodes(tier)) {
      converted = false;
      targetIsLossless = false;
      transcodeDetail = "Original file, no transcode.";
    } else {
      const cap = tier;
      const sourceSuffix = song.suffix?.toLowerCase();
      const sameFormat = sourceSuffix === format.toLowerCase();
      const sourceRate = song.bitRate && song.bitRate > 0 ? song.bitRate : undefined;
      const underCap = sourceRate !== undefined && sourceRate <= cap;

      if (sameFormat && underCap) {
        converted = false;
        targetIsLossless = false;
        transcodeDetail = `Original file. It is already ${format.toUpperCase()} within the ${tierLabel(tier)} cap.`;
      } else {
        converted = true;
        targetIsLossless = format === "wav";
        transcodeDetail = `Converted to ${format.toUpperCase()}${format !== "wav" ? ` ${cap} kbps` : ""}.`;
      }
    }
  }

  let headline: string;
  let summary: string;

  if (converted === undefined) {
    headline = "Downloaded copy";
    summary = "Playing a downloaded copy of the original file.";
  } else if (converted) {
    if (targetIsLossless) {
      headline = "Lossless transcode";
      summary = "The server converts the file to uncompressed audio. Nothing is lost past the source.";
    } else if (lossless === true) {
      headline = "Lossy transcode";
      summary = "The server converts the lossless file to a smaller lossy stream.";
    } else if (lossless === false) {
      headline = "Lossy transcode";
      summary = "The server converts an already lossy file again, which can lose more detail.";
    } else {
      headline = "Transcode";
      summary = "The server converts the file to a smaller stream.";
    }
  } else {
    if (lossless === true) {
      headline = "Lossless";
      summary = "The file plays as stored, with nothing lossy before the decode.";
    } else if (lossless === false) {
      headline = "Lossy source";
      summary = "The file itself is lossy. Splynt plays it as stored.";
    } else {
      headline = "As stored";
      summary = "Splynt plays the file as stored. The server didn't report its format.";
    }
  }

  const activeProcessing: string[] = [];
  if (equalizerActive) activeProcessing.push("EQ");
  if (crossfadeSeconds && crossfadeSeconds > 0) activeProcessing.push(`Crossfade ${Math.round(crossfadeSeconds)}s`);
  const processing = activeProcessing.length ? activeProcessing.join(" · ") : "Bypassed";

  const decodeCodec = converted ? settings.streamFormat.toUpperCase() : (sourceCodecLabel(song) ?? "Audio");
  const decodeRate = song.samplingRate && song.samplingRate > 0 ? formatKhz(song.samplingRate) : "44.1 kHz";
  const decode = `${decodeCodec} · ${decodeRate}`;

  const output = "System audio output";
  const note =
    "These are the stages Splynt can see. The operating system, wireless codecs and speakers can process audio after it, so this is not a bit-perfect guarantee.";

  return {
    headline,
    summary,
    source: sourceQualityDescription(song),
    transcode: transcodeDetail,
    processing,
    decode,
    output,
    note,
  };
}
