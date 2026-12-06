use crate::connect::SplyntConnectState;
use crate::lyrics_index::{
    is_native, LyricsIndex, LyricsIndexState, LyricsIndexStatus, LyricsMatch, LyricsOrigin,
};
use crate::lyrics_timing::{estimate_words, parse_lrc, structured_lyrics};
use crate::models::{
    AlbumDetail, AlbumList, AlbumSummary, ArtistCredit, ArtistDetail, ConnectRequest,
    ConnectedLibrary, Envelope, GenreEntry, GenreShelf, HomeOverview, LibraryOverview,
    ListeningSnapshot, LyricsLine, LyricsResult, PlayQueueSnapshot, PlayedSong, PlaylistDetail,
    RadioResult, ReplayGain, RequestHeader, SearchResults, ServerInfo, ServerPlay, SongSummary,
    SubsonicScanStatus,
};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, Response, StatusCode},
    routing::get,
    Router,
};
use futures_util::{stream, StreamExt};
use rand::{distributions::Alphanumeric, Rng};
use reqwest::{header, Client, Url};
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    path::{Path as FilePath, PathBuf},
    sync::{atomic::Ordering, Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;

const API_VERSION: &str = "1.16.1";
const CLIENT_NAME: &str = "splynt-desktop";
const KEYRING_SERVICE: &str = "com.splice.desktop";
const KEYRING_ACCOUNT: &str = "active-server";
const MAX_QUEUED_SCROBBLES: usize = 2000;
const SONG_CATALOGUE_PAGE_SIZE: usize = 500;
const SONG_CATALOGUE_LIMIT: usize = 200_000;
const PLAYLIST_SUGGESTION_LIMIT: usize = 30;
const MAX_PLAYLIST_COVER_BYTES: usize = 10 * 1024 * 1024;
const UNREADABLE_COVER: &str = "Choose a readable image file.";
const ADDRESS_TIMEOUT: Duration = Duration::from_secs(2);
const ADDRESS_WALK_LIMIT: Duration = Duration::from_secs(5);
static SCROBBLE_QUEUE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingScrobble {
    pub(crate) track_id: String,
    pub(crate) played_at: i64,
}
/// The one error a saved server's row reacts to. `connect_profile` compares
/// against it to mark the row "Password didn't work", so it is a constant
/// rather than a string written out twice.
const PASSWORD_REJECTED: &str = "The server didn't accept this username and password.";

#[derive(Clone)]
struct SongCatalogue {
    songs: Arc<Vec<SongSummary>>,
    complete: bool,
}

#[derive(Clone)]
pub(crate) struct ServerSession {
    client: Client,
    /// The original profile URL keys local files and the Connect account.
    identity_url: Url,
    addresses: Arc<SessionAddresses>,
    username: String,
    token: String,
    salt: String,
    /// Held in memory only, for Navidrome's native API, which signs in with
    /// the password rather than a Subsonic token. Never logged or persisted
    /// from here; the keyring already holds it for a remembered profile.
    password: String,
    song_catalogue: Arc<tokio::sync::Mutex<Option<(Instant, SongCatalogue)>>>,
    playlist_edits: Arc<tokio::sync::Mutex<()>>,
    playlist_cover_issue: Option<String>,
}

struct SessionAddresses {
    selection: Mutex<AddressSelection>,
    walk: tokio::sync::Mutex<()>,
    profile_id: Option<String>,
    prefs: PlaybackPrefsState,
}

struct AddressSelection {
    active: Url,
    configured: Vec<Url>,
    revision: u64,
}

#[derive(Default)]
pub(crate) struct SessionState(pub(crate) Mutex<Option<ServerSession>>);

pub(crate) struct MediaProxyState {
    base_url: String,
    token: String,
}

/// Transcode policy and the offline switch, owned by the host because the host
/// is what builds the upstream request.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaybackPrefs {
    #[serde(default)]
    stream_bit_rate: u32,
    #[serde(default)]
    stream_format: Option<String>,
    #[serde(default)]
    download_bit_rate: u32,
    #[serde(default)]
    download_format: Option<String>,
    #[serde(default)]
    offline_mode: bool,
}

#[derive(Clone, Default)]
pub(crate) struct PlaybackPrefsState(pub(crate) Arc<Mutex<PlaybackPrefs>>);

impl PlaybackPrefsState {
    fn snapshot(&self) -> PlaybackPrefs {
        self.0.lock().map(|value| value.clone()).unwrap_or_default()
    }
}

/// Only the codecs a Subsonic server is asked to produce. Anything else is
/// dropped rather than forwarded, so a bad value cannot silently yield no audio.
fn sanitized_format(value: &Option<String>) -> Option<&str> {
    match value.as_deref() {
        Some(format @ ("mp3" | "aac" | "opus" | "wav")) => Some(format),
        _ => None,
    }
}

#[derive(Default)]
pub(crate) struct DownloadState {
    manifest_lock: tokio::sync::Mutex<()>,
    cancelled: Mutex<HashSet<String>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadItem {
    song: SongSummary,
    bytes: u64,
    downloaded_at: u64,
    file_name: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadManifest {
    version: u32,
    #[serde(default)]
    items: Vec<DownloadItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    id: String,
    received: u64,
    total: Option<u64>,
    status: &'static str,
    message: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CacheStats {
    files: u64,
    bytes: u64,
}

#[derive(Clone)]
struct MediaRouterState {
    app: tauri::AppHandle,
    token: String,
}

#[derive(Deserialize)]
struct MediaQuery {
    id: String,
    token: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedCredentials {
    server: String,
    username: String,
    password: String,
    allows_self_signed: bool,
    #[serde(default)]
    headers: Vec<RequestHeader>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    addresses: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_working_address: Option<String>,
}

impl SavedCredentials {
    fn address_list(&self) -> Vec<Url> {
        let mut seen = HashSet::new();
        let addresses: Vec<_> = self
            .addresses
            .iter()
            .filter_map(|address| normalize_base_url(address).ok())
            .filter(|address| seen.insert(address.clone()))
            .collect();
        if addresses.is_empty() {
            return normalize_base_url(&self.server).into_iter().collect();
        }
        addresses
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CredentialStore {
    active_profile_id: Option<String>,
    #[serde(default)]
    profiles: Vec<SavedProfile>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedProfile {
    id: String,
    credentials: SavedCredentials,
    /// What the listener calls this server. None shows the address.
    #[serde(default)]
    name: Option<String>,
    /// The server refused the saved password the last time it was tried.
    #[serde(default)]
    password_rejected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedProfileSummary {
    id: String,
    name: Option<String>,
    display_host: String,
    username: String,
    allows_self_signed: bool,
    is_active: bool,
    password_rejected: bool,
}

/// Everything the sign-in form needs to edit a saved server, except the
/// password, which never goes back to the window.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedProfileDetails {
    id: String,
    name: Option<String>,
    server: String,
    username: String,
    allows_self_signed: bool,
    headers: Vec<RequestHeader>,
    addresses: Vec<String>,
    active_address: Option<String>,
    last_working_address: Option<String>,
    address_warning: Option<String>,
}

#[tauri::command]
pub(crate) async fn connect_server(
    request: ConnectRequest,
    profile_id: Option<String>,
    state: tauri::State<'_, SessionState>,
    connect_state: tauri::State<'_, SplyntConnectState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<ConnectedLibrary, String> {
    let remember_me = request.remember_me;
    let mut saved = request_credentials(request, profile_id.as_deref()).await?;
    let id = self::profile_id(&saved);
    let (session, library) = open_session(&saved, &prefs, remember_me.then(|| id.clone())).await?;
    saved.last_working_address = session.working_address();
    activate_session(session, &state)?;
    let _ = connect_state.configure(&saved.server, &saved.username, &saved.password, &id);
    if remember_me {
        // The valid login remains active even if this platform's secure store
        // is temporarily unavailable.
        let _ = tauri::async_runtime::spawn_blocking(move || save_profile(saved)).await;
    } else {
        let _ = tauri::async_runtime::spawn_blocking(clear_active_profile).await;
    }
    Ok(library)
}

fn activate_session(
    session: ServerSession,
    state: &tauri::State<'_, SessionState>,
) -> Result<(), String> {
    *state
        .0
        .lock()
        .map_err(|_| "The desktop session could not be opened.".to_string())? = Some(session);
    Ok(())
}

/// Request headers as reqwest wants them. A bad name or value is the
/// listener's typo, so the message names the header rather than failing on
/// the first request.
fn header_map(headers: &[RequestHeader]) -> Result<header::HeaderMap, String> {
    let mut map = header::HeaderMap::new();
    for entry in headers {
        let name = entry.name.trim();
        if name.is_empty() {
            continue;
        }
        let key = header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| format!("\"{name}\" isn't a valid header name."))?;
        let value = header::HeaderValue::from_str(entry.value.trim())
            .map_err(|_| format!("The value for {name} has characters a header can't carry."))?;
        map.insert(key, value);
    }
    Ok(map)
}

/// Signs in and reads the first page of albums without touching the live
/// session, so a server can be checked before anything is switched.
async fn open_session(
    saved: &SavedCredentials,
    prefs: &PlaybackPrefsState,
    profile_id: Option<String>,
) -> Result<(ServerSession, ConnectedLibrary), String> {
    let identity_url = normalize_base_url(&saved.server)?;
    let addresses = saved.address_list();
    let first = addresses
        .first()
        .cloned()
        .ok_or("Enter your server address.")?;
    let mut session = make_session(
        saved,
        identity_url,
        first.clone(),
        addresses,
        prefs,
        profile_id,
    )?;
    let (base, ping) = if session.has_alternatives() {
        let remembered = saved
            .last_working_address
            .as_deref()
            .and_then(|url| normalize_base_url(url).ok());
        let mut ordered = session.configured_addresses();
        if let Some(index) = ordered
            .iter()
            .position(|url| Some(url) == remembered.as_ref())
        {
            ordered[..=index].rotate_right(1);
        }
        session
            .walk_addresses(&ordered, None, ADDRESS_WALK_LIMIT)
            .await?
    } else {
        let ping = api_request(&session, &first, "ping.view", &[], Duration::from_secs(30)).await?;
        (first, ping)
    };
    ensure_ok(&ping)?;
    session.select_address(&base);
    let album_response = session_request(
        &session,
        "getAlbumList2.view",
        &[("type", "newest"), ("size", "50")],
    )
    .await?;
    let albums = album_response
        .response
        .album_list2
        .map(|list| list.album)
        .unwrap_or_default();
    // The webview needs the support check before the click opens the picker.
    let playlist_cover_issue = playlist_cover_issue(
        ping.response.server_type.as_deref(),
        ping.response
            .server_version
            .as_deref()
            .or(ping.response.version.as_deref()),
    );
    session.playlist_cover_issue = playlist_cover_issue.clone();
    let server = ServerInfo {
        display_host: display_host(&session.identity_url),
        username: saved.username.clone(),
        server_type: ping.response.server_type,
        server_version: ping.response.server_version,
        api_version: ping.response.version,
        playlist_cover_issue,
    };
    Ok((session, ConnectedLibrary { server, albums }))
}

fn make_session(
    saved: &SavedCredentials,
    identity_url: Url,
    active: Url,
    configured: Vec<Url>,
    prefs: &PlaybackPrefsState,
    profile_id: Option<String>,
) -> Result<ServerSession, String> {
    let client = Client::builder()
        .danger_accept_invalid_certs(saved.allows_self_signed)
        .default_headers(header_map(&saved.headers)?)
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|error| format!("Could not create a secure connection: {error}"))?;
    let salt: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(16)
        .map(char::from)
        .collect();
    let token = format!("{:x}", md5::compute(format!("{}{}", saved.password, salt)));
    Ok(ServerSession {
        client,
        identity_url,
        username: saved.username.clone(),
        token,
        salt,
        password: saved.password.clone(),
        addresses: Arc::new(SessionAddresses {
            selection: Mutex::new(AddressSelection {
                active,
                configured,
                revision: 0,
            }),
            walk: tokio::sync::Mutex::new(()),
            profile_id,
            prefs: prefs.clone(),
        }),
        song_catalogue: Arc::default(),
        playlist_edits: Arc::default(),
        playlist_cover_issue: None,
    })
}

#[tauri::command]
pub(crate) async fn restore_session(
    state: tauri::State<'_, SessionState>,
    connect_state: tauri::State<'_, SplyntConnectState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<Option<ConnectedLibrary>, String> {
    let saved = tauri::async_runtime::spawn_blocking(load_active_profile)
        .await
        .map_err(|_| "The saved login could not be read.".to_string())?
        .ok()
        .flatten();
    let Some(saved) = saved else { return Ok(None) };
    let known_account_id = profile_id(&saved);
    let (session, library) = open_session(&saved, &prefs, Some(known_account_id.clone())).await?;
    session.remember_working_address();
    activate_session(session, &state)?;
    let _ = connect_state.configure(
        &saved.server,
        &saved.username,
        &saved.password,
        &known_account_id,
    );
    Ok(Some(library))
}

#[tauri::command]
pub(crate) async fn list_profiles() -> Result<Vec<SavedProfileSummary>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let store = load_credential_store()?;
        let active_profile_id = store.active_profile_id;
        Ok(store
            .profiles
            .into_iter()
            .filter_map(|profile| {
                let base = normalize_base_url(&profile.credentials.server).ok()?;
                Some(SavedProfileSummary {
                    is_active: active_profile_id.as_deref() == Some(profile.id.as_str()),
                    id: profile.id,
                    name: profile.name,
                    display_host: display_host(&base),
                    username: profile.credentials.username,
                    allows_self_signed: profile.credentials.allows_self_signed,
                    password_rejected: profile.password_rejected,
                })
            })
            .collect())
    })
    .await
    .map_err(|_| "Saved profiles could not be read.".to_string())?
}

async fn saved_profile(profile_id: &str) -> Result<SavedProfile, String> {
    let requested_id = profile_id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        load_credential_store()?
            .profiles
            .into_iter()
            .find(|profile| profile.id == requested_id)
            .ok_or_else(|| "That saved server is no longer available.".to_string())
    })
    .await
    .map_err(|_| "The saved server could not be read.".to_string())?
}

async fn request_credentials(
    request: ConnectRequest,
    id: Option<&str>,
) -> Result<SavedCredentials, String> {
    let mut credentials = SavedCredentials {
        server: request.server,
        username: request.username,
        password: request.password,
        allows_self_signed: request.allows_self_signed,
        headers: request.headers,
        addresses: Vec::new(),
        last_working_address: None,
    };
    let old = match id {
        Some(id) => Some(saved_profile(id).await?),
        None => saved_profile(&profile_id(&credentials)).await.ok(),
    };
    if let Some(profile) = old {
        let old = profile.credentials;
        let address = normalize_base_url(&credentials.server)?;
        if credentials
            .username
            .trim()
            .eq_ignore_ascii_case(old.username.trim())
            && (normalize_base_url(&old.server).is_ok_and(|url| url == address)
                || old.address_list().contains(&address))
        {
            credentials.server = old.server;
            credentials.addresses = old.addresses;
            credentials.last_working_address = old.last_working_address;
        }
    }
    Ok(credentials)
}

/// Records whether the server refused the saved password, for the row.
async fn note_password_result(profile_id: &str, rejected: bool) {
    let id = profile_id.to_string();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let _guard = credential_write_lock()?;
        let mut store = load_credential_store()?;
        let Some(profile) = store.profiles.iter_mut().find(|profile| profile.id == id) else {
            return Ok(());
        };
        if profile.password_rejected == rejected {
            return Ok(());
        }
        profile.password_rejected = rejected;
        save_credential_store(&store)
    })
    .await;
}

#[tauri::command]
pub(crate) async fn connect_profile(
    profile_id: String,
    state: tauri::State<'_, SessionState>,
    connect_state: tauri::State<'_, SplyntConnectState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<ConnectedLibrary, String> {
    let saved = saved_profile(&profile_id).await?.credentials;
    let (session, library) = match open_session(&saved, &prefs, Some(profile_id.clone())).await {
        Ok(connected) => connected,
        Err(error) => {
            if error == PASSWORD_REJECTED {
                note_password_result(&profile_id, true).await;
            }
            return Err(error);
        }
    };
    activate_session(session.clone(), &state)?;
    note_password_result(&profile_id, false).await;
    let _ = connect_state.configure(&saved.server, &saved.username, &saved.password, &profile_id);
    tauri::async_runtime::spawn_blocking(move || set_active_profile(&profile_id))
        .await
        .map_err(|_| "The active profile could not be saved.".to_string())??;
    session.remember_working_address();
    Ok(library)
}

/// Checks a saved server answers and accepts its password, without leaving
/// the current one. A switch runs this before it pauses anything.
#[tauri::command]
pub(crate) async fn probe_profile(
    profile_id: String,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<(), String> {
    let saved = saved_profile(&profile_id).await?.credentials;
    match open_session(&saved, &prefs, None).await {
        Ok(_) => Ok(()),
        Err(error) => {
            if error == PASSWORD_REJECTED {
                note_password_result(&profile_id, true).await;
            }
            Err(error)
        }
    }
}

/// The same check for a server typed into the form.
#[tauri::command]
pub(crate) async fn probe_server(
    request: ConnectRequest,
    profile_id: Option<String>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<(), String> {
    let saved = request_credentials(request, profile_id.as_deref()).await?;
    open_session(&saved, &prefs, None).await.map(|_| ())
}

#[tauri::command]
pub(crate) async fn profile_details(
    profile_id: String,
    state: tauri::State<'_, SessionState>,
) -> Result<SavedProfileDetails, String> {
    let profile = saved_profile(&profile_id).await?;
    let session = session_for_profile(&state, &profile_id);
    Ok(describe_profile(profile, session.as_ref(), None))
}

fn session_for_profile(state: &tauri::State<'_, SessionState>, id: &str) -> Option<ServerSession> {
    current_session(state)
        .ok()
        .filter(|session| session.addresses.profile_id.as_deref() == Some(id))
}

fn describe_profile(
    profile: SavedProfile,
    session: Option<&ServerSession>,
    address_warning: Option<String>,
) -> SavedProfileDetails {
    let addresses: Vec<_> = profile
        .credentials
        .address_list()
        .iter()
        .map(address_string)
        .collect();
    SavedProfileDetails {
        id: profile.id,
        name: profile.name,
        server: addresses
            .first()
            .cloned()
            .unwrap_or(profile.credentials.server),
        username: profile.credentials.username,
        allows_self_signed: profile.credentials.allows_self_signed,
        headers: profile.credentials.headers,
        addresses,
        active_address: session.map(|session| address_string(&session.address_snapshot().0)),
        last_working_address: profile.credentials.last_working_address,
        address_warning,
    }
}

fn validate_addresses(addresses: &[String]) -> Result<Vec<Url>, String> {
    if addresses.is_empty() {
        return Err("Keep at least one address for this server.".into());
    }
    let mut seen = HashSet::new();
    addresses
        .iter()
        .map(|address| {
            if !address.trim().split_once("://").is_some_and(|(scheme, _)| {
                scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
            }) {
                return Err("Enter the full address, starting with http:// or https://.".into());
            }
            let url = normalize_base_url(address)?;
            if !url.username().is_empty() || url.password().is_some() {
                return Err("Enter your username and password under Change sign-in.".into());
            }
            if !seen.insert(url.clone()) {
                return Err("That address is already listed.".into());
            }
            Ok(url)
        })
        .collect()
}

fn address_string(url: &Url) -> String {
    url.as_str().trim_end_matches('/').to_string()
}

#[tauri::command]
pub(crate) async fn set_profile_addresses(
    profile_id: String,
    addresses: Vec<String>,
    online: Option<bool>,
    state: tauri::State<'_, SessionState>,
) -> Result<SavedProfileDetails, String> {
    let addresses = validate_addresses(&addresses)?;
    let session = session_for_profile(&state, &profile_id);
    let _walk = match &session {
        Some(session) => Some(session.addresses.walk.lock().await),
        None => None,
    };
    let stored: Vec<_> = addresses.iter().map(address_string).collect();
    let profile = tauri::async_runtime::spawn_blocking(move || {
        update_saved_profile(&profile_id, |profile| {
            if profile
                .credentials
                .last_working_address
                .as_ref()
                .is_some_and(|url| !stored.contains(url))
            {
                profile.credentials.last_working_address = None;
            }
            profile.credentials.addresses = stored;
            Ok(())
        })
    })
    .await
    .map_err(|_| "The addresses could not be saved.".to_string())??;

    let mut warning = None;
    if let Some(session) = &session {
        {
            let mut selection = session
                .addresses
                .selection
                .lock()
                .expect("address selection lock");
            selection.configured = addresses;
            selection.revision += 1;
        }
        if online.unwrap_or(true) && !session.offline() {
            warning = session.recheck_addresses().await.err();
        }
    }
    Ok(describe_profile(profile, session.as_ref(), warning))
}

#[tauri::command]
pub(crate) async fn use_profile_address(
    profile_id: String,
    address: String,
    state: tauri::State<'_, SessionState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<SavedProfileDetails, String> {
    let address = normalize_base_url(&address)?;
    let active = session_for_profile(&state, &profile_id);
    let _walk = match &active {
        Some(session) => Some(session.addresses.walk.lock().await),
        None => None,
    };
    let mut profile = saved_profile(&profile_id).await?;
    let configured = profile.credentials.address_list();
    if !configured.contains(&address) {
        return Err("That address is no longer saved for this server.".into());
    }
    let session = match &active {
        Some(session) => session.clone(),
        None => make_session(
            &profile.credentials,
            normalize_base_url(&profile.credentials.server)?,
            address.clone(),
            configured,
            &prefs,
            None,
        )?,
    };
    ensure_ok(&session.ping_address(&address, ADDRESS_TIMEOUT).await?)?;
    if active.is_some() {
        session.select_address(&address);
        session.remember_working_address();
    } else if session.has_alternatives() {
        let selected = address.clone();
        tauri::async_runtime::spawn_blocking(move || {
            record_working_address(&profile_id, &selected)
        })
        .await
        .map_err(|_| "The working address could not be saved.".to_string())??;
        profile.credentials.last_working_address = Some(address_string(&address));
    }
    Ok(describe_profile(profile, active.as_ref(), None))
}

#[tauri::command]
pub(crate) async fn recheck_server_addresses(
    state: tauri::State<'_, SessionState>,
) -> Result<Option<String>, String> {
    let session = current_session(&state)?;
    let _walk = session.addresses.walk.lock().await;
    if session.offline() || !session.has_alternatives() {
        return Ok(None);
    }
    session.recheck_addresses().await
}

/// Renaming keeps the profile's id and never reconnects. An empty name goes
/// back to showing the address.
#[tauri::command]
pub(crate) async fn rename_profile(profile_id: String, name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        update_saved_profile(&profile_id, |profile| {
            let trimmed = name.trim();
            profile.name = (!trimmed.is_empty()).then(|| trimmed.chars().take(80).collect());
            Ok(())
        })
        .map(|_| ())
    })
    .await
    .map_err(|_| "The server could not be renamed.".to_string())?
}

