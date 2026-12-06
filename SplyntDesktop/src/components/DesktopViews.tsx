import { ArrowLeft, Calendar, ChevronRight, Disc3, Download, HardDrive, Heart, LayoutGrid, List, LoaderCircle, MoreHorizontal, Music2, Pause, Play, Radio, RotateCcw, Shuffle, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type {
  LyricsMatch,
  AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, ConnectedLibrary,
  DesktopRoute, HomeOverview, HomeShortcut, JumpBackInItem, LibraryOverview, PlaylistDetail,
  PlaylistSummary, RadioResult, SearchResults, SongSummary,
} from "../types";
import { AlbumCard, ArtistCard, formatLongDuration, LikeGlyph, PlaylistCard, TrackTable } from "./Catalog";
import { Shelf } from "./Shelf";
import { MediaArtwork } from "./MediaArtwork";
import { useArtworkColor } from "../hooks/useArtworkColor";
import { resolveArtistCredits } from "../lib/artistCredits";
import { splitArtistDiscography } from "../lib/externalSource";
import { homeRowLabels, type HomeRow } from "../lib/settings";
import type { DownloadsController } from "../hooks/useDownloads";

export const searchFilters = ["all", "songs", "lyrics", "artists", "albums", "playlists"] as const;
export type SearchFilter = (typeof searchFilters)[number];

export type CardMenu = {
  album: (album: AlbumSummary, event: ReactMouseEvent) => void;
  artist: (artist: ArtistSummary, event: ReactMouseEvent) => void;
  playlist: (playlist: PlaylistSummary, event: ReactMouseEvent) => void;
};

export type DetailState = AlbumDetail | PlaylistDetail | ArtistDetail;
export type LibraryFilter = "playlists" | "artists" | "albums";

export type SongListHandlers = {
  currentId?: string;
  isPlaying: boolean;
  isLiked: (song: SongSummary) => boolean;
  onMenu: (song: SongSummary, index: number, event: ReactMouseEvent) => void;
  onSelect: (song: SongSummary, index: number, event: ReactMouseEvent) => void;
  onToggleStar: (song: SongSummary) => void;
  selectedIds: Set<string>;
  showQuality: boolean;
};

type CollectionControls = {
  compactHeader: boolean;
  onTogglePlayback: () => void;
  onToggleShuffle: () => void;
  shuffleArmed: boolean;
};

export function PageHeading({ eyebrow, title, subtitle }: { eyebrow?: string; title: string; subtitle?: string }) {
  return <div className="desktop-content__heading">{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>;
}

/// The shared Spotify collection layout: a header tinted from the cover, a wash
/// that keeps fading behind the action row and track list, and a compact
/// play-and-title strip that pins to the top once the header scrolls away.
function CollectionPage({ actions, art, children, color, compact, description, meta, onPlay, playing, title, type }: {
  actions: ReactNode;
  art: ReactNode;
  children: ReactNode;
  color?: string;
  compact: boolean;
  description?: ReactNode;
  meta: ReactNode;
  onPlay?: () => void;
  playing: boolean;
  title: string;
  type: string;
}) {
  const style = { "--hero-color": color ?? "rgb(83, 83, 83)" } as CSSProperties;
  return (
    <div className="collection-page" style={style}>
      <div aria-hidden={!compact} className={compact ? "collection-sticky collection-sticky--shown" : "collection-sticky"}>
        {onPlay && <button aria-label={playing ? `Pause ${title}` : `Play ${title}`} className="primary-play primary-play--small" onClick={onPlay} tabIndex={compact ? 0 : -1} type="button">{playing ? <Pause fill="currentColor" size={18} /> : <Play fill="currentColor" size={18} />}</button>}
        <strong>{title}</strong>
      </div>
      <header className="collection-header">
        {art}
        <div className="collection-header__copy">
          <p className="collection-header__type">{type}</p>
          <h1 className={title.length > 28 ? "collection-header__title collection-header__title--long" : "collection-header__title"}>{title}</h1>
          {description && <p className="collection-header__description">{description}</p>}
          <div className="collection-header__meta">{meta}</div>
        </div>
      </header>
      <div className="collection-body">
        <div className="collection-actions">{actions}</div>
        {children}
      </div>
    </div>
  );
}

function PlayButton({ label, onClick, playing }: { label: string; onClick: () => void; playing: boolean }) {
  return <button aria-label={playing ? `Pause ${label}` : `Play ${label}`} className="primary-play" onClick={onClick} title={playing ? "Pause" : "Play"} type="button">{playing ? <Pause fill="currentColor" size={24} /> : <Play fill="currentColor" size={24} />}</button>;
}

function MoreButton({ label, onClick }: { label: string; onClick: (event: ReactMouseEvent) => void }) {
  return <button aria-label={`More options for ${label}`} className="collection-icon-action" onClick={onClick} title={`More options for ${label}`} type="button"><MoreHorizontal size={26} /></button>;
}

function playsFrom(songs: SongSummary[], currentId: string | undefined, isPlaying: boolean) {
  return isPlaying && Boolean(currentId) && songs.some((song) => song.id === currentId);
}

export function HomeView({ cardMenu, data, error, hiddenRows, jumpBackIn, likedAlbums, onOpen, onOpenJumpBackIn, onOpenShortcut, onPlay, onPlayShortcut, onRetry, rowOrder, shortcuts }: {
  cardMenu: CardMenu;
  data: HomeOverview;
  error?: string;
  hiddenRows: HomeRow[];
  jumpBackIn: JumpBackInItem[];
  likedAlbums: AlbumSummary[];
  onOpen: (album: AlbumSummary) => void;
  onOpenJumpBackIn: (item: JumpBackInItem) => void;
  onOpenShortcut: (item: HomeShortcut) => void;
  onPlay: (album: AlbumSummary) => void;
  onPlayShortcut: (item: HomeShortcut) => void;
  onRetry: () => void;
  rowOrder: HomeRow[];
  shortcuts: HomeShortcut[];
}) {
  type AlbumHomeRow = Exclude<HomeRow, "jumpBackIn">;
  const named: Record<AlbumHomeRow, Array<readonly [string, AlbumSummary[]]>> = {
    recentlyPlayed: [[homeRowLabels.recentlyPlayed, data.recent]],
    recentlyAdded: [[homeRowLabels.recentlyAdded, data.newest]],
    onRepeat: [[homeRowLabels.onRepeat, data.frequent]],
    genreMixes: (data.genres ?? []).map((shelf) => [shelf.name, shelf.albums] as const),
    albumsFeaturingLiked: [[homeRowLabels.albumsFeaturingLiked, likedAlbums]],
    discover: [[homeRowLabels.discover, data.random]],
  };
  const visibleRows = rowOrder.filter((row) => !hiddenRows.includes(row));
  const shelves = visibleRows
    .filter((row): row is AlbumHomeRow => row !== "jumpBackIn")
    .flatMap((row) => named[row]);
  // Match iOS' cooldown rule: an album already visible in the leading server
  // history should not immediately repeat in Jump back in beneath it.
  const leadingRecentAlbums = new Set(data.recent.slice(0, 8).map((album) => album.id));
  const distinctJumpBackIn = jumpBackIn.filter((item) => item.kind !== "album" || !leadingRecentAlbums.has(item.id));
  const jumpBackInVisible = visibleRows.includes("jumpBackIn") && distinctJumpBackIn.length > 0;

  const [expandedShelfKey, setExpandedShelfKey] = useState<string | null>(null);

  useEffect(() => {
    if (!expandedShelfKey) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpandedShelfKey(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expandedShelfKey]);

  if (expandedShelfKey === "jumpBackIn" && distinctJumpBackIn.length > 0) {
    return (
      <div className="shelf-expanded">
        <div className="shelf-expanded__header">
          <button
            aria-label="Back to Home"
            className="shelf-expanded__back"
            onClick={() => setExpandedShelfKey(null)}
            type="button"
          >
            <ArrowLeft size={18} />
            <span>Back</span>
          </button>
          <h2>{homeRowLabels.jumpBackIn}</h2>
        </div>
        <div className="catalog-grid">
          {distinctJumpBackIn.map((item) => (
            <article className={`catalog-card${item.kind === "artist" ? " catalog-card--artist" : ""}`} key={`${item.kind}:${item.id}`}>
              <button className="catalog-card__body" onClick={() => onOpenJumpBackIn(item)} type="button">
                <MediaArtwork alt="" coverArt={item.coverArt} fallback={item.kind} shape={item.kind === "artist" ? "circle" : "square"} />
                <strong title={item.title}>{item.title}</strong><span title={item.subtitle}>{item.subtitle}</span>
              </button>
            </article>
          ))}
        </div>
      </div>
    );
  }

  if (expandedShelfKey) {
    for (const row of visibleRows) {
      if (row === "jumpBackIn") continue;
      for (const [name, albums] of named[row]) {
        if (`${row}:${name}` === expandedShelfKey || name === expandedShelfKey) {
          if (albums.length > 0) {
            return (
              <div className="shelf-expanded">
                <div className="shelf-expanded__header">
                  <button
                    aria-label="Back to Home"
                    className="shelf-expanded__back"
                    onClick={() => setExpandedShelfKey(null)}
                    type="button"
                  >
                    <ArrowLeft size={18} />
                    <span>Back</span>
                  </button>
                  <h2>{name}</h2>
                </div>
                <div className="catalog-grid">
                  {albums.map((album) => (
                    <AlbumCard
                      album={album}
                      key={`${name}-${album.id}`}
                      onMenu={(event) => cardMenu.album(album, event)}
                      onOpen={onOpen}
                      onPlay={onPlay}
                    />
                  ))}
                </div>
              </div>
            );
          }
        }
      }
    }
  }

  return <>
    {shortcuts.length > 0 && <div aria-label="Quick access" className="home-quick-grid">{shortcuts.map((item) => <article key={`${item.kind}:${item.id}`}>
      <button aria-label={`Open ${item.title}`} className="home-quick-grid__open" onClick={() => onOpenShortcut(item)} type="button">
        {item.kind === "liked" ? <span className="home-quick-grid__art liked-mini"><Heart fill="currentColor" size={18} /></span> : <MediaArtwork alt="" className="home-quick-grid__art" coverArt={item.coverArt} fallback={item.kind === "playlist" ? "playlist" : "album"} />}
        <strong>{item.title}</strong>
      </button>
      <button aria-label={`Play ${item.title}`} className="home-quick-grid__play" onClick={() => onPlayShortcut(item)} type="button"><Play fill="currentColor" size={16} /></button>
    </article>)}</div>}
    {error && <RetryState message={error} onRetry={onRetry} />}
    {visibleRows.map((row) => row === "jumpBackIn"
      ? distinctJumpBackIn.length > 0 && (
          <Shelf
            key={row}
            onShowAll={() => setExpandedShelfKey("jumpBackIn")}
            title={homeRowLabels.jumpBackIn}
          >
            {distinctJumpBackIn.map((item) => (
              <article className={`catalog-card${item.kind === "artist" ? " catalog-card--artist" : ""}`} key={`${item.kind}:${item.id}`}>
                <button className="catalog-card__body" onClick={() => onOpenJumpBackIn(item)} type="button">
                  <MediaArtwork alt="" coverArt={item.coverArt} fallback={item.kind} shape={item.kind === "artist" ? "circle" : "square"} />
                  <strong title={item.title}>{item.title}</strong><span title={item.subtitle}>{item.subtitle}</span>
                </button>
              </article>
            ))}
          </Shelf>
        )
      : named[row].map(([name, albums]) => albums.length > 0 && (
          <Shelf
            key={`${row}:${name}`}
            onShowAll={() => setExpandedShelfKey(`${row}:${name}`)}
            title={name}
          >
            {albums.map((album) => (
              <AlbumCard
                album={album}
                key={`${name}-${album.id}`}
                onMenu={(event) => cardMenu.album(album, event)}
                onOpen={onOpen}
                onPlay={onPlay}
              />
            ))}
          </Shelf>
        )))}
    {!error && !shortcuts.length && !jumpBackInVisible && shelves.every(([, albums]) => albums.length === 0) && <EmptyState title="Nothing to show on Home" body="Add music to the connected server, or turn a shelf back on in Settings." />}
  </>;
}

type TopResult =
  | { kind: "artist"; artist: ArtistSummary }
  | { kind: "album"; album: AlbumSummary }
  | { kind: "song"; song: SongSummary }
  | { kind: "playlist"; playlist: PlaylistSummary };

/// Exact names win, the way Spotify ranks them: an artist called what you typed
/// beats a song that merely mentions it.
export function pickTopResult(query: string, data: SearchResults, playlists: PlaylistSummary[]): TopResult | undefined {
  const needle = query.trim().toLowerCase();
  const exactArtist = data.artists.find((artist) => artist.name.toLowerCase() === needle);
  if (exactArtist) return { kind: "artist", artist: exactArtist };
  const exactAlbum = data.albums.find((album) => album.title.toLowerCase() === needle);
  if (exactAlbum) return { kind: "album", album: exactAlbum };
  const exactSong = data.songs.find((song) => song.title.toLowerCase() === needle);
  if (exactSong) return { kind: "song", song: exactSong };
  const leadingArtist = data.artists.find((artist) => artist.name.toLowerCase().startsWith(needle));
  if (leadingArtist) return { kind: "artist", artist: leadingArtist };
  if (data.songs[0]) return { kind: "song", song: data.songs[0] };
  if (data.albums[0]) return { kind: "album", album: data.albums[0] };
  if (data.artists[0]) return { kind: "artist", artist: data.artists[0] };
  return playlists[0] ? { kind: "playlist", playlist: playlists[0] } : undefined;
}

/// Songs found by their lyrics, each with the matching words in context.
function LyricsMatches({ matches, onPlay }: { matches: LyricsMatch[]; onPlay: (song: SongSummary) => void }) {
  return (
    <ol className="lyrics-matches">
      {matches.map((match) => (
        <li key={match.song.id}>
          <button data-search-result onClick={() => onPlay(match.song)} type="button">
            <MediaArtwork alt="" className="lyrics-matches__art" coverArt={match.song.coverArt} />
            <span><strong>{match.song.title}</strong><small>{match.song.artist}</small><em>{match.snippet}</em></span>
          </button>
        </li>
      ))}
    </ol>
  );
}

const BROWSE_TILE_COLORS = [
  "linear-gradient(135deg, #e13300 0%, #741700 100%)",
  "linear-gradient(135deg, #1e3264 0%, #0d1838 100%)",
  "linear-gradient(135deg, #8d67ab 0%, #48315a 100%)",
  "linear-gradient(135deg, #e8115b 0%, #800a33 100%)",
  "linear-gradient(135deg, #148a08 0%, #0a4604 100%)",
  "linear-gradient(135deg, #503750 0%, #2b1d2b 100%)",
  "linear-gradient(135deg, #006450 0%, #003328 100%)",
  "linear-gradient(135deg, #af2896 0%, #5d1450 100%)",
  "linear-gradient(135deg, #537aa1 0%, #293f54 100%)",
  "linear-gradient(135deg, #b06239 0%, #5d311a 100%)",
];

function tileBackground(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash << 5) - hash + key.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % BROWSE_TILE_COLORS.length;
  return BROWSE_TILE_COLORS[index];
}

type SelectedBrowseCategory =
  | { kind: "genre"; name: string; label: string; albums: AlbumSummary[] }
  | { kind: "decade"; decade: number; label: string; fromYear: number; toYear: number; albums: AlbumSummary[] };

function BrowseTile({
  ariaLabel,
  coverArt,
  fallbackIcon,
  onClick,
  subtitle,
  title,
}: {
  ariaLabel: string;
  coverArt?: string;
  fallbackIcon?: ReactNode;
  onClick: () => void;
  subtitle?: string;
  title: string;
}) {
  const bg = tileBackground(title);
  return (
    <button
      aria-label={ariaLabel}
      className="browse-tile"
      onClick={onClick}
      style={{ background: bg }}
      type="button"
    >
      <div className="browse-tile__header">
        <strong>{title}</strong>
        {subtitle && <small>{subtitle}</small>}
      </div>
      <div className="browse-tile__art-wrapper">
        {coverArt ? (
          <MediaArtwork alt="" className="browse-tile__art" coverArt={coverArt} />
        ) : (
          <span className="browse-tile__fallback">{fallbackIcon}</span>
        )}
      </div>
    </button>
  );
}

export function SearchView({
  albums = [],
  cardMenu,
  data,
  filter,
  hasResults,
  home,
  isLoading,
  lyrics,
  onFilter,
  onOpenAlbum,
  onOpenAlbumById,
  onOpenArtist,
  onOpenArtistById,
  onOpenPlaylist,
  onPlayAlbum,
  onPlayArtist,
  onPlayLyric,
  onPlayPlaylist,
  onPlaySongs,
  onSelectQuery,
  playlists,
  query,
  songs,
}: {
  albums?: AlbumSummary[];
  lyrics: LyricsMatch[]; onPlayLyric: (song: SongSummary) => void;
  filter: SearchFilter; onFilter: (filter: SearchFilter) => void;
  cardMenu: CardMenu; data: SearchResults; hasResults: boolean; home: HomeOverview; isLoading: boolean;
  onOpenAlbum: (album: AlbumSummary) => void; onOpenArtist: (artist: ArtistSummary) => void; onOpenPlaylist: (playlist: PlaylistSummary) => void;
  onOpenAlbumById: (id: string) => void; onOpenArtistById: (id: string) => void;
  onPlayAlbum: (album: AlbumSummary) => void; onPlayArtist: (artist: ArtistSummary) => void; onPlayPlaylist: (playlist: PlaylistSummary) => void; onPlaySongs: (songs: SongSummary[], index: number) => void;
  onSelectQuery?: (query: string) => void;
  playlists: PlaylistSummary[]; query: string; songs: SongListHandlers;
}) {
  const [selectedCategory, setSelectedCategory] = useState<SelectedBrowseCategory | null>(null);

  useEffect(() => {
    if (query.trim()) {
      setSelectedCategory(null);
    }
  }, [query]);

  useEffect(() => {
    const move = (event: KeyboardEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-search-result]")) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const results = Array.from(document.querySelectorAll<HTMLElement>("[data-search-result]"));
      const index = results.indexOf(event.target);
      const next = event.key === "ArrowDown" ? Math.min(results.length - 1, index + 1) : Math.max(0, index - 1);
      event.preventDefault();
      results[next]?.focus();
    };
    window.addEventListener("keydown", move);
    return () => window.removeEventListener("keydown", move);
  }, []);

  const allKnownAlbums = useMemo(() => {
    const list = [...(albums ?? [])];
    const seen = new Set(list.map((a) => a.id));
    const addIfNew = (album: AlbumSummary) => {
      if (!seen.has(album.id)) {
        seen.add(album.id);
        list.push(album);
      }
    };
    home.newest.forEach(addIfNew);
    home.recent.forEach(addIfNew);
    home.frequent.forEach(addIfNew);
    home.random.forEach(addIfNew);
    (home.genres ?? []).forEach((shelf) => shelf.albums.forEach(addIfNew));
    return list;
  }, [albums, home]);

  const browseGenres = useMemo(() => {
    const result: Array<{ name: string; subtitle?: string; coverArt?: string; albums: AlbumSummary[] }> = [];
    const seenNames = new Set<string>();

    for (const shelf of home.genres ?? []) {
      if (!shelf.name || seenNames.has(shelf.name.toLowerCase())) continue;
      seenNames.add(shelf.name.toLowerCase());
      result.push({
        name: shelf.name,
        subtitle: `${shelf.albums.length} album${shelf.albums.length === 1 ? "" : "s"}`,
        coverArt: shelf.albums[0]?.coverArt,
        albums: shelf.albums,
      });
    }

    return result;
  }, [home.genres]);

  const browseDecades = useMemo(() => {
    const buckets = new Map<number, AlbumSummary[]>();
    for (const alb of allKnownAlbums) {
      if (alb.year && alb.year >= 1920 && alb.year <= 2099) {
        const dec = Math.floor(alb.year / 10) * 10;
        const list = buckets.get(dec) ?? [];
        list.push(alb);
        buckets.set(dec, list);
      }
    }
    if (buckets.size > 0) {
      return Array.from(buckets.entries())
        .sort(([a], [b]) => b - a)
        .map(([dec, list]) => ({
          decade: dec,
          label: `${dec}s`,
          fromYear: dec,
          toYear: dec + 9,
          subtitle: `${list.length} album${list.length === 1 ? "" : "s"}`,
          coverArt: list[0]?.coverArt,
          albums: list,
        }));
    }
    const defaultYears = [2020, 2010, 2000, 1990, 1980, 1970, 1960];
    return defaultYears.map((dec) => ({
      decade: dec,
      label: `${dec}s`,
      fromYear: dec,
      toYear: dec + 9,
      subtitle: `${dec} – ${dec + 9}`,
      coverArt: undefined,
      albums: [],
    }));
  }, [allKnownAlbums]);

  const handleSelectGenre = (genre: { name: string; albums: AlbumSummary[] }) => {
    setSelectedCategory({
      kind: "genre",
      name: genre.name,
      label: genre.name,
      albums: genre.albums,
    });
    invoke<AlbumSummary[]>("get_albums_by_genre", { genre: genre.name })
      .then((serverAlbums) => {
        if (serverAlbums && serverAlbums.length > 0) {
          setSelectedCategory((curr) => (curr && curr.kind === "genre" && curr.name === genre.name ? { ...curr, albums: serverAlbums } : curr));
        }
      })
      .catch(() => undefined);
  };

  const handleSelectDecade = (dec: { decade: number; label: string; fromYear: number; toYear: number; albums: AlbumSummary[] }) => {
    const localMatches = dec.albums.length > 0
      ? dec.albums
      : allKnownAlbums.filter((a) => a.year && a.year >= dec.fromYear && a.year <= dec.toYear);

    setSelectedCategory({
      kind: "decade",
      decade: dec.decade,
      label: dec.label,
      fromYear: dec.fromYear,
      toYear: dec.toYear,
      albums: localMatches,
    });
    invoke<AlbumSummary[]>("get_albums_by_decade", { fromYear: dec.fromYear, toYear: dec.toYear })
      .then((serverAlbums) => {
        if (serverAlbums && serverAlbums.length > 0) {
          setSelectedCategory((curr) => (curr && curr.label === dec.label ? { ...curr, albums: serverAlbums } : curr));
        }
      })
      .catch(() => undefined);
  };

  const table = (list: SongSummary[], compact: boolean) => <TrackTable currentId={songs.currentId} isLiked={songs.isLiked} isPlaying={songs.isPlaying} onMenu={songs.onMenu} onOpenAlbum={onOpenAlbumById} onOpenArtist={onOpenArtistById} onPlay={(index) => onPlaySongs(data.songs, index)} onSelect={songs.onSelect} onToggleStar={songs.onToggleStar} selectedIds={songs.selectedIds} showAlbum={!compact} showArtwork showQuality={songs.showQuality && !compact} songs={list} />;

  if (!query) {
    if (selectedCategory) {
      return (
        <div className="browse-category-view">
          <div className="browse-category-view__nav">
            <button
              aria-label="All categories"
              className="browse-back-button"
              onClick={() => setSelectedCategory(null)}
              type="button"
            >
              <ArrowLeft size={16} /> All categories
            </button>
            {onSelectQuery && (
              <button
                className="browse-search-query-button"
                onClick={() => onSelectQuery(selectedCategory.kind === "genre" ? selectedCategory.name : selectedCategory.label)}
                type="button"
              >
                Search all &quot;{selectedCategory.label}&quot;
              </button>
            )}
          </div>
          <div className="browse-category-view__header">
            <h2>{selectedCategory.label}</h2>
            <p>
              {selectedCategory.kind === "decade"
                ? `Releases from ${selectedCategory.fromYear} to ${selectedCategory.toYear} · ${selectedCategory.albums.length} album${selectedCategory.albums.length === 1 ? "" : "s"}`
                : `${selectedCategory.albums.length} album${selectedCategory.albums.length === 1 ? "" : "s"}`}
            </p>
          </div>
          {selectedCategory.albums.length > 0 ? (
            <div className="catalog-grid">
              {selectedCategory.albums.map((album) => (
                <AlbumCard
                  album={album}
                  key={album.id}
                  onMenu={(event) => cardMenu.album(album, event)}
                  onOpen={onOpenAlbum}
                  onPlay={onPlayAlbum}
                />
              ))}
            </div>
          ) : (
            <EmptyState
              body={`No albums found for ${selectedCategory.label}.`}
              title="No albums found"
            />
          )}
        </div>
      );
    }

    return (
      <>
        <section className="browse-section">
          <h2>Browse by genre</h2>
          {browseGenres.length > 0 ? (
            <div className="browse-grid">
              {browseGenres.map((genre) => (
                <BrowseTile
                  ariaLabel={`Browse ${genre.name}`}
                  coverArt={genre.coverArt}
                  fallbackIcon={<Music2 size={36} />}
                  key={genre.name}
                  onClick={() => handleSelectGenre(genre)}
                  subtitle={genre.subtitle}
                  title={genre.name}
                />
              ))}
            </div>
          ) : (
            <p className="browse-empty-notice">No genres in your library yet.</p>
          )}
        </section>

        <section className="browse-section">
          <h2>Browse by decade</h2>
          {browseDecades.length > 0 ? (
            <div className="browse-grid">
              {browseDecades.map((dec) => (
                <BrowseTile
                  ariaLabel={`Browse ${dec.label}`}
                  coverArt={dec.coverArt}
                  fallbackIcon={<Calendar size={36} />}
                  key={dec.decade}
                  onClick={() => handleSelectDecade(dec)}
                  subtitle={dec.subtitle}
                  title={dec.label}
                />
              ))}
            </div>
          ) : (
            <p className="browse-empty-notice">No decades found in your library.</p>
          )}
        </section>

        {home.random.length > 0 && (
          <section className="catalog-shelf">
            <h2>Browse your library</h2>
            <div className="catalog-grid">
              {home.random.slice(0, 12).map((album) => (
                <AlbumCard
                  album={album}
                  key={album.id}
                  onMenu={(event) => cardMenu.album(album, event)}
                  onOpen={onOpenAlbum}
                  onPlay={onPlayAlbum}
                />
              ))}
            </div>
          </section>
        )}
      </>
    );
  }
  const top = pickTopResult(query, data, playlists);
  return <>
    {!isLoading && hasResults && <div className="filter-chips filter-chips--sticky">{searchFilters.map((value) => <button aria-pressed={filter === value} className={filter === value ? "filter-chip filter-chip--active" : "filter-chip"} key={value} onClick={() => onFilter(value)} type="button">{value === "all" ? "All" : value[0].toUpperCase() + value.slice(1)}</button>)}</div>}
    {isLoading && <LoadingState label="Searching your server" />}
    {!isLoading && !hasResults && <EmptyState title={`No results found for "${query}"`} body="Please make sure your words are spelled correctly, or use fewer or different keywords." />}
    {!isLoading && hasResults && filter === "all" && <div className="search-top">
      {top && <section className="top-result"><h2>Top result</h2><TopResultCard onOpenAlbum={onOpenAlbum} onOpenArtist={onOpenArtist} onOpenPlaylist={onOpenPlaylist} onPlayAlbum={onPlayAlbum} onPlayArtist={onPlayArtist} onPlayPlaylist={onPlayPlaylist} onPlaySong={() => top.kind === "song" && onPlaySongs(data.songs, Math.max(0, data.songs.indexOf(top.song)))} result={top} /></section>}
      {data.songs.length > 0 && <section className="result-section search-top__songs"><h2>Songs</h2>{table(data.songs.slice(0, 4), true)}</section>}
    </div>}
    {!isLoading && data.songs.length > 0 && filter === "songs" && <section className="result-section">{table(data.songs, false)}</section>}
    {!isLoading && filter === "all" && (() => {
      // Songs already shown above are not repeated as lyric matches.
      const shown = new Set(data.songs.slice(0, 4).map((song) => song.id));
      const rest = lyrics.filter((match) => !shown.has(match.song.id)).slice(0, 10);
      return rest.length > 0 && <section className="result-section"><h2>Lyrics matches</h2><LyricsMatches matches={rest} onPlay={onPlayLyric} /></section>;
    })()}
    {!isLoading && filter === "lyrics" && (lyrics.length > 0 ? <section className="result-section"><LyricsMatches matches={lyrics} onPlay={onPlayLyric} /></section> : <EmptyState title="No lyrics match yet" body="Lyrics become searchable as Splynt indexes your server. Settings shows how far it has got." />)}
    {!isLoading && data.artists.length > 0 && (filter === "all" || filter === "artists") && (
      filter === "all" ? (
        <Shelf
          onShowAll={() => onFilter("artists")}
          title="Artists"
        >
          {data.artists.map((artist) => (
            <ArtistCard
              artist={artist}
              key={artist.id}
              onMenu={(event) => cardMenu.artist(artist, event)}
              onOpen={onOpenArtist}
            />
          ))}
        </Shelf>
      ) : (
        <section className="catalog-shelf">
          <h2>Artists</h2>
          <div className="catalog-grid">
            {data.artists.map((artist) => (
              <ArtistCard
                artist={artist}
                key={artist.id}
                onMenu={(event) => cardMenu.artist(artist, event)}
                onOpen={onOpenArtist}
              />
            ))}
          </div>
        </section>
      )
    )}
    {!isLoading && data.albums.length > 0 && (filter === "all" || filter === "albums") && (
      filter === "all" ? (
        <Shelf
          onShowAll={() => onFilter("albums")}
          title="Albums"
        >
          {data.albums.map((album) => (
            <AlbumCard
              album={album}
              key={album.id}
              onMenu={(event) => cardMenu.album(album, event)}
              onOpen={onOpenAlbum}
              onPlay={onPlayAlbum}
            />
          ))}
        </Shelf>
      ) : (
        <section className="catalog-shelf">
          <h2>Albums</h2>
          <div className="catalog-grid">
            {data.albums.map((album) => (
              <AlbumCard
                album={album}
                key={album.id}
                onMenu={(event) => cardMenu.album(album, event)}
                onOpen={onOpenAlbum}
                onPlay={onPlayAlbum}
              />
            ))}
          </div>
        </section>
      )
    )}
    {!isLoading && playlists.length > 0 && (filter === "all" || filter === "playlists") && (
      filter === "all" ? (
        <Shelf
          onShowAll={() => onFilter("playlists")}
          title="Playlists"
        >
          {playlists.map((playlist) => (
            <PlaylistCard
              key={playlist.id}
              onMenu={(event) => cardMenu.playlist(playlist, event)}
              onOpen={onOpenPlaylist}
              onPlay={onPlayPlaylist}
              playlist={playlist}
            />
          ))}
        </Shelf>
      ) : (
        <section className="catalog-shelf">
          <h2>Playlists</h2>
          <div className="catalog-grid">
            {playlists.map((playlist) => (
              <PlaylistCard
                key={playlist.id}
                onMenu={(event) => cardMenu.playlist(playlist, event)}
                onOpen={onOpenPlaylist}
                onPlay={onPlayPlaylist}
                playlist={playlist}
              />
            ))}
          </div>
        </section>
      )
    )}
  </>;
}

function TopResultCard({ onOpenAlbum, onOpenArtist, onOpenPlaylist, onPlayAlbum, onPlayArtist, onPlayPlaylist, onPlaySong, result }: {
  onOpenAlbum: (album: AlbumSummary) => void; onOpenArtist: (artist: ArtistSummary) => void; onOpenPlaylist: (playlist: PlaylistSummary) => void;
  onPlayAlbum: (album: AlbumSummary) => void; onPlayArtist: (artist: ArtistSummary) => void; onPlayPlaylist: (playlist: PlaylistSummary) => void; onPlaySong: () => void;
  result: TopResult;
}) {
  let art: ReactNode; let name: string; let subtitle: ReactNode; let open: () => void; let play: () => void;
  if (result.kind === "artist") {
    art = <MediaArtwork alt="" className="top-result__art" coverArt={result.artist.coverArt} fallback="artist" shape="circle" />;
    name = result.artist.name; subtitle = <span className="top-result__kind">Artist</span>;
    open = () => onOpenArtist(result.artist); play = () => onPlayArtist(result.artist);
  } else if (result.kind === "album") {
    art = <MediaArtwork alt="" className="top-result__art" coverArt={result.album.coverArt} />;
    name = result.album.title; subtitle = <><span className="top-result__kind">Album</span> • {result.album.artist}</>;
    open = () => onOpenAlbum(result.album); play = () => onPlayAlbum(result.album);
  } else if (result.kind === "playlist") {
    art = <MediaArtwork alt="" className="top-result__art" coverArt={result.playlist.coverArt} fallback="playlist" />;
    name = result.playlist.name; subtitle = <><span className="top-result__kind">Playlist</span> • {result.playlist.owner ?? "Playlist"}</>;
    open = () => onOpenPlaylist(result.playlist); play = () => onPlayPlaylist(result.playlist);
  } else {
    const song = result.song;
    art = <MediaArtwork alt="" className="top-result__art" coverArt={song.coverArt} />;
    name = song.title; subtitle = <><span className="top-result__kind">Song</span> • {song.artist}</>;
    open = () => song.albumId ? onOpenAlbum({ id: song.albumId, title: song.album, artist: song.artist, coverArt: song.coverArt }) : onPlaySong();
    play = onPlaySong;
  }
  return (
    <article className="top-result__card">
      <button className="top-result__open" data-search-result onClick={open} type="button">
        {art}
        <strong>{name}</strong>
        <span className="top-result__subtitle">{subtitle}</span>
      </button>
      <button aria-label={`Play ${name}`} className="catalog-card__play top-result__play" onClick={play} type="button"><Play fill="currentColor" size={21} /></button>
    </article>
  );
}

export type LibraryItem =
  | { kind: "playlist"; id: string; name: string; playlist: PlaylistSummary }
  | { kind: "album"; id: string; name: string; album: AlbumSummary }
  | { kind: "artist"; id: string; name: string; artist: ArtistSummary };

export function LibraryView({ cardMenu, error, filter, grid, items, onFilter, onOpenAlbum, onOpenArtist, onOpenPlaylist, onPlayAlbum, onPlayPlaylist, onRetry, onToggleGrid }: { cardMenu: CardMenu; error?: string; filter?: LibraryFilter; grid: boolean; items: LibraryItem[]; onFilter: (filter?: LibraryFilter) => void; onOpenAlbum: (album: AlbumSummary) => void; onOpenArtist: (artist: ArtistSummary) => void; onOpenPlaylist: (playlist: PlaylistSummary) => void; onPlayAlbum: (album: AlbumSummary) => void; onPlayPlaylist: (playlist: PlaylistSummary) => void; onRetry: () => void; onToggleGrid: () => void }) {
  const [visibleCount, setVisibleCount] = useState(240);
  useEffect(() => setVisibleCount(240), [filter, items.length]);
  const visible = items.slice(0, visibleCount);
  const noun = filter ?? "items";
  return <>
    <PageHeading title="Your Library" />
    <div className="filter-chips">
      <LibraryChips filter={filter} onFilter={onFilter} />
      <button className="filter-chip filter-chip--sort" onClick={onToggleGrid} title={grid ? "Show as list" : "Show as grid"} type="button">{grid ? <List size={13} /> : <LayoutGrid size={13} />}{grid ? "List" : "Grid"}</button>
    </div>
    {error && <RetryState message={error} onRetry={onRetry} />}
    <div className={grid ? "catalog-grid" : "catalog-list"}>{visible.map((item) => item.kind === "playlist"
      ? <PlaylistCard key={`playlist:${item.id}`} onMenu={(event) => cardMenu.playlist(item.playlist, event)} onOpen={onOpenPlaylist} onPlay={onPlayPlaylist} playlist={item.playlist} />
      : item.kind === "album"
        ? <AlbumCard album={item.album} key={`album:${item.id}`} onMenu={(event) => cardMenu.album(item.album, event)} onOpen={onOpenAlbum} onPlay={onPlayAlbum} />
        : <ArtistCard artist={item.artist} key={`artist:${item.id}`} onMenu={(event) => cardMenu.artist(item.artist, event)} onOpen={onOpenArtist} />)}</div>
    {visibleCount < items.length && <div className="load-more"><button onClick={() => setVisibleCount((count) => Math.min(items.length, count + 240))} type="button">Show more</button><span>{visible.length.toLocaleString()} of {items.length.toLocaleString()}</span></div>}
    {!error && items.length === 0 && <EmptyState title={`No ${noun} found`} body={`Your server did not return any ${noun}.`} />}
  </>;
}

/// Spotify's library chips: none selected shows everything, a selected chip
/// narrows it, and the ✕ in front clears the filter.
export function LibraryChips({ compact, filter, onFilter }: { compact?: boolean; filter?: LibraryFilter; onFilter: (filter?: LibraryFilter) => void }) {
  const values: LibraryFilter[] = filter ? [filter] : ["playlists", "artists", "albums"];
  return <>
    {filter && <button aria-label="Clear filter" className={compact ? "filter-chip filter-chip--clear filter-chip--small" : "filter-chip filter-chip--clear"} onClick={() => onFilter(undefined)} title="Clear filter" type="button"><X size={compact ? 14 : 16} /></button>}
    {values.map((value) => <button aria-pressed={filter === value} className={`${filter === value ? "filter-chip filter-chip--active" : "filter-chip"}${compact ? " filter-chip--small" : ""}`} key={value} onClick={() => onFilter(filter === value ? undefined : value)} title={`Show ${value}`} type="button">{value[0].toUpperCase() + value.slice(1)}</button>)}
  </>;
}

export function LikedView({ artistName, compactHeader, onPlay, onPlayCollection, onTogglePlayback, onToggleShuffle, shuffleArmed, songs, songList, username }: CollectionControls & { artistName?: string; onPlay: (songs: SongSummary[], index: number) => void; onPlayCollection: (songs: SongSummary[], label: string) => void; songs: SongSummary[]; songList: SongListHandlers; username: string }) {
  const playing = playsFrom(songs, songList.currentId, songList.isPlaying);
  const label = artistName ? `Liked Songs · ${artistName}` : "Liked Songs";
  const play = () => playing ? onTogglePlayback() : onPlayCollection(songs, label);
  return (
    <CollectionPage
      actions={songs.length > 0 && <><PlayButton label={label} onClick={play} playing={playing} /><ShuffleToggle armed={shuffleArmed} onToggle={onToggleShuffle} /></>}
      art={<span className="collection-header__art liked-cover"><Heart fill="currentColor" size={64} /></span>}
      color="rgb(80, 56, 160)"
      compact={compactHeader}
      meta={<><strong>{artistName ?? username}</strong><span> • {songs.length} {songs.length === 1 ? "song" : "songs"}</span></>}
      onPlay={songs.length ? play : undefined}
      playing={playing}
      title="Liked Songs"
      type="Playlist"
    >
      {songs.length ? <TrackTable currentId={songList.currentId} isLiked={songList.isLiked} isPlaying={songList.isPlaying} onMenu={songList.onMenu} onPlay={(index) => onPlay(songs, index)} onSelect={songList.onSelect} onToggleStar={songList.onToggleStar} selectedIds={songList.selectedIds} showDateAdded showQuality={songList.showQuality} songs={songs} /> : (artistName ? <EmptyState title={`No liked songs by ${artistName}`} body="Songs you like by this artist will appear here." /> : <EmptyState title="Songs you like will appear here" body="Save songs by tapping the plus icon." />)}
    </CollectionPage>
  );
}

export function DetailView({ artistArt, artistLikedCount, onOpenLikedByArtist, cardMenu, collectionStarred, compactHeader, detail, downloads, isLoading, onDownloadCollection, onEnlarge, onMore, onOpenAlbum, onOpenArtist, onPlay, onPlayAlbum, onPlayArtist, onPlayCollection, onRadio, onRemoveCollection, onReorder, onToggleCollectionStar, onTogglePlayback, onToggleShuffle, ownsPlaylist, playlistSuggestions, route, shuffleArmed, songList }: CollectionControls & {
  artistArt?: string;
  artistLikedCount: number;
  onOpenLikedByArtist: (artist: { id: string; name: string }) => void;
  cardMenu: CardMenu;
  collectionStarred: boolean;
  detail?: DetailState;
  downloads: DownloadsController;
  isLoading: boolean;
  onDownloadCollection: (songs: SongSummary[]) => void;
  onEnlarge: (coverArt: string | undefined, alt: string) => void;
  onMore: (event: ReactMouseEvent) => void;
  onOpenAlbum: (id: string) => void;
  onOpenArtist: (id: string) => void;
  onPlay: (songs: SongSummary[], index: number, label: string, albumId?: string) => void;
  onPlayAlbum: (album: AlbumSummary) => void;
  onPlayArtist: (artist: ArtistDetail) => void;
  onPlayCollection: (songs: SongSummary[], label: string, albumId?: string) => void;
  onRadio: (song: SongSummary) => void;
  onRemoveCollection: (songs: SongSummary[]) => void;
  onReorder: (from: number, to: number) => void;
  onToggleCollectionStar: () => void;
  ownsPlaylist: boolean;
  playlistSuggestions?: ReactNode;
  route: DesktopRoute;
  songList: SongListHandlers;
}) {
  const [discographyFilter, setDiscographyFilter] = useState<"all" | "albums" | "singles" | "compilations">("all");
  const routeId = "id" in route ? route.id : undefined;
  useEffect(() => {
    setDiscographyFilter("all");
  }, [routeId]);

  const color = useArtworkColor(detail?.coverArt);
  // The previous page's detail is still in state for the first render after a
  // navigation; rendering it under the new route's layout reads the wrong shape.
  const stale = !detail || !("id" in route) || detail.id !== route.id;
  if (isLoading || stale) return <LoadingState label="Loading from your server" />;
  if (route.kind === "artist" && "albums" in detail) {
    const topSongs = detail.topSongs ?? [];
    const canPlay = topSongs.length > 0 || (detail.albums?.length ?? 0) > 0;
    const playing = playsFrom(topSongs, songList.currentId, songList.isPlaying);
    const play = () => playing ? onTogglePlayback() : onPlayArtist(detail);
    const albumCount = detail.albumCount ?? (detail.albums?.length ?? 0);
    return (
      <CollectionPage
        actions={<>
          {canPlay && <PlayButton label={detail.name} onClick={play} playing={playing} />}
          {canPlay && <ShuffleToggle armed={shuffleArmed} onToggle={onToggleShuffle} />}
          <button aria-pressed={collectionStarred} className={collectionStarred ? "pill-button pill-button--active" : "pill-button"} onClick={onToggleCollectionStar} type="button">{collectionStarred ? "Following" : "Follow"}</button>
          <MoreButton label={detail.name} onClick={onMore} />
        </>}
        art={<button aria-label={`Enlarge ${detail.name} portrait`} className="hero-art-button" onClick={() => onEnlarge(detail.coverArt, `${detail.name} portrait`)} type="button"><MediaArtwork alt={`${detail.name} portrait`} className="collection-header__art collection-header__art--circle" coverArt={detail.coverArt} fallback="artist" shape="circle" /></button>}
        color={color}
        compact={compactHeader}
        meta={<span>{albumCount} {albumCount === 1 ? "album" : "albums"} in your library</span>}
        onPlay={canPlay ? play : undefined}
        playing={playing}
        title={detail.name}
        type="Artist"
      >
        {artistLikedCount > 0 && (
          <button className="liked-by-artist" onClick={() => onOpenLikedByArtist({ id: detail.id, name: detail.name })} type="button">
            <span className="liked-by-artist__art">
              <MediaArtwork alt="" coverArt={detail.coverArt} fallback="artist" shape="circle" />
              <span aria-hidden="true"><Heart fill="currentColor" size={10} /></span>
            </span>
            <span className="liked-by-artist__text"><strong>You liked</strong><small>{artistLikedCount} {artistLikedCount === 1 ? "song" : "songs"} by {detail.name}</small></span>
            <ChevronRight aria-hidden="true" size={16} />
          </button>
        )}
        {topSongs.length > 0 && <section className="result-section"><h2>Popular</h2><TrackTable currentId={songList.currentId} isLiked={songList.isLiked} isPlaying={songList.isPlaying} onMenu={songList.onMenu} onOpenAlbum={onOpenAlbum} onOpenArtist={onOpenArtist} onPlay={(index) => onPlay(topSongs, index, detail.name)} onSelect={songList.onSelect} onToggleStar={songList.onToggleStar} selectedIds={songList.selectedIds} showAlbum={false} showArtwork songs={topSongs.slice(0, 10)} /></section>}
        {topSongs[0] && <div className="collection-inline-actions"><button className="pill-button" onClick={() => onRadio(topSongs[0])} type="button"><Radio size={15} /> Artist radio</button></div>}
        {(() => {
          const sections = splitArtistDiscography(detail.albums ?? []);
          const availableCategories = [
            sections.albums.length > 0,
            sections.singles.length > 0,
            sections.compilations.length > 0,
          ].filter(Boolean).length;
          return (
            <>
              {availableCategories > 1 && (
                <div className="filter-chips">
                  <button
                    aria-pressed={discographyFilter === "all"}
                    className={discographyFilter === "all" ? "filter-chip filter-chip--active" : "filter-chip"}
                    onClick={() => setDiscographyFilter("all")}
                    type="button"
                  >
                    All
                  </button>
                  {sections.albums.length > 0 && (
                    <button
                      aria-pressed={discographyFilter === "albums"}
                      className={discographyFilter === "albums" ? "filter-chip filter-chip--active" : "filter-chip"}
                      onClick={() => setDiscographyFilter(discographyFilter === "albums" ? "all" : "albums")}
                      type="button"
                    >
                      Albums
                    </button>
                  )}
                  {sections.singles.length > 0 && (
                    <button
                      aria-pressed={discographyFilter === "singles"}
                      className={discographyFilter === "singles" ? "filter-chip filter-chip--active" : "filter-chip"}
                      onClick={() => setDiscographyFilter(discographyFilter === "singles" ? "all" : "singles")}
                      type="button"
                    >
                      EPs and Singles
                    </button>
                  )}
                  {sections.compilations.length > 0 && (
                    <button
                      aria-pressed={discographyFilter === "compilations"}
                      className={discographyFilter === "compilations" ? "filter-chip filter-chip--active" : "filter-chip"}
                      onClick={() => setDiscographyFilter(discographyFilter === "compilations" ? "all" : "compilations")}
                      type="button"
                    >
                      Compilations
                    </button>
                  )}
                </div>
              )}
              {(discographyFilter === "all" || discographyFilter === "albums") && sections.albums.length > 0 && (
                <section className="catalog-shelf">
                  <h2>Albums</h2>
                  <div className="catalog-grid">
                    {sections.albums.map((album) => (
                      <AlbumCard
                        album={album}
                        key={album.id}
                        onMenu={(event) => cardMenu.album(album, event)}
                        onOpen={() => onOpenAlbum(album.id)}
                        onPlay={onPlayAlbum}
                      />
                    ))}
                  </div>
                </section>
              )}
              {(discographyFilter === "all" || discographyFilter === "singles") && sections.singles.length > 0 && (
                <section className="catalog-shelf">
                  <h2>EPs and Singles</h2>
                  <div className="catalog-grid">
                    {sections.singles.map((album) => (
                      <AlbumCard
                        album={album}
                        key={album.id}
                        onMenu={(event) => cardMenu.album(album, event)}
                        onOpen={() => onOpenAlbum(album.id)}
                        onPlay={onPlayAlbum}
                      />
                    ))}
                  </div>
                </section>
              )}
              {(discographyFilter === "all" || discographyFilter === "compilations") && sections.compilations.length > 0 && (
                <section className="catalog-shelf">
                  <h2>Compilations</h2>
                  <div className="catalog-grid">
                    {sections.compilations.map((album) => (
                      <AlbumCard
                        album={album}
                        key={album.id}
                        onMenu={(event) => cardMenu.album(album, event)}
                        onOpen={() => onOpenAlbum(album.id)}
                        onPlay={onPlayAlbum}
                      />
                    ))}
                  </div>
                </section>
              )}
            </>
          );
        })()}
        {detail.appearances?.length ? <section className="catalog-shelf"><h2>Appears on</h2><div className="catalog-grid">{detail.appearances.map((album) => <AlbumCard album={album} key={album.id} onMenu={(event) => cardMenu.album(album, event)} onOpen={() => onOpenAlbum(album.id)} onPlay={onPlayAlbum} />)}</div></section> : null}
      </CollectionPage>
    );
  }
  if (!("songs" in detail)) return null;
  const isAlbum = route.kind === "album";
  const album = isAlbum ? detail as AlbumDetail : undefined;
  const playlist = isAlbum ? undefined : detail as PlaylistDetail;
  const title = album ? album.title : playlist!.name;
  const allDownloaded = detail.songs.length > 0 && detail.songs.every((song) => downloads.downloadedIds.has(song.id));
  const total = detail.duration ?? detail.songs.reduce((sum, song) => sum + (song.duration ?? 0), 0);
  const length = formatLongDuration(total);
  const playing = playsFrom(detail.songs, songList.currentId, songList.isPlaying);
  const play = () => playing ? onTogglePlayback() : onPlayCollection(detail.songs, title, album?.id);
  const albumCredits = album ? resolveArtistCredits(album) : [];
  const meta = album ? <>
    {albumCredits.length > 1 ? (
      <span className="collection-header__byline collection-header__byline--multi">
        <MediaArtwork alt="" className="collection-header__avatar" coverArt={artistArt ?? album.coverArt} fallback="artist" shape="circle" />
        {albumCredits.map((c, i) => (
          <span key={c.id ?? c.name} className="collection-header__artist-item">
            {i > 0 && <span className="collection-header__separator"> • </span>}
            {c.id ? (
              <button className="collection-header__artist-link" onClick={() => onOpenArtist(c.id!)} type="button">
                <strong>{c.name}</strong>
              </button>
            ) : (
              <strong>{c.name}</strong>
            )}
          </span>
        ))}
      </span>
    ) : album.artistId ? (
      <button className="collection-header__byline" onClick={() => onOpenArtist(album.artistId!)} type="button">
        <MediaArtwork alt="" className="collection-header__avatar" coverArt={artistArt ?? album.coverArt} fallback="artist" shape="circle" />
        <strong>{album.artist}</strong>
      </button>
    ) : <strong>{album.artist}</strong>}
    {album.year ? <span> • {album.year}</span> : null}
    <span> • {detail.songs.length} {detail.songs.length === 1 ? "song" : "songs"}{length ? `, ${length}` : ""}</span>
  </> : <>
    <strong>{playlist!.owner ?? "Playlist"}</strong>
    <span> • {detail.songs.length} {detail.songs.length === 1 ? "song" : "songs"}{length ? `, ${length}` : ""}</span>
  </>;
  return (
    <CollectionPage
      actions={<>
        {detail.songs.length > 0 && <PlayButton label={title} onClick={play} playing={playing} />}
        {detail.songs[0] && <ShuffleToggle armed={shuffleArmed} onToggle={onToggleShuffle} />}
        {isAlbum && <button aria-label={collectionStarred ? "Remove from Your Library" : "Save to Your Library"} aria-pressed={collectionStarred} className={collectionStarred ? "collection-icon-action collection-icon-action--active" : "collection-icon-action"} onClick={onToggleCollectionStar} title={collectionStarred ? "Remove from Your Library" : "Save to Your Library"} type="button"><LikeGlyph liked={collectionStarred} size={30} /></button>}
        {detail.songs.length > 0 && <button aria-label={allDownloaded ? "Remove download" : "Download"} className={allDownloaded ? "collection-icon-action collection-icon-action--active" : "collection-icon-action"} onClick={() => allDownloaded ? onRemoveCollection(detail.songs) : onDownloadCollection(detail.songs)} title={allDownloaded ? "Remove download" : "Download"} type="button"><Download size={26} /></button>}
        <MoreButton label={title} onClick={onMore} />
      </>}
      art={<button aria-label={`Enlarge ${title} cover`} className="hero-art-button" onClick={() => onEnlarge(detail.coverArt, `${title} cover`)} type="button"><MediaArtwork alt={`${title} cover`} className="collection-header__art" coverArt={detail.coverArt} fallback={isAlbum ? "album" : "playlist"} /></button>}
      color={color}
      compact={compactHeader}
      description={playlist?.comment}
      meta={meta}
      onPlay={detail.songs.length ? play : undefined}
      playing={playing}
      title={title}
      type={isAlbum ? "Album" : playlist?.public === false ? "Private Playlist" : "Public Playlist"}
    >
      {detail.songs.length ? <TrackTable currentId={songList.currentId} downloadProgress={downloads.progress} downloadedIds={downloads.downloadedIds} isLiked={songList.isLiked} isPlaying={songList.isPlaying} onMenu={songList.onMenu} onOpenAlbum={onOpenAlbum} onOpenArtist={onOpenArtist} onPlay={(index) => onPlay(detail.songs, index, title, album?.id)} onReorder={!isAlbum && ownsPlaylist ? onReorder : undefined} onSelect={songList.onSelect} onToggleStar={songList.onToggleStar} selectedIds={songList.selectedIds} showAlbum={!isAlbum} showDateAdded={!isAlbum} showDiscDividers={isAlbum} showQuality={songList.showQuality} songs={detail.songs} /> : <EmptyState title={isAlbum ? "This album is empty" : "Let's find something for your playlist"} body={isAlbum ? "The connected server returned no songs." : "Right-click any song and choose Add to playlist."} />}
      {album?.year && detail.songs.length > 0 && <p className="collection-footnote">{album.year}</p>}
      {playlist && playlistSuggestions}
    </CollectionPage>
  );
}

export function RadioView({ compactHeader, data, isLoading, onPlay, onPlayCollection, onTogglePlayback, onToggleShuffle, shuffleArmed, songList, title }: CollectionControls & { data?: RadioResult; isLoading: boolean; onPlay: (songs: SongSummary[], index: number) => void; onPlayCollection: (songs: SongSummary[], label: string) => void; songList: SongListHandlers; title: string }) {
  if (isLoading || !data) return <LoadingState label="Building your radio" />;
  const playing = playsFrom(data.songs, songList.currentId, songList.isPlaying);
  const play = () => playing ? onTogglePlayback() : onPlayCollection(data.songs, title);
  return (
    <CollectionPage
      actions={<><PlayButton label={title} onClick={play} playing={playing} /><ShuffleToggle armed={shuffleArmed} onToggle={onToggleShuffle} /></>}
      art={<span className="collection-header__art radio-cover"><Radio size={70} /></span>}
      color="rgb(30, 96, 60)"
      compact={compactHeader}
      meta={<span>Made for you from your own server • {data.songs.length} songs</span>}
      onPlay={play}
      playing={playing}
      title={title}
      type="Playlist"
    >
      <TrackTable currentId={songList.currentId} isLiked={songList.isLiked} isPlaying={songList.isPlaying} onMenu={songList.onMenu} onPlay={(index) => onPlay(data.songs, index)} onSelect={songList.onSelect} onToggleStar={songList.onToggleStar} selectedIds={songList.selectedIds} showQuality={songList.showQuality} songs={data.songs} />
    </CollectionPage>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1_000_000) return `${Math.max(0, bytes / 1_000).toFixed(1)} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

export function DownloadsView({ downloads, onClear, onPlay, songList }: { downloads: DownloadsController; onClear: () => void; onPlay: (songs: SongSummary[], index: number) => void; songList: SongListHandlers }) {
  const songs = downloads.items.map((item) => item.song);
  if (downloads.loading) return <LoadingState label="Loading offline music" />;
  return <><PageHeading title="Downloads" subtitle="Music stored on this computer for this server profile." /><div className="download-summary"><span><HardDrive size={19} /><strong>{songs.length} {songs.length === 1 ? "track" : "tracks"}</strong><small>{formatBytes(downloads.totalBytes)} used</small></span>{songs.length > 0 && <button onClick={onClear} type="button"><Trash2 size={16} /> Clear downloads</button>}</div>{songs.length > 0 ? <TrackTable currentId={songList.currentId} downloadProgress={downloads.progress} downloadedIds={downloads.downloadedIds} isLiked={songList.isLiked} isPlaying={songList.isPlaying} onMenu={songList.onMenu} onPlay={(index) => onPlay(songs, index)} onSelect={songList.onSelect} onToggleStar={songList.onToggleStar} selectedIds={songList.selectedIds} showDateAdded showQuality={songList.showQuality} songs={songs} /> : <EmptyState title="No downloads yet" body="Use a song or collection menu to make music available offline." />}{downloads.failures.length > 0 && <section className="download-failures"><h2>{downloads.failures.length} {downloads.failures.length === 1 ? "track" : "tracks"} did not finish</h2><p>The rest of the batch continued. Retry the ones that stalled.</p><ul>{downloads.failures.slice(0, 30).map((failure) => <li key={failure.song.id}><span><strong>{failure.song.title}</strong><small>{failure.message}</small></span><button onClick={() => void downloads.download(failure.song).catch(() => undefined)} type="button">Retry</button></li>)}</ul><button className="pill-button" onClick={() => void downloads.retryFailed()} type="button"><RotateCcw size={16} /> Retry all</button></section>}{Object.values(downloads.progress).some((item) => item.status === "downloading" || item.status === "paused") && <section className="download-transfers"><h2>Transfers</h2>{Object.values(downloads.progress).filter((item) => item.status !== "complete").map((item) => <div key={item.id}><Download size={17} /><span><strong>{item.status === "paused" ? "Paused" : item.status === "failed" ? "Needs attention" : "Downloading"}</strong><small>{item.message ?? (item.total ? `${formatBytes(item.received)} of ${formatBytes(item.total)}` : formatBytes(item.received))}</small></span>{item.status === "downloading" && <button onClick={() => void downloads.pause(item.id)} type="button">Pause</button>}</div>)}</section>}</>;
}

export function ProfileView({ connectionStatus, library, onDevices, onHistory, onSettings, onStats, onSwitchServer, overview }: { connectionStatus: "online" | "offline"; library: ConnectedLibrary; onDevices: () => void; onHistory: () => void; onSettings: () => void; onStats: () => void; onSwitchServer: () => void; overview: LibraryOverview }) {
  return <><div className="profile-hero"><span>{library.server.username.slice(0, 1).toUpperCase()}</span><div><p className="collection-header__type">Profile</p><h1>{library.server.username}</h1><p><i className={connectionStatus === "online" ? "profile-status profile-status--online" : "profile-status"} />{connectionStatus === "online" ? "Connected" : "Offline"} • {library.server.displayHost}</p></div></div><div className="profile-stats"><span><strong>{overview.albums.length.toLocaleString()}</strong><small>Albums</small></span><span><strong>{overview.artists.length.toLocaleString()}</strong><small>Artists</small></span><span><strong>{overview.playlists.length.toLocaleString()}</strong><small>Playlists</small></span><span><strong>{overview.starredSongs.length.toLocaleString()}</strong><small>Liked songs</small></span></div><div className="profile-actions"><button className="modal-primary" onClick={onStats} type="button">Stats</button><button onClick={onHistory} type="button">Listening History</button><button onClick={onSettings} type="button">Settings</button><button onClick={onDevices} type="button">Splynt Connect</button><button onClick={onSwitchServer} type="button">Switch server</button></div></>;
}

export { SettingsView } from "./SettingsView";

export const shortcutRows: Array<[string, string]> = [
  ["Play or pause", "Space"],
  ["Search", "Ctrl K"],
  ["Back / Forward", "Alt ← / Alt →"],
  ["Previous / Next track", "Ctrl ← / Ctrl →"],
  ["Seek backward / forward", "Shift ← / Shift →"],
  ["Volume up / down", "Ctrl ↑ / Ctrl ↓"],
  ["Shuffle", "Ctrl S"],
  ["Repeat", "Ctrl R"],
  ["Save current song to Liked Songs", "Alt Shift B"],
  ["Select all songs", "Ctrl A"],
  ["Remove selected songs from playlist", "Delete"],
  ["Queue", "Alt Shift Q"],
  ["Lyrics", "Alt Shift J"],
  ["Now playing view", "Alt Shift R"],
  ["Sleep timer", "Alt Shift T"],
  ["Home", "Alt Shift H"],
  ["Your Library", "Alt Shift 0"],
  ["Create playlist", "Alt Shift P"],
  ["Preferences", "Ctrl ,"],
  ["Full screen", "F11"],
  ["Keyboard shortcuts", "Ctrl /"],
];

/// Full-bleed cover, opened from a hero or the full player. Escape and a click
/// anywhere dismiss it.
export function ArtworkLightbox({ alt, coverArt, onClose }: { alt: string; coverArt?: string; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  return (
    <button aria-label={`Close ${alt}`} className="artwork-lightbox" onClick={onClose} type="button">
      <MediaArtwork alt={alt} className="artwork-lightbox__art" coverArt={coverArt} />
    </button>
  );
}

/// Arm-only, matching the iOS engine: this flips the one shared shuffle flag
/// and starts nothing. Play consumes the flag.
export function ShuffleToggle({ armed, onToggle }: { armed: boolean; onToggle: () => void }) {
  return <button aria-label={armed ? "Disable shuffle" : "Enable shuffle"} aria-pressed={armed} className={armed ? "collection-icon-action collection-icon-action--active" : "collection-icon-action"} onClick={onToggle} title={armed ? "Disable shuffle" : "Enable shuffle"} type="button"><Shuffle size={26} /></button>;
}

export function LoadingState({ label }: { label: string }) { return <div aria-busy="true" className="loading-state" role="status"><div className="loading-state__signal"><LoaderCircle className="loading-spinner" size={24} /><p>{label}</p></div><div aria-hidden="true" className="loading-skeleton"><i /><i /><i /></div></div>; }
export function RetryState({ message, onRetry }: { message: string; onRetry: () => void }) { return <div className="retry-state" role="status"><p>{message}</p><button onClick={onRetry} type="button"><RotateCcw size={14} /> Retry</button></div>; }
export function EmptyState({ body, title }: { body: string; title: string }) { return <section className="empty-library"><Disc3 size={46} /><h2>{title}</h2><p>{body}</p></section>; }
