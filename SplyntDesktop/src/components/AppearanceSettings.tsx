import { Check } from "lucide-react";
import type { CSSProperties } from "react";
import { accentColors, wallpaperScreenIds, wallpaperScreens, type AppearanceController, type AppearancePreferences } from "../hooks/useAppearance";
import { SmoothRange } from "./RangeSlider";

export function AccentSwatches({ appearance }: { appearance: AppearanceController }) {
  return (
    <div className="setting-row appearance-accent">
      <span><strong id="accent-color-label">Accent color</strong></span>
      <div aria-labelledby="accent-color-label" className="appearance-swatches" role="group">
        {(Object.keys(accentColors) as AppearancePreferences["accent"][]).map((accent) => (
          <button aria-label={accent} aria-pressed={appearance.preferences.accent === accent} key={accent}
            onClick={() => appearance.update({ accent })} style={{ "--swatch": accentColors[accent] } as CSSProperties} title={accent} type="button">
            {appearance.preferences.accent === accent && <Check aria-hidden="true" size={16} strokeWidth={3} />}
          </button>
        ))}
      </div>
    </div>
  );
}

export function WallpaperImage({ src, preferences, preview = false }: { src: string; preferences: AppearancePreferences; preview?: boolean }) {
  const { blur, brightness, focalX, focalY } = preferences;
  const radius = preview ? blur * 0.35 : blur;
  return (
    <div aria-hidden={preview ? undefined : true} className={preview ? "wallpaper wallpaper--preview" : "wallpaper"}>
      <img alt={preview ? "Photo preview" : ""} className="wallpaper-image" decoding="async" draggable={false} src={src}
        style={{ "--wallpaper-bleed": `${radius * 2}px`, filter: `blur(${radius}px) brightness(${brightness / 400})`, objectPosition: `${focalX}% ${focalY}%` } as CSSProperties} />
    </div>
  );
}

export function AppBackgroundSetting({ appearance }: { appearance: AppearanceController }) {
  const { preferences, photoUrl, busy, error, changePhoto, update } = appearance;
  return (
    <>
      <label className="setting-row">
        <span><strong>App background</strong></span>
        <select aria-label="App background" onChange={(event) => update({ background: event.currentTarget.value === "photo" ? "photo" : "default" })} value={preferences.background}>
          <option value="default">Default</option>
          <option value="photo">Custom photo</option>
        </select>
      </label>
      {preferences.background === "photo" && (
        <>
          {photoUrl && <WallpaperImage preferences={preferences} preview src={photoUrl} />}
          <div className="settings-actions">
            <label className={`settings-button appearance-photo-picker${busy ? " appearance-photo-picker--busy" : ""}`}>
              {photoUrl ? "Replace photo" : "Choose photo"}
              <input accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void changePhoto(file);
              }} type="file" />
            </label>
            {photoUrl && <button className="settings-button" disabled={busy} onClick={() => void changePhoto()} type="button">Remove photo</button>}
          </div>
          <p className="setting-note">The photo stays on this device.</p>
          {busy && <p className="setting-note" role="status">Working on the background photo…</p>}
          {error && <p className="settings-error" role="alert">{error}</p>}
          {photoUrl && (
            <>
              <label className="setting-row setting-row--slider">
                <span><strong>Brightness</strong><small>{preferences.brightness}%</small></span>
                <SmoothRange aria-label="Background brightness" aria-valuetext={`${preferences.brightness}%`} max={100} min={20} onChange={(brightness) => update({ brightness })} step={1} value={preferences.brightness} />
              </label>
              <label className="setting-row setting-row--slider">
                <span><strong>Blur</strong><small>{preferences.blur}</small></span>
                <SmoothRange aria-label="Background blur" max={20} onChange={(blur) => update({ blur })} step={1} value={preferences.blur} />
              </label>
              <label className="setting-row setting-row--slider">
                <span><strong>Horizontal position</strong></span>
                <SmoothRange aria-label="Horizontal position" max={100} onChange={(focalX) => update({ focalX })} step={1} value={preferences.focalX} />
              </label>
              <label className="setting-row setting-row--slider">
                <span><strong>Vertical position</strong></span>
                <SmoothRange aria-label="Vertical position" max={100} onChange={(focalY) => update({ focalY })} step={1} value={preferences.focalY} />
              </label>
              <fieldset className="appearance-screens">
                <legend>Show on</legend>
                {wallpaperScreenIds.map((screen) => (
                  <label className="setting-row" key={screen}>
                    <span>{wallpaperScreens[screen]}</span>
                    <input checked={preferences.screens.includes(screen)} onChange={(event) => update({
                      screens: event.currentTarget.checked ? [...preferences.screens, screen] : preferences.screens.filter((value) => value !== screen),
                    })} type="checkbox" />
                  </label>
                ))}
              </fieldset>
            </>
          )}
        </>
      )}
    </>
  );
}
