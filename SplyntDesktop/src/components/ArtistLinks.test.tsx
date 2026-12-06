import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { ArtistLinks } from "./ArtistLinks";

describe("ArtistLinks component", () => {
  it("renders a single clickable button when there is only one artist with an ID", () => {
    const onOpenArtist = vi.fn();
    render(
      <ArtistLinks
        artist="Daft Punk"
        artistId="art-daft"
        onOpenArtist={onOpenArtist}
      />,
    );

    const button = screen.getByRole("button", { name: "Daft Punk" });
    expect(button).toBeInTheDocument();
    fireEvent.click(button);
    expect(onOpenArtist).toHaveBeenCalledWith("art-daft");
  });

  it("renders discrete clickable buttons for multiple credited artists", () => {
    const onOpenArtist = vi.fn();
    const { container } = render(
      <ArtistLinks
        artist="Daft Punk feat. Pharrell Williams"
        artistId="art-daft"
        artists={[
          { id: "art-daft", name: "Daft Punk" },
          { id: "art-pharrell", name: "Pharrell Williams" },
        ]}
        onOpenArtist={onOpenArtist}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveTextContent("Daft Punk");
    expect(buttons[1]).toHaveTextContent("Pharrell Williams");

    // Check delimiter
    expect(container).toHaveTextContent("Daft Punk, Pharrell Williams");

    // Clicking first artist
    fireEvent.click(buttons[0]);
    expect(onOpenArtist).toHaveBeenCalledWith("art-daft");

    // Clicking second artist
    fireEvent.click(buttons[1]);
    expect(onOpenArtist).toHaveBeenCalledWith("art-pharrell");
  });

  it("stops click propagation so table rows or cards are not triggered", () => {
    const onOpenArtist = vi.fn();
    const onRowClick = vi.fn();

    render(
      <div onClick={onRowClick} role="row">
        <ArtistLinks
          artist="Daft Punk & Nile Rodgers"
          artists={[
            { id: "art-daft", name: "Daft Punk" },
            { id: "art-nile", name: "Nile Rodgers" },
          ]}
          onOpenArtist={onOpenArtist}
          stopPropagation
        />
      </div>,
    );

    const button = screen.getByRole("button", { name: "Nile Rodgers" });
    fireEvent.click(button);

    expect(onOpenArtist).toHaveBeenCalledWith("art-nile");
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("renders a very long list of artists with individual links", () => {
    const onOpenArtist = vi.fn();
    const artists = [
      { id: "a1", name: "Artist One" },
      { id: "a2", name: "Artist Two" },
      { id: "a3", name: "Artist Three" },
      { id: "a4", name: "Artist Four" },
      { id: "a5", name: "Artist Five" },
    ];

    render(
      <ArtistLinks
        artist="Various"
        artists={artists}
        onOpenArtist={onOpenArtist}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(5);

    fireEvent.click(buttons[3]);
    expect(onOpenArtist).toHaveBeenCalledWith("a4");
  });

  it("renders non-link text for artists without an ID", () => {
    const onOpenArtist = vi.fn();
    render(
      <ArtistLinks
        artist="Lead feat. Guest"
        artists={[
          { id: "lead-id", name: "Lead Artist" },
          { name: "Uncredited Guest" },
        ]}
        onOpenArtist={onOpenArtist}
      />,
    );

    expect(screen.getByRole("button", { name: "Lead Artist" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Uncredited Guest" })).not.toBeInTheDocument();
    expect(screen.getByText("Uncredited Guest")).toBeInTheDocument();
  });

  it("handles empty or missing artist gracefully with fallback", () => {
    render(
      <ArtistLinks
        artist=""
        fallback="Unknown Artist"
      />,
    );

    expect(screen.getByText("Unknown Artist")).toBeInTheDocument();
  });
});
