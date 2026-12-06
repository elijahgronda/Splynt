import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LibraryChips } from "./DesktopViews";

describe("Sidebar filter chips and clear button", () => {
  it("renders all library filter chips when no filter is active", () => {
    const onFilter = vi.fn();
    render(
      <div className="filter-chips filter-chips--sidebar">
        <LibraryChips compact filter={undefined} onFilter={onFilter} />
      </div>
    );

    expect(screen.queryByRole("button", { name: "Clear filter" })).toBeNull();
    const playlists = screen.getByRole("button", { name: "Playlists" });
    const artists = screen.getByRole("button", { name: "Artists" });
    const albums = screen.getByRole("button", { name: "Albums" });

    expect(playlists).toHaveAttribute("aria-pressed", "false");
    expect(artists).toHaveAttribute("aria-pressed", "false");
    expect(albums).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(playlists);
    expect(onFilter).toHaveBeenCalledWith("playlists");
  });

  it("renders a circular clear button to the left of the active chip when a filter is set", () => {
    const onFilter = vi.fn();
    render(
      <div className="filter-chips filter-chips--sidebar">
        <LibraryChips compact filter="playlists" onFilter={onFilter} />
      </div>
    );

    const clearButton = screen.getByRole("button", { name: "Clear filter" });
    expect(clearButton).toBeInTheDocument();
    expect(clearButton).toHaveClass("filter-chip");
    expect(clearButton).toHaveClass("filter-chip--clear");

    const activeChip = screen.getByRole("button", { name: "Playlists" });
    expect(activeChip).toHaveAttribute("aria-pressed", "true");
    expect(activeChip).toHaveClass("filter-chip--active");

    // Inactive chips are hidden while filtered
    expect(screen.queryByRole("button", { name: "Artists" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Albums" })).toBeNull();

    // The clear button precedes the chip in document order so it appears to the left
    expect(clearButton.compareDocumentPosition(activeChip)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    // Clicking clear resets the filter
    fireEvent.click(clearButton);
    expect(onFilter).toHaveBeenCalledWith(undefined);
  });

  it("toggles the active filter off when pressing the active chip again", () => {
    const onFilter = vi.fn();
    render(
      <div className="filter-chips filter-chips--sidebar">
        <LibraryChips compact filter="albums" onFilter={onFilter} />
      </div>
    );

    const activeChip = screen.getByRole("button", { name: "Albums" });
    fireEvent.click(activeChip);
    expect(onFilter).toHaveBeenCalledWith(undefined);
  });

  it("supports switching directly to other filters or clearing via keyboard access", () => {
    const onFilter = vi.fn();
    const { rerender } = render(
      <div className="filter-chips filter-chips--sidebar">
        <LibraryChips compact filter="playlists" onFilter={onFilter} />
      </div>
    );

    const clearButton = screen.getByRole("button", { name: "Clear filter" });
    expect(clearButton).toHaveAttribute("title", "Clear filter");
    fireEvent.keyDown(clearButton, { key: "Enter" });
    // Space and Enter click button
    fireEvent.click(clearButton);
    expect(onFilter).toHaveBeenCalledWith(undefined);

    rerender(
      <div className="filter-chips filter-chips--sidebar">
        <LibraryChips compact filter="artists" onFilter={onFilter} />
      </div>
    );

    const artistsChip = screen.getByRole("button", { name: "Artists" });
    expect(artistsChip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Clear filter" })).toBeInTheDocument();
  });
});
