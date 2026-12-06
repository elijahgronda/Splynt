import { useEffect, useRef, useState } from "react";
import { decodePhoto, readPhoto, writePhoto } from "../lib/wallpaperFiles";

// Match AccentColorChoice in the iOS app.
export const accentColors = {
  Green: "#2be06b",
  Blue: "#76b5ff",
  Violet: "#bc9aff",
  Rose: "#ff92b8",
  Orange: "#ffb36b",
  White: "#eeeeee",
} as const;

export const wallpaperScreens = {
  home: "Home",
  library: "Your Library",
  search: "Search",
} as const;
type WallpaperScreen = keyof typeof wallpaperScreens;
export const wallpaperScreenIds = Object.keys(wallpaperScreens) as WallpaperScreen[];

export type AppearancePreferences = {
  accent: keyof typeof accentColors;
  background: "default" | "photo";
  brightness: number;
  blur: number;
  focalX: number;
  focalY: number;
  screens: WallpaperScreen[];
};

const defaults: AppearancePreferences = {
  accent: "Green",
  background: "default",
  brightness: 60,
  blur: 3,
  focalX: 50,
  focalY: 50,
  screens: wallpaperScreenIds,
};
const storageKey = "splice.appearance.v1";

function readPreferences(): AppearancePreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Partial<AppearancePreferences>;
    const number = (key: "brightness" | "blur" | "focalX" | "focalY", min: number, max: number) => {
      const value = saved[key];
      return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : defaults[key];
    };
    return {
      accent: saved.accent && Object.hasOwn(accentColors, saved.accent) ? saved.accent : defaults.accent,
      background: saved.background === "photo" ? "photo" : "default",
      brightness: number("brightness", 20, 100),
      blur: number("blur", 0, 20),
      focalX: number("focalX", 0, 100),
      focalY: number("focalY", 0, 100),
      screens: Array.isArray(saved.screens) ? wallpaperScreenIds.filter((screen) => saved.screens!.includes(screen)) : defaults.screens,
    };
  } catch {
    return defaults;
  }
}

// Device preferences outlive server switches. Only the photo uses IndexedDB,
// so image bytes never go through localStorage or the server.
export function useAppearance() {
  const [preferences, setPreferences] = useState(readPreferences);
  const [photoUrl, setPhotoUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(true);
  const mounted = useRef(false);
  const photoPending = useRef(true);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    void readPhoto().then(async (photo) => {
      if (!photo || !active) return;
      const url = await decodePhoto(photo);
      if (active) setPhotoUrl(url);
      else URL.revokeObjectURL(url);
    }).catch(() => {
      if (active) setError("Couldn't open the saved background.");
    }).finally(() => {
      if (!active) return;
      photoPending.current = false;
      setBusy(false);
    });
    return () => { active = false; mounted.current = false; };
  }, []);

  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* Changes still apply for this session. */ }
  }, [preferences]);

  function update(patch: Partial<AppearancePreferences>) {
    setPreferences((current) => ({ ...current, ...patch }));
  }

  async function changePhoto(file?: File) {
    if (photoPending.current) return false;
    photoPending.current = true;
    setBusy(true);
    setError(undefined);
    let url: string | undefined;
    try {
      if (file) {
        try {
          url = await decodePhoto(file);
        } catch (reason) {
          if (mounted.current) setError(reason instanceof Error ? reason.message : "Couldn't open that photo.");
          return false;
        }
      }
      if (!mounted.current) return false;
      await writePhoto(file);
      if (mounted.current) {
        setPhotoUrl(url);
        url = undefined;
        update({ focalX: 50, focalY: 50 });
      }
      return true;
    } catch {
      if (mounted.current) setError(file ? "Couldn't save the background. Try again." : "Couldn't remove the background. Try again.");
      return false;
    } finally {
      if (url) URL.revokeObjectURL(url);
      photoPending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function reset() {
    if (photoPending.current) return false;
    const removed = !photoUrl && !error ? true : await changePhoto();
    if (mounted.current) setPreferences(defaults);
    return removed;
  }

  return { preferences, busy, photoUrl, error, update, changePhoto, reset };
}

export type AppearanceController = ReturnType<typeof useAppearance>;
