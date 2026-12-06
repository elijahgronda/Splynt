import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, Coffee, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AppearanceController } from "../hooks/useAppearance";
import type { DownloadsController } from "../hooks/useDownloads";
import { offlineCacheDegraded } from "../lib/persistence";
import { maxReplayGainPreampDB, replayGainModes } from "../lib/replayGain";
import {
  audioFormats, effectiveStreamQuality, homeRowLabels, homeRows, lyricsSources, lyricsTextSizes, qualityTiers, tierDetail,
  tierLabel, transcodes, type AudioFormat, type DesktopSettings, type HomeRow, type QualityTier,
} from "../lib/settings";
import type { ConnectedLibrary, ContextPanelMode, LyricsIndexStatus } from "../types";
import { AccentSwatches, AppBackgroundSetting } from "./AppearanceSettings";
import { EqualizerPanel } from "./EqualizerPanel";
import { SmoothRange } from "./RangeSlider";
import { AccountServers, type ServerActions } from "./ServerSettings";

type SettingsViewProps = {
  appearance: AppearanceController;
  downloads: DownloadsController;
  library: ConnectedLibrary;
  lyricsIndex?: LyricsIndexStatus;
  offline: boolean;
  onClearDownloads: () => void;
  onIndexLyrics: () => void;
  onManageDownloads: () => void;
  onOpenPanel: (mode: ContextPanelMode) => void;
  onResetLayout: () => void;
  onResetPreferences: () => void;
  onShowShortcuts: () => void;
  onSleep: (target: number | "endOfTrack" | undefined) => void;
  /** Scrolls to this group on arrival, such as "account" from Switch server. */
  section?: string;
  servers: ServerActions;
  settings: DesktopSettings;
  sleepRemaining?: number | "endOfTrack";
  updateSetting: <K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) => void;
};

/** One control. `terms` are extra words search should find it by. */
type Row = { id: string; terms: string; node: ReactNode };
type Section = { id: string; title?: string; rows: Row[] };
type Group = { id: string; title: string; sections: Section[] };

/// Every word of the query must appear somewhere in the row's text, its
/// section or its group, so "lyrics size" finds Lyrics text size. The same
/// rule as iOS settings search.
function matches(query: string, haystack: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = haystack.toLowerCase();
  return words.every((word) => text.includes(word));
}

