import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronRight, Server } from "lucide-react";
import { useEffect, useState } from "react";
import { useDialogFocus } from "../hooks/useDialogFocus";
import type { SavedProfileSummary } from "../types";

/** The server's name, or its address when it has none. */
export function serverName(profile: Pick<SavedProfileSummary, "name" | "displayHost">) {
  return profile.name?.trim() || profile.displayHost;
}

export function formatStorage(bytes: number) {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1_000))} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

/// One saved server: its name, then the username and address. A row whose
/// password the server refused says so instead, as on iOS.
export function SavedServerRow({ busy, disabled, onDetails, onSelect, profile, showsActive }: {
  busy?: boolean;
  disabled?: boolean;
  onDetails?: () => void;
  onSelect: () => void;
  profile: SavedProfileSummary;
  /** Settings marks the active server. The front door has none active. */
  showsActive?: boolean;
}) {
  const name = serverName(profile);
  const active = showsActive && profile.isActive;
  return (
    <div className={active ? "saved-server saved-server--active" : "saved-server"}>
      <button
        aria-current={active ? "true" : undefined}
        className="saved-server__main"
        disabled={disabled || active}
        onClick={onSelect}
        title={active ? `${name} is the current server` : `Use ${name}`}
        type="button"
      >
        <Server className="saved-server__icon" size={18} aria-hidden="true" />
        <span className="saved-server__text">
          <strong>{name}</strong>
          {profile.passwordRejected
            ? <small className="saved-server__problem">Password didn't work</small>
            : <small>{profile.username} · {profile.displayHost}</small>}
        </span>
        {busy ? <span className="spinner" aria-hidden="true" /> : active ? <Check className="saved-server__check" size={18} aria-label="Current server" /> : null}
      </button>
      {onDetails && (
        <button aria-label={`Details for ${name}`} className="saved-server__details" onClick={onDetails} title="Details" type="button">
          <ChevronRight size={18} />
        </button>
      )}
    </div>
  );
}

/// Asks before removing and says what goes with it. The size covers the
/// server's downloads and cached artwork, and is left out when there is none.
export function RemoveServerDialog({ onCancel, onConfirm, profile }: { onCancel: () => void; onConfirm: () => void; profile: SavedProfileSummary }) {
  const dialogRef = useDialogFocus<HTMLElement>(onCancel);
  const [bytes, setBytes] = useState<number>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void invoke<number>("profile_storage_bytes", { profileId: profile.id })
      .then((value) => { if (active) setBytes(Number.isFinite(value) ? value : 0); })
      .catch(() => { if (active) setBytes(0); });
    return () => { active = false };
  }, [profile.id]);
  const name = serverName(profile);
  const body = bytes === undefined
    ? "Measuring what this server has stored on this computer…"
    : bytes > 0
      ? `This deletes its saved password and ${formatStorage(bytes)} of downloads and cached artwork. Other servers' files stay.`
      : "This deletes its saved password. Other servers' files stay.";
  return (
    <div className="modal-scrim">
      <section aria-labelledby="remove-server-title" aria-modal="true" className="desktop-modal" ref={dialogRef} role="dialog">
        <h2 id="remove-server-title">Remove {name}?</h2>
        <p className="modal-copy">{body}</p>
        <div>
          <button onClick={onCancel} type="button">Cancel</button>
          <button className="modal-danger" disabled={busy || bytes === undefined} onClick={() => { setBusy(true); onConfirm(); }} type="button">Remove server</button>
        </div>
      </section>
    </div>
  );
}