/// What removing a server deletes: its downloads and its cached artwork.
fn profile_data_dirs(app: &tauri::AppHandle, credentials: &SavedCredentials) -> Vec<PathBuf> {
    let scope = profile_scope(&credentials.server, &credentials.username);
    let mut directories = Vec::new();
    if let Ok(data) = app.path().app_data_dir() {
        directories.push(data.join("downloads").join(&scope));
    }
    if let Ok(cache) = app.path().app_cache_dir() {
        directories.push(cache.join("artwork").join(&scope));
    }
    directories
}

#[tauri::command]
pub(crate) async fn profile_storage_bytes(
    app: tauri::AppHandle,
    profile_id: String,
) -> Result<u64, String> {
    let saved = saved_profile(&profile_id).await?.credentials;
    let directories = profile_data_dirs(&app, &saved);
    tauri::async_runtime::spawn_blocking(move || {
        directories
            .iter()
            .map(|directory| directory_stats(directory).bytes)
            .sum()
    })
    .await
    .map_err(|_| "The server's storage could not be measured.".to_string())
}

/// Removes a saved server with its password, downloads and cached artwork.
/// Other servers' files stay. The window signs out first when it is the
/// active one, so nothing here is in use.
#[tauri::command]
pub(crate) async fn forget_profile(
    app: tauri::AppHandle,
    profile_id: String,
    delete_files: Option<bool>,
) -> Result<(), String> {
    let saved = saved_profile(&profile_id).await.ok();
    tauri::async_runtime::spawn_blocking(move || remove_profile(&profile_id))
        .await
        .map_err(|_| "The saved server could not be removed.".to_string())??;
    if delete_files.unwrap_or(false) {
        if let Some(saved) = saved {
            let scope = profile_scope(&saved.credentials.server, &saved.credentials.username);
            let _ = delete_pending_scrobbles(&app, &scope).await;
            for directory in profile_data_dirs(&app, &saved.credentials) {
                if directory.exists() {
                    let _ = tokio::fs::remove_dir_all(directory).await;
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn disconnect_server(
    forget_saved_login: Option<bool>,
    state: tauri::State<'_, SessionState>,
    connect_state: tauri::State<'_, SplyntConnectState>,
) -> Result<(), String> {
    // Sign out keeps the server saved, as on iOS, and only clears which one
    // is active, so the next launch stays signed out. Either store change
    // happens before the session closes, so a credential-store failure cannot
    // leave the window signed out while the next launch signs back in.
    if forget_saved_login.unwrap_or(false) {
        tauri::async_runtime::spawn_blocking(remove_active_profile)
            .await
            .map_err(|_| "The saved login could not be removed.".to_string())??;
    } else {
        tauri::async_runtime::spawn_blocking(clear_active_profile)
            .await
            .map_err(|_| "Splynt could not sign out.".to_string())??;
    }
    *state
        .0
        .lock()
        .map_err(|_| "The desktop session could not be closed.".to_string())? = None;
    connect_state.stop();
    Ok(())
}

#[tauri::command]
pub(crate) async fn load_home(
    state: tauri::State<'_, SessionState>,
) -> Result<HomeOverview, String> {
    let session = current_session(&state)?;
    let (newest, recent, frequent, random, genres) = futures_util::try_join!(
        album_list(&session, "newest", 30),
        album_list(&session, "recent", 24),
        album_list(&session, "frequent", 24),
        album_list(&session, "random", 24),
        genre_shelves(&session),
    )?;
    Ok(HomeOverview {
        newest,
        recent,
        frequent,
        random,
        genres,
    })
}

/// The largest few genres in the library, each with a shelf of albums. A server
/// without getGenres simply contributes no shelves rather than failing Home.
async fn genre_shelves(session: &ServerSession) -> Result<Vec<GenreShelf>, String> {
    const SHELVES: usize = 4;
    let Ok(response) = session_request(session, "getGenres.view", &[]).await else {
        return Ok(Vec::new());
    };
    let mut genres = response.response.genres.unwrap_or_default().genre;
    genres.retain(|genre| !genre.name.trim().is_empty() && genre.album_count > 0);
    genres.sort_by_key(|a| std::cmp::Reverse(a.album_count));
    genres.truncate(SHELVES);

    let requests = genres.into_iter().map(|genre| {
        let session = session.clone();
        async move {
            let albums = session_request(
                &session,
                "getAlbumList2.view",
                &[("type", "byGenre"), ("genre", &genre.name), ("size", "20")],
            )
            .await
            .ok()
            .and_then(|response| response.response.album_list2)
            .unwrap_or_else(AlbumList::default)
            .album;
            GenreShelf {
                name: genre.name,
                albums,
            }
        }
    });
    let shelves: Vec<GenreShelf> = stream::iter(requests).buffered(4).collect().await;
    Ok(shelves
        .into_iter()
        .filter(|shelf| !shelf.albums.is_empty())
        .collect())
}

#[tauri::command]
pub(crate) async fn get_genres(
    state: tauri::State<'_, SessionState>,
) -> Result<Vec<GenreEntry>, String> {
    let session = current_session(&state)?;
    let response = session_request(&session, "getGenres.view", &[]).await?;
    let mut genres = response.response.genres.unwrap_or_default().genre;
    genres.retain(|genre| !genre.name.trim().is_empty());
    genres.sort_by(|a, b| {
        b.song_count
            .cmp(&a.song_count)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(genres)
}

#[tauri::command]
pub(crate) async fn get_albums_by_genre(
    genre: String,
    state: tauri::State<'_, SessionState>,
) -> Result<Vec<AlbumSummary>, String> {
    let session = current_session(&state)?;
    let response = session_request(
        &session,
        "getAlbumList2.view",
        &[("type", "byGenre"), ("genre", &genre), ("size", "100")],
    )
    .await?;
    Ok(response
        .response
        .album_list2
        .unwrap_or_else(AlbumList::default)
        .album)
}

#[tauri::command]
pub(crate) async fn get_albums_by_decade(
    from_year: u32,
    to_year: u32,
    state: tauri::State<'_, SessionState>,
) -> Result<Vec<AlbumSummary>, String> {
    let session = current_session(&state)?;
    let from_str = from_year.to_string();
    let to_str = to_year.to_string();
    let response = session_request(
        &session,
        "getAlbumList2.view",
        &[
            ("type", "byYear"),
            ("fromYear", &from_str),
            ("toYear", &to_str),
            ("size", "100"),
        ],
    )
    .await?;
    Ok(response
        .response
        .album_list2
        .unwrap_or_else(AlbumList::default)
        .album)
}

#[tauri::command]
pub(crate) async fn load_library(
    state: tauri::State<'_, SessionState>,
) -> Result<LibraryOverview, String> {
    let session = current_session(&state)?;
    let (albums, artists_response, playlists_response, starred_response) = futures_util::try_join!(
        all_albums(&session),
        session_request(&session, "getArtists.view", &[]),
        session_request(&session, "getPlaylists.view", &[]),
        session_request(&session, "getStarred2.view", &[]),
    )?;
    let artists = artists_response
        .response
        .artists
        .map(|container| {
            container
                .index
                .into_iter()
                .flat_map(|index| index.artist)
                .collect()
        })
        .unwrap_or_default();
    let playlists = playlists_response
        .response
        .playlists
        .map(|container| container.playlist)
        .unwrap_or_default();
    let starred = starred_response.response.starred2.unwrap_or_default();
    Ok(LibraryOverview {
        albums,
        artists,
        playlists,
        starred_songs: starred.song,
        starred_albums: starred.album,
        starred_artists: starred.artist,
    })
}

#[tauri::command]
pub(crate) async fn search_catalog(
    query: String,
    state: tauri::State<'_, SessionState>,
) -> Result<SearchResults, String> {
    if query.trim().is_empty() {
        return Ok(SearchResults::default());
    }
    let session = current_session(&state)?;
    let response = session_request(
        &session,
        "search3.view",
        &[
            ("query", query.trim()),
            ("songCount", "50"),
            ("albumCount", "30"),
            ("artistCount", "20"),
        ],
    )
    .await?;
    Ok(response.response.search_result3.unwrap_or_default())
}

#[tauri::command]
pub(crate) async fn get_album(
    id: String,
    state: tauri::State<'_, SessionState>,
) -> Result<AlbumDetail, String> {
    let session = current_session(&state)?;
    session_request(&session, "getAlbum.view", &[("id", &id)])
        .await?
        .response
        .album
        .ok_or_else(|| "The server did not return that album.".to_string())
}

#[tauri::command]
pub(crate) async fn get_playlist(
    id: String,
    state: tauri::State<'_, SessionState>,
) -> Result<PlaylistDetail, String> {
    let session = current_session(&state)?;
    server_playlist(&session, &id).await
}

async fn server_playlist(session: &ServerSession, id: &str) -> Result<PlaylistDetail, String> {
    session_request(session, "getPlaylist.view", &[("id", id)])
        .await?
        .response
        .playlist
        .ok_or_else(|| "The server did not return that playlist.".to_string())
}

#[tauri::command]
pub(crate) async fn get_artist(
    id: String,
    state: tauri::State<'_, SessionState>,
) -> Result<ArtistDetail, String> {
    let session = current_session(&state)?;
    let mut artist = session_request(&session, "getArtist.view", &[("id", &id)])
        .await?
        .response
        .artist
        .ok_or_else(|| "The server did not return that artist.".to_string())?;
    artist.top_songs = session_request(
        &session,
        "getTopSongs.view",
        &[("artist", artist.name.as_str()), ("count", "20")],
    )
    .await
    .ok()
    .and_then(|response| response.response.top_songs)
    .unwrap_or_default()
    .song;

    let own: HashSet<String> = artist.albums.iter().map(|album| album.id.clone()).collect();
    artist.appearances = session_request(
        &session,
        "search3.view",
        &[
            ("query", artist.name.as_str()),
            ("albumCount", "40"),
            ("songCount", "0"),
            ("artistCount", "0"),
        ],
    )
    .await
    .ok()
    .and_then(|response| response.response.search_result3)
    .map(|results| results.albums)
    .unwrap_or_default()
    .into_iter()
    .filter(|album| {
        !own.contains(&album.id)
            && album.artist_id.as_deref() != Some(artist.id.as_str())
            && is_guest_credit(&album.artist, &artist.name)
    })
    .take(20)
    .collect();
    Ok(artist)
}

/// True when `credit` names `artist` alongside someone else ("X & Geese",
/// "Y feat. Geese"). search3 also matches album titles, which is how
/// "Genèse" and "Geese in the Flyway" ended up under Appears on; a credit
/// that is exactly the artist is their own discography, not an appearance.
pub(crate) fn is_guest_credit(credit: &str, artist: &str) -> bool {
    let wanted = artist.trim().to_lowercase();
    let credit = credit.trim().to_lowercase();
    if wanted.is_empty() || credit == wanted {
        return false;
    }
    let mut parts = vec![credit];
    for separator in [
        ",",
        ";",
        "/",
        "&",
        " feat. ",
        " feat ",
        " ft. ",
        " ft ",
        " featuring ",
        " with ",
        " and ",
        " x ",
        " vs. ",
        " vs ",
    ] {
        parts = parts
            .iter()
            .flat_map(|part| {
                part.split(separator)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .collect();
    }
    parts.iter().any(|part| part.trim() == wanted)
}

#[tauri::command]
pub(crate) async fn get_songs_by_ids(
    ids: Vec<String>,
    state: tauri::State<'_, SessionState>,
) -> Result<Vec<SongSummary>, String> {
    let session = current_session(&state)?;
    let requests = ids.into_iter().take(1000).map(|id| {
        let session = session.clone();
        async move {
            session_request(&session, "getSong.view", &[("id", id.as_str())])
                .await
                .map(|envelope| envelope.response.song)
        }
    });
    let results: Vec<Result<Option<SongSummary>, String>> =
        stream::iter(requests).buffered(8).collect().await;
    // One song that no longer resolves, such as an `ext-` id that has moved,
    // used to fail the whole batch, and a mirrored or handed-off queue lost
    // every track around it. Only a batch where nothing resolved is an error.
    let mut songs = Vec::with_capacity(results.len());
    let mut first_error = None;
    for result in results {
        match result {
            Ok(Some(song)) => songs.push(song),
            Ok(None) => {}
            Err(error) => {
                first_error.get_or_insert(error);
            }
        }
    }
    match first_error {
        Some(error) if songs.is_empty() => Err(error),
        _ => Ok(songs),
    }
}

#[tauri::command]
pub(crate) async fn set_starred(
    id: String,
    item_type: String,
    starred: bool,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let session = current_session(&state)?;
    let key = match item_type.as_str() {
        "song" => "id",
        "album" => "albumId",
        "artist" => "artistId",
        _ => return Err("Splynt cannot star that item type.".to_string()),
    };
    let endpoint = if starred { "star.view" } else { "unstar.view" };
    session_request(&session, endpoint, &[(key, &id)]).await?;
    Ok(())
}

fn validate_rating_params(id: &str, rating: u8) -> Result<Option<&str>, String> {
    if rating > 5 {
        return Err("Rating must be between 0 and 5.".to_string());
    }
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("A track ID is required.".to_string());
    }
    if trimmed.starts_with("ext-") {
        return Ok(None);
    }
    Ok(Some(trimmed))
}

#[tauri::command]
pub(crate) async fn set_rating(
    id: String,
    rating: u8,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let target_id = match validate_rating_params(&id, rating)? {
        Some(target) => target,
        None => return Ok(()),
    };
    let session = current_session(&state)?;
    session_request(
        &session,
        "setRating.view",
        &[("id", target_id), ("rating", &rating.to_string())],
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn create_playlist(
    name: String,
    state: tauri::State<'_, SessionState>,
) -> Result<PlaylistDetail, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Enter a playlist name.".to_string());
    }
    let session = current_session(&state)?;
    session_request(&session, "createPlaylist.view", &[("name", trimmed)])
        .await?
        .response
        .playlist
        .ok_or_else(|| "The server created the playlist but returned no details.".to_string())
}

#[tauri::command]
pub(crate) async fn save_play_queue(
    ids: Vec<String>,
    current_id: Option<String>,
    position: f64,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let session = current_session(&state)?;
    let ids = ids.into_iter().take(1_000).collect::<Vec<_>>();
    let mut owned = ids.iter().map(|id| ("id", id.clone())).collect::<Vec<_>>();
    if let Some(current) = current_id.filter(|id| ids.iter().any(|entry| entry == id)) {
        owned.push(("current", current));
    }
    let safe_position = if position.is_finite() {
        (position.max(0.0) * 1_000.0).round().min(u64::MAX as f64) as u64
    } else {
        0
    };
    owned.push(("position", safe_position.to_string()));
    let borrowed = owned
        .iter()
        .map(|(key, value)| (*key, value.as_str()))
        .collect::<Vec<_>>();
    session_request(&session, "savePlayQueue.view", &borrowed).await?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn get_play_queue(
    state: tauri::State<'_, SessionState>,
) -> Result<Option<PlayQueueSnapshot>, String> {
    let session = current_session(&state)?;
    let queue = session_request(&session, "getPlayQueue.view", &[])
        .await?
        .response
        .play_queue;
    Ok(queue.and_then(|queue| {
        (!queue.songs.is_empty()).then_some(PlayQueueSnapshot {
            songs: queue.songs,
            current_id: queue.current,
            position: queue.position as f64 / 1_000.0,
        })
    }))
}

#[tauri::command]
pub(crate) async fn start_scan(
    state: tauri::State<'_, SessionState>,
) -> Result<SubsonicScanStatus, String> {
    let session = current_session(&state)?;
    let response = session_request(&session, "startScan.view", &[]).await?;
    response
        .response
        .scan_status
        .ok_or_else(|| "The server didn't return a scan status.".to_string())
}

#[tauri::command]
pub(crate) async fn get_scan_status(
    state: tauri::State<'_, SessionState>,
) -> Result<SubsonicScanStatus, String> {
    let session = current_session(&state)?;
    let response = session_request(&session, "getScanStatus.view", &[]).await?;
    response
        .response
        .scan_status
        .ok_or_else(|| "The server didn't return a scan status.".to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn get_lyrics(
    id: String,
    source: Option<String>,
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
    duration: Option<f64>,
    song: Option<SongSummary>,
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
) -> Result<LyricsResult, String> {
    let session = current_session(&state)?;
    let source = source.as_deref().unwrap_or("auto");
    if source != "lrclib" {
        match server_lyrics(&session, &id, true).await {
            Ok(mut result) if !result.lines.is_empty() => {
                // Lyrics the listener sees become searchable, as on iOS.
                if let Some(song) = song.filter(|song| song.id == id) {
                    index_lyrics(&app, song, LyricsOrigin::Server, &result);
                }
                estimate_words(&mut result, duration);
                return Ok(result);
            }
            Ok(_) if source == "server" => return Ok(LyricsResult::default()),
            Err(error) if source == "server" => return Err(error),
            _ => {}
        }
    }
    if source == "server" {
        return Ok(LyricsResult::default());
    }
    let (Some(artist), Some(title)) = (
        artist.filter(|value| !value.trim().is_empty()),
        title.filter(|value| !value.trim().is_empty()),
    ) else {
        return Ok(LyricsResult::default());
    };
    let mut result = lrclib_lyrics(&artist, &title, album.as_deref(), duration)
        .await
        .unwrap_or_default();
    if let Some(song) = song.filter(|song| song.id == id) {
        index_lyrics(&app, song, LyricsOrigin::Lrclib, &result);
    }
    estimate_words(&mut result, duration);
    Ok(result)
}

fn lyrics_index_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    let session = current_session(&app.state::<SessionState>()).ok()?;
    let scope = profile_scope(session.identity_url.as_str(), &session.username);
    app.path()
        .app_data_dir()
        .ok()
        .map(|path| path.join("lyrics").join(format!("{scope}.json")))
}

/// Runs `apply` on the signed-in account's index, loading it first when the
/// account changed. `None` when nobody is signed in.
fn with_lyrics_index<R>(
    app: &tauri::AppHandle,
    apply: impl FnOnce(&mut LyricsIndex) -> R,
) -> Option<R> {
    let path = lyrics_index_path(app)?;
    let state = app.state::<LyricsIndexState>();
    let mut guard = state.index.lock().ok()?;
    if guard
        .as_ref()
        .map(|(loaded, _)| loaded != &path)
        .unwrap_or(true)
    {
        *guard = Some((path.clone(), LyricsIndex::load(&path)));
    }
    guard.as_mut().map(|(_, index)| apply(index))
}

/// Writes the index when it changed, at most every thirty seconds unless
/// `force`. A few lyrics viewed just before quitting can be lost; the next
/// crawl or play puts them back.
fn persist_lyrics_index(app: &tauri::AppHandle, force: bool) {
    let state = app.state::<LyricsIndexState>();
    if !state.dirty.load(Ordering::Relaxed) {
        return;
    }
    if let Ok(mut last) = state.last_save.lock() {
        if !force && last.is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(30)) {
            return;
        }
        *last = Some(std::time::Instant::now());
    }
    let Ok(guard) = state.index.lock() else {
        return;
    };
    if let Some((path, index)) = guard.as_ref() {
        if index.save(path).is_ok() {
            state.dirty.store(false, Ordering::Relaxed);
        }
    }
}

fn index_lyrics(
    app: &tauri::AppHandle,
    song: SongSummary,
    origin: LyricsOrigin,
    result: &LyricsResult,
) {
    if !is_native(&song.id) || result.lines.is_empty() {
        return;
    }
    let lines: Vec<String> = result.lines.iter().map(|line| line.value.clone()).collect();
    let changed =
        with_lyrics_index(app, |index| index.insert(song, origin, &lines)).unwrap_or(false);
    if changed {
        app.state::<LyricsIndexState>()
            .dirty
            .store(true, Ordering::Relaxed);
        persist_lyrics_index(app, false);
    }
}

fn lyrics_status(app: &tauri::AppHandle) -> LyricsIndexStatus {
    let state = app.state::<LyricsIndexState>();
    let (scanned, searchable) = with_lyrics_index(app, |index| index.counts()).unwrap_or_default();
    LyricsIndexStatus {
        scanned,
        searchable,
        total: state.total.lock().map(|total| *total).unwrap_or_default(),
        running: state.crawling.load(Ordering::Relaxed),
    }
}

#[tauri::command]
pub(crate) fn search_lyrics(
    query: String,
    limit: Option<usize>,
    app: tauri::AppHandle,
) -> Vec<LyricsMatch> {
    with_lyrics_index(&app, |index| {
        index.search(&query, limit.unwrap_or(50).min(100))
    })
    .unwrap_or_default()
}

#[tauri::command]
pub(crate) fn lyrics_index_status(app: tauri::AppHandle) -> LyricsIndexStatus {
    lyrics_status(&app)
}

async fn server_song_page(
    session: &ServerSession,
    offset: usize,
) -> Result<Vec<SongSummary>, String> {
    let response = session_request(
        session,
        "search3.view",
        &[
            ("query", ""),
            ("songCount", &SONG_CATALOGUE_PAGE_SIZE.to_string()),
            ("songOffset", &offset.to_string()),
            ("artistCount", "0"),
            ("albumCount", "0"),
        ],
    )
    .await?;
    Ok(response.response.search_result3.unwrap_or_default().songs)
}

/// Every native song on the server, through Subsonic's empty `search3`.
async fn all_server_songs(session: &ServerSession) -> Vec<SongSummary> {
    let mut songs = Vec::new();
    for offset in (0..SONG_CATALOGUE_LIMIT).step_by(SONG_CATALOGUE_PAGE_SIZE) {
        let Ok(page) = server_song_page(session, offset).await else {
            break;
        };
        let count = page.len();
        songs.extend(page.into_iter().filter(|song| is_native(&song.id)));
        if count < SONG_CATALOGUE_PAGE_SIZE {
            break;
        }
    }
    songs
}

fn require_online(prefs: &PlaybackPrefsState, activity: &str) -> Result<(), String> {
    if prefs.snapshot().offline_mode {
        return Err(format!("Reconnect to use {activity}."));
    }
    Ok(())
}

fn can_suggest_for_playlist(playlist: &PlaylistDetail, session: &ServerSession) -> bool {
    is_native(&playlist.id)
        && playlist.read_only != Some(true)
        && playlist.owner.as_deref() == Some(session.username.as_str())
}

/// Only this server session owns the cache. Refresh can reuse it without
/// rescanning the catalogue, and a failed page never replaces its contents.
async fn native_song_catalogue(
    session: &ServerSession,
    prefs: &PlaybackPrefsState,
    activity: &str,
) -> Result<SongCatalogue, String> {
    let mut cache = session.song_catalogue.lock().await;
    require_online(prefs, activity)?;
    if let Some((time, catalogue)) = cache.as_ref() {
        if time.elapsed() < Duration::from_secs(300) {
            return Ok(catalogue.clone());
        }
    }

    let mut songs = Vec::new();
    let mut complete = false;
    let mut page_starts = HashSet::new();
    for offset in (0..SONG_CATALOGUE_LIMIT).step_by(SONG_CATALOGUE_PAGE_SIZE) {
        require_online(prefs, activity)?;
        let page = server_song_page(session, offset).await?;
        let Some(first) = page.first() else {
            complete = true;
            break;
        };
        // Some servers ignore songOffset. Stop if the same page comes back.
        if !page_starts.insert(first.id.clone()) {
            break;
        }
        let count = page.len();
        songs.extend(page.into_iter().filter(|song| is_native(&song.id)));
        if count < SONG_CATALOGUE_PAGE_SIZE {
            complete = true;
            break;
        }
    }
    let catalogue = SongCatalogue {
        songs: Arc::new(songs),
        complete,
    };
    *cache = Some((Instant::now(), catalogue.clone()));
    Ok(catalogue)
}

fn suggestion_key(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn suggestion_artist(song: &SongSummary) -> String {
    suggestion_key(song.artist.split('•').next().unwrap_or_default())
}

fn suggestion_genres(song: &SongSummary) -> Vec<String> {
    let mut tags: Vec<_> = song
        .genres
        .iter()
        .flatten()
        .map(|genre| genre.name.as_str())
        .chain(song.genre.iter().map(String::as_str))
        .map(suggestion_key)
        .filter(|tag| !tag.is_empty())
        .collect();
    tags.sort_unstable();
    tags.dedup();
    tags
}

fn suggestion_tiebreak(playlist_id: &str, refresh: u32, song_id: &str) -> u64 {
    playlist_id
        .bytes()
        .chain(refresh.to_le_bytes())
        .chain(song_id.bytes())
        .fold(14_695_981_039_346_656_037_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(1_099_511_628_211)
        })
}

fn rank_playlist_suggestions(
    playlist_id: &str,
    tracks: &[SongSummary],
    catalogue: &[SongSummary],
    hide_explicit: bool,
    avoiding: &HashSet<String>,
    refresh: u32,
) -> Vec<SongSummary> {
    let native: Vec<_> = catalogue
        .iter()
        .filter(|song| {
            is_native(&song.id)
                && (!hide_explicit
                    || matches!(song.explicit_status.as_deref(), None | Some("clean")))
        })
        .map(|song| (song, suggestion_artist(song), suggestion_genres(song)))
        .collect();
    let mut album_tags = HashMap::new();
    let mut artist_tags = HashMap::new();
    let mut by_id = HashMap::new();
    for (song, artist, tags) in &native {
        by_id.entry(song.id.as_str()).or_insert(song);
        if tags.is_empty() {
            continue;
        }
        if let Some(album_id) = song.album_id.as_deref() {
            album_tags.entry(album_id).or_insert(tags.as_slice());
        }
        if !artist.is_empty() {
            artist_tags
                .entry(artist.as_str())
                .or_insert(tags.as_slice());
        }
    }
    let backfilled = |song: &SongSummary, artist: &str| {
        song.album_id
            .as_deref()
            .and_then(|id| album_tags.get(id))
            .or_else(|| artist_tags.get(artist))
            .copied()
            .unwrap_or_default()
    };

    let mut seed: Vec<_> = tracks.iter().collect();
    if seed.is_empty() {
        seed.extend(
            native
                .iter()
                .map(|(song, _, _)| *song)
                .filter(|song| song.starred.is_some() || song.play_count.unwrap_or_default() > 0),
        );
        seed.sort_unstable_by_key(|song| {
            (
                std::cmp::Reverse((song.starred.is_some(), song.play_count.unwrap_or_default())),
                &song.id,
            )
        });
        seed.truncate(5);
    }
    if seed.is_empty() {
        return Vec::new();
    }

    let mut member_ids = HashSet::new();
    let mut recordings = HashSet::new();
    let mut seed_artists = HashMap::<_, usize>::new();
    let mut seed_tags = HashMap::<_, usize>::new();
    for song in seed {
        if !member_ids.insert(song.id.as_str()) {
            continue;
        }
        let artist = suggestion_artist(song);
        recordings.insert((suggestion_key(&song.title), artist.clone()));
        let enriched = by_id
            .get(song.id.as_str())
            .copied()
            .copied()
            .unwrap_or(song);
        let tags = suggestion_genres(enriched);
        let tags = if tags.is_empty() {
            backfilled(enriched, &artist)
        } else {
            &tags
        };
        for tag in tags {
            *seed_tags.entry(tag.clone()).or_default() += 1;
        }
        if !artist.is_empty() {
            *seed_artists.entry(artist).or_default() += 1;
        }
    }

    let max_tag_count = seed_tags.values().copied().max().unwrap_or(1) as f64;
    let mut ranked = Vec::new();
    for (song, artist, tags) in &native {
        if member_ids.contains(song.id.as_str()) {
            continue;
        }
        let tags = if tags.is_empty() {
            backfilled(song, artist)
        } else {
            tags
        };
        let genre_fit = tags
            .iter()
            .filter_map(|tag| seed_tags.get(tag))
            .copied()
            .max()
            .unwrap_or(0) as f64
            / max_tag_count;
        let artist_count = seed_artists.get(artist).copied().unwrap_or(0);
        if genre_fit == 0.0 && artist_count == 0 {
            continue;
        }
        let recording = (suggestion_key(&song.title), artist.clone());
        if recordings.contains(&recording) {
            continue;
        }
        let artist_fit = if artist_count == 0 {
            0.0
        } else {
            (0.5 + 2.5 * artist_count as f64 / member_ids.len() as f64).min(1.0)
        };
        let affinity = f64::from(song.play_count.unwrap_or(0).min(20)) / 1_000.0
            + if song.starred.is_some() { 0.02 } else { 0.0 };
        let score = 0.65 * genre_fit + 0.35 * artist_fit + affinity;
        ranked.push((
            avoiding.contains(&song.id),
            score,
            suggestion_tiebreak(playlist_id, refresh, &song.id),
            *song,
            recording,
        ));
    }
    ranked.sort_unstable_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| b.1.total_cmp(&a.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.3.id.cmp(&b.3.id))
    });
    ranked
        .into_iter()
        .filter(|(_, _, _, song, recording)| {
            member_ids.insert(&song.id) && recordings.insert(recording.clone())
        })
        .take(PLAYLIST_SUGGESTION_LIMIT)
        .map(|(_, _, _, song, _)| song.clone())
        .collect()
}

#[tauri::command]
pub(crate) async fn get_playlist_suggestions(
    playlist_id: String,
    hide_explicit: bool,
    avoiding: HashSet<String>,
    refresh: u32,
    state: tauri::State<'_, SessionState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<Vec<SongSummary>, String> {
    require_online(&prefs, "playlist recommendations")?;
    let session = current_session(&state)?;
    let playlist = server_playlist(&session, &playlist_id).await?;
    if !can_suggest_for_playlist(&playlist, &session) {
        return Ok(Vec::new());
    }
    let catalogue = native_song_catalogue(&session, &prefs, "playlist recommendations")
        .await?
        .songs;
    tauri::async_runtime::spawn_blocking(move || {
        rank_playlist_suggestions(
            &playlist_id,
            &playlist.songs,
            &catalogue,
            hide_explicit,
            &avoiding,
            refresh,
        )
    })
    .await
    .map_err(|_| "Recommendations could not be prepared.".to_string())
}

/// Fills the index from the server, four requests at a time, asking only the
/// server as iOS does. It resumes where it stopped, because the index
/// remembers which songs the server already answered for. `rebuild` asks
/// again for every song. Progress arrives as `lyrics-index-progress`.
#[tauri::command]
pub(crate) fn start_lyrics_index(rebuild: bool, app: tauri::AppHandle) -> Result<(), String> {
    let session = current_session(&app.state::<SessionState>())?;
    let state = app.state::<LyricsIndexState>();
    if state.crawling.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    if rebuild {
        with_lyrics_index(&app, |index| index.forget_server_checks());
        state.dirty.store(true, Ordering::Relaxed);
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let scope = lyrics_index_path(&handle);
        let songs = all_server_songs(&session).await;
        if let Ok(mut total) = handle.state::<LyricsIndexState>().total.lock() {
            *total = songs.len();
        }
        let pending: Vec<SongSummary> = with_lyrics_index(&handle, |index| {
            songs
                .into_iter()
                .filter(|song| !index.is_scanned(&song.id))
                .collect()
        })
        .unwrap_or_default();
        let _ = handle.emit("lyrics-index-progress", lyrics_status(&handle));
        let mut answers = stream::iter(pending)
            .map(|song| {
                let session = session.clone();
                async move {
                    let result = server_lyrics(&session, &song.id, false).await;
                    (song, result)
                }
            })
            .buffer_unordered(4);
        let mut done = 0usize;
        while let Some((song, result)) = answers.next().await {
            // Signing out or switching accounts ends this account's crawl.
            if lyrics_index_path(&handle) != scope {
                break;
            }
            // A network error leaves the song unchecked, so it is asked again.
            let Ok(result) = result else { continue };
            let id = song.id.clone();
            let lines: Vec<String> = result.lines.iter().map(|line| line.value.clone()).collect();
            with_lyrics_index(&handle, |index| {
                index.mark_scanned(&id);
                index.insert(song, LyricsOrigin::Server, &lines);
            });
            handle
                .state::<LyricsIndexState>()
                .dirty
                .store(true, Ordering::Relaxed);
            done += 1;
            if done.is_multiple_of(250) {
                let save_handle = handle.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    persist_lyrics_index(&save_handle, false);
                })
                .await;
                let _ = handle.emit("lyrics-index-progress", lyrics_status(&handle));
            }
        }
        let save_handle = handle.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            persist_lyrics_index(&save_handle, true);
        })
        .await;
        handle
            .state::<LyricsIndexState>()
            .crawling
            .store(false, Ordering::SeqCst);
        let _ = handle.emit("lyrics-index-progress", lyrics_status(&handle));
    });
    Ok(())
}

async fn server_lyrics(
    session: &ServerSession,
    id: &str,
    enhanced: bool,
) -> Result<LyricsResult, String> {
    // The index only needs text. Ask for timing when loading the playing track.
    let mut params = vec![("id", id)];
    if enhanced {
        params.push(("enhanced", "true"));
    }
    let response = session_request(session, "getLyricsBySongId.view", &params).await?;
    Ok(response
        .response
        .lyrics_list
        .and_then(|list| {
            list.structured_lyrics
                .into_iter()
                .find(|entry| entry.kind.as_deref().is_none_or(|kind| kind == "main"))
        })
        .map(structured_lyrics)
        .unwrap_or_default())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrclibResponse {
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
}

/// Mirrors the iOS source choice. LRCLIB is always best-effort: a public
/// service outage must produce an honest empty state, never break playback or
/// turn an otherwise successful server request into an error.
async fn lrclib_lyrics(
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration: Option<f64>,
) -> Option<LyricsResult> {
    let mut url = Url::parse("https://lrclib.net/api/get").ok()?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("artist_name", artist);
        query.append_pair("track_name", title);
        if let Some(album) = album.filter(|value| !value.trim().is_empty()) {
            query.append_pair("album_name", album);
        }
        if let Some(duration) = duration.filter(|value| value.is_finite() && *value > 0.0) {
            query.append_pair("duration", &duration.round().to_string());
        }
    }
    let client = Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .ok()?;
    let response = client.get(url).send().await.ok()?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return None;
    }
    if !response.status().is_success() {
        return None;
    }
    let body: LrclibResponse = response.json().await.ok()?;
    if let Some(synced) = body.synced_lyrics {
        let lines = parse_lrc(&synced);
        if !lines.is_empty() {
            return Some(LyricsResult {
                synced: true,
                lines,
            });
        }
    }
    let lines = body
        .plain_lyrics
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !matches!(*line, "♪" | "♫" | "♪♪"))
        .map(|value| LyricsLine {
            start: 0.0,
            value: value.to_string(),
            words: Vec::new(),
        })
        .collect::<Vec<_>>();
    (!lines.is_empty()).then_some(LyricsResult {
        synced: false,
        lines,
    })
}