/// Settings, in the groups and order of the iOS app: Account and server,
/// Listening, Downloads and offline, Look and feel, Library, About and help.
/// Each control lives in one place. One page, as on Spotify's desktop app,
/// with a search field and links to each group at the top.
export function SettingsView(props: SettingsViewProps) {
  const { appearance, downloads, library, lyricsIndex, offline, settings, updateSetting } = props;
  const [query, setQuery] = useState("");
  const [cache, setCache] = useState({ files: 0, bytes: 0 });
  const [diagnosticsPath, setDiagnosticsPath] = useState<string>();
  const [version, setVersion] = useState<string>();
  const [pendingScrobbles, setPendingScrobbles] = useState(0);
  const [equalizerOpen, setEqualizerOpen] = useState(false);
  const [audioMuseCheck, setAudioMuseCheck] = useState<AudioMuseCheck>({ state: "idle" });
  // Each check bumps this. An answer that arrives after the details changed
  // describes an address that is no longer in the box, so it is dropped.
  const audioMuseRequest = useRef(0);
  const pageRef = useRef<HTMLDivElement>(null);

  const testAudioMuse = async () => {
    const request = ++audioMuseRequest.current;
    setAudioMuseCheck({ state: "checking" });
    try {
      const res = await invoke<{ ok: boolean; hasAiModel: boolean }>("audiomuse_test_connection", {
        config: {
          enabled: settings.audioMuseEnabled,
          address: settings.audioMuseAddress,
          token: settings.audioMuseToken,
          serverName: settings.audioMuseServerName,
          songCount: settings.audioMuseSongCount,
          limitArtists: settings.audioMuseLimitArtists,
          radiusSimilarity: settings.audioMuseRadiusSimilarity,
          allowsSelfSignedCert: settings.audioMuseAllowsSelfSignedCert,
        },
      });
      if (request !== audioMuseRequest.current) return;
      setAudioMuseCheck({ state: "ok", hasAiModel: Boolean(res?.hasAiModel), host: addressHost(settings.audioMuseAddress) });
    } catch (err: unknown) {
      if (request !== audioMuseRequest.current) return;
      setAudioMuseCheck({ state: "error", message: typeof err === "string" ? err : "AudioMuse did not answer." });
    }
  };

  // Before 2026-11-21 nothing checked until Test connection was pressed, and
  // an old "Connected." stayed on screen after the address changed. Now any
  // change to the connection clears the result and checks again once typing
  // stops, so the status always describes what is in the boxes.
  useEffect(() => {
    audioMuseRequest.current += 1;
    if (!settings.audioMuseEnabled || !settings.audioMuseAddress.trim()) {
      setAudioMuseCheck({ state: "idle" });
      return;
    }
    setAudioMuseCheck({ state: "checking" });
    const timer = window.setTimeout(() => void testAudioMuse(), 800);
    return () => window.clearTimeout(timer);
    // testAudioMuse reads the same settings listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.audioMuseEnabled, settings.audioMuseAddress, settings.audioMuseToken, settings.audioMuseServerName, settings.audioMuseAllowsSelfSignedCert]);

  useEffect(() => { void invoke<number>("pending_scrobble_count").then((count) => setPendingScrobbles(count ?? 0)).catch(() => undefined); }, [offline]);
  useEffect(() => { void invoke<string | null>("diagnostics_path").then((path) => setDiagnosticsPath(path ?? undefined)).catch(() => undefined); }, []);
  useEffect(() => { void getVersion().then(setVersion).catch(() => undefined); }, []);
  const refreshCache = () => void invoke<{ files: number; bytes: number }>("cache_stats")
    .then((value) => setCache(value && Number.isFinite(value.files) && Number.isFinite(value.bytes) ? value : { files: 0, bytes: 0 }))
    .catch(() => setCache({ files: 0, bytes: 0 }));
  useEffect(refreshCache, []);

  useEffect(() => {
    if (!props.section) return;
    pageRef.current?.querySelector(`#settings-${props.section}`)?.scrollIntoView?.({ block: "start" });
  }, [props.section]);

  const streamTier = effectiveStreamQuality(settings);
  const eqSummary = !settings.equalizer.enabled ? "Off" : "On";

  const groups: Group[] = [
    {
      id: "account", title: "Account and server", sections: [{
        id: "servers", rows: [{
          id: "servers",
          terms: "server servers address addresses failover priority account switch sign in add name rename remove forget login gate headers self-signed certificate password sign out refresh library version navidrome subsonic scan library scan start scan",
          node: <AccountServers actions={props.servers} library={library} offline={offline} offlineMode={settings.offlineMode} />,
        }],
      }],
    },
    {
      id: "listening", title: "Listening", sections: [
        {
          id: "playback", title: "Playback", rows: [
            { id: "shuffle", terms: "shuffle order random fewer repeats", node: (
              <div className="setting-row setting-row--pickers"><span><strong>Shuffle order</strong><small>{settings.shuffleMode === "fewerRepeats" ? "Plays what hasn't been heard lately first." : "Pure random order."}</small></span><span className="setting-row__controls"><select aria-label="Shuffle order" onChange={(event) => updateSetting("shuffleMode", event.target.value as DesktopSettings["shuffleMode"])} value={settings.shuffleMode}><option value="fewerRepeats">Fewer repeats</option><option value="random">Random</option></select></span></div>
            ) },
            { id: "gapless", terms: "gapless gap silence transition", node: <SettingToggle checked={settings.gapless} label="Gapless playback" hint="Joins a natural transition with no silence between tracks." onChange={(value) => updateSetting("gapless", value)} /> },
            { id: "crossfade", terms: "crossfade fade transition seconds", node: (
              <label className="setting-row setting-row--slider"><span><strong>Crossfade</strong><small>{settings.crossfadeSeconds ? `${settings.crossfadeSeconds} s on natural transitions only` : "Off"}</small></span><SmoothRange aria-label="Crossfade seconds" max={12} min={0} onChange={(value) => updateSetting("crossfadeSeconds", value)} step={1} value={settings.crossfadeSeconds} /></label>
            ) },
            { id: "autoplay", terms: "autoplay similar continue queue ends radio", node: <SettingToggle checked={settings.autoplay} label="Autoplay" hint="Keeps going with similar songs when the queue runs out." onChange={(value) => updateSetting("autoplay", value)} /> },
            { id: "replay-gain", terms: "replaygain volume loudness leveling normalize normalization automatic track album gain", node: (
              <div className="setting-row setting-row--pickers">
                <span><strong>ReplayGain</strong><small>Levels tagged songs by lowering their volume. Automatic uses Album for unshuffled album playback and Track everywhere else.</small></span>
                <span className="setting-row__controls"><select aria-label="ReplayGain" value={settings.replayGain.mode} onChange={(event) => updateSetting("replayGain", { ...settings.replayGain, mode: event.target.value as DesktopSettings["replayGain"]["mode"] })}>
                  {replayGainModes.map((mode) => <option key={mode} value={mode}>{mode === "auto" ? "Automatic" : mode[0].toUpperCase() + mode.slice(1)}</option>)}
                </select></span>
              </div>
            ) },
            ...(settings.replayGain.mode === "off" ? [] : [
              { id: "replay-gain-preamp", terms: "replaygain preamp volume loudness quieter", node: (
                <label className="setting-row setting-row--slider">
                  <span><strong>ReplayGain preamp</strong><small>{settings.replayGain.preampDB > 0 ? "+" : ""}{settings.replayGain.preampDB.toFixed(1)} dB</small></span>
                  <SmoothRange aria-label="ReplayGain preamp" min={-maxReplayGainPreampDB} max={maxReplayGainPreampDB} step={0.5} value={settings.replayGain.preampDB}
                    onChange={(preampDB) => updateSetting("replayGain", { ...settings.replayGain, preampDB })} />
                </label>
              ) },
              { id: "replay-gain-clipping", terms: "replaygain prevent clipping peak distortion", node: <SettingToggle checked={settings.replayGain.preventsClipping} label="Prevent clipping" hint="Uses the tagged peak to reduce volume when a song could clip." onChange={(preventsClipping) => updateSetting("replayGain", { ...settings.replayGain, preventsClipping })} /> },
            ]),
            { id: "sleep", terms: "sleep timer stop minutes end of track song fade", node: (
              <div className="setting-row"><span><strong>Sleep timer</strong><small>{props.sleepRemaining === undefined ? "Off" : props.sleepRemaining === "endOfTrack" ? "Playback stops when this track finishes." : `Playback stops in ${Math.ceil(props.sleepRemaining / 60_000)} min.`}</small></span><span className="setting-row__controls"><select aria-label="Sleep timer" onChange={(event) => {
                const value = event.target.value;
                if (!value) props.onSleep(undefined);
                else if (value === "endOfTrack") props.onSleep("endOfTrack");
                else props.onSleep(Number(value));
              }} value=""><option value="">{props.sleepRemaining === undefined ? "Set…" : "Change…"}</option><option value="endOfTrack">End of track</option>{[5, 10, 15, 30, 45, 60, 90].map((minutes) => <option key={minutes} value={minutes}>{minutes === 60 ? "1 hour" : `${minutes} min`}</option>)}</select>{props.sleepRemaining !== undefined && <button className="settings-button" onClick={() => props.onSleep(undefined)} type="button">Cancel</button>}</span></div>
            ) },
            { id: "background", terms: "background close window tray quit keep playing", node: <SettingToggle checked={settings.keepPlayingInBackground} label="Keep playing when the window closes" hint="Closing hides Splynt to the tray instead of quitting. Quit always stops playback." onChange={(value) => updateSetting("keepPlayingInBackground", value)} /> },
            { id: "devices", terms: "splynt connect devices handoff remote group play everywhere", node: (
              <div className="setting-row"><span><strong>Splynt Connect</strong><small>Hand off playback, control another device, or play on several at once.</small></span><span className="setting-row__controls"><button className="settings-button" onClick={() => props.onOpenPanel("connect")} type="button">Open devices</button></span></div>
            ) },
          ],
        },
        {
          id: "equalizer", title: "Equalizer", rows: [{ id: "equalizer", terms: "equalizer eq bass treble preamp preset bands", node: (
            <div className="settings-disclosure">
              <button aria-expanded={equalizerOpen || Boolean(query)} className="setting-row settings-disclosure__toggle" onClick={() => setEqualizerOpen((open) => !open)} type="button">
                <span><strong>Ten-band equalizer</strong><small>{eqSummary}</small></span>
                <ChevronDown className={equalizerOpen || query ? "is-open" : undefined} size={18} aria-hidden="true" />
              </button>
              {(equalizerOpen || query) && <div className="settings-equalizer"><EqualizerPanel onChange={(value) => updateSetting("equalizer", value)} settings={settings.equalizer} /></div>}
            </div>
          ) }],
        },
        {
          id: "lyrics", title: "Lyrics", rows: [
            { id: "lyrics-source", terms: "lyrics source lrclib server", node: (
              <div className="setting-row setting-row--pickers"><span><strong>Source</strong><small>Auto checks the server first, then LRCLIB when the server has none.</small></span><span className="setting-row__controls"><select aria-label="Lyrics source" onChange={(event) => updateSetting("lyricsSource", event.target.value as DesktopSettings["lyricsSource"])} value={settings.lyricsSource}>{lyricsSources.map((source) => <option key={source} value={source}>{source === "auto" ? "Auto" : source === "server" ? "Music server" : "LRCLIB (public)"}</option>)}</select></span></div>
            ) },
            { id: "lyrics-follow", terms: "lyrics follow playback scroll synced", node: <SettingToggle checked={settings.lyricsAutoScroll} label="Follow playback" hint="Keeps the current line centred while synced lyrics play." onChange={(value) => updateSetting("lyricsAutoScroll", value)} /> },
            { id: "lyrics-word-highlight", terms: "lyrics word highlighting karaoke", node: <SettingToggle checked={settings.lyricsWordHighlight} label="Word Highlighting" hint="Lights each word as it is sung. Timing is estimated when only line timestamps are available." onChange={(value) => updateSetting("lyricsWordHighlight", value)} /> },
            ...(settings.lyricsWordHighlight ? [{ id: "lyrics-highlight-style", terms: "lyrics sung words current word highlight", node: (
              <div className="setting-row setting-row--pickers">
                <span><strong>Highlight</strong></span><span className="setting-row__controls">
                  <select aria-label="Lyrics highlight style" onChange={(event) => updateSetting("lyricsWordHighlightStyle", event.target.value === "currentWord" ? "currentWord" : "sungWords")} value={settings.lyricsWordHighlightStyle}>
                    <option value="sungWords">Sung Words</option>
                    <option value="currentWord">Current Word</option>
                  </select>
                </span>
              </div>
            ) }] : []),
            { id: "lyrics-size", terms: "lyrics text size font", node: (
              <div className="setting-row setting-row--pickers"><span><strong>Text size</strong><small>For the lyrics view.</small></span><span className="setting-row__controls"><select aria-label="Lyrics text size" onChange={(event) => updateSetting("lyricsTextSize", event.target.value as DesktopSettings["lyricsTextSize"])} value={settings.lyricsTextSize}>{lyricsTextSizes.map((size) => <option key={size} value={size}>{size[0].toUpperCase() + size.slice(1)}</option>)}</select></span></div>
            ) },
            { id: "lyrics-index", terms: "lyrics search index rebuild find songs by lyrics", node: (
              <div className="setting-row"><span><strong>Search by lyrics</strong><small>{lyricsIndex ? `${lyricsIndex.searchable.toLocaleString()} songs searchable by a line of their lyrics${lyricsIndex.running && lyricsIndex.total ? `. Checked ${Math.min(lyricsIndex.scanned, lyricsIndex.total).toLocaleString()} of ${lyricsIndex.total.toLocaleString()}.` : lyricsIndex.running ? ". Listing the server's songs." : "."}` : "Search finds songs by a line of their lyrics."}</small></span><span className="setting-row__controls"><button className="settings-button" disabled={lyricsIndex?.running || offline} onClick={props.onIndexLyrics} type="button">{lyricsIndex?.running ? "Indexing…" : "Rebuild index"}</button></span></div>
            ) },
          ],
        },
        {
          id: "quality", title: "Audio quality", rows: [
            { id: "stream-quality", terms: "streaming quality bitrate format transcode", node: <QualityPicker disabled={settings.dataSaver} format={settings.streamFormat} label="Streaming" onFormat={(value) => updateSetting("streamFormat", value)} onTier={(value) => updateSetting("streamQuality", value)} tier={streamTier} /> },
            { id: "download-quality", terms: "download quality bitrate format transcode", node: <QualityPicker format={settings.downloadFormat} label="Downloads" onFormat={(value) => updateSetting("downloadFormat", value)} onTier={(value) => updateSetting("downloadQuality", value)} tier={settings.downloadQuality} /> },
            { id: "data-saver", terms: "data saver low quality bandwidth", node: <SettingToggle checked={settings.dataSaver} label="Data saver" hint="Streams at Low quality until it is turned off." onChange={(value) => updateSetting("dataSaver", value)} /> },
          ],
        },
      ],
    },
    {
      id: "offline", title: "Downloads and offline", sections: [{
        id: "storage", rows: [
          { id: "offline-mode", terms: "offline mode network", node: <SettingToggle checked={settings.offlineMode} label="Offline mode" hint="Makes no network requests. Only downloaded music plays." onChange={(value) => updateSetting("offlineMode", value)} /> },
          { id: "storage", terms: "storage downloads space disk artwork cache clear manage", node: (
            <div className="settings-storage">
              <div className="settings-storage__figures">
                <span><strong>{downloads.items.length.toLocaleString()}</strong><small>{downloads.items.length === 1 ? "song downloaded" : "songs downloaded"}</small></span>
                <span><strong>{formatBytes(downloads.totalBytes)}</strong><small>of downloads</small></span>
                <span><strong>{formatBytes(cache.bytes)}</strong><small>of cached artwork</small></span>
              </div>
              {offlineCacheDegraded() && <p className="setting-note">This library is too large to keep fully browsable offline. Downloads still play.</p>}
              <div className="settings-actions">
                <button className="settings-button" onClick={props.onManageDownloads} type="button">Manage downloads</button>
                {downloads.items.length > 0 && <button className="settings-button" onClick={props.onClearDownloads} type="button">Clear downloads</button>}
                {cache.files > 0 && <button className="settings-button" onClick={() => void invoke("clear_artwork_cache").then(() => setCache({ files: 0, bytes: 0 }))} type="button">Clear artwork cache</button>}
              </div>
            </div>
          ) },
        ],
      }],
    },
    {
      id: "look", title: "Look and feel", sections: [
        { id: "appearance", title: "Appearance", rows: [
          { id: "accent", terms: "accent color theme green blue violet rose orange white", node: <AccentSwatches appearance={appearance} /> },
          { id: "wallpaper", terms: "app background wallpaper custom photo image preview brightness blur position crop show on home library search", node: <AppBackgroundSetting appearance={appearance} /> },
        ] },
        { id: "home", title: "Home", rows: [{ id: "home-shelves", terms: "home shelves rows order hide show", node: (
          <>
            <p className="setting-note">Choose the shelves Home shows and their order.</p>
            <ul className="row-order">{settings.homeRowOrder.map((row, index) => {
              const hidden = settings.hiddenHomeRows.includes(row);
              return <li key={row}>
                <label><input checked={!hidden} onChange={() => updateSetting("hiddenHomeRows", hidden ? settings.hiddenHomeRows.filter((item) => item !== row) : [...settings.hiddenHomeRows, row])} type="checkbox" /><span>{homeRowLabels[row]}</span></label>
                <span>
                  <button aria-label={`Move ${homeRowLabels[row]} up`} disabled={index === 0} onClick={() => updateSetting("homeRowOrder", swapRows(settings.homeRowOrder, index, index - 1))} type="button">↑</button>
                  <button aria-label={`Move ${homeRowLabels[row]} down`} disabled={index === settings.homeRowOrder.length - 1} onClick={() => updateSetting("homeRowOrder", swapRows(settings.homeRowOrder, index, index + 1))} type="button">↓</button>
                </span>
              </li>;
            })}</ul>
            <div className="settings-actions"><button className="settings-button" onClick={() => { updateSetting("homeRowOrder", [...homeRows]); updateSetting("hiddenHomeRows", []); }} type="button">Reset shelves</button></div>
          </>
        ) }] },
        { id: "lists", title: "Song lists", rows: [
          { id: "track-quality", terms: "audio quality bitrate format column track list", node: <SettingToggle checked={settings.showTrackQuality} label="Show audio quality" hint="Adds a column with each song's bitrate and format." onChange={(value) => updateSetting("showTrackQuality", value)} /> },
        ] },
        { id: "window", title: "Window", rows: [
          { id: "layout", terms: "layout width panel sidebar reset", node: (
            <div className="setting-row"><span><strong>Panel widths</strong><small>Puts Your Library and the side panel back to their default widths.</small></span><span className="setting-row__controls"><button className="settings-button" onClick={props.onResetLayout} type="button">Reset layout</button></span></div>
          ) },
        ] },
      ],
    },
    {
      id: "library", title: "Library", sections: [{
        id: "content", rows: [
          { id: "explicit", terms: "explicit hide content filter", node: <SettingToggle checked={settings.hideExplicitContent} label="Hide explicit content" hint="Leaves explicit songs out of browsing. Downloads are never hidden." onChange={(value) => updateSetting("hideExplicitContent", value)} /> },
          { id: "external", terms: "external playlists provider hide", node: <SettingToggle checked={settings.hideExternalPlaylists} label="Hide external playlists" hint="Leaves out playlists that come from a connected provider rather than the server." onChange={(value) => updateSetting("hideExternalPlaylists", value)} /> },
        ],
      }],
    },
    {
      id: "audiomuse", title: "AudioMuse", sections: [
        {
          id: "connection", title: "Connection", rows: [
            { id: "audiomuse-enabled", terms: "audiomuse enable ai journey prompt", node: <SettingToggle checked={settings.audioMuseEnabled} label="Enable AudioMuse" hint="Build playlists from prompts and song journeys using an AudioMuse server." onChange={(value) => updateSetting("audioMuseEnabled", value)} /> },
            { id: "audiomuse-status", terms: "audiomuse test connection reachability check status connected", node: (
              <AudioMuseStatusRow
                address={settings.audioMuseAddress}
                check={audioMuseCheck}
                enabled={settings.audioMuseEnabled}
                onTest={() => void testAudioMuse()}
              />
            ) },
            { id: "audiomuse-address", terms: "audiomuse url address host server", node: (
              <div className="setting-row"><span><strong>Server address</strong><small>AudioMuse web-app address, including port or proxy prefix.</small></span><span className="setting-row__controls"><input aria-label="AudioMuse server address" className="settings-input" onChange={(e) => updateSetting("audioMuseAddress", e.target.value)} placeholder="https://audiomuse.example.com" spellCheck={false} type="url" value={settings.audioMuseAddress} /></span></div>
            ) },
            { id: "audiomuse-token", terms: "audiomuse api token key password", node: (
              <div className="setting-row"><span><strong>API token</strong><small>Bearer token for AudioMuse requests, if required.</small></span><span className="setting-row__controls"><input aria-label="AudioMuse API token" className="settings-input" onChange={(e) => updateSetting("audioMuseToken", e.target.value)} placeholder="Token" spellCheck={false} type="password" value={settings.audioMuseToken} /></span></div>
            ) },
            { id: "audiomuse-server-name", terms: "audiomuse music server name navidrome", node: (
              <div className="setting-row"><span><strong>Music server</strong><small>Name in AudioMuse. Leave blank for default.</small></span><span className="setting-row__controls"><input aria-label="AudioMuse music server name" className="settings-input" onChange={(e) => updateSetting("audioMuseServerName", e.target.value)} placeholder="Default" spellCheck={false} type="text" value={settings.audioMuseServerName} /></span></div>
            ) },
            { id: "audiomuse-self-signed", terms: "audiomuse certificate ssl self-signed tls", node: <SettingToggle checked={settings.audioMuseAllowsSelfSignedCert} label="Allow self-signed certificate" hint="Accept unverified TLS certificates from private servers." onChange={(value) => updateSetting("audioMuseAllowsSelfSignedCert", value)} /> },
          ],
        },
        {
          id: "audiomuse-defaults", title: "Playlist defaults", rows: [
            { id: "audiomuse-song-count", terms: "audiomuse number of songs count length", node: (
              <div className="setting-row setting-row--pickers">
                <span><strong>Number of songs</strong><small>Default playlist size for generated mixes and journeys.</small></span>
                <span className="setting-row__controls">
                  <select aria-label="Number of songs" onChange={(e) => updateSetting("audioMuseSongCount", Number(e.target.value))} value={settings.audioMuseSongCount}>
                    {[10, 15, 20, 25, 30, 40, 50, 75, 100].map((n) => <option key={n} value={n}>{n} songs</option>)}
                  </select>
                </span>
              </div>
            ) },
            { id: "audiomuse-limit-artists", terms: "audiomuse limit songs per artist diversity", node: <SettingToggle checked={settings.audioMuseLimitArtists} label="Limit songs per artist" hint="Avoid consecutive tracks from the same artist in similar mixes." onChange={(value) => updateSetting("audioMuseLimitArtists", value)} /> },
            { id: "audiomuse-radius", terms: "audiomuse radius similarity trajectory sequence", node: <SettingToggle checked={settings.audioMuseRadiusSimilarity} label="Radius similarity" hint="Build a gradual sequence of acoustically related songs." onChange={(value) => updateSetting("audioMuseRadiusSimilarity", value)} /> },
          ],
        },
      ],
    },
    {
      id: "about", title: "About and help", sections: [{
        id: "about", rows: [
          { id: "version", terms: "version about splynt", node: (
            <div className="setting-row"><span><strong>Version</strong><small>Splynt {version ?? "desktop"}</small></span></div>
          ) },
          ...(pendingScrobbles > 0 ? [{
            id: "pending-scrobbles", terms: "plays waiting to sync pending scrobbles offline", node: (
              <div className="setting-row"><span><strong>Plays waiting to sync</strong><small>{pendingScrobbles.toLocaleString()} — sent when your server is reachable</small></span></div>
            ),
          }] : []),
          { id: "shortcuts", terms: "keyboard shortcuts keys hotkeys", node: (
            <div className="setting-row"><span><strong>Keyboard shortcuts</strong><small>Also opens with Ctrl /.</small></span><span className="setting-row__controls"><button className="settings-button" onClick={props.onShowShortcuts} type="button">Show shortcuts</button></span></div>
          ) },
          { id: "diagnostics", terms: "diagnostics log debug crash troubleshooting", node: (
            <div className="setting-row"><span><strong>Diagnostics log</strong><small>Launches, failures and crashes, kept on this computer. Nothing is sent anywhere.</small></span><span className="setting-row__controls"><button className="settings-button" disabled={!diagnosticsPath} onClick={() => void invoke("reveal_diagnostics").catch(() => undefined)} type="button">Show log</button></span></div>
          ) },
          { id: "reset", terms: "reset defaults preferences all settings", node: (
            <div className="setting-row"><span><strong>Reset all settings</strong><small>Restores every preference on this page. Servers, downloads and the queue stay.</small></span><span className="setting-row__controls"><button className="settings-button settings-button--danger" disabled={appearance.busy} onClick={props.onResetPreferences} type="button">Reset</button></span></div>
          ) },
        ],
      }],
    },
  ];

  const visible = !query.trim() ? groups : groups
    .map((group) => ({
      ...group,
      sections: group.sections
        .map((section) => ({
          ...section,
          rows: section.rows.filter((row) => matches(query, `${group.title} ${section.title ?? ""} ${row.id.replace(/-/g, " ")} ${row.terms}`)),
        }))
        .filter((section) => section.rows.length),
    }))
    .filter((group) => group.sections.length);

  return (
    <div className="settings-page" ref={pageRef}>
      <header className="settings-page__header">
        <h1>Settings</h1>
        <label className="settings-search">
          <Search size={16} aria-hidden="true" />
          <input aria-label="Search settings" onChange={(event) => setQuery(event.target.value)} placeholder="Search settings" spellCheck={false} type="search" value={query} />
          {query && <button aria-label="Clear search" onClick={() => setQuery("")} type="button"><X size={15} /></button>}
        </label>
        {!query && (
          <nav aria-label="Settings sections" className="settings-jump">
            {groups.map((group) => (
              <button key={group.id} onClick={() => pageRef.current?.querySelector(`#settings-${group.id}`)?.scrollIntoView?.({ behavior: "smooth", block: "start" })} type="button">{group.title}</button>
            ))}
          </nav>
        )}
      </header>

      {visible.map((group) => (
        <section aria-labelledby={`settings-${group.id}-title`} className="settings-group" id={`settings-${group.id}`} key={group.id}>
          <h2 id={`settings-${group.id}-title`}>{group.title}</h2>
          {group.sections.map((section) => (
            <div className="settings-section" key={section.id}>
              {section.title && <h3>{section.title}</h3>}
              {section.rows.map((row) => <div className="settings-section__row" key={row.id}>{row.node}</div>)}
            </div>
          ))}
        </section>
      ))}
      {!visible.length && <p className="settings-empty">No settings match "{query}".</p>}

      {!query && (
        <footer className="settings-support">
          {/* No supporting copy. Anything framing this as "Splynt is free" would
              be a pricing claim, and the iOS app is not committed to being free
              once it reaches the App Store. The link stands on its own. */}
          <button onClick={() => void invoke("open_support_page").catch(() => undefined)} type="button">
            <Coffee size={15} /> Buy me a coffee
          </button>
        </footer>
      )}
    </div>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1_000_000) return `${Math.max(0, bytes / 1_000).toFixed(0)} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

function swapRows(order: HomeRow[], from: number, to: number) {
  const next = [...order];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

type AudioMuseCheck =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; hasAiModel: boolean; host: string }
  | { state: "error"; message: string };

function addressHost(address: string) {
  try { return new URL(address.trim()).host || address.trim(); } catch { return address.trim(); }
}

// One line that says whether AudioMuse answered, in words and colour, so a
// setup attempt never ends on grey hint text that looks like a description.
function AudioMuseStatusRow({ address, check, enabled, onTest }: { address: string; check: AudioMuseCheck; enabled: boolean; onTest: () => void }) {
  const hasAddress = address.trim().length > 0;
  let tone: "idle" | "checking" | "ok" | "error" = "idle";
  let title = "Not connected.";
  let detail = enabled ? "Enter the server address below." : "Turn on AudioMuse to connect.";
  if (check.state === "checking") {
    tone = "checking"; title = "Checking…"; detail = `Asking ${addressHost(address)}.`;
  } else if (check.state === "ok") {
    tone = "ok"; title = "Connected.";
    detail = check.hasAiModel
      ? `${check.host} answered, and its AI model is set up.`
      : `${check.host} answered. It has no AI model, so Describe uses Text Search.`;
  } else if (check.state === "error") {
    tone = "error"; title = "Not connected."; detail = check.message;
  } else if (hasAddress && !enabled) {
    detail = "AudioMuse is off. Turn it on to connect.";
  }
  return (
    <div className="setting-row audiomuse-status">
      <span aria-live="polite" role="status">
        <strong className={`audiomuse-status__title audiomuse-status__title--${tone}`}>
          <span aria-hidden="true" className="audiomuse-status__dot" />
          {title}
        </strong>
        <small>{detail}</small>
      </span>
      <span className="setting-row__controls">
        <button className="settings-button" disabled={check.state === "checking" || !hasAddress} onClick={onTest} type="button">
          Test connection
        </button>
      </span>
    </div>
  );
}

function SettingToggle({ checked, hint, label, onChange }: { checked: boolean; hint: string; label: string; onChange: (value: boolean) => void }) {
  return <label className="setting-row"><span><strong>{label}</strong><small>{hint}</small></span><input checked={checked} onChange={(event) => onChange(event.target.checked)} type="checkbox" /></label>;
}

function QualityPicker({ disabled, format, label, onFormat, onTier, tier }: { disabled?: boolean; format: AudioFormat; label: string; onFormat: (value: AudioFormat) => void; onTier: (value: QualityTier) => void; tier: QualityTier }) {
  return (
    <div className="setting-row setting-row--pickers">
      <span><strong>{label}</strong><small>{tierDetail(tier)}{transcodes(tier) ? ` · ${format.toUpperCase()}` : " · no transcode"}</small></span>
      <span className="setting-row__controls">
        <select aria-label={`${label} quality`} disabled={disabled} onChange={(event) => onTier(Number(event.target.value) as QualityTier)} value={tier}>
          {qualityTiers.map((value) => <option key={value} value={value}>{tierLabel(value)}</option>)}
        </select>
        <select aria-label={`${label} format`} disabled={disabled || !transcodes(tier)} onChange={(event) => onFormat(event.target.value as AudioFormat)} value={format}>
          {audioFormats.map((value) => <option key={value} value={value}>{value.toUpperCase()}</option>)}
        </select>
      </span>
    </div>
  );
}
