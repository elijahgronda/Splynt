import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SearchView, type SongListHandlers } from "./DesktopViews";
import type { AlbumSummary, HomeOverview, SearchResults } from "../types";

const mockCardMenu = {
  album: vi.fn(),
  artist: vi.fn(),
  playlist: vi.fn(),
};

const mockSongList: SongListHandlers = {
  currentId: undefined,
  isLiked: () => false,
  isPlaying: false,
  onMenu: vi.fn(),
  onSelect: vi.fn(),
  onToggleStar: vi.fn(),
  selectedIds: new Set(),
  showQuality: false,
};

const emptySearch: SearchResults = {
  songs: [],
  albums: [],
  artists: [],
};

const mockAlbums: AlbumSummary[] = [
  { id: "alb-1", title: "Back in Black", artist: "AC/DC", year: 1980, coverArt: "art-1" },
  { id: "alb-2", title: "Thriller", artist: "Michael Jackson", year: 1982, coverArt: "art-2" },
  { id: "alb-3", title: "Nevermind", artist: "Nirvana", year: 1991, coverArt: "art-3" },
  { id: "alb-4", title: "Discovery", artist: "Daft Punk", year: 2001, coverArt: "art-4" },
  { id: "alb-5", title: "Future Nostalgia", artist: "Dua Lipa", year: 2020, coverArt: "art-5" },
];

const mockHome: HomeOverview = {
  newest: [mockAlbums[4]],
  recent: [mockAlbums[0]],
  frequent: [mockAlbums[1]],
  random: [mockAlbums[2], mockAlbums[3]],
  genres: [
    { name: "Rock", albums: [mockAlbums[0], mockAlbums[2]] },
    { name: "Pop", albums: [mockAlbums[1], mockAlbums[4]] },
    { name: "Electronic", albums: [mockAlbums[3]] },
  ],
};

