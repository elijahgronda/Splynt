import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Shelf } from "./Shelf";
import { HomeView, SearchView, type SongListHandlers } from "./DesktopViews";
import type { AlbumSummary, ArtistSummary, HomeOverview, JumpBackInItem, PlaylistSummary, SearchResults } from "../types";

function mockDimensions(element: HTMLElement, {
  clientWidth,
  scrollWidth,
  scrollLeft = 0,
}: {
  clientWidth: number;
  scrollWidth: number;
  scrollLeft?: number;
}) {
  Object.defineProperty(element, "clientWidth", { value: clientWidth, configurable: true, writable: true });
  Object.defineProperty(element, "scrollWidth", { value: scrollWidth, configurable: true, writable: true });
  Object.defineProperty(element, "scrollLeft", { value: scrollLeft, configurable: true, writable: true });
}

describe("Shelf component", () => {
  let originalRaf: typeof window.requestAnimationFrame;
  let originalMatchMedia: typeof window.matchMedia;

  beforeEach(() => {
    originalRaf = window.requestAnimationFrame;
    originalMatchMedia = window.matchMedia;

    // Run requestAnimationFrame synchronously for deterministic tests
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(performance.now());
      return 1;
    };
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    window.matchMedia = originalMatchMedia;
    vi.restoreAllMocks();
  });

  it("renders title and children in a catalog-row", () => {
    render(
      <Shelf title="Recently Added">
        <div data-testid="card-1">Card 1</div>
        <div data-testid="card-2">Card 2</div>
      </Shelf>
    );

    expect(screen.getByRole("heading", { name: "Recently Added", level: 2 })).toBeInTheDocument();
    expect(screen.getByTestId("card-1")).toBeInTheDocument();
    expect(screen.getByTestId("card-2")).toBeInTheDocument();
  });

  it("hides both arrow buttons and Show all when row fits without scrolling", () => {
    const onShowAll = vi.fn();
    const { container } = render(
      <Shelf onShowAll={onShowAll} title="Daily Mixes">
        <div>Card 1</div>
      </Shelf>
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 800, scrollWidth: 500, scrollLeft: 0 });

    act(() => {
      fireEvent.scroll(row);
    });

    expect(screen.queryByRole("button", { name: /Show all/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Previous/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Next/i })).not.toBeInTheDocument();
    expect(row.getAttribute("data-fade")).toBe("none");
  });

  it("shows controls when row overflows and disables previous arrow at start", () => {
    const onShowAll = vi.fn();
    const { container } = render(
      <Shelf onShowAll={onShowAll} title="Daily Mixes">
        <div className="catalog-card">Card 1</div>
        <div className="catalog-card">Card 2</div>
      </Shelf>
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 800, scrollWidth: 1600, scrollLeft: 0 });

    act(() => {
      fireEvent.scroll(row);
    });

    const prevButton = screen.getByRole("button", { name: /Previous Daily Mixes/i });
    const nextButton = screen.getByRole("button", { name: /Next Daily Mixes/i });
    const showAllButton = screen.getByRole("button", { name: /Show all/i });

    expect(prevButton).toBeInTheDocument();
    expect(nextButton).toBeInTheDocument();
    expect(showAllButton).toBeInTheDocument();

    expect(prevButton).toBeDisabled();
    expect(nextButton).not.toBeDisabled();
    expect(row.getAttribute("data-fade")).toBe("right");
  });

  it("scrolls row by visible width minus one card on Next arrow click", () => {
    const { container } = render(
      <Shelf title="Daily Mixes">
        <div className="catalog-card">Card 1</div>
        <div className="catalog-card">Card 2</div>
      </Shelf>
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 800, scrollWidth: 1600, scrollLeft: 0 });

    const card = container.querySelector(".catalog-card") as HTMLElement;
    Object.defineProperty(card, "offsetWidth", { value: 180, configurable: true });

    const scrollBySpy = vi.fn();
    row.scrollBy = scrollBySpy;

    act(() => {
      fireEvent.scroll(row);
    });

    const nextButton = screen.getByRole("button", { name: /Next Daily Mixes/i });
    fireEvent.click(nextButton);

    // clientWidth (800) - cardWidth (180) = 620
    expect(scrollBySpy).toHaveBeenCalledWith({ left: 620, behavior: "smooth" });
  });

  it("scrolls with behavior auto when prefers-reduced-motion is active", () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { container } = render(
      <Shelf title="Daily Mixes">
        <div className="catalog-card">Card 1</div>
      </Shelf>
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 800, scrollWidth: 1600, scrollLeft: 0 });

    const card = container.querySelector(".catalog-card") as HTMLElement;
    Object.defineProperty(card, "offsetWidth", { value: 180, configurable: true });

    const scrollBySpy = vi.fn();
    row.scrollBy = scrollBySpy;

    act(() => {
      fireEvent.scroll(row);
    });

    const nextButton = screen.getByRole("button", { name: /Next Daily Mixes/i });
    fireEvent.click(nextButton);

    expect(scrollBySpy).toHaveBeenCalledWith({ left: 620, behavior: "auto" });
  });

  it("updates disabled states and mask gradient when scrolled to middle and end", () => {
    const { container } = render(
      <Shelf title="Daily Mixes">
        <div className="catalog-card">Card 1</div>
      </Shelf>
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 800, scrollWidth: 1600, scrollLeft: 400 });

    act(() => {
      fireEvent.scroll(row);
    });

    const prevButton = screen.getByRole("button", { name: /Previous Daily Mixes/i });
    const nextButton = screen.getByRole("button", { name: /Next Daily Mixes/i });

    // Middle state: both enabled, data-fade="both"
    expect(prevButton).not.toBeDisabled();
    expect(nextButton).not.toBeDisabled();
    expect(row.getAttribute("data-fade")).toBe("both");

    // Scroll to end
    mockDimensions(row, { clientWidth: 800, scrollWidth: 1600, scrollLeft: 800 });
    act(() => {
      fireEvent.scroll(row);
    });

    expect(prevButton).not.toBeDisabled();
    expect(nextButton).toBeDisabled();
    expect(row.getAttribute("data-fade")).toBe("left");

    // Click previous button
    const scrollBySpy = vi.fn();
    row.scrollBy = scrollBySpy;

    const card = container.querySelector(".catalog-card") as HTMLElement;
    Object.defineProperty(card, "offsetWidth", { value: 180, configurable: true });

    fireEvent.click(prevButton);
    expect(scrollBySpy).toHaveBeenCalledWith({ left: -620, behavior: "smooth" });
  });

  it("calls onShowAll when Show all button is clicked", () => {
    const onShowAll = vi.fn();
    const { container } = render(
      <Shelf onShowAll={onShowAll} title="Daily Mixes">
        <div className="catalog-card">Card 1</div>
      </Shelf>
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 800, scrollWidth: 1600, scrollLeft: 0 });

    act(() => {
      fireEvent.scroll(row);
    });

    const showAllButton = screen.getByRole("button", { name: /Show all/i });
    fireEvent.click(showAllButton);
    expect(onShowAll).toHaveBeenCalledTimes(1);
  });
});

