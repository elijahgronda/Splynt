import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { connectionErrorText, isPasswordRejected } from "../lib/serverErrors";
import type { ConnectedLibrary, ConnectRequest, SavedProfileDetails, SavedProfileSummary } from "../types";
import { Brand } from "./Brand";
import { RemoveServerDialog, SavedServerRow, serverName } from "./SavedServers";
import { ServerForm, type ServerFormValues } from "./ServerForm";

type LoginViewProps = {
  initialError?: string;
  onConnected: (library: ConnectedLibrary) => void;
};

/** Which form is open, and what it was opened for. */
type FormState = { profile?: SavedProfileSummary; initial?: Partial<ServerFormValues>; error?: string };

/// The front door has two forms, as on iOS. With no saved server it is the
/// sign-in form. With saved servers it is Choose a server: one row per
/// server, a click signs in with the saved password, and Add a server sits
/// below the list.
export function LoginView({ initialError, onConnected }: LoginViewProps) {
  const [profiles, setProfiles] = useState<SavedProfileSummary[]>();
  const [form, setForm] = useState<FormState>();
  const [connectingProfile, setConnectingProfile] = useState<string>();
  const [profileToRemove, setProfileToRemove] = useState<SavedProfileSummary>();
  const [error, setError] = useState<string | undefined>(initialError);

  const loadProfiles = useCallback(async () => {
    const saved = await invoke<SavedProfileSummary[]>("list_profiles").catch(() => []);
    const list = Array.isArray(saved) ? saved : [];
    setProfiles(list);
    return list;
  }, []);

  useEffect(() => { void loadProfiles(); }, [loadProfiles]);

  /// A refused password opens the form with the address and username filled
  /// in, the password empty and the reason shown.
  async function openForPassword(profile: SavedProfileSummary) {
    const details = await invoke<SavedProfileDetails>("profile_details", { profileId: profile.id }).catch(() => undefined);
    setError(undefined);
    setForm({
      profile,
      initial: details
        ? { server: details.server, username: details.username, allowsSelfSigned: details.allowsSelfSigned, headers: details.headers }
        : { username: profile.username, server: profile.displayHost },
      error: "The server didn't accept the saved password. Enter it again to sign in.",
    });
  }

  async function connectSaved(profile: SavedProfileSummary) {
    if (connectingProfile) return;
    if (profile.passwordRejected) {
      await openForPassword(profile);
      return;
    }
    setError(undefined);
    setConnectingProfile(profile.id);
    try {
      onConnected(await invoke<ConnectedLibrary>("connect_profile", { profileId: profile.id }));
    } catch (reason) {
      if (isPasswordRejected(reason)) {
        await loadProfiles();
        await openForPassword(profile);
      } else {
        setError(connectionErrorText(reason, `Splynt couldn't reach ${serverName(profile)}.`));
      }
    } finally {
      setConnectingProfile(undefined);
    }
  }

  async function removeSaved(profile: SavedProfileSummary) {
    try {
      await invoke("forget_profile", { profileId: profile.id, deleteFiles: true });
    } catch (reason) {
      setError(connectionErrorText(reason, "That server could not be removed."));
    }
    setProfileToRemove(undefined);
    await loadProfiles();
  }

  async function connect(request: ConnectRequest) {
    const profileId = form?.profile?.id;
    onConnected(await invoke<ConnectedLibrary>("connect_server", profileId ? { request, profileId } : { request }));
  }

  const hasSaved = Boolean(profiles?.length);
  const showsForm = Boolean(form) || (profiles !== undefined && !hasSaved);
  const title = form?.profile
    ? `Sign in to ${serverName(form.profile)}`
    : hasSaved ? "Add a server" : "Connect to your server";

  return (
    <main className="login-page" data-tauri-drag-region>
      <div className="login-page__glow" aria-hidden="true" />
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-card__top">
          {showsForm && hasSaved && (
            <button aria-label="Back to saved servers" className="login-back" onClick={() => setForm(undefined)} type="button">
              <ArrowLeft size={18} />
            </button>
          )}
          <Brand />
        </div>

        {profiles === undefined ? (
          <div className="login-loading"><span className="spinner" aria-hidden="true" /></div>
        ) : showsForm ? (
          <>
            <div className="login-card__intro">
              <h1 id="login-title">{title}</h1>
              <p>Splynt streams from your own Navidrome or Subsonic-compatible library. Nothing leaves your network.</p>
            </div>
            <ServerForm
              initial={form?.initial}
              initialError={form?.error ?? error}
              // Remounted per server, so a prefilled form never keeps the last one's values.
              key={form?.profile?.id ?? "new"}
              onSubmit={connect}
              submitLabel={form?.profile ? "Sign in" : "Connect"}
            />
          </>
        ) : (
          <>
            <div className="login-card__intro">
              <h1 id="login-title">Choose a server</h1>
            </div>
            <div className="saved-servers" aria-label="Saved servers" role="group">
              {profiles.map((profile) => (
                <div className="saved-servers__item" key={profile.id}>
                  <SavedServerRow
                    busy={connectingProfile === profile.id}
                    disabled={Boolean(connectingProfile)}
                    onSelect={() => void connectSaved(profile)}
                    profile={profile}
                  />
                  <button aria-label={`Remove ${serverName(profile)}`} className="saved-servers__remove" onClick={() => setProfileToRemove(profile)} title="Remove server" type="button"><Trash2 size={15} /></button>
                </div>
              ))}
            </div>
            {error && <div className="login-error" role="alert">{error}</div>}
            <button className="login-add-server" disabled={Boolean(connectingProfile)} onClick={() => { setError(undefined); setForm({}); }} type="button">
              <Plus size={17} aria-hidden="true" /> Add a server
            </button>
          </>
        )}
      </section>
      {profileToRemove && (
        <RemoveServerDialog
          onCancel={() => setProfileToRemove(undefined)}
          onConfirm={() => void removeSaved(profileToRemove)}
          profile={profileToRemove}
        />
      )}
    </main>
  );
}
