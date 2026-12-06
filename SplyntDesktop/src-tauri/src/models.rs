use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectRequest {
    pub(crate) server: String,
    pub(crate) username: String,
    pub(crate) password: String,
    pub(crate) allows_self_signed: bool,
    #[serde(default = "default_remember_me")]
    pub(crate) remember_me: bool,
    /// Sent with every request to this server, for a login gate such as a
    /// reverse proxy that wants its own token before Navidrome sees anything.
    #[serde(default)]
    pub(crate) headers: Vec<RequestHeader>,
}

fn default_remember_me() -> bool {
    true
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestHeader {
    pub(crate) name: String,
    pub(crate) value: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerInfo {
    pub(crate) display_host: String,
    pub(crate) username: String,
    pub(crate) server_type: Option<String>,
    pub(crate) server_version: Option<String>,
    pub(crate) api_version: Option<String>,
    pub(crate) playlist_cover_issue: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtistCredit {
    pub(crate) id: Option<String>,
    pub(crate) name: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AlbumSummary {
    pub(crate) id: String,
    #[serde(rename(deserialize = "name", serialize = "title"))]
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) artist: String,
    pub(crate) artist_id: Option<String>,
    #[serde(default)]
    pub(crate) artists: Option<Vec<ArtistCredit>>,
    pub(crate) display_artist: Option<String>,
    pub(crate) year: Option<u32>,
    pub(crate) cover_art: Option<String>,
    pub(crate) duration: Option<u64>,
    pub(crate) song_count: Option<u32>,
    pub(crate) created: Option<String>,
    pub(crate) starred: Option<String>,
    #[serde(default)]
    pub(crate) release_types: Option<Vec<String>>,
    #[serde(default)]
    pub(crate) is_compilation: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtistSummary {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) cover_art: Option<String>,
    pub(crate) album_count: Option<u32>,
    pub(crate) starred: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaylistSummary {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) comment: Option<String>,
    pub(crate) owner: Option<String>,
    pub(crate) cover_art: Option<String>,
    pub(crate) song_count: Option<u32>,
    pub(crate) duration: Option<u64>,
    pub(crate) changed: Option<String>,
    pub(crate) public: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SongSummary {
    pub(crate) id: String,
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) artist: String,
    pub(crate) artist_id: Option<String>,
    #[serde(default)]
    pub(crate) artists: Option<Vec<ArtistCredit>>,
    pub(crate) display_artist: Option<String>,
    #[serde(default)]
    pub(crate) album: String,
    pub(crate) album_id: Option<String>,
    pub(crate) cover_art: Option<String>,
    pub(crate) duration: Option<u64>,
    pub(crate) track: Option<u32>,
    pub(crate) disc_number: Option<u32>,
    pub(crate) year: Option<u32>,
    pub(crate) suffix: Option<String>,
    pub(crate) bit_rate: Option<u32>,
    pub(crate) bit_depth: Option<u32>,
    pub(crate) sampling_rate: Option<u32>,
    pub(crate) channel_count: Option<u32>,
    pub(crate) content_type: Option<String>,
    pub(crate) starred: Option<String>,
    pub(crate) created: Option<String>,
    pub(crate) explicit_status: Option<String>,
    #[serde(skip_serializing)]
    pub(crate) genre: Option<String>,
    #[serde(skip_serializing)]
    pub(crate) genres: Option<Vec<SongGenre>>,
    #[serde(skip_serializing)]
    pub(crate) play_count: Option<u32>,
    #[serde(
        default,
        deserialize_with = "ReplayGain::deserialize_tags",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) replay_gain: Option<ReplayGain>,
    #[serde(default, alias = "rating")]
    pub(crate) user_rating: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct SongGenre {
    pub(crate) name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplayGain {
    #[serde(skip_serializing_if = "Option::is_none")]
    track_gain: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    album_gain: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    track_peak: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    album_peak: Option<f64>,
}

impl ReplayGain {
    fn deserialize_tags<'de, D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Self>, D::Error> {
        // Invalid or unsupported ReplayGain fields must not discard a song
        // or prevent loading its collection or cached download.
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(Self::from_fields(
            &value,
            ["trackGain", "albumGain", "trackPeak", "albumPeak"],
        ))
    }

    pub(crate) fn from_navidrome_song(song: &serde_json::Value) -> Option<Self> {
        Self::from_fields(
            song,
            ["rgTrackGain", "rgAlbumGain", "rgTrackPeak", "rgAlbumPeak"],
        )
    }

    fn from_fields(
        value: &serde_json::Value,
        [track_gain, album_gain, track_peak, album_peak]: [&str; 4],
    ) -> Option<Self> {
        let number = |key| value.get(key).and_then(serde_json::Value::as_f64);
        let tags = Self {
            track_gain: number(track_gain),
            album_gain: number(album_gain),
            track_peak: number(track_peak),
            album_peak: number(album_peak),
        };
        let present = [
            tags.track_gain,
            tags.album_gain,
            tags.track_peak,
            tags.album_peak,
        ];
        present
            .into_iter()
            .any(|field| field.is_some())
            .then_some(tags)
    }
}

/// One timestamped play from Navidrome's scrobble history.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerPlay {
    pub(crate) track_id: String,
    /// Seconds since the Unix epoch.
    pub(crate) at: i64,
}

/// A song the server has a play count for, with the tags Stats groups by.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayedSong {
    #[serde(flatten)]
    pub(crate) song: SongSummary,
    pub(crate) play_count: u32,
    pub(crate) genre: Option<String>,
}

/// The connected Navidrome user's listening record, as iOS reads it. Either
/// half is absent when the server does not offer it: timestamped history is
/// newer and opt-in, and plain Subsonic servers have neither.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningSnapshot {
    pub(crate) plays: Option<Vec<ServerPlay>>,
    pub(crate) played_songs: Option<Vec<PlayedSong>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AlbumDetail {
    pub(crate) id: String,
    #[serde(rename(deserialize = "name", serialize = "title"))]
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) artist: String,
    pub(crate) artist_id: Option<String>,
    #[serde(default)]
    pub(crate) artists: Option<Vec<ArtistCredit>>,
    pub(crate) display_artist: Option<String>,
    pub(crate) year: Option<u32>,
    pub(crate) cover_art: Option<String>,
    pub(crate) duration: Option<u64>,
    pub(crate) song_count: Option<u32>,
    pub(crate) starred: Option<String>,
    #[serde(default)]
    pub(crate) release_types: Option<Vec<String>>,
    #[serde(default)]
    pub(crate) is_compilation: Option<bool>,
    #[serde(default, rename(deserialize = "song"))]
    pub(crate) songs: Vec<SongSummary>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaylistDetail {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) comment: Option<String>,
    pub(crate) owner: Option<String>,
    pub(crate) cover_art: Option<String>,
    pub(crate) song_count: Option<u32>,
    pub(crate) duration: Option<u64>,
    pub(crate) changed: Option<String>,
    pub(crate) public: Option<bool>,
    #[serde(default, alias = "readonly", skip_serializing_if = "Option::is_none")]
    pub(crate) read_only: Option<bool>,
    #[serde(default, rename(deserialize = "entry"))]
    pub(crate) songs: Vec<SongSummary>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtistDetail {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) cover_art: Option<String>,
    pub(crate) album_count: Option<u32>,
    pub(crate) starred: Option<String>,
    #[serde(default, rename(deserialize = "album"))]
    pub(crate) albums: Vec<AlbumSummary>,
    #[serde(default)]
    pub(crate) top_songs: Vec<SongSummary>,
    /// Albums credited to someone else that the server still associates with
    /// this artist. Not part of getArtist, so it is derived from search.
    #[serde(default, skip_deserializing)]
    pub(crate) appearances: Vec<AlbumSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectedLibrary {
    pub(crate) server: ServerInfo,
    pub(crate) albums: Vec<AlbumSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HomeOverview {
    pub(crate) newest: Vec<AlbumSummary>,
    pub(crate) recent: Vec<AlbumSummary>,
    pub(crate) frequent: Vec<AlbumSummary>,
    pub(crate) random: Vec<AlbumSummary>,
    pub(crate) genres: Vec<GenreShelf>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GenreShelf {
    pub(crate) name: String,
    pub(crate) albums: Vec<AlbumSummary>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GenreList {
    #[serde(default)]
    pub(crate) genre: Vec<GenreEntry>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GenreEntry {
    #[serde(rename = "value", default)]
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) song_count: u32,
    #[serde(default)]
    pub(crate) album_count: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibraryOverview {
    pub(crate) albums: Vec<AlbumSummary>,
    pub(crate) artists: Vec<ArtistSummary>,
    pub(crate) playlists: Vec<PlaylistSummary>,
    pub(crate) starred_songs: Vec<SongSummary>,
    pub(crate) starred_albums: Vec<AlbumSummary>,
    pub(crate) starred_artists: Vec<ArtistSummary>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchResults {
    #[serde(default, rename(deserialize = "song"))]
    pub(crate) songs: Vec<SongSummary>,
    #[serde(default, rename(deserialize = "album"))]
    pub(crate) albums: Vec<AlbumSummary>,
    #[serde(default, rename(deserialize = "artist"))]
    pub(crate) artists: Vec<ArtistSummary>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LyricsLine {
    #[serde(default)]
    pub(crate) start: f64,
    #[serde(default)]
    pub(crate) value: String,
    #[serde(skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    pub(crate) words: Vec<LyricsWord>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct LyricsWord {
    pub(crate) value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) start: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) end: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LyricsResult {
    pub(crate) synced: bool,
    pub(crate) lines: Vec<LyricsLine>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayQueue {
    pub(crate) current: Option<String>,
    #[serde(default)]
    pub(crate) position: u64,
    #[serde(default, rename = "entry")]
    pub(crate) songs: Vec<SongSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayQueueSnapshot {
    pub(crate) songs: Vec<SongSummary>,
    pub(crate) current_id: Option<String>,
    pub(crate) position: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StructuredLyrics {
    #[serde(default)]
    pub(crate) synced: bool,
    #[serde(default)]
    pub(crate) line: Vec<LyricsLine>,
    pub(crate) kind: Option<String>,
    #[serde(default)]
    pub(crate) cue_line: Vec<LyricsCueLine>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct LyricsCueLine {
    pub(crate) index: usize,
    pub(crate) value: String,
    #[serde(default)]
    pub(crate) cue: Vec<LyricsCue>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LyricsCue {
    pub(crate) start: u64,
    pub(crate) end: Option<u64>,
    pub(crate) byte_start: usize,
    pub(crate) byte_end: usize,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LyricsList {
    #[serde(default)]
    pub(crate) structured_lyrics: Vec<StructuredLyrics>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct SongList {
    #[serde(default)]
    pub(crate) song: Vec<SongSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RadioResult {
    pub(crate) title: String,
    pub(crate) songs: Vec<SongSummary>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Envelope {
    #[serde(rename = "subsonic-response")]
    pub(crate) response: SubsonicResponse,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubsonicResponse {
    pub(crate) status: String,
    pub(crate) version: Option<String>,
    #[serde(rename = "type")]
    pub(crate) server_type: Option<String>,
    pub(crate) server_version: Option<String>,
    pub(crate) error: Option<SubsonicError>,
    pub(crate) album_list2: Option<AlbumList>,
    pub(crate) artists: Option<ArtistsContainer>,
    pub(crate) playlists: Option<PlaylistsContainer>,
    pub(crate) starred2: Option<StarredContainer>,
    pub(crate) search_result3: Option<SearchResults>,
    pub(crate) album: Option<AlbumDetail>,
    pub(crate) playlist: Option<PlaylistDetail>,
    pub(crate) artist: Option<ArtistDetail>,
    pub(crate) song: Option<SongSummary>,
    pub(crate) lyrics_list: Option<LyricsList>,
    pub(crate) play_queue: Option<PlayQueue>,
    pub(crate) similar_songs2: Option<SongList>,
    pub(crate) random_songs: Option<SongList>,
    pub(crate) top_songs: Option<SongList>,
    pub(crate) genres: Option<GenreList>,
    pub(crate) scan_status: Option<SubsonicScanStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubsonicScanStatus {
    #[serde(default)]
    pub(crate) scanning: bool,
    pub(crate) count: Option<u64>,
    pub(crate) folder_count: Option<u64>,
    pub(crate) last_scan: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct SubsonicError {
    #[serde(default)]
    pub(crate) code: Option<i64>,
    pub(crate) message: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct AlbumList {
    #[serde(default)]
    pub(crate) album: Vec<AlbumSummary>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ArtistsContainer {
    #[serde(default)]
    pub(crate) index: Vec<ArtistIndex>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ArtistIndex {
    #[serde(default)]
    pub(crate) artist: Vec<ArtistSummary>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PlaylistsContainer {
    #[serde(default)]
    pub(crate) playlist: Vec<PlaylistSummary>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct StarredContainer {
    #[serde(default)]
    pub(crate) song: Vec<SongSummary>,
    #[serde(default)]
    pub(crate) album: Vec<AlbumSummary>,
    #[serde(default)]
    pub(crate) artist: Vec<ArtistSummary>,
}
