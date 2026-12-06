import { invoke } from "@tauri-apps/api/core";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDialogFocus } from "../hooks/useDialogFocus";
import type { ConnectedLibrary, ConnectRequest, SavedProfileDetails, SavedProfileSummary, SubsonicScanStatus } from "../types";
import { RemoveServerDialog, SavedServerRow, serverName } from "./SavedServers";
import { ServerForm, type ServerFormValues } from "./ServerForm";

/// What Settings asks the shell to do. Every switch, from a row, Add server
/// or Sign in again, goes through the shell's one switch path, which checks
/// the server before it pauses or saves anything.
export type ServerActions = {
  /** Resolves when switched. Rejects with the message to show. */
  switchToProfile: (profile: SavedProfileSummary) => Promise<void>;
  switchToRequest: (request: ConnectRequest, name?: string, profileId?: string) => Promise<void>;
  removeProfile: (profile: SavedProfileSummary) => Promise<void>;
  signOut: () => void;
  refreshLibrary: () => void;
  switching?: boolean;
};

type Modal =
  | { kind: "details"; profile: SavedProfileSummary }
  | { kind: "form"; profile?: SavedProfileSummary; initial?: Partial<ServerFormValues> }
  | { kind: "remove"; profile: SavedProfileSummary };

export function formatScanStatus(status?: SubsonicScanStatus | null): string {
  if (!status) return "";
  if (!status.scanning) {
    return status.count != null ? `Idle · ${status.count.toLocaleString()} items` : "Idle";
  }
  return status.count != null ? `Scanning · ${status.count.toLocaleString()} items` : "Scanning";
}

