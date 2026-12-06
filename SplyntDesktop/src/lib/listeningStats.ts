import type { LoggedPlay } from "./playLog";
import type { ListeningSnapshot, SongSummary, StatsSubject } from "../types";

/// Where the numbers come from, in the order iOS prefers them. Navidrome's
/// own record covers every device that scrobbles to it, so desktop and
/// iPhone show the same figures. The local log is the last resort.
export type StatsSource = "navidromeHistory" | "navidromeTotals" | "deviceHistory";
export type StatsPeriod = "allTime" | "thisYear" | "ninetyDays";

export const sourceTitle: Record<StatsSource, string> = {
  navidromeHistory: "From Navidrome · all your devices",
  navidromeTotals: "From Navidrome · all your devices · lifetime only",
  deviceHistory: "From this computer",
};

export const periodTitle: Record<StatsPeriod, string> = { allTime: "All time", thisYear: "This year", ninetyDays: "90 days" };
export const subjectPreviewSize = 25;

/// One play, or for lifetime counters `count` plays with no date.
type Play = { song: SongSummary; genre?: string; at?: number; count: number };

export type Ranked = { key: string; id: string; name: string; detail?: string; coverArt?: string; plays: number; song?: SongSummary };
export type DayCount = { day: string; plays: number };
export type Streak = { days: number; endedOn: string };

export type ListeningStats = {
  source: StatsSource;
  period: StatsPeriod;
  hasTimeline: boolean;
  plays: number;
  secondsListened: number;
  distinctTracks: number;
  distinctArtists: number;
  distinctAlbums: number;
  topTracks: Ranked[];
  topArtists: Ranked[];
  topAlbums: Ranked[];
  topGenres: Ranked[];
  /// 24 entries, local hour of day. Empty without a timeline.
  hours: number[];
  /// 7 entries, Sunday first. Empty without a timeline.
  weekdays: number[];
  peakDay?: DayCount;
  longestStreak?: Streak;
  currentStreak?: Streak;
  /// Scrobbles whose song no longer resolves against the server's catalogue.
  /// Shown rather than hidden, since it says how complete the rest is.
  unresolvedPlays: number;
};

export type StatsInput = { source: StatsSource; plays: Play[]; unresolved: number };
export type StatsData = { snapshot?: ListeningSnapshot | null; log: LoggedPlay[] };

type SubjectStats = {
  item: Ranked;
  secondsListened: number;
  firstPlay?: number;
  lastPlay?: number;
  hours: number[];
  months: DayCount[];
  peakMonth?: DayCount;
  peakDay?: DayCount;
  topTracks: Ranked[];
  songs: SongSummary[];
  heardIds: string[];
};

export type StatsRequest = { data: StatsData; period: StatsPeriod; subject?: StatsSubject };
export type StatsReport =
  | { kind: "overview"; stats: ListeningStats }
  | { kind: "subject"; period: StatsPeriod; source: StatsSource; detail?: SubjectStats };

/// Picks the best source available, as iOS does: timestamped history, then
/// lifetime counters, then this computer's own log.
export function statsInput(snapshot: ListeningSnapshot | null | undefined, log: LoggedPlay[]): StatsInput {
  const songs = new Map((snapshot?.playedSongs ?? []).map((song) => [song.id, song]));
  if (snapshot?.plays?.length) {
    let unresolved = 0;
    const plays: Play[] = [];
    for (const play of snapshot.plays) {
      const song = songs.get(play.trackId);
      if (!song) { unresolved += 1; continue; }
      plays.push({ song, genre: song.genre, at: play.at * 1000, count: 1 });
    }
    return { source: "navidromeHistory", plays, unresolved };
  }
  if (snapshot?.playedSongs?.length) {
    return { source: "navidromeTotals", plays: snapshot.playedSongs.map((song) => ({ song, genre: song.genre, count: song.playCount })), unresolved: 0 };
  }
  return { source: "deviceHistory", plays: log.map((play) => ({ song: play.song, at: play.at, count: 1 })), unresolved: 0 };
}

