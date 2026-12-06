import { ChevronDown, Eye, EyeOff, Globe2, LockKeyhole, LockOpen, Plus, Server, UserRound, X } from "lucide-react";
import { FormEvent, useState } from "react";
import type { ConnectRequest, RequestHeader } from "../types";

export type ServerFormValues = {
  server: string;
  username: string;
  allowsSelfSigned: boolean;
  headers: RequestHeader[];
};

type ServerFormProps = {
  initial?: Partial<ServerFormValues>;
  initialError?: string;
  submitLabel: string;
  busyLabel?: string;
  /** Resolves when the server accepted the login. Rejects with the message to show. */
  onSubmit: (request: ConnectRequest) => Promise<void>;
  disabled?: boolean;
};

function errorText(reason: unknown) {
  if (typeof reason === "string" && reason.trim()) return reason;
  if (reason instanceof Error && reason.message) return reason.message;
  return "Splynt couldn't connect to that server.";
}

/// The sign-in form, the same on the front door and in Settings, Add server.
/// Address, username and password, then Advanced for the self-signed
/// certificate and a login gate's headers, as on iOS. Every server is saved,
/// so there is no "keep me signed in": Sign out keeps it and only Remove
/// server forgets it.
export function ServerForm({ initial, initialError, submitLabel, busyLabel = "Connecting…", onSubmit, disabled }: ServerFormProps) {
  const [server, setServer] = useState(initial?.server ?? "");
  const [username, setUsername] = useState(initial?.username ?? "");
  const [password, setPassword] = useState("");
  const [showsPassword, setShowsPassword] = useState(false);
  const [allowsSelfSigned, setAllowsSelfSigned] = useState(initial?.allowsSelfSigned ?? false);
  const [headers, setHeaders] = useState<RequestHeader[]>(initial?.headers ?? []);
  // Open on arrival when the saved server already uses something in it, so
  // nothing that affects the sign-in is hidden.
  const [showsAdvanced, setShowsAdvanced] = useState(Boolean(initial?.allowsSelfSigned || initial?.headers?.length));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);

  const prefilled = Boolean(initial?.server && initial?.username);
  const canSubmit = Boolean(server.trim() && username.trim() && password) && !busy && !disabled;
  // Warned before submitting, because after a failure the password has
  // already crossed the network unencrypted.
  const plaintext = server.trim().toLowerCase().startsWith("http://");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setError(undefined);
    setBusy(true);
    try {
      await onSubmit({
        server: server.trim(),
        username: username.trim(),
        password,
        allowsSelfSigned,
        rememberMe: true,
        headers: headers
          .map((header) => ({ name: header.name.trim(), value: header.value.trim() }))
          .filter((header) => header.name),
      });
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  const updateHeader = (index: number, patch: Partial<RequestHeader>) =>
    setHeaders((items) => items.map((item, position) => position === index ? { ...item, ...patch } : item));

  return (
    <form className="server-form" onSubmit={submit}>
      <label className="login-field">
        <span>Server address</span>
        <span className="login-field__control">
          <Globe2 size={18} aria-hidden="true" />
          <input
            autoCapitalize="none"
            autoComplete="url"
            autoCorrect="off"
            autoFocus={!prefilled}
            inputMode="url"
            onChange={(event) => setServer(event.target.value)}
            placeholder="music.example.com"
            spellCheck={false}
            type="text"
            value={server}
          />
        </span>
      </label>

      <label className="login-field">
        <span>Username</span>
        <span className="login-field__control">
          <UserRound size={18} aria-hidden="true" />
          <input
            autoCapitalize="none"
            autoComplete="username"
            onChange={(event) => setUsername(event.target.value)}
            spellCheck={false}
            value={username}
          />
        </span>
      </label>

      <label className="login-field">
        <span>Password</span>
        <span className="login-field__control">
          <LockKeyhole size={18} aria-hidden="true" />
          <input
            autoComplete="current-password"
            autoFocus={prefilled}
            onChange={(event) => setPassword(event.target.value)}
            type={showsPassword ? "text" : "password"}
            value={password}
          />
          <button
            aria-label={showsPassword ? "Hide password" : "Show password"}
            className="field-icon-button"
            onClick={() => setShowsPassword((visible) => !visible)}
            type="button"
          >
            {showsPassword ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </span>
      </label>

      {plaintext && (
        <p className="server-form__warning">
          <LockOpen size={14} aria-hidden="true" />
          This address isn't encrypted, so the username and password travel in the clear. Fine on a home network you trust, not over the internet.
        </p>
      )}

      <div className="server-form__advanced">
        <button
          aria-expanded={showsAdvanced}
          className="server-form__disclosure"
          onClick={() => setShowsAdvanced((open) => !open)}
          type="button"
        >
          Advanced
          <ChevronDown className={showsAdvanced ? "is-open" : undefined} size={16} aria-hidden="true" />
        </button>
        {showsAdvanced && (
          <div className="server-form__advanced-body">
            <label className="check-row">
              <input checked={allowsSelfSigned} onChange={(event) => setAllowsSelfSigned(event.target.checked)} type="checkbox" />
              <span>
                Allow self-signed certificate
                <small>For local HTTPS without a public certificate authority.</small>
              </span>
            </label>
            <div className="server-form__headers">
              <strong>Custom request headers</strong>
              <small>Add these only when a login gate in front of the server asks for them.</small>
              {headers.map((header, index) => (
                <div className="server-form__header" key={index}>
                  <input aria-label="Header name" autoCapitalize="none" onChange={(event) => updateHeader(index, { name: event.target.value })} placeholder="Header name" spellCheck={false} value={header.name} />
                  <input aria-label="Header value" autoCapitalize="none" onChange={(event) => updateHeader(index, { value: event.target.value })} placeholder="Value" spellCheck={false} type="password" value={header.value} />
                  <button aria-label="Remove header" className="field-icon-button" onClick={() => setHeaders((items) => items.filter((_, position) => position !== index))} type="button"><X size={15} /></button>
                </div>
              ))}
              <button className="server-form__add-header" onClick={() => setHeaders((items) => [...items, { name: "", value: "" }])} type="button">
                <Plus size={15} aria-hidden="true" /> Add header
              </button>
            </div>
          </div>
        )}
      </div>

      {error && <div className="login-error" role="alert">{error}</div>}

      <button className="login-submit" disabled={!canSubmit} type="submit">
        {busy ? <span className="spinner" aria-hidden="true" /> : <Server size={18} aria-hidden="true" />}
        {busy ? busyLabel : submitLabel}
      </button>
      <p className="privacy-note"><LockKeyhole size={13} aria-hidden="true" /> Credentials are stored only on this computer.</p>
    </form>
  );
}