#[tauri::command]
pub(crate) async fn get_radio(
    seed_id: String,
    title: String,
    count: Option<u32>,
    state: tauri::State<'_, SessionState>,
) -> Result<RadioResult, String> {
    let session = current_session(&state)?;
    let size = count.unwrap_or(40).clamp(10, 100).to_string();
    let similar = session_request(
        &session,
        "getSimilarSongs2.view",
        &[("id", &seed_id), ("count", &size)],
    )
    .await;
    let songs = match similar {
        Ok(response) => response.response.similar_songs2.unwrap_or_default().song,
        Err(_) => {
            session_request(&session, "getRandomSongs.view", &[("size", &size)])
                .await?
                .response
                .random_songs
                .unwrap_or_default()
                .song
        }
    };
    Ok(RadioResult {
        title: if title.trim().is_empty() {
            "Splynt Radio".to_string()
        } else {
            title.trim().to_string()
        },
        songs,
    })
}

/// Navidrome's native sign-in. Older servers answer at `/api/login`, newer
/// ones at `/auth/login`; both are tried, as iOS does.
async fn navidrome_token(session: &ServerSession) -> Option<String> {
    let body = serde_json::json!({ "username": session.username, "password": session.password });
    for path in ["auth/login", "api/login"] {
        let Ok(response) = session
            .read_upstream(|address| {
                let base = address.as_str().trim_end_matches('/');
                Ok(session.client.post(format!("{base}/{path}")).json(&body))
            })
            .await
        else {
            continue;
        };
        if !response.status().is_success() {
            continue;
        }
        let Ok(value) = response.json::<serde_json::Value>().await else {
            continue;
        };
        if let Some(token) = json_string(&value, "token").or_else(|| json_string(&value, "id")) {
            return Some(token);
        }
    }
    None
}

async fn navidrome_page(
    session: &ServerSession,
    jwt: &str,
    path: &str,
    query: &[(&str, String)],
) -> Option<Vec<serde_json::Value>> {
    let response = session
        .read_upstream(|address| {
            let base = address.as_str().trim_end_matches('/');
            Ok(session
                .client
                .get(format!("{base}/{path}"))
                .query(query)
                .header("X-ND-Authorization", format!("Bearer {jwt}"))
                .header(header::AUTHORIZATION, format!("Bearer {jwt}")))
        })
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json::<Vec<serde_json::Value>>().await.ok()
}

fn json_string(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|field| field.as_str())
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn json_u32(value: &serde_json::Value, key: &str) -> Option<u32> {
    value
        .get(key)
        .and_then(|field| field.as_f64())
        .filter(|number| *number >= 0.0)
        .map(|number| number as u32)
}

/// Every timestamped scrobble, oldest first, in pages of 2,000 up to 100,000.
async fn navidrome_scrobbles(session: &ServerSession, jwt: &str) -> Option<Vec<ServerPlay>> {
    let page_size = 2_000;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    let mut offset = 0;
    let mut seen = HashSet::new();
    let mut plays = Vec::new();
    while offset < 100_000 {
        let page = navidrome_page(
            session,
            jwt,
            "api/scrobble",
            &[
                ("from", "0".to_string()),
                ("to", now.to_string()),
                ("_sort", "submission_time".to_string()),
                ("_order", "ASC".to_string()),
                ("_start", offset.to_string()),
                ("_end", (offset + page_size).to_string()),
            ],
        )
        .await?;
        if page.is_empty() {
            break;
        }
        let before = plays.len();
        for row in &page {
            let Some(id) = row.get("id").map(|id| id.to_string()) else {
                continue;
            };
            if !seen.insert(id) {
                continue;
            }
            let (Some(track_id), Some(at)) = (
                json_string(row, "mediaFileId"),
                row.get("submissionTime").and_then(|time| time.as_i64()),
            ) else {
                continue;
            };
            plays.push(ServerPlay { track_id, at });
        }
        if page.len() < page_size || plays.len() == before {
            break;
        }
        offset += page_size;
    }
    Some(plays)
}

/// Songs with a play count, most played first, in pages of 500 up to 20,000.
async fn navidrome_played_songs(session: &ServerSession, jwt: &str) -> Option<Vec<PlayedSong>> {
    let page_size = 500;
    let mut offset = 0;
    let mut seen = HashSet::new();
    let mut songs = Vec::new();
    while offset < 20_000 {
        let page = navidrome_page(
            session,
            jwt,
            "api/song",
            &[
                ("_sort", "play_count".to_string()),
                ("_order", "DESC".to_string()),
                ("_start", offset.to_string()),
                ("_end", (offset + page_size).to_string()),
            ],
        )
        .await?;
        if page.is_empty() {
            break;
        }
        let mut played = 0;
        let mut fresh = 0;
        for row in &page {
            let play_count = json_u32(row, "playCount").unwrap_or(0);
            if play_count == 0 {
                continue;
            }
            played += 1;
            let Some(id) = json_string(row, "id") else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            fresh += 1;
            let album_id = json_string(row, "albumId");
            songs.push(PlayedSong {
                song: SongSummary {
                    id,
                    title: json_string(row, "title").unwrap_or_default(),
                    artist: json_string(row, "artist").unwrap_or_default(),
                    artist_id: json_string(row, "artistId"),
                    artists: row.get("artists").and_then(|val| {
                        serde_json::from_value::<Vec<ArtistCredit>>(val.clone()).ok()
                    }),
                    display_artist: json_string(row, "displayArtist"),
                    album: json_string(row, "album").unwrap_or_default(),
                    // Navidrome serves an album's cover under the album id,
                    // which is what iOS asks for too.
                    cover_art: album_id.clone(),
                    album_id,
                    duration: row
                        .get("duration")
                        .and_then(|value| value.as_f64())
                        .map(|seconds| seconds.round() as u64),
                    track: json_u32(row, "trackNumber"),
                    disc_number: json_u32(row, "discNumber"),
                    year: json_u32(row, "year").filter(|year| *year > 0),
                    suffix: json_string(row, "suffix"),
                    bit_rate: json_u32(row, "bitRate"),
                    bit_depth: json_u32(row, "bitDepth"),
                    sampling_rate: json_u32(row, "samplingRate"),
                    channel_count: json_u32(row, "channelCount"),
                    content_type: json_string(row, "contentType"),
                    starred: None,
                    created: None,
                    explicit_status: json_string(row, "explicitStatus"),
                    genre: None,
                    genres: None,
                    play_count: None,
                    replay_gain: ReplayGain::from_navidrome_song(row),
                    user_rating: json_u32(row, "userRating").or_else(|| json_u32(row, "rating")),
                },
                play_count,
                genre: json_string(row, "genre"),
            });
        }
        if page.len() < page_size || played < page.len() || fresh == 0 {
            break;
        }
        offset += page_size;
    }
    Some(songs)
}

/// The listening record Stats reads. `None` when the server is not
/// Navidrome, or offers neither half; the page then falls back to the plays
/// logged on this computer, as iOS does.
#[tauri::command]
pub(crate) async fn load_listening_snapshot(
    state: tauri::State<'_, SessionState>,
) -> Result<Option<ListeningSnapshot>, String> {
    let session = current_session(&state)?;
    let Some(jwt) = navidrome_token(&session).await else {
        return Ok(None);
    };
    let (plays, played_songs) = futures_util::future::join(
        navidrome_scrobbles(&session, &jwt),
        navidrome_played_songs(&session, &jwt),
    )
    .await;
    if plays.is_none() && played_songs.is_none() {
        return Ok(None);
    }
    Ok(Some(ListeningSnapshot {
        plays,
        played_songs,
    }))
}