function dayKey(at: number) {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function inPeriod(at: number, period: StatsPeriod, now: Date) {
  if (period === "allTime") return true;
  if (period === "thisYear") return new Date(at).getFullYear() === now.getFullYear();
  return at >= now.getTime() - 90 * 86_400_000;
}

function rank(groups: Map<string, Ranked>, limit = groups.size) {
  return [...groups.values()].sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name)).slice(0, limit);
}

function tally(groups: Map<string, Ranked>, key: string, count: number, make: () => Omit<Ranked, "key" | "plays">) {
  const existing = groups.get(key);
  if (existing) existing.plays += count;
  else groups.set(key, { ...make(), key, plays: count });
}

function trackItem(song: SongSummary) {
  return { id: song.id, name: song.title, detail: song.artist, coverArt: song.coverArt, song };
}

function subjectKey(song: SongSummary, kind: StatsSubject["kind"]) {
  if (kind === "artist") {
    return song.artistId ? `id:${song.artistId}` : `name:${song.artist.toLowerCase()}`;
  }
  return song.albumId ? `id:${song.albumId}` : `name:${JSON.stringify([song.artist, song.album])}`;
}

function subjectItem(song: SongSummary, kind: StatsSubject["kind"]) {
  return kind === "artist"
    ? { id: song.artistId ?? "", name: song.artist, coverArt: song.coverArt }
    : { id: song.albumId ?? "", name: song.album, detail: song.artist, coverArt: song.coverArt };
}

/// Runs of consecutive days with at least one play, from sorted day keys.
function streaks(days: string[], now: Date) {
  let longest: Streak | undefined;
  let run = 0;
  let previous: number | undefined;
  let last: Streak | undefined;
  for (const day of days) {
    const time = new Date(`${day}T12:00:00`).getTime();
    run = previous !== undefined && Math.round((time - previous) / 86_400_000) === 1 ? run + 1 : 1;
    previous = time;
    last = { days: run, endedOn: day };
    if (!longest || run > longest.days) longest = last;
  }
  // A streak is current while it ended today or yesterday; a day without a
  // play yet today has not broken it.
  const yesterday = new Date(now.getTime() - 86_400_000);
  const current = last && (last.endedOn === dayKey(now.getTime()) || last.endedOn === dayKey(yesterday.getTime())) ? last : undefined;
  return { longest, current };
}

export function buildStats(input: StatsInput, period: StatsPeriod, now = new Date()): ListeningStats {
  const hasTimeline = input.source !== "navidromeTotals";
  // Lifetime counters carry no dates, so they only answer for all time.
  const effective = hasTimeline ? period : "allTime";
  const tracks = new Map<string, Ranked>();
  const artists = new Map<string, Ranked>();
  const albums = new Map<string, Ranked>();
  const genres = new Map<string, Ranked>();
  const hours = hasTimeline ? Array<number>(24).fill(0) : [];
  const weekdays = hasTimeline ? Array<number>(7).fill(0) : [];
  const days = new Map<string, number>();
  let total = 0;
  let seconds = 0;
  for (const { song, genre, at, count } of input.plays) {
    if (at !== undefined && !inPeriod(at, effective, now)) continue;
    total += count;
    seconds += count * (song.duration ?? 0);
    tally(tracks, song.id, count, () => trackItem(song));
    if (song.artist) tally(artists, subjectKey(song, "artist"), count, () => subjectItem(song, "artist"));
    if (song.album) tally(albums, subjectKey(song, "album"), count, () => subjectItem(song, "album"));
    for (const name of (genre ?? "").split(/[;/]/).map((part) => part.trim()).filter(Boolean)) {
      tally(genres, name.toLocaleLowerCase(), count, () => ({ id: name, name }));
    }
    if (at !== undefined) {
      const date = new Date(at);
      hours[date.getHours()] += count;
      weekdays[date.getDay()] += count;
      const day = dayKey(at);
      days.set(day, (days.get(day) ?? 0) + count);
    }
  }
  const sortedDays = [...days.keys()].sort();
  const peak = [...days.entries()].reduce<DayCount | undefined>((best, [day, count]) => !best || count > best.plays ? { day, plays: count } : best, undefined);
  const { longest, current } = streaks(sortedDays, now);
  return {
    source: input.source,
    period: effective,
    hasTimeline,
    plays: total,
    secondsListened: seconds,
    distinctTracks: tracks.size,
    distinctArtists: artists.size,
    distinctAlbums: albums.size,
    topTracks: rank(tracks, 10),
    topArtists: rank(artists, 10),
    topAlbums: rank(albums, 10),
    topGenres: rank(genres, 8),
    hours,
    weekdays,
    peakDay: peak,
    longestStreak: longest,
    currentStreak: current,
    unresolvedPlays: input.unresolved,
  };
}