describe("SearchView empty state: genre and decade browsing grids", () => {
  it("renders genre and decade browse grids when search query is empty", () => {
    render(
      <SearchView
        albums={mockAlbums}
        cardMenu={mockCardMenu}
        data={emptySearch}
        filter="all"
        hasResults={false}
        home={mockHome}
        isLoading={false}
        lyrics={[]}
        onFilter={vi.fn()}
        onOpenAlbum={vi.fn()}
        onOpenAlbumById={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenArtistById={vi.fn()}
        onOpenPlaylist={vi.fn()}
        onPlayAlbum={vi.fn()}
        onPlayArtist={vi.fn()}
        onPlayLyric={vi.fn()}
        onPlayPlaylist={vi.fn()}
        onPlaySongs={vi.fn()}
        playlists={[]}
        query=""
        songs={mockSongList}
      />
    );

    expect(screen.getByRole("heading", { name: /Browse by genre/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Browse by decade/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Browse your library/i })).toBeInTheDocument();

    // Check genre tiles
    expect(screen.getByRole("button", { name: /Browse Rock/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Browse Pop/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Browse Electronic/i })).toBeInTheDocument();

    // Check decade tiles
    expect(screen.getByRole("button", { name: /Browse 1980s/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Browse 1990s/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Browse 2000s/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Browse 2020s/i })).toBeInTheDocument();
  });

  it("navigates into a genre when clicking a genre tile and returns with back button", () => {
    const onOpenAlbum = vi.fn();
    render(
      <SearchView
        albums={mockAlbums}
        cardMenu={mockCardMenu}
        data={emptySearch}
        filter="all"
        hasResults={false}
        home={mockHome}
        isLoading={false}
        lyrics={[]}
        onFilter={vi.fn()}
        onOpenAlbum={onOpenAlbum}
        onOpenAlbumById={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenArtistById={vi.fn()}
        onOpenPlaylist={vi.fn()}
        onPlayAlbum={vi.fn()}
        onPlayArtist={vi.fn()}
        onPlayLyric={vi.fn()}
        onPlayPlaylist={vi.fn()}
        onPlaySongs={vi.fn()}
        playlists={[]}
        query=""
        songs={mockSongList}
      />
    );

    const rockTile = screen.getByRole("button", { name: /Browse Rock/i });
    fireEvent.click(rockTile);

    // Should display category heading and matching albums
    expect(screen.getByRole("heading", { level: 2, name: "Rock" })).toBeInTheDocument();
    expect(screen.getByText("Back in Black")).toBeInTheDocument();
    expect(screen.getByText("Nevermind")).toBeInTheDocument();

    // Back button returns to the browse grid
    const backButton = screen.getByRole("button", { name: /All categories/i });
    fireEvent.click(backButton);

    expect(screen.getByRole("heading", { name: /Browse by genre/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Browse by decade/i })).toBeInTheDocument();
  });

  it("navigates into a decade when clicking a decade tile and returns with back button", () => {
    render(
      <SearchView
        albums={mockAlbums}
        cardMenu={mockCardMenu}
        data={emptySearch}
        filter="all"
        hasResults={false}
        home={mockHome}
        isLoading={false}
        lyrics={[]}
        onFilter={vi.fn()}
        onOpenAlbum={vi.fn()}
        onOpenAlbumById={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenArtistById={vi.fn()}
        onOpenPlaylist={vi.fn()}
        onPlayAlbum={vi.fn()}
        onPlayArtist={vi.fn()}
        onPlayLyric={vi.fn()}
        onPlayPlaylist={vi.fn()}
        onPlaySongs={vi.fn()}
        playlists={[]}
        query=""
        songs={mockSongList}
      />
    );

    const decadeTile = screen.getByRole("button", { name: /Browse 1980s/i });
    fireEvent.click(decadeTile);

    // Displays 1980s heading and albums from the 80s
    expect(screen.getByRole("heading", { level: 2, name: "1980s" })).toBeInTheDocument();
    expect(screen.getByText("Back in Black")).toBeInTheDocument();
    expect(screen.getByText("Thriller")).toBeInTheDocument();
    expect(screen.queryByText("Nevermind")).not.toBeInTheDocument();

    // Clicking back restores browse grids
    fireEvent.click(screen.getByRole("button", { name: /All categories/i }));
    expect(screen.getByRole("heading", { name: /Browse by decade/i })).toBeInTheDocument();
  });

  it("switches from browse grids to search results when query is typed", () => {
    const searchData: SearchResults = {
      songs: [],
      albums: [{ id: "alb-1", title: "Back in Black", artist: "AC/DC", coverArt: "art-1" }],
      artists: [],
    };

    const { rerender } = render(
      <SearchView
        albums={mockAlbums}
        cardMenu={mockCardMenu}
        data={emptySearch}
        filter="all"
        hasResults={false}
        home={mockHome}
        isLoading={false}
        lyrics={[]}
        onFilter={vi.fn()}
        onOpenAlbum={vi.fn()}
        onOpenAlbumById={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenArtistById={vi.fn()}
        onOpenPlaylist={vi.fn()}
        onPlayAlbum={vi.fn()}
        onPlayArtist={vi.fn()}
        onPlayLyric={vi.fn()}
        onPlayPlaylist={vi.fn()}
        onPlaySongs={vi.fn()}
        playlists={[]}
        query=""
        songs={mockSongList}
      />
    );

    expect(screen.getByRole("heading", { name: /Browse by genre/i })).toBeInTheDocument();

    // When query is typed
    rerender(
      <SearchView
        albums={mockAlbums}
        cardMenu={mockCardMenu}
        data={searchData}
        filter="all"
        hasResults={true}
        home={mockHome}
        isLoading={false}
        lyrics={[]}
        onFilter={vi.fn()}
        onOpenAlbum={vi.fn()}
        onOpenAlbumById={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenArtistById={vi.fn()}
        onOpenPlaylist={vi.fn()}
        onPlayAlbum={vi.fn()}
        onPlayArtist={vi.fn()}
        onPlayLyric={vi.fn()}
        onPlayPlaylist={vi.fn()}
        onPlaySongs={vi.fn()}
        playlists={[]}
        query="Back"
        songs={mockSongList}
      />
    );

    expect(screen.queryByRole("heading", { name: /Browse by genre/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Browse by decade/i })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Top result" })).toBeInTheDocument();
  });

  it("handles empty genre and album collections gracefully", () => {
    const emptyHome: HomeOverview = {
      newest: [],
      recent: [],
      frequent: [],
      random: [],
      genres: [],
    };

    render(
      <SearchView
        albums={[]}
        cardMenu={mockCardMenu}
        data={emptySearch}
        filter="all"
        hasResults={false}
        home={emptyHome}
        isLoading={false}
        lyrics={[]}
        onFilter={vi.fn()}
        onOpenAlbum={vi.fn()}
        onOpenAlbumById={vi.fn()}
        onOpenArtist={vi.fn()}
        onOpenArtistById={vi.fn()}
        onOpenPlaylist={vi.fn()}
        onPlayAlbum={vi.fn()}
        onPlayArtist={vi.fn()}
        onPlayLyric={vi.fn()}
        onPlayPlaylist={vi.fn()}
        onPlaySongs={vi.fn()}
        playlists={[]}
        query=""
        songs={mockSongList}
      />
    );

    expect(screen.getByRole("heading", { name: /Browse by genre/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Browse by decade/i })).toBeInTheDocument();
    expect(screen.getByText(/No genres in your library yet/i)).toBeInTheDocument();
  });
});
