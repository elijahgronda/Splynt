import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";

export type AppUpdate = { version: string; notes?: string | null };

function isUpdate(value: unknown): value is AppUpdate {
  return typeof value === "object" && value !== null && typeof (value as AppUpdate).version === "string";
}

/// The host checks GitHub and announces a newer release. This only shows it
/// and asks the host to install it, which closes and reopens the app.
export function useAppUpdate() {
  const [update, setUpdate] = useState<AppUpdate>();
  const [dismissed, setDismissed] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    // The first check can finish before this shell mounts, as when the login
    // screen was up, so ask for what was already found as well as listening.
    Promise.resolve()
      .then(() => invoke<AppUpdate | null>("pending_update"))
      .then((found) => { if (active && isUpdate(found)) setUpdate(found); })
      .catch(() => undefined);
    Promise.resolve()
      .then(() => listen<AppUpdate>("update-available", (event) => {
        if (!isUpdate(event.payload)) return;
        setUpdate(event.payload);
        setDismissed(false);
      }))
      .then((unlisten) => { if (active) dispose = unlisten; else unlisten?.(); })
      .catch(() => undefined);
    return () => { active = false; dispose?.(); };
  }, []);

  const install = useCallback(async () => {
    setInstalling(true);
    setError(undefined);
    try {
      await invoke("install_update");
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "The update could not be installed.");
      setInstalling(false);
    }
  }, []);

  return {
    update: dismissed ? undefined : update,
    installing,
    error,
    install,
    dismiss: () => setDismissed(true),
  };
}