function peakCount(counts: Iterable<DayCount>) {
  let peak: DayCount | undefined;
  for (const count of counts) {
    if (count.plays > 0 && (!peak || count.plays > peak.plays || (count.plays === peak.plays && count.day < peak.day))) {
      peak = count;
    }
  }
  return peak;
}

function filledMonths(counts: Map<number, number>, first: number, last: number) {
  const months: DayCount[] = [];
  for (let month = Math.max(first, last - 23); month <= last; month++) {
    const date = new Date(Math.floor(month / 12), month % 12, 1, 12);
    months.push({ day: dayKey(date.getTime()), plays: counts.get(month) ?? 0 });
  }
  return months;
}

function buildSubjectStats(input: StatsInput, subject: StatsSubject, period: StatsPeriod, now: Date, log: LoggedPlay[]): SubjectStats | undefined {
  let item: Ranked | undefined;
  let secondsListened = 0;
  let firstPlay: number | undefined;
  let lastPlay: number | undefined;
  let firstMonth = Infinity;
  let lastMonth = -Infinity;
  const monthly = new Map<number, number>();
  const days = new Map<string, number>();
  const hours = Array<number>(24).fill(0);
  const tracks = new Map<string, Ranked>();
  const heardIds = new Set<string>();

  for (const { song, at, count } of input.plays) {
    if (subjectKey(song, subject.kind) !== subject.key) continue;
    if (subject.kind === "artist") heardIds.add(song.id);
    if (at !== undefined && !inPeriod(at, period, now)) continue;

    item ??= { ...subjectItem(song, subject.kind), key: subject.key, plays: 0 };
    item.plays += count;
    secondsListened += count * (song.duration ?? 0);
    tally(tracks, song.id, count, () => trackItem(song));
    if (at === undefined) continue;

    const date = new Date(at);
    hours[date.getHours()] += count;
    firstPlay = Math.min(firstPlay ?? at, at);
    lastPlay = Math.max(lastPlay ?? at, at);
    const day = dayKey(at);
    days.set(day, (days.get(day) ?? 0) + count);
    const month = date.getFullYear() * 12 + date.getMonth();
    monthly.set(month, (monthly.get(month) ?? 0) + count);
    firstMonth = Math.min(firstMonth, month);
    lastMonth = Math.max(lastMonth, month);
  }

  if (!item) return undefined;
  if (subject.kind === "artist" && input.source !== "deviceHistory") {
    for (const { song } of log) {
      if (subjectKey(song, "artist") === subject.key) heardIds.add(song.id);
    }
  }
  const months = filledMonths(monthly, firstMonth, lastMonth);
  const ranking = rank(tracks);
  return {
    item, secondsListened, firstPlay, lastPlay, hours, months,
    peakMonth: peakCount(months),
    peakDay: peakCount([...days].map(([day, plays]) => ({ day, plays }))),
    topTracks: ranking.slice(0, subjectPreviewSize),
    songs: ranking.flatMap((track) => track.song ? [track.song] : []),
    heardIds: [...heardIds],
  };
}

export function buildStatsReport({ data, period, subject }: StatsRequest, now = new Date()): StatsReport {
  const input = statsInput(data.snapshot, data.log);
  if (!subject) return { kind: "overview", stats: buildStats(input, period, now) };
  const effective = input.source === "navidromeTotals" ? "allTime" : period;
  return {
    kind: "subject",
    period: effective,
    source: input.source,
    detail: buildSubjectStats(input, subject, effective, now, data.log),
  };
}