#[derive(Serialize)]
pub(crate) struct ListeningCoverage {
    heard: usize,
    total: usize,
}

fn artist_catalogue_coverage(
    songs: &[SongSummary],
    artist_id: Option<&str>,
    artist_name: &str,
    heard_ids: &[String],
) -> Option<ListeningCoverage> {
    let heard_ids: HashSet<&str> = heard_ids.iter().map(String::as_str).collect();
    let mut catalogue = HashMap::new();
    let name = artist_name.to_lowercase();
    for song in songs {
        let song_artist_id = song.artist_id.as_deref().filter(|id| !id.is_empty());
        let matches = song_artist_id == artist_id
            && (artist_id.is_some() || song.artist.to_lowercase() == name);
        if matches && is_native(&song.id) {
            let heard = song.play_count.unwrap_or(0) > 0 || heard_ids.contains(song.id.as_str());
            *catalogue.entry(song.id.as_str()).or_insert(false) |= heard;
        }
    }
    (!catalogue.is_empty()).then(|| ListeningCoverage {
        heard: catalogue.values().filter(|&&heard| heard).count(),
        total: catalogue.len(),
    })
}

#[tauri::command]
pub(crate) async fn get_artist_listening_coverage(
    artist_id: Option<String>,
    artist_name: String,
    heard_ids: Vec<String>,
    state: tauri::State<'_, SessionState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<Option<ListeningCoverage>, String> {
    let session = current_session(&state)?;
    let catalogue = native_song_catalogue(&session, &prefs, "artist catalogue coverage").await?;
    if !catalogue.complete {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        artist_catalogue_coverage(
            &catalogue.songs,
            artist_id.as_deref(),
            &artist_name,
            &heard_ids,
        )
    })
    .await
    .map_err(|_| "Artist catalogue coverage could not be prepared.".to_string())
}

fn is_queueable(track_id: &str) -> bool {
    !track_id.is_empty() && !track_id.starts_with("ext-")
}

fn pending_scrobbles_path(app: &tauri::AppHandle, scope: &str) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("PendingScrobbles").join(format!("{scope}.json")))
        .map_err(|_| "The application data folder is unavailable.".to_string())
}

async fn read_pending_scrobbles(path: &FilePath) -> Vec<PendingScrobble> {
    let mut list: Vec<PendingScrobble> = tokio::fs::read(path)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    list.sort_by_key(|entry| entry.played_at);
    list
}

async fn write_pending_scrobbles(
    path: &FilePath,
    scrobbles: &[PendingScrobble],
) -> Result<(), String> {
    if scrobbles.is_empty() {
        if path.exists() {
            let _ = tokio::fs::remove_file(path).await;
        }
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|_| "The scrobble queue folder could not be created.".to_string())?;
    }
    let bytes = serde_json::to_vec(scrobbles)
        .map_err(|_| "The scrobble queue could not be encoded.".to_string())?;
    let temporary = path.with_extension("tmp");
    tokio::fs::write(&temporary, bytes)
        .await
        .map_err(|_| "The scrobble queue could not be saved.".to_string())?;
    if path.exists() {
        let _ = tokio::fs::remove_file(path).await;
    }
    tokio::fs::rename(temporary, path)
        .await
        .map_err(|_| "The scrobble queue could not be finalized.".to_string())
}

async fn enqueue_pending_scrobble(
    app: &tauri::AppHandle,
    scope: &str,
    track_id: &str,
    played_at: i64,
) -> Result<(), String> {
    if !is_queueable(track_id) {
        return Ok(());
    }
    let _guard = SCROBBLE_QUEUE_LOCK.lock().await;
    let path = pending_scrobbles_path(app, scope)?;
    let mut queued = read_pending_scrobbles(&path).await;

    // Deduplication: do not queue if the exact same track was already queued with a timestamp within 2 seconds.
    if queued
        .iter()
        .any(|entry| entry.track_id == track_id && (entry.played_at - played_at).abs() < 2000)
    {
        return Ok(());
    }

    queued.push(PendingScrobble {
        track_id: track_id.to_string(),
        played_at,
    });
    queued.sort_by_key(|entry| entry.played_at);

    if queued.len() > MAX_QUEUED_SCROBBLES {
        queued.drain(0..queued.len() - MAX_QUEUED_SCROBBLES);
    }

    write_pending_scrobbles(&path, &queued).await?;

    let mut detail = serde_json::Map::new();
    detail.insert("track_id".into(), serde_json::Value::from(track_id));
    detail.insert("count".into(), serde_json::Value::from(queued.len() as u64));
    crate::diagnostics::log_detail("pending_scrobble_enqueued", detail);

    Ok(())
}

async fn flush_pending_scrobbles_internal(
    app: &tauri::AppHandle,
    session: &ServerSession,
    scope: &str,
) -> Result<u32, String> {
    let _guard = SCROBBLE_QUEUE_LOCK.lock().await;
    let path = pending_scrobbles_path(app, scope)?;
    let queued = read_pending_scrobbles(&path).await;
    if queued.is_empty() {
        return Ok(0);
    }

    let mut start_detail = serde_json::Map::new();
    start_detail.insert("count".into(), serde_json::Value::from(queued.len() as u64));
    crate::diagnostics::log_detail("scrobble_flush_started", start_detail);

    let mut submitted: Vec<PendingScrobble> = Vec::new();
    for entry in &queued {
        let time_str = entry.played_at.to_string();
        let res = session_request(
            session,
            "scrobble.view",
            &[
                ("id", &entry.track_id),
                ("submission", "true"),
                ("time", &time_str),
            ],
        )
        .await;
        match res {
            Ok(_) => {
                submitted.push(entry.clone());
            }
            Err(_) => {
                // Stop at the first failure: the rest will almost certainly fail
                // the same way, and walking the whole queue to prove it just spends requests.
                break;
            }
        }
    }

    if !submitted.is_empty() {
        let mut remaining = read_pending_scrobbles(&path).await;
        for item in &submitted {
            if let Some(pos) = remaining.iter().position(|e| e == item) {
                remaining.remove(pos);
            }
        }
        write_pending_scrobbles(&path, &remaining).await?;

        let mut finish_detail = serde_json::Map::new();
        finish_detail.insert(
            "submitted".into(),
            serde_json::Value::from(submitted.len() as u64),
        );
        finish_detail.insert(
            "remaining".into(),
            serde_json::Value::from((queued.len() - submitted.len()) as u64),
        );
        crate::diagnostics::log_detail("scrobble_flush_finished", finish_detail);
    }

    Ok(submitted.len() as u32)
}

async fn delete_pending_scrobbles(app: &tauri::AppHandle, scope: &str) -> Result<(), String> {
    let path = pending_scrobbles_path(app, scope)?;
    if path.exists() {
        let _ = tokio::fs::remove_file(path).await;
    }
    Ok(())
}

fn current_profile_scope(state: &tauri::State<'_, SessionState>) -> Result<String, String> {
    match current_session(state) {
        Ok(session) => Ok(profile_scope(
            session.identity_url.as_str(),
            &session.username,
        )),
        Err(_) => {
            let saved = load_active_profile()
                .ok()
                .flatten()
                .ok_or_else(|| "No active profile available.".to_string())?;
            Ok(profile_scope(&saved.server, &saved.username))
        }
    }
}

#[tauri::command]
pub(crate) async fn scrobble(
    id: String,
    submission: bool,
    time: Option<i64>,
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<(), String> {
    if !submission {
        if let Ok(session) = current_session(&state) {
            let _ = session_request(
                &session,
                "scrobble.view",
                &[("id", &id), ("submission", "false")],
            )
            .await;
        }
        return Ok(());
    }

    if !is_queueable(&id) {
        return Ok(());
    }

    let time_ms = time.unwrap_or_else(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64
    });

    let is_offline = prefs.snapshot().offline_mode;
    if is_offline {
        if let Ok(scope) = current_profile_scope(&state) {
            enqueue_pending_scrobble(&app, &scope, &id, time_ms).await?;
        }
        return Ok(());
    }

    let session = match current_session(&state) {
        Ok(session) => session,
        Err(_) => {
            if let Ok(scope) = current_profile_scope(&state) {
                enqueue_pending_scrobble(&app, &scope, &id, time_ms).await?;
            }
            return Ok(());
        }
    };

    let scope = profile_scope(session.identity_url.as_str(), &session.username);

    // Flush any pending scrobbles first so queued plays are submitted before
    // the current one, preserving chronological order.
    let _ = flush_pending_scrobbles_internal(&app, &session, &scope).await;

    let time_str = time_ms.to_string();
    let res = session_request(
        &session,
        "scrobble.view",
        &[("id", &id), ("submission", "true"), ("time", &time_str)],
    )
    .await;

    if res.is_err() {
        enqueue_pending_scrobble(&app, &scope, &id, time_ms).await?;
    }

    Ok(())
}