/// Account and server, at the top of Settings. The saved servers with a
/// checkmark on the active one and a click to switch, Add server, then the
/// active server's version, Refresh library and Sign out.
export function AccountServers({ actions, library, offline, offlineMode = offline }: {
  actions: ServerActions; library: ConnectedLibrary; offline: boolean; offlineMode?: boolean;
}) {
  const [profiles, setProfiles] = useState<SavedProfileSummary[]>([]);
  const [modal, setModal] = useState<Modal>();
  const [busyProfile, setBusyProfile] = useState<string>();
  const [error, setError] = useState<string>();
  const [scanStatus, setScanStatus] = useState<SubsonicScanStatus>();
  const [startingScan, setStartingScan] = useState(false);
  const [scanError, setScanError] = useState<string>();

  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    void invoke<SubsonicScanStatus>("get_scan_status")
      .then((status) => {
        if (!cancelled && status) setScanStatus(status);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [library.server.displayHost, offline]);

  useEffect(() => {
    if (offline || !scanStatus?.scanning) return;
    let iterations = 0;
    const interval = setInterval(() => {
      iterations += 1;
      if (iterations > 150) {
        clearInterval(interval);
        return;
      }
      void invoke<SubsonicScanStatus>("get_scan_status")
        .then((next) => {
          if (!next) return;
          setScanStatus(next);
          if (!next.scanning) {
            clearInterval(interval);
            actions.refreshLibrary();
          }
        })
        .catch(() => {
          clearInterval(interval);
        });
    }, 2000);
    return () => clearInterval(interval);
  }, [actions, offline, scanStatus?.scanning]);

  async function handleStartScan() {
    if (startingScan || scanStatus?.scanning || offline) return;
    setStartingScan(true);
    setScanError(undefined);
    try {
      const status = await invoke<SubsonicScanStatus>("start_scan");
      setScanStatus(status);
    } catch {
      setScanError("The server didn't accept a scan request. Not every Subsonic server offers one.");
    } finally {
      setStartingScan(false);
    }
  }

  const load = useCallback(() => {
    void invoke<SavedProfileSummary[]>("list_profiles")
      .then((saved) => setProfiles(Array.isArray(saved) ? saved : []))
      .catch(() => setProfiles([]));
  }, []);
  useEffect(load, [load]);

  async function select(profile: SavedProfileSummary) {
    if (busyProfile || actions.switching) return;
    setError(undefined);
    if (profile.passwordRejected) {
      await openForm(profile);
      return;
    }
    setBusyProfile(profile.id);
    try {
      await actions.switchToProfile(profile);
    } catch (reason) {
      setError(typeof reason === "string" ? reason : `Splynt couldn't switch to ${serverName(profile)}.`);
      load();
    } finally {
      setBusyProfile(undefined);
    }
  }

  async function openForm(profile?: SavedProfileSummary) {
    if (!profile) {
      setModal({ kind: "form" });
      return;
    }
    const details = await invoke<SavedProfileDetails>("profile_details", { profileId: profile.id }).catch(() => undefined);
    setModal({
      kind: "form",
      profile,
      initial: details
        ? { server: details.server, username: details.username, allowsSelfSigned: details.allowsSelfSigned, headers: details.headers }
        : { server: profile.displayHost, username: profile.username },
    });
  }

  const active = profiles.find((profile) => profile.isActive);
  const server = library.server;
  const software = [server.serverType ?? "Subsonic compatible", server.serverVersion].filter(Boolean).join(" ");

  return (
    <>
      <div className="saved-servers saved-servers--settings" aria-label="Saved servers" role="group">
        {profiles.map((profile) => (
          <SavedServerRow
            busy={busyProfile === profile.id}
            disabled={Boolean(busyProfile) || actions.switching}
            key={profile.id}
            onDetails={() => setModal({ kind: "details", profile })}
            onSelect={() => void select(profile)}
            profile={profile}
            showsActive
          />
        ))}
        {!profiles.length && (
          <p className="setting-note">This login isn't saved. Add it as a server to switch back to it later.</p>
        )}
      </div>
      {error && <div className="settings-error" role="alert">{error}</div>}
      <div className="settings-actions">
        <button className="settings-button" disabled={actions.switching} onClick={() => void openForm()} type="button"><Plus size={15} aria-hidden="true" /> Add server</button>
      </div>

      <div className="setting-row">
        <span>
          <strong>{active ? serverName(active) : server.displayHost}</strong>
          <small>{software}{server.apiVersion ? ` · API ${server.apiVersion}` : ""}{offline ? " · Offline" : ""}</small>
        </span>
        <span className="setting-row__controls">
          <button className="settings-button" disabled={offline} onClick={actions.refreshLibrary} type="button">Refresh library</button>
        </span>
      </div>
      <div className="setting-row">
        <span>
          <strong>Library scan</strong>
          <small>
            {scanStatus ? `${formatScanStatus(scanStatus)}. ` : ""}
            {scanError ? scanError : "Asks your server to look for music files added or changed since its last scan. New albums show up in Splynt once the server finishes."}
          </small>
        </span>
        <span className="setting-row__controls">
          <button
            className="settings-button"
            disabled={startingScan || scanStatus?.scanning || offline}
            onClick={() => void handleStartScan()}
            type="button"
          >
            {startingScan ? "Starting…" : "Start scan"}
          </button>
        </span>
      </div>
      <div className="setting-row">
        <span>
          <strong>Sign out</strong>
          <small>The server stays saved with its password. Remove it from its details to forget it.</small>
        </span>
        <span className="setting-row__controls">
          <button className="settings-button" disabled={actions.switching} onClick={actions.signOut} type="button">Sign out</button>
        </span>
      </div>

      {modal?.kind === "details" && (
        <ServerDetailsDialog
          offlineMode={offlineMode}
          onClose={() => setModal(undefined)}
          onRemove={() => setModal({ kind: "remove", profile: modal.profile })}
          onRenamed={load}
          onSignInAgain={() => void openForm(modal.profile)}
          onUse={() => { const profile = modal.profile; setModal(undefined); void select(profile); }}
          profile={modal.profile}
        />
      )}
      {modal?.kind === "form" && (
        <ServerFormDialog
          initial={modal.initial}
          onClose={() => setModal(undefined)}
          onSubmit={async (request) => {
            await actions.switchToRequest(request, modal.profile ? serverName(modal.profile) : undefined, modal.profile?.id);
            setModal(undefined);
          }}
          title={modal.profile ? `Sign in to ${serverName(modal.profile)}` : "Add server"}
        />
      )}
      {modal?.kind === "remove" && (
        <RemoveServerDialog
          onCancel={() => setModal(undefined)}
          onConfirm={() => {
            const profile = modal.profile;
            void actions.removeProfile(profile)
              .catch((reason) => setError(typeof reason === "string" ? reason : "That server could not be removed."))
              .finally(() => { setModal(undefined); load(); });
          }}
          profile={modal.profile}
        />
      )}
    </>
  );
}

/// A server's page, as iOS has it: Use this server when it is not active,
/// Name, the address and login it signs in with, then Remove server.
function ServerDetailsDialog({ offlineMode, onClose, onRemove, onRenamed, onSignInAgain, onUse, profile }: {
  offlineMode: boolean;
  onClose: () => void;
  onRemove: () => void;
  onRenamed: () => void;
  onSignInAgain: () => void;
  onUse: () => void;
  profile: SavedProfileSummary;
}) {
  const dialogRef = useDialogFocus<HTMLElement>(onClose);
  const [details, setDetails] = useState<SavedProfileDetails>();
  const [name, setName] = useState(profile.name ?? "");
  const [saved, setSaved] = useState(profile.name ?? "");
  const [error, setError] = useState<string>();
  useEffect(() => {
    let mounted = true;
    void invoke<SavedProfileDetails>("profile_details", { profileId: profile.id })
      .then((next) => { if (mounted) setDetails(next); })
      .catch(() => { if (mounted) setError("The saved server details couldn't be read."); });
    return () => { mounted = false; };
  }, [profile.id]);

  // Renaming keeps the server's id and never reconnects.
  function commitName() {
    const next = name.trim();
    if (next === saved.trim()) return;
    void invoke("rename_profile", { profileId: profile.id, name: next })
      .then(() => { setSaved(next); setError(undefined); onRenamed(); })
      .catch((reason) => setError(typeof reason === "string" ? reason : "The name could not be saved."));
  }

  const headerCount = details?.headers.length ?? 0;
  return (
    <div className="modal-scrim">
      <section aria-labelledby="server-details-title" aria-modal="true" className="desktop-modal server-details" ref={dialogRef} role="dialog">
        <h2 id="server-details-title">{serverName({ name: saved, displayHost: profile.displayHost })}</h2>
        {!profile.isActive && (
          <button className="settings-button settings-button--primary server-details__use" onClick={onUse} type="button">Use this server</button>
        )}
        <label className="server-details__field">
          <span>Name</span>
          <input
            onBlur={commitName}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitName(); } }}
            placeholder={profile.displayHost}
            value={name}
          />
        </label>
        {error && <p className="settings-error" role="alert">{error}</p>}
        <dl className="server-details__facts">
          <dt>Username</dt><dd>{profile.username}</dd>
          <dt>Certificate</dt><dd>{profile.allowsSelfSigned ? "Self-signed allowed" : "Verified"}</dd>
          <dt>Login gate</dt><dd>{headerCount ? `${headerCount} ${headerCount === 1 ? "header" : "headers"}` : "None"}</dd>
        </dl>
        {details && <ServerAddresses details={details} offlineMode={offlineMode} onChange={setDetails} />}
        <div className="server-details__actions">
          <button className="settings-button" onClick={onSignInAgain} type="button">Change sign-in…</button>
          <button className="settings-button settings-button--danger" onClick={onRemove} type="button">Remove server</button>
        </div>
        <button aria-label="Close" className="server-details__close" onClick={onClose} type="button">Done</button>
      </section>
    </div>
  );
}

