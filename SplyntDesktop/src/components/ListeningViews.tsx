/// <reference types="vite/client" />

import { invoke } from "@tauri-apps/api/core";
import { Clock3, Flame, Music2, Play, Trophy } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { periodTitle, sourceTitle, subjectPreviewSize, type ListeningStats, type Ranked, type StatsData, type StatsPeriod, type StatsReport, type StatsRequest } from "../lib/listeningStats";
import StatsWorker from "../lib/listeningStats.worker?worker";
import type { LoggedPlay } from "../lib/playLog";
import type { SongSummary, StatsSubject } from "../types";
import { formatLongDuration, TrackTable } from "./Catalog";
import { EmptyState, LoadingState, PageHeading, type SongListHandlers } from "./DesktopViews";
import { MediaArtwork } from "./MediaArtwork";

function dayTitle(at: number, now = new Date()) {
  const date = new Date(at);
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((start(now) - start(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/// Songs played on this computer over the last 90 days, newest first and
/// grouped by day, as on iOS.
export function HistoryView({ onPlay, plays, songList }: { onPlay: (songs: SongSummary[], index: number, label: string) => void; plays: LoggedPlay[]; songList: SongListHandlers }) {
  const days = useMemo(() => {
    const groups: { title: string; songs: SongSummary[] }[] = [];
    for (const play of [...plays].reverse()) {
      const title = dayTitle(play.at);
      const last = groups[groups.length - 1];
      if (last?.title === title) last.songs.push(play.song);
      else groups.push({ title, songs: [play.song] });
    }
    return groups;
  }, [plays]);
  return (
    <>
      <PageHeading title="Listening History" subtitle="Songs you played on this computer in the last 90 days." />
      {days.length === 0 && <EmptyState title="Nothing played yet" body="Songs you play on this computer show up here for 90 days." />}
      {days.map((day) => (
        <section className="result-section history-day" key={day.title}>
          <h2>{day.title}</h2>
          <TrackTable
            currentId={songList.currentId}
            isLiked={songList.isLiked}
            isPlaying={songList.isPlaying}
            onMenu={songList.onMenu}
            onPlay={(index) => {
              // A song played twice that day is queued once.
              const seen = new Set<string>();
              const unique = day.songs.filter((song) => !seen.has(song.id) && Boolean(seen.add(song.id)));
              onPlay(unique, Math.max(0, unique.findIndex((song) => song.id === day.songs[index].id)), "Listening History");
            }}
            onSelect={songList.onSelect}
            onToggleStar={songList.onToggleStar}
            selectedIds={songList.selectedIds}
            showQuality={songList.showQuality}
            songs={day.songs}
          />
        </section>
      ))}
    </>
  );
}

function formatListened(seconds: number) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 600) return { value: minutes.toLocaleString(), unit: "minutes" };
  return { value: Math.round(minutes / 60).toLocaleString(), unit: "hours" };
}

function longDay(day: string) {
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

function playCountTitle(plays: number) {
  return `${plays.toLocaleString()} ${plays === 1 ? "play" : "plays"}`;
}

/// Single-series bars. The title names the series, so there is no legend;
/// each bar carries its value in the app tooltip and in its label.
function BarChart({ bars, label, peakIndex, peakLabel }: {
  bars: { label: string; tick?: string; value: number }[];
  label: string;
  peakIndex?: number;
  peakLabel?: string;
}) {
  const peak = Math.max(1, ...bars.map((bar) => bar.value));
  return (
    <figure className="stats-chart" aria-label={label}>
      <div className={peakIndex === undefined ? "stats-chart__plot" : "stats-chart__plot stats-chart__plot--highlighted"}>
        {bars.map((bar, index) => (
          <span
            aria-label={`${bar.label}: ${playCountTitle(bar.value)}${index === peakIndex ? ` (${peakLabel})` : ""}`}
            className={index === peakIndex ? "stats-chart__bar stats-chart__bar--peak" : "stats-chart__bar"}
            data-tooltip={`${bar.label} · ${playCountTitle(bar.value)}`}
            key={bar.label}
            role="img"
          >
            <i style={{ height: `${bar.value ? Math.max(3, (bar.value / peak) * 100) : 0}%` }} />
          </span>
        ))}
      </div>
      <div aria-hidden="true" className="stats-chart__axis">{bars.map((bar) => <span key={bar.label}>{bar.tick ?? ""}</span>)}</div>
    </figure>
  );
}

function RankedList({ items, onOpen, round, title, caption }: {
  items: Ranked[];
  onOpen: (item: Ranked, index: number) => void;
  round?: boolean;
  title: string;
  caption?: string;
}) {
  const heading = useId();
  if (!items.length) return null;
  return (
    <section aria-labelledby={heading} className="stats-card">
      <h2 id={heading}>{title}</h2>
      {caption && <p className="stats-caption">{caption}</p>}
      <ol className="stats-ranked">
        {items.map((item, index) => (
          <li key={item.key}>
            <button aria-label={`${item.song ? "Play " : ""}${item.name}${item.detail ? `, ${item.detail}` : ""}, ${playCountTitle(item.plays)}`} onClick={() => onOpen(item, index)} type="button">
              <span className="stats-ranked__place">{index + 1}</span>
              <MediaArtwork alt="" className="stats-ranked__art" coverArt={item.coverArt} fallback={round ? "artist" : "album"} shape={round ? "circle" : "square"} />
              <span className="stats-ranked__text"><strong>{item.name}</strong>{item.detail && <small>{item.detail}</small>}</span>
              <span className="stats-ranked__plays">{item.plays.toLocaleString()}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

const hourTicks: Record<number, string> = { 0: "12a", 6: "6a", 12: "12p", 18: "6p" };
const weekdayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const listenerTypes = [
  { title: "Night Owl", hours: [22, 23, 0, 1, 2, 3], description: "Most of your listening happens after the rest of the house has given up." },
  { title: "Early Bird", hours: [5, 6, 7, 8, 9], description: "You get to the music before most people are awake." },
  { title: "Afternoon Listener", hours: [12, 13, 14, 15, 16], description: "The middle of the day is when you actually press play." },
  { title: "Evening Listener", hours: [18, 19, 20, 21], description: "Evenings are yours." },
];

const hourLabels = Array.from({ length: 24 }, (_, hour) => new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric" }));
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const monthFormatter = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" });
const shortMonthFormatter = new Intl.DateTimeFormat(undefined, { month: "short" });

function hourName(hour: number) {
  if (hour === 0) return "midnight";
  if (hour === 12) return "noon";
  if (hour < 12) return `${hour} in the morning`;
  return `${hour - 12} in the ${hour < 18 ? "afternoon" : "evening"}`;
}

function ListeningClock({ hours, overview = false }: { hours: number[]; overview?: boolean }) {
  const max = Math.max(...hours);
  if (!(max > 0)) return null;
  const peak = hours.indexOf(max);
  const sums = listenerTypes.map(({ hours: group }) => group.reduce((total, hour) => total + hours[hour], 0));
  const listener = listenerTypes[sums.indexOf(Math.max(...sums))];
  return (
    <section className="stats-card">
      <h2>{overview ? "Your clock" : "Time of day"}</h2>
      <p className="stats-caption">{overview ? `${listener.title}. ${listener.description} Busiest hour: ${hourName(peak)}.` : `Most often around ${hourName(peak)}.`}</p>
      <BarChart bars={hours.map((value, hour) => ({ label: hourLabels[hour], tick: hourTicks[hour], value }))} label="Plays by hour of the day" peakIndex={peak} peakLabel="busiest hour" />
    </section>
  );
}

function Highlights({ stats }: { stats: ListeningStats }) {
  const items = [
    stats.peakDay && { icon: Trophy, title: "Biggest day", value: `${stats.peakDay.plays.toLocaleString()} plays`, detail: longDay(stats.peakDay.day) },
    stats.longestStreak && { icon: Flame, title: "Longest streak", value: `${stats.longestStreak.days} ${stats.longestStreak.days === 1 ? "day" : "days"}`, detail: `Ended ${longDay(stats.longestStreak.endedOn)}` },
    { icon: Clock3, title: "Current streak", value: stats.currentStreak ? `${stats.currentStreak.days} ${stats.currentStreak.days === 1 ? "day" : "days"}` : "None", detail: stats.currentStreak ? "Keep it going today" : "Play something to start one" },
  ].filter(Boolean) as { icon: typeof Trophy; title: string; value: string; detail: string }[];
  return (
    <div className="stats-highlights">
      {items.map(({ icon: Icon, title, value, detail }) => (
        <div key={title}><Icon aria-hidden="true" size={18} /><span><small>{title}</small><strong>{value}</strong><small>{detail}</small></span></div>
      ))}
    </div>
  );
}

type StatsActions = {
  onOpenAlbum: (id: string) => void;
  onOpenArtist: (id: string) => void;
  onPlay: (songs: SongSummary[], index: number, label: string) => void;
};

type StatsDetailReport = Extract<StatsReport, { kind: "subject" }>;
type Coverage = { heard: number; total: number };

function StatsDetailView({ report, subject, offline, artistCover, onOpenAlbum, onOpenArtist, onPlay }: StatsActions & {
  report: StatsDetailReport;
  subject: StatsSubject;
  offline: boolean;
  artistCover?: string;
}) {
  const { detail } = report;
  const artist = subject.kind === "artist";
  const [coverage, setCoverage] = useState<{ detail: typeof detail; value: Coverage }>();
  useEffect(() => {
    if (!artist || !detail || offline) return;
    let active = true;
    void invoke<Coverage | null>("get_artist_listening_coverage", {
      artistId: detail.item.id || null, artistName: detail.item.name, heardIds: detail.heardIds,
    }).then((value) => {
      if (active && value) setCoverage({ detail, value });
    }).catch(() => { /* Catalogue coverage is optional. */ });
    return () => { active = false; };
  }, [artist, detail, offline]);

  if (!detail) return <EmptyState title="No plays in this period" body={`No plays for ${subject.name} in the selected period.`} />;
  const { item, peakDay, peakMonth, months, songs } = detail;
  const heard = !offline && coverage?.detail === detail ? coverage.value : undefined;
  const libraryPage = artist ? onOpenArtist : onOpenAlbum;
  const monthStep = Math.max(1, Math.floor(months.length / 6));
  const figures = [
    { label: item.plays === 1 ? "Play" : "Plays", value: item.plays.toLocaleString() },
    { label: "Time listened", value: formatLongDuration(detail.secondsListened) ?? "0 min" },
    detail.firstPlay !== undefined && { label: "First played", value: dateFormatter.format(detail.firstPlay) },
    detail.lastPlay !== undefined && { label: "Last played", value: dateFormatter.format(detail.lastPlay) },
    peakMonth && { label: "Biggest month", value: monthFormatter.format(new Date(`${peakMonth.day}T12:00:00`)), description: playCountTitle(peakMonth.plays) },
    peakDay && { label: "Biggest day", value: longDay(peakDay.day), description: playCountTitle(peakDay.plays) },
  ];

  return (
    <>
      <div className="stats-detail__header">
        <MediaArtwork alt="" className="stats-detail__art" coverArt={artistCover ?? item.coverArt} fallback={subject.kind} shape={artist ? "circle" : "square"} />
        <div>
          <PageHeading title={item.name} eyebrow={`${periodTitle[report.period]} · ${artist ? "Artist" : "Album"} stats`} subtitle={item.detail} />
          <div className="profile-actions stats-detail__actions">
            <button aria-label={`Play ${item.name}`} className="modal-primary" onClick={() => onPlay(songs, 0, item.name)} type="button"><Play aria-hidden="true" fill="currentColor" size={16} /> Play</button>
            {item.id && <button onClick={() => libraryPage(item.id)} type="button">{artist ? "Artist page" : "Album page"}</button>}
          </div>
        </div>
      </div>
      <div className="stats-detail__figures">
        {figures.map((figure) => figure && <div className="stats-card" key={figure.label}><small>{figure.label}</small><strong>{figure.value}</strong>{"description" in figure && <small>{figure.description}</small>}</div>)}
      </div>
      {heard && (
        <section className="stats-card stats-detail__coverage">
          <h2>You've heard {Math.round(heard.heard / heard.total * 100)}% of their songs</h2>
          <progress aria-label="Artist catalogue heard" max={heard.total} value={heard.heard} />
          <p className="stats-caption">{heard.heard.toLocaleString()} of {heard.total.toLocaleString()} songs in your library played at least once.</p>
        </section>
      )}
      <div className="stats-grid">
        {months.length > 1 && (
          <section className="stats-card">
            <h2>Plays by month</h2>
            {months.length === 24 && <p className="stats-caption">Up to 24 months, through the last play.</p>}
            <BarChart
              bars={months.map(({ day, plays }, index) => {
                const date = new Date(`${day}T12:00:00`);
                return { label: monthFormatter.format(date), tick: (months.length - 1 - index) % monthStep === 0 ? shortMonthFormatter.format(date) : undefined, value: plays };
              })}
              label="Plays by month"
              peakIndex={peakMonth ? months.indexOf(peakMonth) : undefined}
              peakLabel="busiest month"
            />
          </section>
        )}
        <ListeningClock hours={detail.hours} />
      </div>
      <RankedList
        caption={songs.length > subjectPreviewSize ? `${subjectPreviewSize} of ${songs.length.toLocaleString()} songs` : undefined}
        items={detail.topTracks}
        onOpen={(_item, index) => onPlay(songs.slice(0, subjectPreviewSize), index, item.name)}
        title="Top songs"
      />
      <p className="stats-footnote stats-detail__source">{sourceTitle[report.source]}</p>
    </>
  );
}

export function StatsView({ active, data, period, onPeriod, subject, onOpenSubject, offline, artistCover, ...actions }: StatsActions & {
  active: boolean;
  data?: StatsData;
  period: StatsPeriod;
  onPeriod: (period: StatsPeriod) => void;
  subject?: StatsSubject;
  onOpenSubject: (subject: StatsSubject) => void;
  offline: boolean;
  artistCover?: string;
}) {
  const key = subject ? JSON.stringify([period, subject.kind, subject.key]) : period;
  const [cache, setCache] = useState<{ data: StatsData; reports: Map<string, StatsReport> }>();
  const [failed, setFailed] = useState<StatsRequest>();
  const request = useMemo(() => active && data ? { data, period, subject } : undefined, [active, data, period, subject]);
  const reports = cache?.data === data ? cache?.reports : undefined;
  const report = reports?.get(key);
  useEffect(() => {
    if (!request || report || failed === request) return;
    const save = (value: StatsReport) => setCache((previous) => {
      const reports = new Map(previous?.data === request.data ? previous.reports : undefined);
      reports.set(key, value);
      // Keep recently opened pages ready for Back and Forward without retaining
      // a copy of every artist's full ranking in a long browsing session.
      const oldest = reports.keys().next().value;
      if (reports.size > 8 && oldest !== undefined) reports.delete(oldest);
      return { data: request.data, reports };
    });
    let worker: Worker;
    try {
      worker = new StatsWorker();
    } catch {
      setFailed(request);
      return;
    }
    worker.onmessage = (event: MessageEvent<StatsReport>) => { save(event.data); worker.terminate(); };
    worker.onerror = () => { setFailed(request); worker.terminate(); };
    worker.postMessage(request);
    return () => worker.terminate();
  }, [request, key, report, failed]);

  if (!active) return null;
  if (request && failed === request) return (
    <section className="empty-library">
      <h2>Stats couldn’t be prepared</h2>
      <button className="modal-primary" onClick={() => setFailed(undefined)} type="button">Retry</button>
    </section>
  );
  if (subject) {
    return report?.kind === "subject"
      ? <StatsDetailView {...actions} artistCover={artistCover} offline={offline} report={report} subject={subject} />
      : <LoadingState label="Reading your listening history" />;
  }
  const stats = report?.kind === "overview" ? report.stats : undefined;
  // Keep the period controls mounted while another period is computed so a
  // keyboard user stays on the selected button.
  const previousOverview = reports && Array.from(reports.values()).find((entry) => entry.kind === "overview");
  const overview = stats ?? previousOverview?.stats;
  if (!overview) return <LoadingState label="Reading your listening history" />;
  const listened = formatListened(overview.secondsListened);
  return (
    <>
      <PageHeading title="Stats" subtitle={sourceTitle[overview.source]} />
      {overview.hasTimeline && (
        <div aria-label="Period" className="stats-periods" role="radiogroup">
          {(Object.keys(periodTitle) as StatsPeriod[]).map((option) => (
            <button aria-checked={period === option} className={period === option ? "filter-chip filter-chip--active" : "filter-chip"} key={option} onClick={() => onPeriod(option)} role="radio" type="button">{periodTitle[option]}</button>
          ))}
        </div>
      )}
      {!stats ? <LoadingState label="Reading your listening history" /> : stats.plays === 0 ? <EmptyState title="No plays in this period" body="Play some music and it will show up here." /> : (
        <>
          <div className="stats-totals">
            <div className="stats-totals__hero"><strong>{listened.value}</strong><small>{listened.unit} listened</small></div>
            <div><strong>{stats.plays.toLocaleString()}</strong><small>plays</small></div>
            <div><strong>{stats.distinctTracks.toLocaleString()}</strong><small>songs</small></div>
            <div><strong>{stats.distinctArtists.toLocaleString()}</strong><small>artists</small></div>
            <div><strong>{stats.distinctAlbums.toLocaleString()}</strong><small>albums</small></div>
          </div>
          {stats.hasTimeline && <Highlights stats={stats} />}
          <div className="stats-grid">
            <RankedList items={stats.topTracks} onOpen={(item) => item.song && actions.onPlay([item.song], 0, "Stats")} title="Top songs" />
            <RankedList items={stats.topArtists} onOpen={(item) => onOpenSubject({ kind: "artist", key: item.key, id: item.id, name: item.name })} round title="Top artists" />
            <RankedList items={stats.topAlbums} onOpen={(item) => onOpenSubject({ kind: "album", key: item.key, id: item.id, name: item.name })} title="Top albums" />
            {stats.topGenres.length > 0 && (
              <section className="stats-card">
                <h2>Top genres</h2>
                <ol className="stats-genres">{stats.topGenres.map((genre) => <li key={genre.name}><Music2 aria-hidden="true" size={15} /><strong>{genre.name}</strong><span>{genre.plays.toLocaleString()}</span></li>)}</ol>
              </section>
            )}
          </div>
          {stats.hasTimeline && (
            <div className="stats-grid">
              <ListeningClock hours={stats.hours} overview />
              <section className="stats-card">
                <h2>Day of the week</h2>
                <BarChart bars={stats.weekdays.map((value, day) => ({ label: weekdayNames[day], tick: weekdayNames[day].slice(0, 3), value }))} label="Plays by day of the week" />
              </section>
            </div>
          )}
          {stats.unresolvedPlays > 0 && <p className="stats-footnote">{stats.unresolvedPlays.toLocaleString()} {stats.unresolvedPlays === 1 ? "play is" : "plays are"} left out because the song is no longer on your server.</p>}
        </>
      )}
    </>
  );
}
