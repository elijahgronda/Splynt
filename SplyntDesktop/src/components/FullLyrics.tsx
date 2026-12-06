import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { usePlaybackPosition, type PlaybackController } from "../hooks/usePlayback";
import type { LyricsTextSize, LyricsWordHighlightStyle } from "../lib/settings";
import type { LyricsResult, LyricsWord } from "../types";

export function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function cueIndex(starts: readonly number[], position: number) {
  let first = 0;
  let last = starts.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (starts[middle] <= position) first = middle + 1;
    else last = middle;
  }
  return first - 1;
}

// The position store wakes this leaf after seeks and clock reports. Between
// reports, wake at the next cue and read the local or mirrored playback clock.
function useCueClock(
  starts: readonly number[],
  positionNow: PlaybackController["positionNow"],
  playing: boolean,
  root: RefObject<HTMLElement | null>,
  onCue: (index: number) => void,
) {
  const report = usePlaybackPosition();
  useEffect(() => {
    let timer: number | undefined;
    let previousPosition: number | undefined;
    const update = () => {
      if (!root.current || root.current.closest("[inert]")) return;
      const position = positionNow();
      const index = cueIndex(starts, position);
      onCue(index);
      const next = starts[index + 1];
      // A stopped media clock will wake again on its next report or play event.
      if (playing && next !== undefined && position !== previousPosition) {
        previousPosition = position;
        timer = window.setTimeout(update, Math.max(16, Math.ceil((next - position) * 1000)));
      }
    };
    update();
    return () => window.clearTimeout(timer);
  }, [onCue, playing, positionNow, report, root, starts]);
}

function LyricLineClock({ starts, positionNow, playing, column, onCue }: {
  starts: number[];
  positionNow: PlaybackController["positionNow"];
  playing: boolean;
  column: RefObject<HTMLDivElement | null>;
  onCue: (index: number) => void;
}) {
  useCueClock(starts, positionNow, playing, column, onCue);
  return null;
}

function LyricWords({ words, style, positionNow, playing }: {
  words: LyricsWord[];
  style: LyricsWordHighlightStyle;
  positionNow: PlaybackController["positionNow"];
  playing: boolean;
}) {
  const cues = useMemo(() => {
    const timed = words.flatMap((word, index) => word.start === undefined ? [] : [{ ...word, start: word.start, index }]);
    return timed.flatMap(({ start, end, index }, order) => {
      const next = timed[order + 1];
      const cue = { time: start, word: index };
      return style === "currentWord" && end !== undefined && next && end < next.start
        ? [cue, { time: end, word: -1 }]
        : [cue];
    });
  }, [style, words]);
  const starts = useMemo(() => cues.map((cue) => cue.time), [cues]);
  const root = useRef<HTMLSpanElement>(null);
  const [cue, setCue] = useState(() => cueIndex(starts, positionNow()));
  useCueClock(starts, positionNow, playing, root, setCue);
  const current = cues[cue]?.word ?? -1;
  return (
    <span className={playing ? "full-lyrics__words--playing" : undefined} ref={root}>
      {words.map((word, index) => {
        if (word.start === undefined) return word.value;
        const lit = style === "sungWords" ? index <= current : index === current;
        return <span className={lit ? "full-lyrics__word full-lyrics__word--lit" : "full-lyrics__word"} key={index}>{word.value}</span>;
      })}
    </span>
  );
}

export function FullLyrics({ active, autoScroll, lyrics, playback, textSize, wordHighlight, wordHighlightStyle }: {
  active: boolean;
  autoScroll: boolean;
  lyrics: LyricsResult;
  playback: PlaybackController;
  textSize: LyricsTextSize;
  wordHighlight: boolean;
  wordHighlightStyle: LyricsWordHighlightStyle;
}) {
  const { positionNow, seek } = playback;
  const reducedMotion = prefersReducedMotion();
  const playing = playback.isPlaying && !playback.buffering && !reducedMotion;
  const starts = useMemo(() => lyrics.synced ? lyrics.lines.map((line) => line.start) : [], [lyrics]);
  const [cue, setCue] = useState(() => cueIndex(starts, positionNow()));
  const activeIndex = Math.max(0, Math.min(cue, lyrics.lines.length - 1));
  const activeRef = useRef<HTMLButtonElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const positioned = useRef(false);
  useEffect(() => {
    if (!active) { positioned.current = false; return; }
    if (!autoScroll || !lyrics.synced) return;
    const column = columnRef.current;
    const line = activeRef.current;
    if (!column || !line || column.closest("[inert]") || typeof column.scrollTo !== "function") return;
    // A pane reopened after a seek may still show the previous line until
    // its clock wakes. Wait for that update before centering it.
    if (Math.max(0, cueIndex(starts, positionNow())) !== activeIndex) return;
    // Scroll only the lyrics column. Opening mid-song lands immediately.
    const top = line.offsetTop - column.clientHeight / 2 + line.offsetHeight / 2;
    column.scrollTo({ top, behavior: positioned.current && !reducedMotion ? "smooth" : "auto" });
    positioned.current = true;
  }, [active, activeIndex, autoScroll, lyrics.synced, positionNow, reducedMotion, starts]);

  const rows = useMemo(() => lyrics.lines.map((line, index) => {
    if (!lyrics.synced) return <p className="full-lyrics__line full-lyrics__line--plain" key={index}>{line.value || "♪"}</p>;
    const current = index === activeIndex;
    const words = current && active && wordHighlight && !reducedMotion ? line.words : undefined;
    const className = current ? "full-lyrics__line full-lyrics__line--active"
      : index < activeIndex ? "full-lyrics__line full-lyrics__line--past" : "full-lyrics__line";
    return (
      <button aria-current={current ? "true" : undefined} aria-label={words?.length ? line.value : undefined}
        className={className} key={index} onClick={() => seek(line.start)}
        ref={current ? activeRef : undefined} type="button">
        {words?.length ? <LyricWords key={line.start} words={words} style={wordHighlightStyle} positionNow={positionNow} playing={playing} /> : line.value || "♪"}
      </button>
    );
  }), [active, activeIndex, lyrics, playing, positionNow, reducedMotion, seek, wordHighlight, wordHighlightStyle]);

  return (
    <div className={`full-lyrics full-lyrics--${textSize}`} ref={columnRef}>
      {active && lyrics.synced && <LyricLineClock starts={starts} positionNow={positionNow} playing={playing} column={columnRef} onCue={setCue} />}
      {rows}
    </div>
  );
}
