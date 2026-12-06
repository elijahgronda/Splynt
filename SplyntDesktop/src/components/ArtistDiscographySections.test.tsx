import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import type { AlbumSummary, ArtistDetail } from "../types";
import type { DownloadsController } from "../hooks/useDownloads";
import { DetailView } from "./DesktopViews";

function mockDetailViewProps(detail?: ArtistDetail, overrides: Record<string, unknown> = {}) {
  return {
    artistLikedCount: 0,
    onOpenLikedByArtist: vi.fn(),
    cardMenu: {
      album: vi.fn(),
      artist: vi.fn(),
      playlist: vi.fn(),
    },
    collectionStarred: false,
    compactHeader: false,
    detail,
    downloads: {
      items: [],
      loading: false,
      refresh: vi.fn(),
      downloadMany: vi.fn(),
      stopBatch: vi.fn(),
      downloadedIds: new Set<string>(),
      downloadingIds: new Set<string>(),
      failures: [],
      progress: {},
      totalBytes: 0,
      clear: vi.fn(),
      download: vi.fn(),
      pause: vi.fn(),
      remove: vi.fn(),
      retryFailed: vi.fn(),
    } as unknown as DownloadsController,
    isLoading: false,
    onDownloadCollection: vi.fn(),
    onEnlarge: vi.fn(),
    onMore: vi.fn(),
    onOpenAlbum: vi.fn(),
    onOpenArtist: vi.fn(),
    onPlay: vi.fn(),
    onPlayAlbum: vi.fn(),
    onPlayArtist: vi.fn(),
    onPlayCollection: vi.fn(),
    onRadio: vi.fn(),
    onRemoveCollection: vi.fn(),
    onReorder: vi.fn(),
    onToggleCollectionStar: vi.fn(),
    onTogglePlayback: vi.fn(),
    onToggleShuffle: vi.fn(),
    ownsPlaylist: false,
    route: { kind: "artist" as const, id: detail?.id ?? "artist-1" },
    shuffleArmed: false,
    songList: {
      currentId: undefined,
      isLiked: () => false,
      isPlaying: false,
      onMenu: vi.fn(),
      onSelect: vi.fn(),
      onToggleStar: vi.fn(),
      selectedIds: new Set<string>(),
      showQuality: false,
    },
    ...overrides,
  };
}

describe("Artist discography categorized sections", () => {
  const albums: AlbumSummary[] = [
    { id: "alb-1", title: "Viva la Vida", artist: "Coldplay", year: 2008, releaseTypes: ["Album"] },
    { id: "alb-2", title: "Violet Hill - Single", artist: "Coldplay", year: 2008, releaseTypes: ["Single"] },
    { id: "alb-3", title: "Prospekt's March", artist: "Coldplay", year: 2008, releaseTypes: ["EP"] },
    { id: "alb-4", title: "Greatest Hits", artist: "Coldplay", year: 2011, isCompilation: true },
  ];

  const artistDetail: ArtistDetail = {
    id: "artist-1",
    name: "Coldplay",
    albums,
    appearances: [
      { id: "app-1", title: "Something Just Like This", artist: "The Chainsmokers feat. Coldplay", year: 2017 },
    ],
  };

  it("splits releases into Albums, EPs and Singles, and Compilations sections", () => {
    const props = mockDetailViewProps(artistDetail);
    render(<DetailView {...props} />);

    // Section headings should exist
    expect(screen.getByRole("heading", { name: "Albums", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "EPs and Singles", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Compilations", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Appears on", level: 2 })).toBeInTheDocument();

    // Verify albums appear in their respective sections
    expect(screen.getByText("Viva la Vida")).toBeInTheDocument();
    expect(screen.getByText("Violet Hill - Single")).toBeInTheDocument();
    expect(screen.getByText("Prospekt's March")).toBeInTheDocument();
    expect(screen.getByText("Greatest Hits")).toBeInTheDocument();
    expect(screen.getByText("Something Just Like This")).toBeInTheDocument();
  });

  it("provides filter chips that filter to specific sections", () => {
    const props = mockDetailViewProps(artistDetail);
    render(<DetailView {...props} />);

    // Filter chips for available categories
    const allChip = screen.getByRole("button", { name: "All" });
    const albumsChip = screen.getByRole("button", { name: "Albums" });
    const singlesChip = screen.getByRole("button", { name: "EPs and Singles" });
    const compilationsChip = screen.getByRole("button", { name: "Compilations" });

    expect(allChip).toBeInTheDocument();
    expect(albumsChip).toBeInTheDocument();
    expect(singlesChip).toBeInTheDocument();
    expect(compilationsChip).toBeInTheDocument();

    // Click 'Albums' chip: only Albums section should be visible
    fireEvent.click(albumsChip);
    expect(screen.getByRole("heading", { name: "Albums", level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "EPs and Singles", level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Compilations", level: 2 })).not.toBeInTheDocument();

    // Click 'EPs and Singles' chip
    fireEvent.click(singlesChip);
    expect(screen.queryByRole("heading", { name: "Albums", level: 2 })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "EPs and Singles", level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Compilations", level: 2 })).not.toBeInTheDocument();

    // Click 'Compilations' chip
    fireEvent.click(compilationsChip);
    expect(screen.queryByRole("heading", { name: "Albums", level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "EPs and Singles", level: 2 })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Compilations", level: 2 })).toBeInTheDocument();

    // Click 'All' chip to restore all sections
    fireEvent.click(allChip);
    expect(screen.getByRole("heading", { name: "Albums", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "EPs and Singles", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Compilations", level: 2 })).toBeInTheDocument();
  });

  it("omits filter chips when releases only belong to a single category", () => {
    const singleCategoryArtist: ArtistDetail = {
      id: "artist-2",
      name: "Album Only Artist",
      albums: [
        { id: "a1", title: "First Album", artist: "Album Only Artist", releaseTypes: ["Album"] },
        { id: "a2", title: "Second Album", artist: "Album Only Artist", releaseTypes: ["Album"] },
      ],
    };

    const props = mockDetailViewProps(singleCategoryArtist);
    render(<DetailView {...props} />);

    // Albums heading should be present
    expect(screen.getByRole("heading", { name: "Albums", level: 2 })).toBeInTheDocument();
    // No filter chips needed when only one category exists
    expect(screen.queryByRole("button", { name: "All" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "EPs and Singles" })).not.toBeInTheDocument();
  });

  it("handles empty discography cleanly without crashing", () => {
    const emptyArtist: ArtistDetail = {
      id: "artist-3",
      name: "New Artist",
      albums: [],
    };

    const props = mockDetailViewProps(emptyArtist);
    render(<DetailView {...props} />);

    expect(screen.queryByRole("heading", { name: "Albums", level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "EPs and Singles", level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Compilations", level: 2 })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "New Artist", level: 1 })).toBeInTheDocument();
  });

  it("allows opening and playing albums from split sections", () => {
    const onOpenAlbum = vi.fn();
    const onPlayAlbum = vi.fn();
    const props = mockDetailViewProps(artistDetail, { onOpenAlbum, onPlayAlbum });
    render(<DetailView {...props} />);

    // Click an album from EPs and Singles
    const epCover = screen.getByText("Prospekt's March").closest("button")!;
    fireEvent.click(epCover);
    expect(onOpenAlbum).toHaveBeenCalledWith("alb-3");

    // Click play on an album from Compilations
    const playCompilation = screen.getByRole("button", { name: "Play Greatest Hits" });
    fireEvent.click(playCompilation);
    expect(onPlayAlbum).toHaveBeenCalledWith(expect.objectContaining({ id: "alb-4" }));
  });
});