describe("HomeView and SearchView shelf integration", () => {
  beforeEach(() => {
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(performance.now());
      return 1;
    };
  });

  const mockCardMenu = {
    album: vi.fn(),
    artist: vi.fn(),
    playlist: vi.fn(),
  };

  const sampleAlbums: AlbumSummary[] = [
    { id: "alb-1", title: "Album One", artist: "Artist A" },
    { id: "alb-2", title: "Album Two", artist: "Artist B" },
  ];

  const sampleHome: HomeOverview = {
    recent: sampleAlbums,
    newest: [],
    frequent: [],
    random: [],
    genres: [],
  };

  it("HomeView Show all opens in-page expanded state with Back button and returns on Back click", () => {
    const { container } = render(
      <HomeView
        cardMenu={mockCardMenu}
        data={sampleHome}
        hiddenRows={[]}
        jumpBackIn={[]}
        likedAlbums={[]}
        onOpen={vi.fn()}
        onOpenJumpBackIn={vi.fn()}
        onOpenShortcut={vi.fn()}
        onPlay={vi.fn()}
        onPlayShortcut={vi.fn()}
        onRetry={vi.fn()}
        rowOrder={["recentlyPlayed"]}
        shortcuts={[]}
      />
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 300, scrollWidth: 1000, scrollLeft: 0 });

    act(() => {
      fireEvent.scroll(row);
    });

    const showAll = screen.getByRole("button", { name: /Show all/i });
    fireEvent.click(showAll);

    // Expanded view should be open with Back button and catalog-grid
    const backButton = screen.getByRole("button", { name: /Back to Home/i });
    expect(backButton).toBeInTheDocument();
    expect(container.querySelector(".catalog-grid")).toBeInTheDocument();

    // Clicking Back restores normal shelves
    fireEvent.click(backButton);
    expect(screen.queryByRole("button", { name: /Back to Home/i })).not.toBeInTheDocument();
    expect(container.querySelector(".catalog-row")).toBeInTheDocument();
  });

  it("HomeView expanded state closes when Escape key is pressed", () => {
    const { container } = render(
      <HomeView
        cardMenu={mockCardMenu}
        data={sampleHome}
        hiddenRows={[]}
        jumpBackIn={[]}
        likedAlbums={[]}
        onOpen={vi.fn()}
        onOpenJumpBackIn={vi.fn()}
        onOpenShortcut={vi.fn()}
        onPlay={vi.fn()}
        onPlayShortcut={vi.fn()}
        onRetry={vi.fn()}
        rowOrder={["recentlyPlayed"]}
        shortcuts={[]}
      />
    );

    const row = container.querySelector(".catalog-row") as HTMLElement;
    mockDimensions(row, { clientWidth: 300, scrollWidth: 1000, scrollLeft: 0 });

    act(() => {
      fireEvent.scroll(row);
    });

    const showAll = screen.getByRole("button", { name: /Show all/i });
    fireEvent.click(showAll);

    expect(screen.getByRole("button", { name: /Back to Home/i })).toBeInTheDocument();

    // Press Escape
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: /Back to Home/i })).not.toBeInTheDocument();
  });

  it("SearchView Show all calls onFilter with corresponding category", () => {
    const onFilter = vi.fn();
    const searchData: SearchResults = {
      artists: [{ id: "art-1", name: "Artist One" }],
      albums: [{ id: "alb-1", title: "Album One", artist: "Artist One" }],
      songs: [],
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

    const { container } = render(
      <SearchView
        albums={[]}
        cardMenu={mockCardMenu}
        data={searchData}
        filter="all"
        hasResults={true}
        home={sampleHome}
        isLoading={false}
        lyrics={[]}
        onFilter={onFilter}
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
        query="Artist"
        songs={mockSongList}
      />
    );

    const rows = container.querySelectorAll(".catalog-row");
    expect(rows.length).toBeGreaterThan(0);

    // Make the first row (Artists) overflow
    mockDimensions(rows[0] as HTMLElement, { clientWidth: 300, scrollWidth: 1000, scrollLeft: 0 });

    act(() => {
      fireEvent.scroll(rows[0]);
    });

    const showAllButtons = screen.getAllByRole("button", { name: /Show all/i });
    fireEvent.click(showAllButtons[0]);

    expect(onFilter).toHaveBeenCalledWith("artists");
  });
});