#[tauri::command]
pub(crate) async fn flush_pending_scrobbles(
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<u32, String> {
    if prefs.snapshot().offline_mode {
        return Ok(0);
    }
    let session = current_session(&state)?;
    let scope = profile_scope(session.identity_url.as_str(), &session.username);
    flush_pending_scrobbles_internal(&app, &session, &scope).await
}

#[tauri::command]
pub(crate) async fn pending_scrobble_count(
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
) -> Result<usize, String> {
    let Ok(scope) = current_profile_scope(&state) else {
        return Ok(0);
    };
    let Ok(path) = pending_scrobbles_path(&app, &scope) else {
        return Ok(0);
    };
    let _guard = SCROBBLE_QUEUE_LOCK.lock().await;
    Ok(read_pending_scrobbles(&path).await.len())
}

#[tauri::command]
pub(crate) async fn add_song_to_playlist(
    playlist_id: String,
    song_id: String,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let session = current_session(&state)?;
    let _edit = session.playlist_edits.lock().await;
    append_playlist_song(&session, &playlist_id, &song_id).await
}

async fn append_playlist_song(
    session: &ServerSession,
    playlist_id: &str,
    song_id: &str,
) -> Result<(), String> {
    session_request(
        session,
        "updatePlaylist.view",
        &[("playlistId", playlist_id), ("songIdToAdd", song_id)],
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn add_suggested_playlist_track(
    playlist_id: String,
    song_id: String,
    state: tauri::State<'_, SessionState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<PlaylistDetail, String> {
    let session = current_session(&state)?;
    let _edit = session.playlist_edits.lock().await;
    require_online(&prefs, "playlist recommendations")?;
    let playlist = server_playlist(&session, &playlist_id).await?;
    if !is_native(&song_id) || !can_suggest_for_playlist(&playlist, &session) {
        return Err("This recommendation cannot be added to that playlist.".into());
    }
    // If the write worked and its readback failed, retry just returns the
    // saved playlist. A concurrent add through the regular menu also wins.
    if playlist.songs.iter().any(|song| song.id == song_id) {
        return Ok(playlist);
    }
    require_online(&prefs, "playlist recommendations")?;
    append_playlist_song(&session, &playlist_id, &song_id).await?;
    require_online(&prefs, "playlist recommendations")?;
    let updated = server_playlist(&session, &playlist_id).await?;
    if updated.songs.iter().any(|song| song.id == song_id) {
        Ok(updated)
    } else {
        Err("The server did not confirm that the song was added.".into())
    }
}

#[tauri::command]
pub(crate) async fn add_songs_to_playlist(
    playlist_id: String,
    song_ids: Vec<String>,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    if song_ids.is_empty() {
        return Ok(());
    }
    if song_ids.len() > 5_000 {
        return Err("Too many songs were selected for one playlist update.".to_string());
    }
    let session = current_session(&state)?;
    let _edit = session.playlist_edits.lock().await;
    let mut params: Vec<(&str, String)> = vec![("playlistId", playlist_id)];
    params.extend(song_ids.into_iter().map(|id| ("songIdToAdd", id)));
    let borrowed = params
        .iter()
        .map(|(key, value)| (*key, value.as_str()))
        .collect::<Vec<_>>();
    session_request(&session, "updatePlaylist.view", &borrowed).await?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn remove_song_from_playlist(
    playlist_id: String,
    song_index: u32,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let session = current_session(&state)?;
    let _edit = session.playlist_edits.lock().await;
    let index = song_index.to_string();
    session_request(
        &session,
        "updatePlaylist.view",
        &[("playlistId", &playlist_id), ("songIndexToRemove", &index)],
    )
    .await?;
    Ok(())
}

pub(crate) fn build_update_playlist_params(
    playlist_id: &str,
    name: Option<&str>,
    comment: Option<&str>,
    public: Option<bool>,
) -> Result<Vec<(&'static str, String)>, String> {
    let mut params: Vec<(&'static str, String)> = vec![("playlistId", playlist_id.to_string())];
    if let Some(n) = name {
        let trimmed = n.trim();
        if trimmed.is_empty() {
            return Err("Enter a playlist name.".to_string());
        }
        params.push(("name", trimmed.to_string()));
    }
    if let Some(c) = comment {
        params.push(("comment", c.trim().to_string()));
    }
    if let Some(p) = public {
        params.push(("public", p.to_string()));
    }
    Ok(params)
}

#[tauri::command]
pub(crate) async fn update_playlist(
    playlist_id: String,
    name: Option<String>,
    comment: Option<String>,
    public: Option<bool>,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let params =
        build_update_playlist_params(&playlist_id, name.as_deref(), comment.as_deref(), public)?;
    if params.len() == 1 {
        return Ok(());
    }
    let session = current_session(&state)?;
    let borrowed: Vec<(&str, &str)> = params
        .iter()
        .map(|(key, value)| (*key, value.as_str()))
        .collect();
    session_request(&session, "updatePlaylist.view", &borrowed).await?;
    Ok(())
}

fn playlist_cover_issue(server_type: Option<&str>, version: Option<&str>) -> Option<String> {
    let Some(version) =
        version.filter(|_| server_type.is_some_and(|kind| kind.eq_ignore_ascii_case("navidrome")))
    else {
        return Some(
            "Splynt couldn't tell that this server is Navidrome, so it can't upload a cover."
                .into(),
        );
    };
    let numeric = version
        .split(|ch: char| !ch.is_ascii_digit() && ch != '.')
        .next()
        .unwrap_or_default();
    let mut parts = numeric.split('.');
    let major = parts.next().and_then(|part| part.parse::<u32>().ok());
    let minor = parts.next().unwrap_or("0").parse::<u32>().ok();
    if major.zip(minor).is_some_and(|version| version >= (0, 61)) {
        return None;
    }
    Some(format!(
        "Custom covers need Navidrome 0.61 or newer. Your server runs {version}."
    ))
}

fn validate_playlist_cover(jpeg: &[u8]) -> Result<(), String> {
    if jpeg.len() > MAX_PLAYLIST_COVER_BYTES {
        return Err("The playlist cover is too large.".into());
    }
    if !jpeg.starts_with(&[0xff, 0xd8, 0xff]) || !jpeg.ends_with(&[0xff, 0xd9]) {
        return Err(UNREADABLE_COVER.into());
    }
    Ok(())
}

fn playlist_cover_bytes(body: &tauri::ipc::InvokeBody) -> Result<Cow<'_, [u8]>, String> {
    let jpeg = match body {
        tauri::ipc::InvokeBody::Raw(bytes) => Cow::Borrowed(bytes.as_slice()),
        tauri::ipc::InvokeBody::Json(value) => {
            // Tauri's postMessage transport serializes the same buffer as bytes in JSON.
            let bytes = value
                .as_array()
                .ok_or_else(|| UNREADABLE_COVER.to_string())?;
            if bytes.len() > MAX_PLAYLIST_COVER_BYTES {
                return Err("The playlist cover is too large.".into());
            }
            Cow::Owned(Vec::<u8>::deserialize(value).map_err(|_| UNREADABLE_COVER.to_string())?)
        }
    };
    validate_playlist_cover(&jpeg)?;
    Ok(jpeg)
}

#[tauri::command]
pub(crate) async fn upload_playlist_cover(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, SessionState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<Option<String>, String> {
    if prefs.snapshot().offline_mode {
        return Err("Connect to your server to change the cover.".into());
    }
    let session = current_session(&state)?;
    if let Some(issue) = session.playlist_cover_issue.as_ref() {
        return Err(issue.clone());
    }
    let target = request
        .headers()
        .get("x-splynt-playlist")
        .ok_or_else(|| "Choose a playlist to update.".to_string())?;
    let mut fields = url::form_urlencoded::parse(target.as_bytes());
    let Some((_, id)) = fields.clone().find(|(key, _)| key == "id") else {
        return Err("Choose a playlist to update.".into());
    };
    // Encoding can outlast a server switch. Never send a pick to the new account.
    let scope = format!(
        "{}|{}",
        display_host(&session.identity_url),
        session.username
    );
    if !fields.any(|(key, value)| key == "profile" && value == scope) {
        return Err("The active server changed. Open the playlist and try again.".into());
    }
    if !is_native(&id) || matches!(id.trim(), "" | "." | "..") {
        return Err("This playlist doesn't support custom covers.".into());
    }
    let jpeg = playlist_cover_bytes(request.body())?;
    send_playlist_cover(&session, &id, &jpeg).await
}

async fn send_playlist_cover(
    session: &ServerSession,
    id: &str,
    jpeg: &[u8],
) -> Result<Option<String>, String> {
    const REFUSED: &str = "Your server refused the cover upload. Check Navidrome's artwork upload permissions and whether your proxy forwards cover uploads.";
    let jwt = navidrome_token(session)
        .await
        .ok_or_else(|| REFUSED.to_string())?;
    let boundary = format!("Splynt-{}", uuid::Uuid::new_v4());
    let prefix = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"cover.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n");
    let suffix = format!("\r\n--{boundary}--\r\n");
    let mut body = Vec::with_capacity(prefix.len() + jpeg.len() + suffix.len());
    body.extend_from_slice(prefix.as_bytes());
    body.extend_from_slice(jpeg);
    body.extend_from_slice(suffix.as_bytes());
    let response = session
        .read_upstream(|address| {
            let mut endpoint = address.clone();
            endpoint
                .path_segments_mut()
                .map_err(|_| REFUSED.to_string())?
                .pop_if_empty()
                .extend(["api", "playlist", id, "image"]);
            Ok(session
                .client
                .post(endpoint)
                .header("X-ND-Authorization", format!("Bearer {jwt}"))
                .bearer_auth(&jwt)
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .timeout(std::time::Duration::from_secs(30))
                .body(body.clone()))
        })
        .await
        .map_err(|_| REFUSED.to_string())?;
    if !response.status().is_success() {
        return Err(REFUSED.into());
    }
    let status = response
        .json::<serde_json::Value>()
        .await
        .map_err(|_| REFUSED.to_string())?;
    if status.get("status").and_then(|value| value.as_str()) != Some("ok") {
        return Err(REFUSED.into());
    }

    // Both Subsonic playlist endpoints return the versioned cover ID. The list
    // endpoint only reads summaries, so a cover change never reloads tracks.
    let cover_art = session_request(session, "getPlaylists.view", &[])
        .await
        .ok()
        .and_then(|envelope| envelope.response.playlists)
        .and_then(|playlists| {
            playlists
                .playlist
                .into_iter()
                .find(|playlist| playlist.id == id)
        })
        .and_then(|playlist| playlist.cover_art)
        .filter(|cover_art| !cover_art.is_empty());
    Ok(cover_art)
}

#[tauri::command]
pub(crate) async fn rename_playlist(
    playlist_id: String,
    name: String,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Enter a playlist name.".to_string());
    }
    let session = current_session(&state)?;
    let _edit = session.playlist_edits.lock().await;
    session_request(
        &session,
        "updatePlaylist.view",
        &[("playlistId", &playlist_id), ("name", trimmed)],
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn delete_playlist(
    playlist_id: String,
    state: tauri::State<'_, SessionState>,
) -> Result<(), String> {
    let session = current_session(&state)?;
    let _edit = session.playlist_edits.lock().await;
    session_request(&session, "deletePlaylist.view", &[("id", &playlist_id)]).await?;
    Ok(())
}

/// Subsonic has no reorder verb: updatePlaylist only adds and removes. The
/// order is rewritten by clearing the playlist and re-adding in the new
/// sequence, which is why the caller is expected to confirm first.
#[tauri::command]
pub(crate) async fn set_playlist_songs(
    playlist_id: String,
    song_ids: Vec<String>,
    expected_song_ids: Option<Vec<String>>,
    state: tauri::State<'_, SessionState>,
) -> Result<PlaylistDetail, String> {
    if song_ids.len() > 5_000 {
        return Err("That playlist is too large to reorder.".to_string());
    }
    let session = current_session(&state)?;
    let _edit = session.playlist_edits.lock().await;
    let existing = server_playlist(&session, &playlist_id).await?;
    if let Some(expected) = expected_song_ids {
        if existing
            .songs
            .iter()
            .map(|song| &song.id)
            .ne(expected.iter())
        {
            return Err("The playlist changed before the order could be saved.".into());
        }
    }

    let mut params: Vec<(&str, String)> = vec![("playlistId", playlist_id.clone())];
    // Descending, so each removal index still refers to the original list.
    for index in (0..existing.songs.len()).rev() {
        params.push(("songIndexToRemove", index.to_string()));
    }
    for id in &song_ids {
        params.push(("songIdToAdd", id.clone()));
    }
    let borrowed: Vec<(&str, &str)> = params
        .iter()
        .map(|(key, value)| (*key, value.as_str()))
        .collect();
    session_request(&session, "updatePlaylist.view", &borrowed).await?;

    server_playlist(&session, &playlist_id).await
}

#[tauri::command]
pub(crate) async fn list_downloads(
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
    downloads: tauri::State<'_, DownloadState>,
) -> Result<Vec<DownloadItem>, String> {
    let _guard = downloads.manifest_lock.lock().await;
    Ok(
        read_download_manifest(&current_download_profile_dir(&app, &state)?)
            .await
            .items,
    )
}

#[tauri::command]
pub(crate) async fn download_song(
    song: SongSummary,
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
    downloads: tauri::State<'_, DownloadState>,
    prefs: tauri::State<'_, PlaybackPrefsState>,
) -> Result<DownloadItem, String> {
    if song.id.is_empty() || song.id.len() > 1_024 {
        return Err("That song cannot be downloaded.".to_string());
    }
    let prefs = prefs.snapshot();
    if prefs.offline_mode {
        return Err("Offline mode is on. Turn it off to download new music.".to_string());
    }
    let requested_format = sanitized_format(&prefs.download_format).map(str::to_string);
    let session = current_session(&state)?;
    if let Ok(mut cancelled) = downloads.cancelled.lock() {
        cancelled.remove(&song.id);
    }
    let directory = download_profile_dir(&app, &session)?;
    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(|_| "The downloads folder could not be created.".to_string())?;
    let file_name = download_file_name(&song, requested_format.as_deref());
    let destination = directory.join(&file_name);
    let partial = directory.join(format!("{file_name}.part"));
    {
        let _guard = downloads.manifest_lock.lock().await;
        let manifest = read_download_manifest(&directory).await;
        if let Some(item) = manifest.items.iter().find(|item| item.song.id == song.id) {
            if destination.is_file() {
                return Ok(item.clone());
            }
        }
    }

    let existing = tokio::fs::metadata(&partial)
        .await
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    let response = session
        .read_upstream(|address| {
            let mut url = match requested_format.as_deref() {
                Some(format) => {
                    let mut url = authenticated_url(&session, address, "stream.view")?;
                    url.query_pairs_mut().append_pair("format", format);
                    if prefs.download_bit_rate > 0 && format != "wav" {
                        url.query_pairs_mut()
                            .append_pair("maxBitRate", &prefs.download_bit_rate.to_string());
                    }
                    url
                }
                None => authenticated_url(&session, address, "download.view")?,
            };
            url.query_pairs_mut().append_pair("id", &song.id);
            let mut request = session.client.get(url);
            if existing > 0 {
                request = request.header(header::RANGE, format!("bytes={existing}-"));
            }
            Ok(request)
        })
        .await?;
    if !response.status().is_success() {
        return Err(format!(
            "The server could not download this track (HTTP {}).",
            response.status().as_u16()
        ));
    }
    let resumed = existing > 0 && response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    let starting_bytes = if resumed { existing } else { 0 };
    let total = response
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.rsplit('/').next())
        .and_then(|value| value.parse::<u64>().ok())
        .or_else(|| {
            response
                .content_length()
                .map(|length| length + starting_bytes)
        });
    let mut options = tokio::fs::OpenOptions::new();
    options.create(true).write(true);
    if resumed {
        options.append(true);
    } else {
        options.truncate(true);
    }
    let mut file = options
        .open(&partial)
        .await
        .map_err(|_| "The download file could not be opened.".to_string())?;
    let mut received = starting_bytes;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let is_cancelled = downloads
            .cancelled
            .lock()
            .map(|cancelled| cancelled.contains(&song.id))
            .unwrap_or(false);
        if is_cancelled {
            emit_download_progress(&app, &song.id, received, total, "paused", None);
            return Err("Download paused. Resume it whenever you are ready.".to_string());
        }
        let chunk =
            chunk.map_err(|_| "The download was interrupted. It can be resumed.".to_string())?;
        file.write_all(&chunk)
            .await
            .map_err(|_| "The downloaded data could not be saved.".to_string())?;
        received += chunk.len() as u64;
        emit_download_progress(&app, &song.id, received, total, "downloading", None);
    }
    file.flush()
        .await
        .map_err(|_| "The download could not be finalized.".to_string())?;
    drop(file);
    if destination.exists() {
        let _ = tokio::fs::remove_file(&destination).await;
    }
    tokio::fs::rename(&partial, &destination)
        .await
        .map_err(|_| "The download could not be finalized.".to_string())?;
    let item = DownloadItem {
        song,
        bytes: received,
        downloaded_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        file_name,
    };
    {
        let _guard = downloads.manifest_lock.lock().await;
        let mut manifest = read_download_manifest(&directory).await;
        manifest
            .items
            .retain(|existing| existing.song.id != item.song.id);
        manifest.items.push(item.clone());
        write_download_manifest(&directory, &manifest).await?;
    }
    emit_download_progress(&app, &item.song.id, received, total, "complete", None);
    Ok(item)
}

#[tauri::command]
pub(crate) fn pause_download(
    id: String,
    downloads: tauri::State<'_, DownloadState>,
) -> Result<(), String> {
    downloads
        .cancelled
        .lock()
        .map_err(|_| "The download could not be paused.".to_string())?
        .insert(id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn remove_download(
    id: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
    downloads: tauri::State<'_, DownloadState>,
) -> Result<(), String> {
    let _guard = downloads.manifest_lock.lock().await;
    let directory = current_download_profile_dir(&app, &state)?;
    let mut manifest = read_download_manifest(&directory).await;
    if let Some(item) = manifest.items.iter().find(|item| item.song.id == id) {
        let _ = tokio::fs::remove_file(directory.join(&item.file_name)).await;
        let _ = tokio::fs::remove_file(directory.join(format!("{}.part", item.file_name))).await;
    }
    manifest.items.retain(|item| item.song.id != id);
    write_download_manifest(&directory, &manifest).await
}

#[tauri::command]
pub(crate) async fn clear_downloads(
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
    downloads: tauri::State<'_, DownloadState>,
) -> Result<(), String> {
    let _guard = downloads.manifest_lock.lock().await;
    let directory = current_download_profile_dir(&app, &state)?;
    if directory.exists() {
        tokio::fs::remove_dir_all(&directory)
            .await
            .map_err(|_| "The downloads folder could not be cleared.".to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn set_playback_prefs(
    prefs: PlaybackPrefs,
    state: tauri::State<'_, PlaybackPrefsState>,
) -> Result<(), String> {
    *state
        .0
        .lock()
        .map_err(|_| "Playback preferences could not be applied.".to_string())? = prefs;
    Ok(())
}

#[tauri::command]
pub(crate) async fn cache_stats(app: tauri::AppHandle) -> Result<CacheStats, String> {
    let directory = artwork_cache_dir(&app)
        .ok_or_else(|| "No profile is available for cached artwork.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || directory_stats(&directory))
        .await
        .map_err(|_| "Cached artwork could not be measured.".to_string())
}

#[tauri::command]
pub(crate) async fn clear_artwork_cache(app: tauri::AppHandle) -> Result<(), String> {
    let Some(directory) = artwork_cache_dir(&app) else {
        return Ok(());
    };
    if directory.exists() {
        tokio::fs::remove_dir_all(directory)
            .await
            .map_err(|_| "Cached artwork could not be cleared.".to_string())?;
    }
    Ok(())
}

fn download_profile_dir(
    app: &tauri::AppHandle,
    session: &ServerSession,
) -> Result<PathBuf, String> {
    download_profile_dir_for_identity(app, session.identity_url.as_str(), &session.username)
}

fn download_profile_dir_for_identity(
    app: &tauri::AppHandle,
    server: &str,
    username: &str,
) -> Result<PathBuf, String> {
    let scope = profile_scope(server, username);
    app.path()
        .app_data_dir()
        .map(|path| path.join("downloads").join(scope))
        .map_err(|_| "The application data folder is unavailable.".to_string())
}

fn profile_scope(server: &str, username: &str) -> String {
    let identity = format!(
        "{}|{}",
        normalize_server(server),
        username.trim().to_lowercase()
    );
    let digest = sha2::Sha256::digest(identity.as_bytes());
    digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
}

fn active_download_profile_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let saved = load_active_profile()?
        .ok_or_else(|| "No saved profile is available for offline downloads.".to_string())?;
    download_profile_dir_for_identity(app, &saved.server, &saved.username)
}

fn current_download_profile_dir(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, SessionState>,
) -> Result<PathBuf, String> {
    match current_session(state) {
        Ok(session) => download_profile_dir(app, &session),
        Err(_) => active_download_profile_dir(app),
    }
}

fn download_file_name(song: &SongSummary, requested_format: Option<&str>) -> String {
    let digest = sha2::Sha256::digest(song.id.as_bytes());
    let stem = digest[..20]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if let Some(format) = requested_format {
        return format!("{stem}.{format}");
    }
    let suffix = song
        .suffix
        .as_deref()
        .filter(|value| !value.is_empty() && value.len() <= 8)
        .filter(|value| {
            value
                .chars()
                .all(|character| character.is_ascii_alphanumeric())
        })
        .unwrap_or("audio")
        .to_lowercase();
    format!("{stem}.{suffix}")
}

async fn read_download_manifest(directory: &FilePath) -> DownloadManifest {
    let path = directory.join("manifest.json");
    tokio::fs::read(path)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| DownloadManifest {
            version: 1,
            items: Vec::new(),
        })
}

async fn write_download_manifest(
    directory: &FilePath,
    manifest: &DownloadManifest,
) -> Result<(), String> {
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(|_| "The downloads folder could not be created.".to_string())?;
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|_| "Download metadata could not be prepared.".to_string())?;
    let path = directory.join("manifest.json");
    let temporary = directory.join("manifest.json.tmp");
    tokio::fs::write(&temporary, bytes)
        .await
        .map_err(|_| "Download metadata could not be saved.".to_string())?;
    if path.exists() {
        let _ = tokio::fs::remove_file(&path).await;
    }
    tokio::fs::rename(temporary, path)
        .await
        .map_err(|_| "Download metadata could not be finalized.".to_string())
}

fn emit_download_progress(
    app: &tauri::AppHandle,
    id: &str,
    received: u64,
    total: Option<u64>,
    status: &'static str,
    message: Option<String>,
) {
    let _ = app.emit(
        "download-progress",
        DownloadProgress {
            id: id.to_string(),
            received,
            total,
            status,
            message,
        },
    );
}

async fn downloaded_path_for_playback(app: &tauri::AppHandle, id: &str) -> Option<PathBuf> {
    let session_dir = current_session(&app.state::<SessionState>())
        .ok()
        .and_then(|session| download_profile_dir(app, &session).ok());
    let saved_dir = active_download_profile_dir(app).ok();
    for directory in [session_dir, saved_dir].into_iter().flatten() {
        let manifest = read_download_manifest(&directory).await;
        let Some(item) = manifest.items.into_iter().find(|item| item.song.id == id) else {
            continue;
        };
        let path = directory.join(item.file_name);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

fn active_artwork_cache_path(app: &tauri::AppHandle, id: &str) -> Option<PathBuf> {
    let directory = artwork_cache_dir(app)?;
    let digest = sha2::Sha256::digest(id.as_bytes());
    let name = digest[..20]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Some(directory.join(format!("{name}.media")))
}

/// Scoped to the signed-in session when there is one, so artwork still caches
/// for a login the user chose not to save.
fn artwork_cache_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let scope = match current_session(&app.state::<SessionState>()) {
        Ok(session) => profile_scope(session.identity_url.as_str(), &session.username),
        Err(_) => {
            let saved = load_active_profile().ok()??;
            profile_scope(&saved.server, &saved.username)
        }
    };
    app.path()
        .app_cache_dir()
        .ok()
        .map(|path| path.join("artwork").join(scope))
}

fn directory_stats(directory: &FilePath) -> CacheStats {
    let mut stats = CacheStats::default();
    let mut pending = vec![directory.to_path_buf()];
    while let Some(path) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(path) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if metadata.is_dir() {
                pending.push(entry.path());
            } else if metadata.is_file() {
                stats.files += 1;
                stats.bytes = stats.bytes.saturating_add(metadata.len());
            }
        }
    }
    stats
}

fn parse_byte_range(
    value: Option<&reqwest::header::HeaderValue>,
    length: u64,
) -> Option<(u64, u64)> {
    let value = value?.to_str().ok()?.strip_prefix("bytes=")?;
    if value.contains(',') {
        return None;
    }
    let (start, end) = value.split_once('-')?;
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?.min(length);
        return Some((length.saturating_sub(suffix), length.saturating_sub(1)));
    }
    let start = start.parse::<u64>().ok()?;
    if start >= length {
        return None;
    }
    let end = if end.is_empty() {
        length - 1
    } else {
        end.parse::<u64>().ok()?.min(length - 1)
    };
    (end >= start).then_some((start, end))
}

async fn local_media_response(path: PathBuf, headers: &HeaderMap) -> Response<Body> {
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return media_error(
            StatusCode::NOT_FOUND,
            "The downloaded track is unavailable.",
        );
    };
    let Ok(metadata) = file.metadata().await else {
        return media_error(
            StatusCode::NOT_FOUND,
            "The downloaded track is unavailable.",
        );
    };
    let full_length = metadata.len();
    if full_length == 0 {
        return media_error(StatusCode::NOT_FOUND, "The downloaded track is empty.");
    }
    let mut signature = [0_u8; 12];
    let signature_length = file.read(&mut signature).await.unwrap_or(0);
    let requested = headers.get(header::RANGE);
    let (start, end, status) = match requested {
        Some(value) => match parse_byte_range(Some(value), full_length) {
            Some((start, end)) => (start, end, StatusCode::PARTIAL_CONTENT),
            None => {
                // The header matters on this path too, not just the success
                // one: the audio elements are CORS-checked so the equalizer
                // can route them through Web Audio, and a 416 without it
                // reaches the player as an opaque CORS failure rather than as
                // the range error it is.
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header("Access-Control-Allow-Origin", "*")
                    .header(header::CONTENT_RANGE, format!("bytes */{full_length}"))
                    .body(Body::empty())
                    .unwrap_or_else(|_| Response::new(Body::empty()));
            }
        },
        None => (0, full_length - 1, StatusCode::OK),
    };
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return media_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "The downloaded track could not be read.",
        );
    }
    let content_length = end - start + 1;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    let content_type = if signature_length >= 3 && signature[..3] == [0xff, 0xd8, 0xff] {
        "image/jpeg"
    } else if signature_length >= 8 && signature[..8] == [137, 80, 78, 71, 13, 10, 26, 10] {
        "image/png"
    } else if signature_length >= 12 && &signature[..4] == b"RIFF" && &signature[8..12] == b"WEBP" {
        "image/webp"
    } else if signature_length >= 6
        && (&signature[..6] == b"GIF87a" || &signature[..6] == b"GIF89a")
    {
        "image/gif"
    } else {
        match extension.to_ascii_lowercase().as_str() {
            "mp3" => "audio/mpeg",
            "m4a" | "mp4" | "aac" => "audio/mp4",
            "flac" => "audio/flac",
            "ogg" | "opus" => "audio/ogg",
            "wav" => "audio/wav",
            _ => "application/octet-stream",
        }
    };
    let mut builder = Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, content_length)
        .header("X-Splice-Source", "download")
        .header("Cache-Control", "private, max-age=31536000, immutable");
    if status == StatusCode::PARTIAL_CONTENT {
        builder = builder.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{full_length}"),
        );
    }
    builder
        .body(Body::from_stream(ReaderStream::new(
            file.take(content_length),
        )))
        .unwrap_or_else(|_| {
            media_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "The downloaded track is unavailable.",
            )
        })
}

pub(crate) async fn start_media_proxy(app: tauri::AppHandle) -> Result<MediaProxyState, String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|error| format!("The protected media listener could not start: {error}"))?;
    let address = listener
        .local_addr()
        .map_err(|error| format!("The protected media address is unavailable: {error}"))?;
    let token: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(48)
        .map(char::from)
        .collect();
    let router = Router::new()
        .route("/{kind}", get(proxy_media_http))
        .with_state(MediaRouterState {
            app,
            token: token.clone(),
        });
    tauri::async_runtime::spawn(async move {
        if let Err(error) = axum::serve(listener, router).await {
            eprintln!("protected media listener stopped: {error}");
        }
    });
    Ok(MediaProxyState {
        base_url: format!("http://{address}"),
        token,
    })
}

#[tauri::command]
pub(crate) fn media_url(
    kind: String,
    id: String,
    proxy: tauri::State<'_, MediaProxyState>,
) -> Result<String, String> {
    if !matches!(kind.as_str(), "cover" | "stream") || id.is_empty() {
        return Err("Invalid media request.".to_string());
    }
    let mut url = Url::parse(&format!("{}/{kind}", proxy.base_url))
        .map_err(|_| "Could not create the protected media address.".to_string())?;
    url.query_pairs_mut()
        .append_pair("id", &id)
        .append_pair("token", &proxy.token);
    Ok(url.to_string())
}

async fn proxy_media_http(
    State(router): State<MediaRouterState>,
    Path(kind): Path<String>,
    Query(query): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response<Body> {
    if query.token != router.token {
        return media_error(StatusCode::UNAUTHORIZED, "Invalid protected media token.");
    }
    let endpoint = match kind.as_str() {
        "cover" => "getCoverArt.view",
        "stream" => "stream.view",
        _ => return media_error(StatusCode::NOT_FOUND, "Unknown media type."),
    };
    if query.id.is_empty() {
        return media_error(StatusCode::BAD_REQUEST, "Missing media identifier.");
    }
    if kind == "stream" {
        if let Some(path) = downloaded_path_for_playback(&router.app, &query.id).await {
            return local_media_response(path, &headers).await;
        }
    }
    if kind == "cover" {
        if let Some(path) = active_artwork_cache_path(&router.app, &query.id) {
            if path.is_file() {
                return local_media_response(path, &headers).await;
            }
        }
    }
    let prefs = router.app.state::<PlaybackPrefsState>().snapshot();
    if prefs.offline_mode {
        return media_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Offline mode is on. Only downloaded music is available.",
        );
    }
    let session = match current_session(&router.app.state::<SessionState>()) {
        Ok(session) => session,
        Err(_) => return media_error(StatusCode::UNAUTHORIZED, "Sign in to play media."),
    };
    let upstream = session
        .read_upstream(|address| {
            let mut url = authenticated_url(&session, address, endpoint)?;
            url.query_pairs_mut().append_pair("id", &query.id);
            if kind == "cover" {
                url.query_pairs_mut().append_pair("size", "800");
            } else {
                match sanitized_format(&prefs.stream_format) {
                    Some(format) => {
                        url.query_pairs_mut().append_pair("format", format);
                        if prefs.stream_bit_rate > 0 && format != "wav" {
                            url.query_pairs_mut()
                                .append_pair("maxBitRate", &prefs.stream_bit_rate.to_string());
                        }
                    }
                    None => {
                        url.query_pairs_mut().append_pair("format", "raw");
                    }
                }
                url.query_pairs_mut()
                    .append_pair("estimateContentLength", "true");
            }
            let mut request = session.client.get(url);
            if let Some(range) = headers.get(header::RANGE) {
                request = request.header(header::RANGE, range);
            }
            Ok(request)
        })
        .await;
    let upstream = match upstream {
        Ok(response) => response,
        Err(_) => return media_error(StatusCode::BAD_GATEWAY, "The media server is unavailable."),
    };
    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let upstream_headers = upstream.headers().clone();
    if kind == "cover" && status.is_success() {
        let bytes = match upstream.bytes().await {
            Ok(bytes) => bytes,
            Err(_) => return media_error(StatusCode::BAD_GATEWAY, "Artwork is unavailable."),
        };
        if let Some(path) = active_artwork_cache_path(&router.app, &query.id) {
            if let Some(parent) = path.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
                let temporary = path.with_extension("tmp");
                if tokio::fs::write(&temporary, &bytes).await.is_ok() {
                    if path.exists() {
                        let _ = tokio::fs::remove_file(&path).await;
                    }
                    let _ = tokio::fs::rename(temporary, path).await;
                }
            }
        }
        let mut builder = Response::builder()
            .status(status)
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "private, max-age=31536000, immutable")
            .header(header::CONTENT_LENGTH, bytes.len());
        if let Some(value) = upstream_headers.get(header::CONTENT_TYPE) {
            builder = builder.header(header::CONTENT_TYPE, value);
        }
        return builder.body(Body::from(bytes)).unwrap_or_else(|_| {
            media_error(StatusCode::INTERNAL_SERVER_ERROR, "Artwork is unavailable.")
        });
    }
    let mut builder = Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        // A successful cover returned above, so a cover reaching here is an
        // error. Caching it for a day kept a passing server hiccup on screen
        // as missing artwork for the rest of the session.
        .header("Cache-Control", "no-store");
    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(value) = upstream_headers.get(&name) {
            builder = builder.header(name.as_str(), value);
        }
    }
    builder
        .body(Body::from_stream(upstream.bytes_stream()))
        .unwrap_or_else(|_| media_error(StatusCode::INTERNAL_SERVER_ERROR, "Media is unavailable."))
}

