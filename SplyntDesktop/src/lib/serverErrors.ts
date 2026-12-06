/// Must match `PASSWORD_REJECTED` in `src-tauri/src/subsonic.rs`. It is the
/// one sign-in failure the window reacts to rather than only showing: a saved
/// server whose password was refused opens the form to type it again.
export const PASSWORD_REJECTED = "The server didn't accept this username and password.";

export function isPasswordRejected(reason: unknown) {
  return reason === PASSWORD_REJECTED;
}

export function connectionErrorText(reason: unknown, fallback = "Splynt couldn't connect to that server.") {
  if (typeof reason === "string" && reason.trim()) return reason;
  if (reason instanceof Error && reason.message) return reason.message;
  return fallback;
}
