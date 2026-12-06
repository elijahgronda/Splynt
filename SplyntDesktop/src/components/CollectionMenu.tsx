import { Download, Heart, ListMusic, Pencil, Pin, Radio, Trash2, UserRound } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useAnchoredMenu } from "../hooks/useAnchoredMenu";
import { useMenuFocus } from "../hooks/useMenuFocus";

export type CollectionMenuState = {
  kind: "album" | "artist" | "playlist";
  id: string;
  name: string;
  /** An album's artist, for Go to artist. */
  artistId?: string;
  x: number;
  y: number;
};

type CollectionMenuProps = {
  canEdit: boolean;
  menu: CollectionMenuState;
  onArtistRadio?: () => void;
  onClose: () => void;
  onDelete: () => void;
  onDownload: () => void;
  onEnqueue: () => void;
  onGoToArtist?: () => void;
  onPin: () => void;
  onRename: () => void;
  onToggleStar: () => void;
  pinned: boolean;
  starred: boolean;
};

/// One action set for a collection, whether it was opened from a card, a
/// library row, or the "…" button on the collection's own page.
/// Spotify's menus have no Play or Open, because a double-click and Enter
/// already do both, so these start with what a click cannot do. Albums get
/// Go to artist and artists get Go to artist radio, as on Spotify.
export function CollectionMenu({
  canEdit, menu, onArtistRadio, onClose, onDelete, onDownload, onEnqueue, onGoToArtist, onPin, onRename, onToggleStar, pinned, starred,
}: CollectionMenuProps) {
  const menuRef = useMenuFocus(onClose);
  const style = useAnchoredMenu(menuRef, menu.x, menu.y);
  const stop = (action: () => void) => (event: ReactMouseEvent) => { event.stopPropagation(); action(); onClose(); };
  const isPlaylist = menu.kind === "playlist";
  const isArtist = menu.kind === "artist";
  return (
    <div aria-label={menu.name} className="context-menu" ref={menuRef} role="menu" style={style}>
      {!isPlaylist && <button onClick={stop(onToggleStar)} role="menuitem" type="button"><Heart fill={starred ? "currentColor" : "none"} size={16} />{isArtist ? (starred ? "Unfollow" : "Follow") : (starred ? "Remove from Your Library" : "Add to Your Library")}</button>}
      {!isArtist && <button onClick={stop(onEnqueue)} role="menuitem" type="button"><ListMusic size={16} />Add to queue</button>}
      {(onArtistRadio || onGoToArtist) && <>
        <span className="context-menu__separator" />
        {onArtistRadio && <button onClick={stop(onArtistRadio)} role="menuitem" type="button"><Radio size={16} />Go to artist radio</button>}
        {onGoToArtist && <button onClick={stop(onGoToArtist)} role="menuitem" type="button"><UserRound size={16} />Go to artist</button>}
      </>}
      <span className="context-menu__separator" />
      {!isArtist && <button onClick={stop(onDownload)} role="menuitem" type="button"><Download size={16} />Download</button>}
      <button onClick={stop(onPin)} role="menuitem" type="button"><Pin size={15} />{pinned ? `Unpin ${menu.kind}` : `Pin ${menu.kind}`}</button>
      {isPlaylist && canEdit && <>
        <span className="context-menu__separator" />
        <button onClick={stop(onRename)} role="menuitem" type="button"><Pencil size={15} />Edit details</button>
        <button className="context-menu__danger" onClick={stop(onDelete)} role="menuitem" type="button"><Trash2 size={15} />Delete</button>
      </>}
    </div>
  );
}