fn media_error(status: StatusCode, message: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .body(Body::from(message.to_string()))
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

fn current_session(state: &tauri::State<'_, SessionState>) -> Result<ServerSession, String> {
    state
        .0
        .lock()
        .map_err(|_| "The desktop session is unavailable.".to_string())?
        .clone()
        .ok_or_else(|| "Sign in to your music server first.".to_string())
}

async fn album_list(
    session: &ServerSession,
    list_type: &str,
    size: u32,
) -> Result<Vec<AlbumSummary>, String> {
    album_list_page(session, list_type, size, 0).await
}

async fn album_list_page(
    session: &ServerSession,
    list_type: &str,
    size: u32,
    offset: u32,
) -> Result<Vec<AlbumSummary>, String> {
    let size = size.to_string();
    let offset = offset.to_string();
    let response = session_request(
        session,
        "getAlbumList2.view",
        &[("type", list_type), ("size", &size), ("offset", &offset)],
    )
    .await?;
    Ok(response
        .response
        .album_list2
        .unwrap_or_else(AlbumList::default)
        .album)
}

async fn all_albums(session: &ServerSession) -> Result<Vec<AlbumSummary>, String> {
    const PAGE_SIZE: u32 = 500;
    const MAX_ALBUMS: usize = 50_000;
    let mut albums = Vec::new();
    loop {
        let page = album_list_page(
            session,
            "alphabeticalByArtist",
            PAGE_SIZE,
            albums.len() as u32,
        )
        .await?;
        let is_last = page.len() < PAGE_SIZE as usize;
        albums.extend(page);
        if is_last || albums.len() >= MAX_ALBUMS {
            albums.truncate(MAX_ALBUMS);
            return Ok(albums);
        }
    }
}

impl ServerSession {
    fn offline(&self) -> bool {
        self.addresses.prefs.snapshot().offline_mode
    }

    fn address_snapshot(&self) -> (Url, u64) {
        let selection = self
            .addresses
            .selection
            .lock()
            .expect("address selection lock");
        (selection.active.clone(), selection.revision)
    }

    async fn request_address(&self) -> Result<(Url, u64), String> {
        let (active, revision, configured, has_alternatives) = {
            let selection = self
                .addresses
                .selection
                .lock()
                .expect("address selection lock");
            let configured = selection.configured.contains(&selection.active);
            (
                selection.active.clone(),
                selection.revision,
                configured,
                selection.configured.len() > 1 || !configured,
            )
        };
        if has_alternatives && self.offline() {
            return Err("Offline mode is on. Turn it off to connect to a server address.".into());
        }
        if configured {
            return Ok((active, revision));
        }
        self.recover_address(&active, revision)
            .await
            .map(|_| self.address_snapshot())
            .ok_or_else(|| "None of this server's addresses are answering.".into())
    }

    fn configured_addresses(&self) -> Vec<Url> {
        self.addresses
            .selection
            .lock()
            .expect("address selection lock")
            .configured
            .clone()
    }

    fn has_alternatives(&self) -> bool {
        let selection = self
            .addresses
            .selection
            .lock()
            .expect("address selection lock");
        selection.configured.len() > 1 || !selection.configured.contains(&selection.active)
    }

    fn select_address(&self, address: &Url) {
        let mut selection = self
            .addresses
            .selection
            .lock()
            .expect("address selection lock");
        selection.active = address.clone();
        selection.revision += 1;
    }

    fn working_address(&self) -> Option<String> {
        let selection = self
            .addresses
            .selection
            .lock()
            .expect("address selection lock");
        (selection.configured.len() > 1).then(|| address_string(&selection.active))
    }

    fn remember_working_address(&self) {
        if let Some(id) = self
            .addresses
            .profile_id
            .clone()
            .filter(|_| self.working_address().is_some())
        {
            let session = self.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let (active, _) = session.address_snapshot();
                let _ = record_working_address(&id, &active);
            });
        }
    }

    async fn ping_address(&self, address: &Url, timeout: Duration) -> Result<Envelope, String> {
        if self.offline() {
            return Err("Offline mode is on. Turn it off to connect to a server address.".into());
        }
        // A well-formed Subsonic error is an answer. Authentication is checked
        // by the caller after selecting the endpoint.
        api_request(self, address, "ping.view", &[], timeout)
            .await
            .map_err(Into::into)
    }

    async fn walk_addresses(
        &self,
        candidates: &[Url],
        skip: Option<&Url>,
        budget: Duration,
    ) -> Result<(Url, Envelope), String> {
        let deadline = tokio::time::Instant::now() + budget;
        let mut first_error = None;
        for address in candidates {
            if Some(address) == skip {
                continue;
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() || self.offline() {
                break;
            }
            match self
                .ping_address(address, ADDRESS_TIMEOUT.min(remaining))
                .await
            {
                Ok(ping) => return Ok((address.clone(), ping)),
                Err(error) => {
                    first_error.get_or_insert(error);
                }
            }
        }
        Err(first_error.unwrap_or_else(|| {
            if self.offline() {
                "Offline mode is on. Turn it off to connect to a server address.".into()
            } else {
                "None of this server's addresses are answering.".into()
            }
        }))
    }

    // The caller holds the walk lock so settings edits, explicit selections
    // and automatic recovery cannot overwrite each other's results.
    async fn recheck_addresses(&self) -> Result<Option<String>, String> {
        let configured = self.configured_addresses();
        let (active, _) = self.address_snapshot();
        let (next, _) = self
            .walk_addresses(&configured, None, ADDRESS_WALK_LIMIT)
            .await
            .map_err(|_| "None of this server's addresses are answering.".to_string())?;
        self.select_address(&next);
        self.remember_working_address();
        Ok((next != active).then(|| display_host(&next)))
    }

    async fn recover_address(&self, failed: &Url, revision: u64) -> Option<Url> {
        if !self.has_alternatives() || self.offline() {
            return None;
        }
        let _walk = self.addresses.walk.lock().await;
        if self.offline() {
            return None;
        }
        let (active, current_revision) = self.address_snapshot();
        if current_revision != revision && active != *failed {
            return Some(active);
        }
        if current_revision != revision {
            return None;
        }
        let configured = self.configured_addresses();
        let next = self
            .walk_addresses(&configured, Some(failed), ADDRESS_WALK_LIMIT)
            .await
            .ok()
            .map(|(url, _)| url);
        // Also advances the revision when the walk is exhausted, so other
        // requests from the same burst share its outcome.
        self.select_address(next.as_ref().unwrap_or(&active));
        if next.is_some() {
            self.remember_working_address();
        }
        next
    }

    async fn read_upstream(
        &self,
        build: impl Fn(&Url) -> Result<reqwest::RequestBuilder, String> + Send,
    ) -> Result<reqwest::Response, String> {
        let (active, revision) = self.request_address().await?;
        let response = self.send_upstream(build(&active)?, &active).await;
        let unavailable = match &response {
            Ok(response) => unavailable_status(response.status()),
            Err(_) => true,
        };
        if unavailable {
            if let Some(next) = self.recover_address(&active, revision).await {
                return self.send_upstream(build(&next)?, &next).await;
            }
        }
        response
    }

    async fn send_upstream(
        &self,
        request: reqwest::RequestBuilder,
        address: &Url,
    ) -> Result<reqwest::Response, String> {
        // Bound the wait for headers on multiple-address profiles. Once the
        // server responds, let the media body stream for as long as needed.
        let sent = if self.has_alternatives() {
            tokio::time::timeout(Duration::from_secs(8), request.send())
                .await
                .map_err(|_| format!("{} didn't answer in time.", display_host(address)))?
        } else {
            request.send().await
        };
        sent.map_err(|error| connection_error(error, address))
    }
}

async fn session_request(
    session: &ServerSession,
    endpoint: &str,
    extra: &[(&str, &str)],
) -> Result<Envelope, String> {
    let (active, revision) = session.request_address().await?;
    let timeout = Duration::from_secs(if session.has_alternatives() { 8 } else { 30 });
    let mut response = api_request(session, &active, endpoint, extra, timeout).await;
    if response.as_ref().is_err_and(|error| error.unavailable) {
        if let Some(next) = session.recover_address(&active, revision).await {
            // A lost response may still have applied a write, such as adding
            // tracks or submitting a scrobble. Only reads can safely replay.
            if endpoint.starts_with("get") || endpoint.starts_with("search") {
                response = api_request(session, &next, endpoint, extra, timeout).await;
            }
        }
    }
    let response = response?;
    ensure_ok(&response)?;
    Ok(response)
}

struct ApiRequestError {
    message: String,
    unavailable: bool,
}

impl From<ApiRequestError> for String {
    fn from(error: ApiRequestError) -> Self {
        error.message
    }
}

fn unavailable_status(status: reqwest::StatusCode) -> bool {
    matches!(status.as_u16(), 408 | 502 | 503 | 504)
}

async fn api_request(
    session: &ServerSession,
    base_url: &Url,
    endpoint: &str,
    extra: &[(&str, &str)],
    timeout: Duration,
) -> Result<Envelope, ApiRequestError> {
    let url = endpoint_url(base_url, endpoint).map_err(|message| ApiRequestError {
        message,
        unavailable: false,
    })?;
    let mut query = vec![
        ("u", session.username.as_str()),
        ("t", session.token.as_str()),
        ("s", session.salt.as_str()),
        ("v", API_VERSION),
        ("c", CLIENT_NAME),
        ("f", "json"),
    ];
    query.extend_from_slice(extra);
    let response = session
        .client
        .get(url)
        .query(&query)
        .timeout(timeout)
        .send()
        .await
        .map_err(|error| ApiRequestError {
            unavailable: !error.is_builder(),
            message: connection_error(error, base_url),
        })?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(ApiRequestError { unavailable: false, message: format!(
            "{} turned the request away before it reached the music server. If a login gate sits in front of it, add its headers under Advanced.",
            display_host(base_url)
        ) });
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(ApiRequestError {
            unavailable: true,
            message: format!(
                "No music server answered at {}. Check the address and its path.",
                display_host(base_url)
            ),
        });
    }
    if !status.is_success() {
        return Err(ApiRequestError {
            unavailable: unavailable_status(status),
            message: format!(
                "{} answered with an error (HTTP {}). Try again in a moment.",
                display_host(base_url),
                status.as_u16()
            ),
        });
    }
    response
        .json::<Envelope>()
        .await
        .map_err(|error| ApiRequestError {
            unavailable: true,
            message: if error.is_timeout() || error.is_body() {
                connection_error(error, base_url)
            } else {
                "That address answered, but it isn't a Navidrome or Subsonic server.".into()
            },
        })
}

fn authenticated_url(
    session: &ServerSession,
    base_url: &Url,
    endpoint: &str,
) -> Result<Url, String> {
    let mut url = endpoint_url(base_url, endpoint)?;
    url.query_pairs_mut()
        .append_pair("u", &session.username)
        .append_pair("t", &session.token)
        .append_pair("s", &session.salt)
        .append_pair("v", API_VERSION)
        .append_pair("c", CLIENT_NAME);
    Ok(url)
}

fn ensure_ok(envelope: &Envelope) -> Result<(), String> {
    if envelope.response.status.eq_ignore_ascii_case("ok") {
        return Ok(());
    }
    // Subsonic's error codes: 40 is a wrong username or password, 41 a
    // server that does not accept token sign-in.
    match envelope
        .response
        .error
        .as_ref()
        .and_then(|error| error.code)
    {
        Some(40) => return Err(PASSWORD_REJECTED.to_string()),
        Some(41) => {
            return Err("This server doesn't support the secure sign-in Splynt uses.".to_string())
        }
        _ => {}
    }
    Err(envelope
        .response
        .error
        .as_ref()
        .and_then(|error| error.message.clone())
        .unwrap_or_else(|| "The server rejected this request.".to_string()))
}

fn connection_error(error: reqwest::Error, base_url: &Url) -> String {
    // The library's own error text ("error sending request for url ...")
    // never reaches the window. The log keeps the detail, minus the URL,
    // whose query carries the sign-in token.
    let error = error.without_url();
    let mut detail = serde_json::Map::new();
    detail.insert("host".into(), display_host(base_url).into());
    detail.insert("error".into(), error.to_string().into());
    crate::diagnostics::log_detail("server_connection_failed", detail);
    if error.is_timeout() {
        format!(
            "{} didn't answer in time. Check that the server is running.",
            display_host(base_url)
        )
    } else {
        format!(
            "Splynt couldn't reach {}. Check the address and try again.",
            display_host(base_url)
        )
    }
}

pub(crate) fn normalize_base_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        return Err("Enter your server address.".to_string());
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let mut url =
        Url::parse(&candidate).map_err(|_| "Enter a valid server address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("The server address must use HTTP or HTTPS.".to_string());
    }
    let mut path = url.path().trim_end_matches('/').to_string();
    for suffix in ["/app", "/login", "/rest"] {
        if path.to_ascii_lowercase().ends_with(suffix) {
            path.truncate(path.len() - suffix.len());
            break;
        }
    }
    url.set_path(if path.is_empty() { "/" } else { &path });
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

pub(crate) fn endpoint_url(base_url: &Url, endpoint: &str) -> Result<Url, String> {
    let base = base_url.as_str().trim_end_matches('/');
    Url::parse(&format!("{base}/rest/{endpoint}"))
        .map_err(|_| "Could not build the Subsonic API address.".to_string())
}

pub(crate) fn display_host(url: &Url) -> String {
    let host = url.host_str().unwrap_or("server");
    let port = url
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let path = url.path().trim_end_matches('/');
    format!("{host}{port}{path}")
}

pub(crate) fn normalize_server(server: &str) -> String {
    normalize_base_url(server)
        .map(|url| display_host(&url).to_lowercase())
        .unwrap_or_else(|_| server.trim().to_lowercase())
}

fn profile_id(credentials: &SavedCredentials) -> String {
    let identity = format!(
        "{}|{}",
        normalize_server(&credentials.server),
        credentials.username.trim().to_lowercase()
    );
    let digest = sha2::Sha256::digest(identity.as_bytes());
    digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The decoded store, held for the life of the process.
///
/// Reading the Keychain is not a free lookup on macOS, it is a user-visible
/// event: the ACL on the item is bound to the binary's code signature, so a
/// build signed ad-hoc — which is every local dev build, since the signature is
/// derived from the binary's contents and changes on every rebuild — asks the
/// user for permission on each access.
///
/// Launch alone performed two reads, `restore_session` followed by
/// `list_profiles`, so it produced two dialogs before the user had touched
/// anything. They read the same item, so the second is pure cost. Every writer
/// below refreshes this, which is why a cache is safe here: `load` is the only
/// reader and `save_credential_store` is the only writer.
static CREDENTIAL_CACHE: Mutex<Option<CredentialStore>> = Mutex::new(None);
static CREDENTIAL_WRITE_LOCK: Mutex<()> = Mutex::new(());

fn credential_write_lock() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    CREDENTIAL_WRITE_LOCK
        .lock()
        .map_err(|_| "The saved servers could not be updated.".into())
}

fn update_saved_profile(
    id: &str,
    update: impl FnOnce(&mut SavedProfile) -> Result<(), String>,
) -> Result<SavedProfile, String> {
    let _guard = credential_write_lock()?;
    let mut store = load_credential_store()?;
    let profile = store
        .profiles
        .iter_mut()
        .find(|profile| profile.id == id)
        .ok_or_else(|| "That saved server is no longer available.".to_string())?;
    update(profile)?;
    let updated = profile.clone();
    save_credential_store(&store)?;
    Ok(updated)
}

fn record_working_address(id: &str, address: &Url) -> Result<(), String> {
    let _guard = credential_write_lock()?;
    let mut store = load_credential_store()?;
    let Some(profile) = store.profiles.iter_mut().find(|profile| profile.id == id) else {
        return Ok(());
    };
    let value = address_string(address);
    if profile.credentials.last_working_address.as_ref() != Some(&value)
        && profile.credentials.address_list().contains(address)
    {
        profile.credentials.last_working_address = Some(value);
        save_credential_store(&store)?;
    }
    Ok(())
}

fn cache_credential_store(store: &CredentialStore) {
    if let Ok(mut cache) = CREDENTIAL_CACHE.lock() {
        *cache = Some(store.clone());
    }
}

fn save_credential_store(store: &CredentialStore) -> Result<(), String> {
    let serialized = serde_json::to_string(store)
        .map_err(|_| "The saved profiles could not be encoded.".to_string())?;
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|error| format!("The secure credential store is unavailable: {error}"))?;
    entry
        .set_password(&serialized)
        .map_err(|error| format!("The profiles could not be saved securely: {error}"))?;
    cache_credential_store(store);
    Ok(())
}

fn load_credential_store() -> Result<CredentialStore, String> {
    if let Ok(cache) = CREDENTIAL_CACHE.lock() {
        if let Some(store) = cache.as_ref() {
            return Ok(store.clone());
        }
    }
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|error| format!("The secure credential store is unavailable: {error}"))?;
    let serialized = match entry.get_password() {
        Ok(value) => value,
        Err(_) => {
            let empty = CredentialStore::default();
            cache_credential_store(&empty);
            return Ok(empty);
        }
    };
    if let Ok(store) = serde_json::from_str::<CredentialStore>(&serialized) {
        cache_credential_store(&store);
        return Ok(store);
    }
    if let Ok(credentials) = serde_json::from_str::<SavedCredentials>(&serialized) {
        let id = profile_id(&credentials);
        let migrated = CredentialStore {
            active_profile_id: Some(id.clone()),
            profiles: vec![SavedProfile {
                id,
                credentials,
                name: None,
                password_rejected: false,
            }],
        };
        cache_credential_store(&migrated);
        return Ok(migrated);
    }
    Err("The saved profiles are invalid.".to_string())
}

fn load_active_profile() -> Result<Option<SavedCredentials>, String> {
    let store = load_credential_store()?;
    let Some(active) = store.active_profile_id else {
        return Ok(None);
    };
    Ok(store
        .profiles
        .into_iter()
        .find(|profile| profile.id == active)
        .map(|profile| profile.credentials))
}

fn save_profile(credentials: SavedCredentials) -> Result<(), String> {
    let _guard = credential_write_lock()?;
    let mut store = load_credential_store()?;
    let id = profile_id(&credentials);
    if let Some(existing) = store.profiles.iter_mut().find(|profile| profile.id == id) {
        // A fresh sign-in replaces the login and keeps the name.
        existing.credentials = credentials;
        existing.password_rejected = false;
    } else {
        store.profiles.push(SavedProfile {
            id: id.clone(),
            credentials,
            name: None,
            password_rejected: false,
        });
    }
    store.active_profile_id = Some(id);
    save_credential_store(&store)
}

fn set_active_profile(profile_id: &str) -> Result<(), String> {
    let _guard = credential_write_lock()?;
    let mut store = load_credential_store()?;
    if !store
        .profiles
        .iter()
        .any(|profile| profile.id == profile_id)
    {
        return Err("That saved profile is no longer available.".to_string());
    }
    store.active_profile_id = Some(profile_id.to_string());
    save_credential_store(&store)
}

fn remove_profile(profile_id: &str) -> Result<(), String> {
    let _guard = credential_write_lock()?;
    let mut store = load_credential_store()?;
    store.profiles.retain(|profile| profile.id != profile_id);
    if store.active_profile_id.as_deref() == Some(profile_id) {
        store.active_profile_id = None;
    }
    save_or_delete_store(&store)?;
    crate::connect::forget_known_devices(profile_id);
    Ok(())
}

fn remove_active_profile() -> Result<(), String> {
    let _guard = credential_write_lock()?;
    let mut store = load_credential_store()?;
    let active = store.active_profile_id.take();
    if let Some(active) = &active {
        store.profiles.retain(|profile| &profile.id != active);
    }
    save_or_delete_store(&store)?;
    if let Some(active) = active {
        crate::connect::forget_known_devices(&active);
    }
    Ok(())
}

fn clear_active_profile() -> Result<(), String> {
    let _guard = credential_write_lock()?;
    let mut store = load_credential_store()?;
    store.active_profile_id = None;
    save_or_delete_store(&store)
}