function ServerAddresses({ details, offlineMode, onChange }: {
  details: SavedProfileDetails;
  offlineMode: boolean;
  onChange: (details: SavedProfileDetails) => void;
}) {
  const addresses = details.addresses?.length ? details.addresses : [details.server];
  const [newAddress, setNewAddress] = useState("");
  const [editing, setEditing] = useState<{ address: string; value: string }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [networkOnline, setNetworkOnline] = useState(() => navigator.onLine);
  const editField = useRef<HTMLInputElement>(null);
  const canConnect = !offlineMode && networkOnline;

  useEffect(() => { if (editing) editField.current?.focus(); }, [editing?.address]);
  useEffect(() => {
    const update = () => setNetworkOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  async function change(command: string, args: Record<string, unknown>, onSaved?: () => void) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onChange(await invoke<SavedProfileDetails>(command, { profileId: details.id, ...args }));
      onSaved?.();
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "The address couldn't be updated.");
    } finally {
      setBusy(false);
    }
  }

  function save(next: string[], onSaved?: () => void) {
    void change("set_profile_addresses", canConnect ? { addresses: next } : { addresses: next, online: false }, onSaved);
  }

  function move(index: number, direction: -1 | 1) {
    const next = [...addresses];
    const target = index + direction;
    [next[index], next[target]] = [next[target], next[index]];
    save(next);
  }

  return (
    <section aria-labelledby="server-addresses-title" className="server-addresses" aria-busy={busy}>
      <h3 id="server-addresses-title">Addresses</h3>
      <p className="setting-note">Splynt tries the addresses in order. They share this server's sign-in settings.</p>
      <ul className="server-addresses__list">
        {addresses.map((address, index) => (
          <li key={address}>
            {editing?.address === address ? (
              <form className="server-addresses__form" onSubmit={(event) => {
                event.preventDefault();
                save(addresses.map((item) => item === address ? editing.value.trim() : item), () => setEditing(undefined));
              }}>
                <input aria-label="Edit address" disabled={busy} onChange={(event) => setEditing({ address, value: event.target.value })} ref={editField}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") { event.stopPropagation(); setEditing(undefined); setError(undefined); }
                    if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
                  }} value={editing.value} />
                <button className="settings-button" disabled={busy || !editing.value.trim()} type="submit">Save</button>
                <button className="settings-button" disabled={busy} onClick={() => { setEditing(undefined); setError(undefined); }} type="button">Cancel</button>
                {/^http:\/\//i.test(editing.value.trim()) && <small className="setting-note server-addresses__warning">This address uses an unencrypted connection.</small>}
              </form>
            ) : (
              <>
                <button aria-label={`Use ${address}`} className="settings-button server-addresses__address" disabled={busy || !canConnect || address === details.activeAddress}
                  onClick={() => void change("use_profile_address", { address })} type="button">
                  {address}
                </button>
                {address === details.activeAddress && <small>In use</small>}
                {!details.activeAddress && address === details.lastWorkingAddress && <small>Last used</small>}
                <span className="server-addresses__controls">
                  <button aria-label={`Move ${address} up`} disabled={busy || index === 0} onClick={() => move(index, -1)} type="button"><ArrowUp size={15} /></button>
                  <button aria-label={`Move ${address} down`} disabled={busy || index === addresses.length - 1} onClick={() => move(index, 1)} type="button"><ArrowDown size={15} /></button>
                  <button aria-label={`Edit ${address}`} disabled={busy} onClick={() => { setEditing({ address, value: address }); setError(undefined); }} type="button"><Pencil size={15} /></button>
                  <button aria-label={`Remove ${address}`} disabled={busy || addresses.length === 1} onClick={() => save(addresses.filter((item) => item !== address))} type="button"><Trash2 size={15} /></button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="server-addresses__form" onSubmit={(event) => {
        event.preventDefault();
        save([...addresses, newAddress.trim()], () => setNewAddress(""));
      }}>
        <input aria-label="New address" disabled={busy} onChange={(event) => setNewAddress(event.target.value)} placeholder="https://music.example.com" value={newAddress} />
        <button className="settings-button" disabled={busy || !newAddress.trim()} type="submit"><Plus size={15} aria-hidden="true" /> Add address</button>
        {/^http:\/\//i.test(newAddress.trim()) && <small className="setting-note server-addresses__warning">This address uses an unencrypted connection.</small>}
      </form>
      {busy && <p className="setting-note" role="status">Updating addresses…</p>}
      {(error || details.addressWarning) && <p className="settings-error" role="alert">{error || details.addressWarning}</p>}
    </section>
  );
}

function ServerFormDialog({ initial, onClose, onSubmit, title }: {
  initial?: Partial<ServerFormValues>;
  onClose: () => void;
  onSubmit: (request: ConnectRequest) => Promise<void>;
  title: string;
}) {
  const dialogRef = useDialogFocus<HTMLElement>(onClose);
  return (
    <div className="modal-scrim">
      <section aria-labelledby="server-form-title" aria-modal="true" className="desktop-modal server-form-dialog" ref={dialogRef} role="dialog">
        <h2 id="server-form-title">{title}</h2>
        <p className="modal-copy">Splynt checks the server answers before it leaves the current one. Playback pauses and the queue is saved first.</p>
        <ServerForm busyLabel="Switching…" initial={initial} onSubmit={onSubmit} submitLabel={initial?.server ? "Sign in and switch" : "Add and switch"} />
        <button className="server-details__close" onClick={onClose} type="button">Cancel</button>
      </section>
    </div>
  );
}