fn save_or_delete_store(store: &CredentialStore) -> Result<(), String> {
    if !store.profiles.is_empty() {
        return save_credential_store(store);
    }
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|error| format!("The secure credential store is unavailable: {error}"))?;
    let _ = entry.delete_credential();
    // The item is gone, so the cached view is an empty store rather than stale.
    cache_credential_store(&CredentialStore::default());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        display_host, endpoint_url, is_guest_credit, normalize_base_url, normalize_server,
        parse_lrc, rank_playlist_suggestions,
    };
    use crate::models::{
        AlbumDetail, AlbumSummary, ArtistDetail, Envelope, PlaylistDetail, SearchResults,
        SongSummary,
    };

    fn suggestion_song(id: &str, title: &str, artist: &str) -> SongSummary {
        serde_json::from_value(serde_json::json!({ "id": id, "title": title, "artist": artist }))
            .unwrap()
    }

    #[test]
    fn listening_coverage_counts_unique_native_songs_for_the_matching_artist() {
        let song = |id: &str, artist_id: Option<&str>, play_count: u32| -> SongSummary {
            serde_json::from_value(serde_json::json!({
                "id": id, "title": id, "artist": "Band", "artistId": artist_id,
                "playCount": play_count,
            }))
            .unwrap()
        };
        let catalogue = [
            song("local", Some("band"), 0),
            song("local", Some("band"), 0),
            song("server", Some("band"), 5),
            song("unheard", Some("band"), 0),
            song("other", Some("other-band"), 5),
            song("name-only", None, 2),
            song("ext-spotify-track-entry", Some("band"), 1),
        ];
        let heard = ["local".to_string(), "removed".to_string()];
        let coverage =
            super::artist_catalogue_coverage(&catalogue, Some("band"), "Band", &heard).unwrap();
        assert_eq!((coverage.heard, coverage.total), (2, 3));
        let coverage = super::artist_catalogue_coverage(&catalogue, None, "band", &heard).unwrap();
        assert_eq!((coverage.heard, coverage.total), (1, 1));
        assert!(
            super::artist_catalogue_coverage(&catalogue, Some("missing"), "Band", &heard).is_none()
        );
    }

    #[test]
    fn playlist_suggestions_match_artist_or_genre_and_skip_existing_recordings() {
        let seed: SongSummary = serde_json::from_str(
            r#"{"id":"seed","title":"First Song","artist":"Band","genre":"Soul"}"#,
        )
        .unwrap();
        let genre_match: SongSummary = serde_json::from_str(
            r#"{"id":"genre","title":"Other Song","artist":"Singer","genres":[{"name":"Soul"}]}"#,
        )
        .unwrap();
        let explicit: SongSummary = serde_json::from_str(
            r#"{"id":"explicit","title":"Explicit track","artist":"Band","explicitStatus":"explicit"}"#,
        )
        .unwrap();
        let artist_match: SongSummary = serde_json::from_str(
            r#"{"id":"artist","title":"Different Song","artist":"Band","genre":"Jazz"}"#,
        )
        .unwrap();
        let catalogue = [
            seed.clone(),
            genre_match,
            explicit,
            artist_match,
            suggestion_song("remaster", " first  song ", "BAND"),
            suggestion_song("ext-provider-song-1", "External", "Band"),
            suggestion_song("unrelated", "Unrelated", "Someone Else"),
        ];
        let ranked = rank_playlist_suggestions(
            "playlist",
            &[seed],
            &catalogue,
            true,
            &Default::default(),
            0,
        );
        let ids: Vec<_> = ranked.iter().map(|song| song.id.as_str()).collect();
        assert_eq!(ids, ["genre", "artist"]);
    }

    #[test]
    fn empty_playlist_suggestions_start_from_likes_or_plays_and_stay_empty_without_signals() {
        let liked: SongSummary = serde_json::from_str(
            r#"{"id":"liked","title":"Liked Song","artist":"Band","starred":"2026-01-01"}"#,
        )
        .unwrap();
        let played: SongSummary = serde_json::from_str(
            r#"{"id":"played","title":"Played Song","artist":"Singer","playCount":10}"#,
        )
        .unwrap();
        let candidates = [
            suggestion_song("same", "Another Song", "Band"),
            suggestion_song("related", "Another Song", "Singer"),
        ];
        assert!(rank_playlist_suggestions(
            "playlist",
            &[],
            &candidates,
            false,
            &Default::default(),
            0
        )
        .is_empty());
        let catalogue: Vec<_> = [liked, played].into_iter().chain(candidates).collect();
        let picks =
            rank_playlist_suggestions("playlist", &[], &catalogue, false, &Default::default(), 0);
        assert_eq!(picks.len(), 2);
        assert!(picks.iter().any(|song| song.id == "related"));
    }

    #[test]
    fn large_playlist_suggestions_are_bounded_and_refresh_prefers_unseen_tracks() {
        let catalogue: Vec<_> = (0..10_100)
            .map(|i| suggestion_song(&i.to_string(), &format!("Song {i}"), "Band"))
            .collect();
        let seed = &catalogue[..10_050];
        let first =
            rank_playlist_suggestions("playlist", seed, &catalogue, false, &Default::default(), 0);
        assert_eq!(first.len(), 30);
        assert!(first
            .iter()
            .all(|song| song.id.parse::<usize>().unwrap() >= seed.len()));
        let avoiding = first.iter().map(|song| song.id.clone()).collect();
        let next = rank_playlist_suggestions("playlist", seed, &catalogue, false, &avoiding, 1);
        assert_eq!(next.len(), 30);
        assert!(next[..20].iter().all(|song| !avoiding.contains(&song.id)));
        assert!(next[20..].iter().all(|song| avoiding.contains(&song.id)));
    }

    #[test]
    fn playlist_covers_require_navidrome_061_or_newer() {
        use super::playlist_cover_issue;
        for version in ["0.61", "0.61.0 (abcdef)", "0.62.0", "1.0.0"] {
            assert_eq!(playlist_cover_issue(Some("Navidrome"), Some(version)), None);
        }
        for version in ["0.60.9", "invalid", ""] {
            assert!(playlist_cover_issue(Some("navidrome"), Some(version)).is_some());
        }
        assert!(playlist_cover_issue(Some("other"), Some("1.0.0")).is_some());
        assert!(playlist_cover_issue(Some("navidrome"), None).is_some());
    }

    #[test]
    fn playlist_cover_rejects_empty_oversized_and_non_jpeg_payloads() {
        use super::validate_playlist_cover;
        assert!(validate_playlist_cover(&[]).is_err());
        assert!(validate_playlist_cover(b"invalid image").is_err());
        let mut oversized = vec![0; 10 * 1024 * 1024 + 1];
        oversized[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
        assert!(validate_playlist_cover(&oversized).is_err());
        assert!(validate_playlist_cover(&[0xff, 0xd8, 0xff, 0xd9]).is_ok());
    }

    #[test]
    fn playlist_cover_accepts_binary_and_webview_fallback_ipc() {
        use super::playlist_cover_bytes;
        use tauri::ipc::InvokeBody;

        let raw = InvokeBody::Raw(vec![255, 216, 255, 217]);
        let json = InvokeBody::Json(serde_json::json!([255, 216, 255, 217]));
        assert_eq!(
            playlist_cover_bytes(&raw).unwrap().as_ref(),
            &[255, 216, 255, 217]
        );
        assert_eq!(
            playlist_cover_bytes(&json).unwrap().as_ref(),
            &[255, 216, 255, 217]
        );
        let invalid = InvokeBody::Json(serde_json::json!([255, 216, 255, 256]));
        assert!(playlist_cover_bytes(&invalid).is_err());
    }

    #[tokio::test]
    async fn playlist_cover_upload_uses_native_auth_and_refreshes_artwork_without_tracks() {
        use super::{open_session, send_playlist_cover};
        use axum::{body::Bytes, extract::Path, http::HeaderMap, routing::post, Json};

        let server = axum::Router::new()
            .route("/music/rest/ping.view", axum::routing::get(|| async {
                Json(serde_json::json!({"subsonic-response": {
                    "status": "ok", "type": "navidrome", "serverVersion": "0.61.0"
                }}))
            }))
            .route("/music/rest/getAlbumList2.view", axum::routing::get(|| async {
                Json(serde_json::json!({"subsonic-response": {"status": "ok"}}))
            }))
            .route("/music/api/login", post(|headers: HeaderMap, Json(credentials): Json<serde_json::Value>| async move {
                assert_eq!(headers["x-login-gate"], "test");
                assert_eq!(credentials, serde_json::json!({"username": "listener", "password": "secret"}));
                Json(serde_json::json!({"id": "jwt"}))
            }))
            .route("/music/api/playlist/{id}/image", post(|Path(id): Path<String>, headers: HeaderMap, body: Bytes| async move {
                assert_eq!(headers["x-login-gate"], "test");
                assert_eq!(headers["x-nd-authorization"], "Bearer jwt");
                assert_eq!(headers["authorization"], "Bearer jwt");
                let prefix = "multipart/form-data; boundary=";
                let boundary = headers["content-type"].to_str().unwrap().strip_prefix(prefix).unwrap();
                let mut expected = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"cover.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n").into_bytes();
                expected.extend_from_slice(&[0xff, 0xd8, 0xff, 0xd9]);
                expected.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
                assert_eq!(body.as_ref(), expected);
                if id == "refused" {
                    return (axum::http::StatusCode::FORBIDDEN, "Forbidden");
                }
                (axum::http::StatusCode::OK, r#"{"status":"ok"}"#)
            }))
            .route("/music/rest/getPlaylists.view", axum::routing::get(|| async {
                Json(serde_json::json!({"subsonic-response": {"status": "ok", "playlists": {"playlist": [
                    {"id": "p1", "name": "Empty", "songCount": 0, "coverArt": "empty-cover"},
                    {"id": "p2", "name": "Long", "songCount": 50000, "coverArt": "long-cover"}
                ]}}}))
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        let saved: super::SavedCredentials = serde_json::from_value(serde_json::json!({
            "server": format!("http://{address}/music"), "username": "listener", "password": "secret",
            "allowsSelfSigned": false, "headers": [{ "name": "X-Login-Gate", "value": "test" }],
        }))
        .unwrap();
        let (session, _) = open_session(&saved, &super::PlaybackPrefsState::default(), None)
            .await
            .unwrap();
        let jpeg = [0xff, 0xd8, 0xff, 0xd9];
        assert_eq!(
            send_playlist_cover(&session, "p1", &jpeg)
                .await
                .unwrap()
                .as_deref(),
            Some("empty-cover")
        );
        assert_eq!(
            send_playlist_cover(&session, "p2", &jpeg)
                .await
                .unwrap()
                .as_deref(),
            Some("long-cover")
        );
        assert_eq!(
            send_playlist_cover(&session, "missing", &jpeg)
                .await
                .unwrap(),
            None
        );
        assert!(send_playlist_cover(&session, "refused", &jpeg)
            .await
            .unwrap_err()
            .contains("server refused"));
        server.abort();
    }

    async fn address_test_server(
        online: std::sync::Arc<std::sync::atomic::AtomicBool>,
        ping: &'static str,
        requests: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let app = super::Router::new().route(
            "/rest/{endpoint}",
            super::get(
                move |super::Path(endpoint): super::Path<String>, headers: super::HeaderMap| {
                    let online = online.clone();
                    let requests = requests.clone();
                    async move {
                        use std::sync::atomic::Ordering::Relaxed;
                        requests.fetch_add(1, Relaxed);
                        if !online.load(Relaxed) || headers.get("x-splynt-test").is_none() {
                            return (super::StatusCode::BAD_GATEWAY, "Gateway unavailable");
                        }
                        if endpoint == "ping.view" {
                            return (super::StatusCode::OK, ping);
                        }
                        (super::StatusCode::OK, ANSWERING_SERVER)
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (address, task)
    }

    const ANSWERING_SERVER: &str = r#"{"subsonic-response":{"status":"ok"}}"#;
    const REJECTED_PASSWORD: &str =
        r#"{"subsonic-response":{"status":"failed","error":{"code":40}}}"#;

    fn address_test_profile(server: &str, addresses: &[String]) -> super::SavedCredentials {
        serde_json::from_value(serde_json::json!({
            "server": server, "username": "test", "password": "test", "allowsSelfSigned": false,
            "headers": [{ "name": "X-Splynt-Test", "value": "gate" }], "addresses": addresses,
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn saved_address_walk_uses_first_answer_and_keeps_the_profile_identity() {
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
            Arc,
        };
        let count = Arc::new(AtomicUsize::new(0));
        let (backup, backup_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            ANSWERING_SERVER,
            count.clone(),
        )
        .await;
        let (rejected, rejected_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            REJECTED_PASSWORD,
            Arc::default(),
        )
        .await;
        let (unavailable, unavailable_task) = address_test_server(
            Arc::new(AtomicBool::new(false)),
            ANSWERING_SERVER,
            Arc::default(),
        )
        .await;
        let saved = address_test_profile(
            &unavailable,
            &[unavailable.clone(), backup.clone(), rejected],
        );
        let (_, library) = super::open_session(&saved, &super::PlaybackPrefsState::default(), None)
            .await
            .unwrap();
        assert_eq!(
            library.server.display_host,
            unavailable.trim_start_matches("http://")
        );
        assert_eq!(count.load(Relaxed), 2);
        backup_task.abort();
        rejected_task.abort();
        unavailable_task.abort();
    }

    #[tokio::test]
    async fn a_subsonic_password_error_is_an_answer_and_empty_lists_keep_the_original_address() {
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
            Arc,
        };
        let count = Arc::new(AtomicUsize::new(0));
        let (backup, backup_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            ANSWERING_SERVER,
            count.clone(),
        )
        .await;
        let (rejected, rejected_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            REJECTED_PASSWORD,
            Arc::default(),
        )
        .await;
        let saved = address_test_profile(&rejected, &[rejected.clone(), backup.clone()]);
        assert_eq!(
            super::open_session(&saved, &super::PlaybackPrefsState::default(), None)
                .await
                .err()
                .as_deref(),
            Some(super::PASSWORD_REJECTED)
        );
        assert_eq!(count.load(Relaxed), 0);
        let legacy = address_test_profile(&backup, &[]);
        assert!(
            super::open_session(&legacy, &super::PlaybackPrefsState::default(), None)
                .await
                .is_ok()
        );
        rejected_task.abort();
        backup_task.abort();
    }

    #[tokio::test]
    async fn an_interrupted_session_fails_over_for_the_next_read() {
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
            Arc,
        };
        let primary_online = Arc::new(AtomicBool::new(true));
        let (primary, primary_task) =
            address_test_server(primary_online.clone(), ANSWERING_SERVER, Arc::default()).await;
        let backup_count = Arc::new(AtomicUsize::new(0));
        let (backup, backup_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            ANSWERING_SERVER,
            backup_count.clone(),
        )
        .await;
        let saved = address_test_profile(&primary, &[primary.clone(), backup]);
        let (session, _) = super::open_session(&saved, &super::PlaybackPrefsState::default(), None)
            .await
            .unwrap();
        assert_eq!(backup_count.load(Relaxed), 0);
        primary_online.store(false, Relaxed);
        let (a, b) = tokio::join!(
            super::session_request(&session, "getArtists.view", &[]),
            super::session_request(&session, "getPlaylists.view", &[]),
        );
        assert!(a.is_ok() && b.is_ok());
        assert_eq!(backup_count.load(Relaxed), 3); // One ping and two reads.
        super::session_request(&session, "getAlbumList2.view", &[])
            .await
            .unwrap();
        assert_eq!(backup_count.load(Relaxed), 4);
        primary_task.abort();
        backup_task.abort();
    }

    #[tokio::test]
    async fn remembers_a_working_address_until_rechecking_the_saved_order() {
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
            Arc,
        };
        let primary_count = Arc::new(AtomicUsize::new(0));
        let (primary, primary_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            ANSWERING_SERVER,
            primary_count.clone(),
        )
        .await;
        let (backup, backup_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            ANSWERING_SERVER,
            Arc::default(),
        )
        .await;
        let mut saved = address_test_profile(&primary, &[primary.clone(), backup.clone()]);
        saved.last_working_address = Some(backup.clone());
        let (session, _) = super::open_session(&saved, &super::PlaybackPrefsState::default(), None)
            .await
            .unwrap();
        assert_eq!(session.working_address(), Some(backup));
        assert_eq!(primary_count.load(Relaxed), 0);
        let _walk = session.addresses.walk.lock().await;
        assert!(session.recheck_addresses().await.unwrap().is_some());
        assert_eq!(session.working_address(), Some(primary));
        assert_eq!(primary_count.load(Relaxed), 1);
        primary_task.abort();
        backup_task.abort();
    }

    #[tokio::test]
    async fn recovery_keeps_writes_single_and_skips_probes_while_offline() {
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
            Arc,
        };
        let primary_online = Arc::new(AtomicBool::new(true));
        let primary_count = Arc::new(AtomicUsize::new(0));
        let backup_count = Arc::new(AtomicUsize::new(0));
        let (primary, primary_task) = address_test_server(
            primary_online.clone(),
            ANSWERING_SERVER,
            primary_count.clone(),
        )
        .await;
        let (backup, backup_task) = address_test_server(
            Arc::new(AtomicBool::new(true)),
            ANSWERING_SERVER,
            backup_count.clone(),
        )
        .await;
        let saved = address_test_profile(&primary, &[primary.clone(), backup.clone()]);
        let prefs = super::PlaybackPrefsState::default();
        let (session, _) = super::open_session(&saved, &prefs, None).await.unwrap();
        primary_online.store(false, Relaxed);
        prefs.0.lock().unwrap().offline_mode = true;
        assert!(super::session_request(&session, "getPlaylists.view", &[])
            .await
            .err()
            .unwrap()
            .contains("Offline mode"));
        assert_eq!(primary_count.load(Relaxed), 2);
        assert_eq!(backup_count.load(Relaxed), 0);
        prefs.0.lock().unwrap().offline_mode = false;

        assert!(super::session_request(&session, "updatePlaylist.view", &[])
            .await
            .is_err());
        assert_eq!(backup_count.load(Relaxed), 1); // Only the probe reached the backup.
        assert_eq!(session.working_address(), Some(backup));
        assert!(super::session_request(&session, "getPlaylists.view", &[])
            .await
            .is_ok());
        primary_task.abort();
        backup_task.abort();
    }

    #[tokio::test]
    async fn a_media_request_retries_its_range_at_the_working_address() {
        use std::sync::{
            atomic::{AtomicBool, Ordering::Relaxed},
            Arc,
        };
        let primary_online = Arc::new(AtomicBool::new(true));
        let (primary, primary_task) =
            address_test_server(primary_online.clone(), ANSWERING_SERVER, Arc::default()).await;
        let app = super::Router::new()
            .route("/rest/ping.view", super::get(|| async { ANSWERING_SERVER }))
            .route(
                "/rest/stream.view",
                super::get(|headers: super::HeaderMap| async move {
                    assert_eq!(headers.get("x-splynt-test").unwrap(), "gate");
                    assert_eq!(headers.get("range").unwrap(), "bytes=256-");
                    (super::StatusCode::PARTIAL_CONTENT, "audio")
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backup = format!("http://{}", listener.local_addr().unwrap());
        let backup_task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let saved = address_test_profile(&primary, &[primary.clone(), backup]);
        let (session, _) = super::open_session(&saved, &super::PlaybackPrefsState::default(), None)
            .await
            .unwrap();
        primary_online.store(false, Relaxed);
        let response = session
            .read_upstream(|address| {
                let url = super::authenticated_url(&session, address, "stream.view")?;
                Ok(session.client.get(url).header("Range", "bytes=256-"))
            })
            .await
            .unwrap();
        assert_eq!(response.status(), super::StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.text().await.unwrap(), "audio");
        primary_task.abort();
        backup_task.abort();
    }

    #[tokio::test]
    async fn address_walk_stops_at_its_deadline_even_with_a_long_list() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering::Relaxed},
            Arc,
        };
        use std::time::Duration;
        let count = Arc::new(AtomicUsize::new(0));
        let requests = count.clone();
        let app = super::Router::new().route(
            "/{*path}",
            super::get(move || {
                let requests = requests.clone();
                async move {
                    requests.fetch_add(1, Relaxed);
                    std::future::pending::<&str>().await
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let addresses: Vec<_> = (0..256)
            .map(|index| format!("{base}/server-{index}"))
            .collect();
        let configured = super::validate_addresses(&addresses).unwrap();
        assert_eq!(configured.len(), 256);
        let saved = address_test_profile(&base, &addresses);
        let session = super::make_session(
            &saved,
            normalize_base_url(&base).unwrap(),
            configured[0].clone(),
            configured.clone(),
            &super::PlaybackPrefsState::default(),
            None,
        )
        .unwrap();
        assert!(session
            .walk_addresses(&configured, None, Duration::from_millis(150))
            .await
            .is_err());
        assert_eq!(count.load(Relaxed), 1);
        task.abort();
    }

    #[test]
    fn rejects_empty_duplicate_or_invalid_address_edits() {
        assert!(super::validate_addresses(&[]).is_err());
        assert!(super::validate_addresses(&["server.test".into()]).is_err());
        assert!(super::validate_addresses(&[
            "https://music.test".into(),
            "https://MUSIC.test/app/".into()
        ])
        .is_err());
    }

    #[test]
    fn appears_on_needs_a_shared_credit_not_a_title_match() {
        assert!(is_guest_credit("Kendrick Lamar & Geese", "Geese"));
        assert!(is_guest_credit("Someone feat. Geese", "geese"));
        assert!(is_guest_credit("A, B, Geese", "Geese"));
        assert!(
            !is_guest_credit("Geese", "Geese"),
            "their own albums are discography"
        );
        assert!(
            !is_guest_credit("Passi", "Geese"),
            "a title match is not an appearance"
        );
        assert!(!is_guest_credit("Anthony Phillips", "Geese"));
        assert!(!is_guest_credit("Geesey", "Geese"));
        assert!(!is_guest_credit("Various Artists", ""));
    }

    /// Subsonic sends singular keys and the frontend reads plural ones, so the
    /// rename on these fields has to run in one direction only. When it ran both
    /// ways the host answered `song`/`entry`/`album` to a UI reading
    /// `songs`/`albums`, and album, playlist, artist and search pages all
    /// arrived with undefined lists. Both sides compiled perfectly.
    #[test]
    fn song_summary_audio_quality_fields_round_trip() {
        let json_input = r#"{
            "id": "s1",
            "title": "Song 1",
            "artist": "Artist 1",
            "album": "Album 1",
            "suffix": "flac",
            "bitRate": 2840,
            "bitDepth": 24,
            "samplingRate": 96000,
            "channelCount": 2,
            "contentType": "audio/flac"
        }"#;
        let song: crate::models::SongSummary = serde_json::from_str(json_input).unwrap();
        assert_eq!(song.bit_depth, Some(24));
        assert_eq!(song.sampling_rate, Some(96000));
        assert_eq!(song.channel_count, Some(2));
        assert_eq!(song.content_type.as_deref(), Some("audio/flac"));

        let serialized = serde_json::to_value(&song).unwrap();
        assert_eq!(
            serialized.get("bitDepth").and_then(|v| v.as_u64()),
            Some(24)
        );
        assert_eq!(
            serialized.get("samplingRate").and_then(|v| v.as_u64()),
            Some(96000)
        );
        assert_eq!(
            serialized.get("channelCount").and_then(|v| v.as_u64()),
            Some(2)
        );
        assert_eq!(
            serialized.get("contentType").and_then(|v| v.as_str()),
            Some("audio/flac")
        );
    }

    #[test]
    fn detail_payloads_keep_subsonic_names_inbound_and_frontend_names_outbound() {
        let album: AlbumDetail =
            serde_json::from_str(r#"{"id":"a","name":"T","artist":"A","song":[]}"#).unwrap();
        let json = serde_json::to_value(&album).unwrap();
        assert!(json.get("songs").is_some(), "album must serialize `songs`");
        assert!(
            json.get("song").is_none(),
            "album must not serialize `song`"
        );

        let playlist: PlaylistDetail =
            serde_json::from_str(r#"{"id":"p","name":"N","entry":[]}"#).unwrap();
        let json = serde_json::to_value(&playlist).unwrap();
        assert!(
            json.get("songs").is_some(),
            "playlist must serialize `songs`"
        );
        assert!(json.get("entry").is_none());

        let artist: ArtistDetail =
            serde_json::from_str(r#"{"id":"r","name":"N","album":[]}"#).unwrap();
        let json = serde_json::to_value(&artist).unwrap();
        assert!(
            json.get("albums").is_some(),
            "artist must serialize `albums`"
        );
        assert!(json.get("album").is_none());

        let results: SearchResults =
            serde_json::from_str(r#"{"song":[],"album":[],"artist":[]}"#).unwrap();
        let json = serde_json::to_value(&results).unwrap();
        for key in ["songs", "albums", "artists"] {
            assert!(json.get(key).is_some(), "search must serialize `{key}`");
        }
        for key in ["song", "album", "artist"] {
            assert!(json.get(key).is_none(), "search must not serialize `{key}`");
        }
    }

    #[test]
    fn normalizes_connect_identity_servers() {
        assert_eq!(
            normalize_server(" MUSIC.EXAMPLE.test "),
            "music.example.test"
        );
        assert_eq!(
            normalize_server("https://Music.Example.test:4533/rest/"),
            "music.example.test:4533"
        );
        assert_eq!(
            normalize_server("http://Music.Example.test/navidrome/REST"),
            "music.example.test/navidrome"
        );
        assert_eq!(
            normalize_server("music.example.test:4533/proxy/"),
            "music.example.test:4533/proxy"
        );
    }

    #[test]
    fn builds_subsonic_endpoint_below_optional_base_path() {
        let base = normalize_base_url("https://music.example.test/navidrome/app").unwrap();
        assert_eq!(display_host(&base), "music.example.test/navidrome");
        assert_eq!(
            endpoint_url(&base, "ping.view").unwrap().as_str(),
            "https://music.example.test/navidrome/rest/ping.view"
        );
    }

    #[test]
    fn rejects_non_http_server_addresses() {
        assert!(normalize_base_url("file:///tmp/music").is_err())
    }

    #[test]
    fn accepts_bare_hosts_and_trims_sentence_punctuation() {
        let base = normalize_base_url("music.example.test.").unwrap();
        assert_eq!(base.as_str(), "https://music.example.test/");
    }

    #[test]
    fn passes_replay_gain_tags_through_the_existing_song_response() {
        let song: SongSummary = serde_json::from_value(serde_json::json!({
            "id": "tagged",
            "title": "Tagged song",
            "replayGain": { "trackGain": -6.5, "albumGain": -10.0, "trackPeak": 1.2, "albumPeak": 1.3 }
        }))
        .unwrap();
        let json = serde_json::to_value(&song).unwrap();
        assert_eq!(
            json["replayGain"],
            serde_json::json!({
                "trackGain": -6.5, "albumGain": -10.0, "trackPeak": 1.2, "albumPeak": 1.3
            })
        );
        let restored: SongSummary = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), json);
    }

    #[test]
    fn preserves_songs_with_absent_or_malformed_replay_gain_tags() {
        let song: SongSummary =
            serde_json::from_str(r#"{"id":"old","title":"Cached song"}"#).unwrap();
        assert!(serde_json::to_value(song)
            .unwrap()
            .get("replayGain")
            .is_none());

        for tags in [
            serde_json::Value::Null,
            serde_json::json!({}),
            serde_json::json!("invalid"),
        ] {
            let song: SongSummary = serde_json::from_value(serde_json::json!({
                "id": "untagged", "title": "Untagged song", "replayGain": tags
            }))
            .unwrap();
            assert!(serde_json::to_value(song)
                .unwrap()
                .get("replayGain")
                .is_none());
        }

        let song: SongSummary = serde_json::from_value(serde_json::json!({
            "id": "partial", "title": "Partially tagged song",
            "replayGain": { "trackGain": "invalid", "albumGain": -8.0, "albumPeak": null, "fallbackGain": -5.0 }
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(song).unwrap()["replayGain"],
            serde_json::json!({ "albumGain": -8.0 })
        );
    }

    #[tokio::test]
    async fn preserves_replay_gain_when_playing_songs_from_navidrome_stats() {
        use super::navidrome_played_songs;

        let app = super::Router::new().route(
            "/api/song",
            super::get(|| async {
                r#"[{"id":"tagged","playCount":3,"rgTrackGain":-6.5,"rgAlbumGain":-9,"rgTrackPeak":1.2,"rgAlbumPeak":null}]"#
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let saved = address_test_profile(&address, &[]);
        let base = normalize_base_url(&address).unwrap();
        let session = super::make_session(
            &saved,
            base.clone(),
            base.clone(),
            vec![base],
            &super::PlaybackPrefsState::default(),
            None,
        )
        .unwrap();
        let songs = navidrome_played_songs(&session, "token").await;
        task.abort();
        let songs = serde_json::to_value(songs.unwrap()).unwrap();
        assert_eq!(
            songs[0]["replayGain"],
            serde_json::json!({ "trackGain": -6.5, "albumGain": -9.0, "trackPeak": 1.2 })
        );
    }

    #[test]
    fn decodes_subsonic_collection_names_and_songs() {
        let body = r#"{
            "subsonic-response": {
                "status": "ok", "version": "1.16.1",
                "album": {
                    "id": "album-1", "name": "Real Album", "artist": "Real Artist",
                    "song": [{"id": "song-1", "title": "Real Song", "artist": "Real Artist", "album": "Real Album"}]
                }
            }
        }"#;
        let envelope: Envelope = serde_json::from_str(body).unwrap();
        let album = envelope.response.album.unwrap();
        assert_eq!(album.title, "Real Album");
        assert_eq!(album.songs[0].title, "Real Song");
        assert_eq!(serde_json::to_value(album).unwrap()["title"], "Real Album");
    }

    #[test]
    fn decodes_subsonic_scan_status() {
        let scanning_body = r#"{
            "subsonic-response": {
                "status": "ok", "version": "1.16.1",
                "scanStatus": {
                    "scanning": true,
                    "count": 12345
                }
            }
        }"#;
        let envelope: Envelope = serde_json::from_str(scanning_body).unwrap();
        let status = envelope
            .response
            .scan_status
            .expect("scanStatus must be present");
        assert!(status.scanning);
        assert_eq!(status.count, Some(12345));

        let idle_body = r#"{
            "subsonic-response": {
                "status": "ok", "version": "1.16.1",
                "scanStatus": {
                    "scanning": false,
                    "count": 54321
                }
            }
        }"#;
        let envelope: Envelope = serde_json::from_str(idle_body).unwrap();
        let status = envelope
            .response
            .scan_status
            .expect("scanStatus must be present");
        assert!(!status.scanning);
        assert_eq!(status.count, Some(54321));

        let missing_count_body = r#"{
            "subsonic-response": {
                "status": "ok", "version": "1.16.1",
                "scanStatus": {
                    "scanning": false
                }
            }
        }"#;
        let envelope: Envelope = serde_json::from_str(missing_count_body).unwrap();
        let status = envelope
            .response
            .scan_status
            .expect("scanStatus must be present");
        assert!(!status.scanning);
        assert_eq!(status.count, None);
    }

    #[test]
    fn parses_synced_lyrics_and_ignores_instrumental_markers() {
        let lines = parse_lrc("[00:01.25]First line\n[00:05.100]♪\n[01:02.50]Later line");
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].value, "First line");
        assert!((lines[0].start - 1.25).abs() < 0.001);
        assert!((lines[1].start - 62.5).abs() < 0.001);
    }

    #[test]
    fn parses_enhanced_lrc_with_unicode_spaces_and_an_end_marker() {
        let lines =
            parse_lrc("[00:01.20]<00:01.20>Écoute <00:01.65>moi<00:02.00>\n[00:03.000]Again");
        let line = serde_json::to_value(&lines[0]).unwrap();
        assert_eq!(line["value"], "Écoute moi");
        assert_eq!(
            line["words"][0],
            serde_json::json!({ "start": 1.2, "end": 1.65, "value": "Écoute " })
        );
        assert_eq!(
            line["words"][1],
            serde_json::json!({ "start": 1.65, "end": 2.0, "value": "moi" })
        );
        assert_eq!(lines[1].value, "Again");
    }

    #[test]
    fn enhanced_lrc_keeps_readable_text_when_word_times_run_backward() {
        let lines = parse_lrc("[00:02.00]<00:02.10>First <00:01.80>second <aside>");
        let line = serde_json::to_value(&lines[0]).unwrap();
        assert_eq!(line["value"], "First second <aside>");
        assert!(line.get("words").is_none());
        assert!(parse_lrc("[00:01.00]<00:01.00>♪<00:03.00>\n[00:02.00]<00:02.00>").is_empty());
    }

    #[tokio::test]
    async fn requests_enhanced_server_lyrics_and_reads_utf8_cues() {
        use super::server_lyrics;
        let app = super::Router::new().route("/rest/getLyricsBySongId.view", super::get(
            |super::Query(query): super::Query<std::collections::HashMap<String, String>>| async move {
                if query.get("enhanced").is_none_or(|value| value != "true") {
                    return (super::StatusCode::BAD_REQUEST, "");
                }
                (super::StatusCode::OK, r#"{"subsonic-response": {
                    "status": "ok", "version": "1.16.1", "lyricsList": {"structuredLyrics": [
                        {"kind": "translation", "synced": true, "line": [{"start": 1200, "value": "Hi"}]},
                        {"kind": "main", "synced": true, "line": [{"start": 1200, "value": "Été été"}],
                         "cueLine": [{"index": 0, "value": "Été été", "cue": [
                            {"start": 1200, "end": 1400, "byteStart": 0, "byteEnd": 4},
                            {"start": 1800, "end": 2000, "byteStart": 6, "byteEnd": 10}
                         ]}]}
                    ]}}}"#)
            },
        ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let saved = address_test_profile(&address, &[]);
        let base = normalize_base_url(&address).unwrap();
        let session = super::make_session(
            &saved,
            base.clone(),
            base.clone(),
            vec![base],
            &super::PlaybackPrefsState::default(),
            None,
        )
        .unwrap();
        let lyrics = server_lyrics(&session, "song", true).await;
        task.abort();
        let result = serde_json::to_value(lyrics.unwrap()).unwrap();
        assert_eq!(result["lines"][0]["value"], "Été été");
        assert_eq!(result["lines"][0]["words"][0]["start"], 1.2);
        assert_eq!(
            result["lines"][0]["words"][1],
            serde_json::json!({ "value": " " })
        );
        assert_eq!(
            result["lines"][0]["words"][2],
            serde_json::json!({ "start": 1.8, "end": 2.0, "value": "été" })
        );
    }

    #[test]
    fn scrobble_queueable_ignores_empty_and_external_ids() {
        use super::is_queueable;
        assert!(is_queueable("1234"));
        assert!(is_queueable("al-5678"));
        assert!(!is_queueable(""));
        assert!(!is_queueable("ext-spotify-track123"));
    }

    #[tokio::test]
    async fn offline_scrobble_queue_enqueues_and_deduplicates() {
        use super::{read_pending_scrobbles, write_pending_scrobbles, PendingScrobble};
        let test_dir =
            std::env::temp_dir().join(format!("splynt-test-scrobble-{}", rand::random::<u64>()));
        let path = test_dir.join("test_scope.json");
        let initial = read_pending_scrobbles(&path).await;
        assert!(initial.is_empty());

        let mut scrobbles = vec![
            PendingScrobble {
                track_id: "s2".to_string(),
                played_at: 2000,
            },
            PendingScrobble {
                track_id: "s1".to_string(),
                played_at: 1000,
            },
        ];
        scrobbles.sort_by_key(|e| e.played_at);
        write_pending_scrobbles(&path, &scrobbles).await.unwrap();

        let read = read_pending_scrobbles(&path).await;
        assert_eq!(read.len(), 2);
        assert_eq!(read[0].track_id, "s1");
        assert_eq!(read[1].track_id, "s2");

        let is_dup = read
            .iter()
            .any(|e| e.track_id == "s1" && (e.played_at - 1500).abs() < 2000);
        assert!(is_dup);

        let submitted = vec![read[0].clone()];
        let mut remaining = read.clone();
        for item in &submitted {
            if let Some(pos) = remaining.iter().position(|e| e == item) {
                remaining.remove(pos);
            }
        }
        write_pending_scrobbles(&path, &remaining).await.unwrap();
        let after_removal = read_pending_scrobbles(&path).await;
        assert_eq!(after_removal.len(), 1);
        assert_eq!(after_removal[0].track_id, "s2");

        let empty: Vec<PendingScrobble> = Vec::new();
        write_pending_scrobbles(&path, &empty).await.unwrap();
        assert!(!path.exists());

        let _ = tokio::fs::remove_dir_all(&test_dir).await;
    }

    #[tokio::test]
    async fn offline_scrobble_queue_enforces_cap() {
        use super::{
            read_pending_scrobbles, write_pending_scrobbles, PendingScrobble, MAX_QUEUED_SCROBBLES,
        };
        let test_dir = std::env::temp_dir().join(format!(
            "splynt-test-scrobble-cap-{}",
            rand::random::<u64>()
        ));
        let path = test_dir.join("cap_test.json");
        let mut entries = Vec::new();
        for i in 0..2005 {
            entries.push(PendingScrobble {
                track_id: format!("song-{i}"),
                played_at: i as i64 * 1000,
            });
        }
        if entries.len() > MAX_QUEUED_SCROBBLES {
            entries.drain(0..entries.len() - MAX_QUEUED_SCROBBLES);
        }
        write_pending_scrobbles(&path, &entries).await.unwrap();
        let read = read_pending_scrobbles(&path).await;
        assert_eq!(read.len(), 2000);
        assert_eq!(read[0].track_id, "song-5");
        assert_eq!(read[1999].track_id, "song-2004");

        let _ = tokio::fs::remove_dir_all(&test_dir).await;
    }

    #[test]
    fn parses_structured_artist_credits_on_songs_and_albums() {
        let json = r#"{
            "id": "song-1",
            "title": "One More Time",
            "artist": "Daft Punk feat. Romanthony",
            "artistId": "dp-id",
            "artists": [
                {"id": "dp-id", "name": "Daft Punk"},
                {"id": "rom-id", "name": "Romanthony"}
            ],
            "displayArtist": "Daft Punk feat. Romanthony",
            "album": "Discovery",
            "albumId": "discovery-id"
        }"#;
        let song: SongSummary = serde_json::from_str(json).unwrap();
        assert_eq!(song.artist, "Daft Punk feat. Romanthony");
        assert_eq!(
            song.display_artist.as_deref(),
            Some("Daft Punk feat. Romanthony")
        );
        let credits = song.artists.as_ref().expect("should have artists");
        assert_eq!(credits.len(), 2);
        assert_eq!(credits[0].id.as_deref(), Some("dp-id"));
        assert_eq!(credits[0].name, "Daft Punk");
        assert_eq!(credits[1].id.as_deref(), Some("rom-id"));
        assert_eq!(credits[1].name, "Romanthony");

        let serialized = serde_json::to_value(&song).unwrap();
        assert_eq!(
            serialized.get("displayArtist").unwrap().as_str().unwrap(),
            "Daft Punk feat. Romanthony"
        );
        assert_eq!(
            serialized.get("artists").unwrap().as_array().unwrap().len(),
            2
        );

        let album_json = r#"{
            "id": "album-1",
            "name": "Random Access Memories",
            "artist": "Daft Punk",
            "artistId": "dp-id",
            "artists": [
                {"id": "dp-id", "name": "Daft Punk"}
            ],
            "displayArtist": "Daft Punk"
        }"#;
        let album: AlbumSummary = serde_json::from_str(album_json).unwrap();
        assert_eq!(album.title, "Random Access Memories");
        assert_eq!(album.artists.as_ref().map(|v| v.len()), Some(1));
    }

    #[test]
    fn parses_album_release_types_and_compilation_flag() {
        let json = r#"{
            "id": "album-1",
            "name": "Discovery",
            "artist": "Daft Punk",
            "releaseTypes": ["Album", "Compilation"],
            "isCompilation": true
        }"#;
        let album: AlbumSummary = serde_json::from_str(json).unwrap();
        assert_eq!(album.title, "Discovery");
        assert_eq!(
            album.release_types.as_deref(),
            Some(&["Album".to_string(), "Compilation".to_string()][..])
        );
        assert_eq!(album.is_compilation, Some(true));

        let serialized = serde_json::to_value(&album).unwrap();
        assert_eq!(
            serialized.get("releaseTypes").unwrap(),
            &serde_json::json!(["Album", "Compilation"])
        );
        assert_eq!(
            serialized.get("isCompilation").unwrap(),
            &serde_json::json!(true)
        );
    }

    #[test]
    fn playlist_models_and_update_params_support_comment_and_public() {
        use super::build_update_playlist_params;
        use crate::models::{PlaylistDetail, PlaylistSummary};

        // Deserialization with comment and public
        let json = r#"{"id":"p1","name":"Roadtrip","comment":"Songs for driving","public":true,"entry":[]}"#;
        let detail: PlaylistDetail = serde_json::from_str(json).unwrap();
        assert_eq!(detail.comment.as_deref(), Some("Songs for driving"));
        assert_eq!(detail.public, Some(true));

        let summary: PlaylistSummary = serde_json::from_str(json).unwrap();
        assert_eq!(summary.comment.as_deref(), Some("Songs for driving"));
        assert_eq!(summary.public, Some(true));

        // Validation: empty name is rejected
        assert_eq!(
            build_update_playlist_params("p1", Some("   "), None, None).unwrap_err(),
            "Enter a playlist name."
        );

        // Param building for all fields
        let params =
            build_update_playlist_params("p1", Some("New Title"), Some("New Comment"), Some(false))
                .unwrap();
        assert_eq!(
            params,
            vec![
                ("playlistId", "p1".to_string()),
                ("name", "New Title".to_string()),
                ("comment", "New Comment".to_string()),
                ("public", "false".to_string()),
            ]
        );

        // Param building for clearing comment
        let params = build_update_playlist_params("p1", None, Some(""), None).unwrap();
        assert_eq!(
            params,
            vec![
                ("playlistId", "p1".to_string()),
                ("comment", "".to_string()),
            ]
        );
    }

    #[test]
    fn decodes_subsonic_genres_response() {
        let body = r#"{
            "subsonic-response": {
                "status": "ok", "version": "1.16.1",
                "genres": {
                    "genre": [
                        { "value": "Rock", "songCount": 1500, "albumCount": 120 },
                        { "value": "Pop", "songCount": 800, "albumCount": 75 },
                        { "value": "Electronic", "songCount": 450, "albumCount": 35 }
                    ]
                }
            }
        }"#;
        let envelope: Envelope = serde_json::from_str(body).unwrap();
        let genres = envelope
            .response
            .genres
            .expect("genres must be present")
            .genre;
        assert_eq!(genres.len(), 3);
        assert_eq!(genres[0].name, "Rock");
        assert_eq!(genres[0].song_count, 1500);
        assert_eq!(genres[0].album_count, 120);
        assert_eq!(genres[1].name, "Pop");
        assert_eq!(genres[2].name, "Electronic");
    }

    #[test]
    fn decodes_subsonic_by_year_album_list() {
        let body = r#"{
            "subsonic-response": {
                "status": "ok", "version": "1.16.1",
                "albumList2": {
                    "album": [
                        { "id": "alb-80", "name": "Back in Black", "artist": "AC/DC", "year": 1980 },
                        { "id": "alb-82", "name": "Thriller", "artist": "Michael Jackson", "year": 1982 }
                    ]
                }
            }
        }"#;
        let envelope: Envelope = serde_json::from_str(body).unwrap();
        let albums = envelope
            .response
            .album_list2
            .expect("albumList2 must be present")
            .album;
        assert_eq!(albums.len(), 2);
        assert_eq!(albums[0].title, "Back in Black");
        assert_eq!(albums[0].year, Some(1980));
        assert_eq!(albums[1].title, "Thriller");
        assert_eq!(albums[1].year, Some(1982));
    }

    #[test]
    fn song_summary_deserializes_user_rating_and_rating_alias() {
        use crate::models::SongSummary;

        let with_user_rating: SongSummary =
            serde_json::from_str(r#"{"id":"s1","title":"Song 1","userRating":5}"#).unwrap();
        assert_eq!(with_user_rating.user_rating, Some(5));

        let with_rating_alias: SongSummary =
            serde_json::from_str(r#"{"id":"s2","title":"Song 2","rating":3}"#).unwrap();
        assert_eq!(with_rating_alias.user_rating, Some(3));

        let unrated: SongSummary = serde_json::from_str(r#"{"id":"s3","title":"Song 3"}"#).unwrap();
        assert_eq!(unrated.user_rating, None);
    }

    #[test]
    fn validates_rating_parameters() {
        use super::validate_rating_params;

        assert_eq!(validate_rating_params("song-1", 5).unwrap(), Some("song-1"));
        assert_eq!(
            validate_rating_params("  song-1  ", 0).unwrap(),
            Some("song-1")
        );
        assert_eq!(validate_rating_params("ext-proxy-123", 4).unwrap(), None);

        assert!(validate_rating_params("song-1", 6).is_err());
        assert!(validate_rating_params("", 3).is_err());
        assert!(validate_rating_params("   ", 1).is_err());
    }
}
