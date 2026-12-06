use reqwest::{Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;

pub const DEFAULT_SONG_COUNT: u32 = 25;

fn default_song_count() -> u32 {
    DEFAULT_SONG_COUNT
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioMuseConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub server_name: String,
    #[serde(default = "default_song_count")]
    pub song_count: u32,
    #[serde(default = "default_true")]
    pub limit_artists: bool,
    #[serde(default = "default_true")]
    pub radius_similarity: bool,
    #[serde(default)]
    pub allows_self_signed_cert: bool,
}

impl Default for AudioMuseConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            address: String::new(),
            token: String::new(),
            server_name: String::new(),
            song_count: DEFAULT_SONG_COUNT,
            limit_artists: true,
            radius_similarity: true,
            allows_self_signed_cert: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AudioMuseSong {
    #[serde(alias = "item_id", alias = "id")]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default, alias = "author", alias = "artist")]
    pub artist: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioMuseTestResult {
    pub ok: bool,
    pub has_ai_model: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioMuseGenerateRequest {
    pub config: AudioMuseConfig,
    pub mode: String, // "prompt" | "journey" | "similar" | "artist"
    pub prompt: Option<String>,
    pub start_song_id: Option<String>,
    pub end_song_id: Option<String>,
    pub seed_song_ids: Option<Vec<String>>,
    pub artist_id: Option<String>,
    pub artist_name: Option<String>,
}

pub fn validate_config(config: &AudioMuseConfig) -> Result<Url, String> {
    let trimmed = config.address.trim();
    if trimmed.is_empty() {
        return Err(
            "Enter an AudioMuse HTTP or HTTPS address without login details or query parameters."
                .to_string(),
        );
    }
    let parsed = Url::parse(trimmed).map_err(|_| {
        "Enter an AudioMuse HTTP or HTTPS address without login details or query parameters."
            .to_string()
    })?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(
            "Enter an AudioMuse HTTP or HTTPS address without login details or query parameters."
                .to_string(),
        );
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(
            "Enter an AudioMuse HTTP or HTTPS address without login details or query parameters."
                .to_string(),
        );
    }
    if parsed.host_str().is_none() || parsed.host_str().unwrap().is_empty() {
        return Err(
            "Enter an AudioMuse HTTP or HTTPS address without login details or query parameters."
                .to_string(),
        );
    }
    if config.token.contains('\r') || config.token.contains('\n') {
        return Err("The API token cannot contain line breaks.".to_string());
    }
    Ok(parsed)
}

fn build_client(config: &AudioMuseConfig, timeout_secs: u64) -> Result<Client, String> {
    let mut builder = Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none());
    if config.allows_self_signed_cert {
        builder = builder.danger_accept_invalid_certs(true);
    }
    builder
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn build_endpoint(
    base: &Url,
    path: &str,
    server_name: &str,
    query_params: &[(&str, &str)],
) -> Result<Url, String> {
    let mut url = base.clone();
    let trimmed_path = path.trim_start_matches('/');
    if let Ok(mut segments) = url.path_segments_mut() {
        segments.pop_if_empty();
        for segment in trimmed_path.split('/') {
            if !segment.is_empty() {
                segments.push(segment);
            }
        }
    } else {
        return Err("Invalid base URL path".to_string());
    }
    let mut query = url.query_pairs_mut();
    for (k, v) in query_params {
        query.append_pair(k, v);
    }
    if !server_name.trim().is_empty() {
        query.append_pair("server", server_name.trim());
    }
    drop(query);
    Ok(url)
}

async fn send_request(
    client: &Client,
    method: Method,
    url: Url,
    token: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let mut req = client.request(method, url.clone());
    req = req.header("Accept", "application/json");
    let trimmed_token = token.trim();
    if !trimmed_token.is_empty() {
        req = req.header("Authorization", format!("Bearer {trimmed_token}"));
    }
    if let Some(json_body) = body {
        req = req.json(&json_body);
    }

    let response = req
        .send()
        .await
        .map_err(|e| format!("AudioMuse request failed: {e}"))?;

    let status = response.status();
    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err(
            "AudioMuse refused the API token. Check it in Settings, AudioMuse.".to_string(),
        );
    }

    if let Some(content_type) = response
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
    {
        if content_type.contains("text/html") {
            return Err(
                "AudioMuse returned a web page. Check the address and any login gate.".to_string(),
            );
        }
    }

    if status.is_redirection() {
        return Err(
            "AudioMuse returned a web page. Check the address and any login gate.".to_string(),
        );
    }

    if status == StatusCode::NOT_FOUND {
        return Err(format!(
            "AudioMuse returned 404 for /{}. Check its base address and version.",
            url.path().trim_start_matches('/')
        ));
    }

    if !status.is_success() {
        return Err(format!(
            "AudioMuse couldn't complete the request. Server response {}.",
            status.as_u16()
        ));
    }

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Failed to read AudioMuse response: {e}"))?;
    serde_json::from_slice::<Value>(&bytes).map_err(|_| {
        "AudioMuse returned an unsupported response. Check its version and music server selection.".to_string()
    })
}

pub fn validate_and_deduplicate_songs(
    songs: Vec<AudioMuseSong>,
    limit: usize,
) -> Result<Vec<AudioMuseSong>, String> {
    // Canonical AudioMuse ids and External content are never playable Navidrome ids.
    for song in &songs {
        if song.id.is_empty() || song.id.starts_with("fp_") || song.id.starts_with("ext-") {
            return Err("AudioMuse returned an unsupported response. Check its version and music server selection.".to_string());
        }
    }
    let mut seen = HashSet::new();
    let filtered: Vec<AudioMuseSong> = songs
        .into_iter()
        .filter(|song| seen.insert(song.id.clone()))
        .take(limit)
        .collect();
    if filtered.is_empty() {
        return Err("AudioMuse found no matching songs. Try another song or description, and check that analysis has finished.".to_string());
    }
    Ok(filtered)
}

#[tauri::command]
pub async fn audiomuse_test_connection(
    config: AudioMuseConfig,
) -> Result<AudioMuseTestResult, String> {
    let base_url = validate_config(&config)?;
    let client = build_client(&config, 20)?;

    // Health / search exercises authentication and server selection
    let search_url = build_endpoint(
        &base_url,
        "api/search_tracks",
        &config.server_name,
        &[
            ("search_query", "a"),
            ("title", "a"),
            ("start", "0"),
            ("end", "1"),
        ],
    )?;
    let _ = send_request(&client, Method::GET, search_url, &config.token, None).await?;

    // Check config defaults for default_ai_provider
    let defaults_url = build_endpoint(
        &base_url,
        "chat/api/config_defaults",
        &config.server_name,
        &[],
    )?;
    let defaults_val =
        send_request(&client, Method::GET, defaults_url, &config.token, None).await?;

    let ai_provider = defaults_val
        .get("default_ai_provider")
        .and_then(|v| v.as_str())
        .unwrap_or("NONE");
    let has_ai_model = ai_provider.to_uppercase() != "NONE";

    Ok(AudioMuseTestResult {
        ok: true,
        has_ai_model,
    })
}

#[tauri::command]
pub async fn audiomuse_search_tracks(
    config: AudioMuseConfig,
    query: String,
    count: Option<u32>,
) -> Result<Vec<AudioMuseSong>, String> {
    let base_url = validate_config(&config)?;
    let client = build_client(&config, 20)?;
    let limit = count.unwrap_or(30).to_string();

    let url = build_endpoint(
        &base_url,
        "api/search_tracks",
        &config.server_name,
        &[
            ("search_query", &query),
            ("title", &query),
            ("start", "0"),
            ("end", &limit),
        ],
    )?;

    let val = send_request(&client, Method::GET, url, &config.token, None).await?;
    let songs: Vec<AudioMuseSong> = serde_json::from_value(val).map_err(|_| {
        "AudioMuse returned an unsupported response. Check its version and music server selection.".to_string()
    })?;
    validate_and_deduplicate_songs(songs, count.unwrap_or(30) as usize)
}

#[tauri::command]
pub async fn audiomuse_generate(
    request: AudioMuseGenerateRequest,
) -> Result<Vec<AudioMuseSong>, String> {
    let config = &request.config;
    let base_url = validate_config(config)?;
    let song_count = config.song_count.clamp(5, 100);

    match request.mode.as_str() {
        "prompt" | "describe" => {
            let prompt = request.prompt.as_deref().unwrap_or("").trim();
            if prompt.is_empty() {
                return Err("Describe a sound, a mood or a moment in your own words.".to_string());
            }

            // 1. Try chatPlaylist (mood songs) with 180s timeout
            let client = build_client(config, 180)?;
            let chat_url = build_endpoint(&base_url, "chat/api/chatPlaylist", "", &[])?;
            let mut body = json!({
                "userInput": prompt,
                "n": song_count,
            });
            if !config.server_name.trim().is_empty() {
                body["server"] = json!(config.server_name.trim());
            }

            let mood_result =
                send_request(&client, Method::POST, chat_url, &config.token, Some(body)).await;
            let mut resolved_songs: Option<Vec<AudioMuseSong>> = None;

            if let Ok(val) = mood_result {
                let ai_provider = val
                    .pointer("/response/ai_provider_used")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if ai_provider.to_uppercase() != "NONE" {
                    if let Some(results) = val.pointer("/response/query_results") {
                        if let Ok(songs) =
                            serde_json::from_value::<Vec<AudioMuseSong>>(results.clone())
                        {
                            if !songs.is_empty() {
                                resolved_songs = Some(songs);
                            }
                        }
                    }
                }
            }

            // 2. If chatPlaylist had no AI model or failed, fallback to CLAP text search
            if resolved_songs.is_none() {
                let clap_client = build_client(config, 60)?;
                let clap_url =
                    build_endpoint(&base_url, "api/clap/search", &config.server_name, &[])?;
                let clap_body = json!({
                    "query": prompt,
                    "limit": song_count,
                });
                let clap_result = send_request(
                    &clap_client,
                    Method::POST,
                    clap_url,
                    &config.token,
                    Some(clap_body),
                )
                .await;
                match clap_result {
                    Ok(val) => {
                        let list = val.get("results").cloned().unwrap_or(val);
                        if let Ok(songs) = serde_json::from_value::<Vec<AudioMuseSong>>(list) {
                            resolved_songs = Some(songs);
                        }
                    }
                    Err(_) => {
                        return Err("To create from a description, configure an AI model or turn on Text Search (CLAP) in AudioMuse, then finish analysis.".to_string());
                    }
                }
            }

            let songs = resolved_songs.ok_or_else(|| {
                "AudioMuse found no matching songs. Try another song or description, and check that analysis has finished.".to_string()
            })?;
            validate_and_deduplicate_songs(songs, song_count as usize)
        }

        "journey" | "path" => {
            let start = request.start_song_id.as_deref().unwrap_or("").trim();
            let end = request.end_song_id.as_deref().unwrap_or("").trim();
            if start.is_empty() || end.is_empty() {
                return Err("Pick a first and a last song to build a journey.".to_string());
            }

            let client = build_client(config, 60)?;
            let max_steps = song_count.to_string();
            let url = build_endpoint(
                &base_url,
                "api/find_path",
                &config.server_name,
                &[
                    ("start_song_id", start),
                    ("end_song_id", end),
                    ("max_steps", &max_steps),
                ],
            )?;

            let val = send_request(&client, Method::GET, url, &config.token, None).await
                .map_err(|_| "AudioMuse couldn't connect these two songs. Try songs that sound closer together, or raise Number of songs.".to_string())?;

            let path_val = val.get("path").cloned().unwrap_or(val);
            let songs: Vec<AudioMuseSong> = serde_json::from_value(path_val).map_err(|_| {
                "AudioMuse couldn't connect these two songs. Try songs that sound closer together, or raise Number of songs.".to_string()
            })?;

            if songs.is_empty() {
                return Err("AudioMuse couldn't connect these two songs. Try songs that sound closer together, or raise Number of songs.".to_string());
            }

            validate_and_deduplicate_songs(songs, (song_count + 2) as usize)
        }

        "similar" | "songs" => {
            let seeds = request.seed_song_ids.unwrap_or_default();
            if seeds.is_empty() {
                return Err("Pick at least one seed song.".to_string());
            }

            let client = build_client(config, 60)?;
            if seeds.len() == 1 {
                let limit_str = song_count.to_string();
                let elim_str = config.limit_artists.to_string();
                let rad_str = config.radius_similarity.to_string();
                let url = build_endpoint(
                    &base_url,
                    "api/similar_tracks",
                    &config.server_name,
                    &[
                        ("item_id", &seeds[0]),
                        ("n", &limit_str),
                        ("eliminate_duplicates", &elim_str),
                        ("radius_similarity", &rad_str),
                    ],
                )?;
                let val = send_request(&client, Method::GET, url, &config.token, None).await?;
                let songs: Vec<AudioMuseSong> = serde_json::from_value(val).map_err(|_| {
                    "AudioMuse returned an unsupported response. Check its version and music server selection.".to_string()
                })?;
                validate_and_deduplicate_songs(songs, song_count as usize)
            } else {
                let url = build_endpoint(&base_url, "api/alchemy", &config.server_name, &[])?;
                let items: Vec<Value> = seeds
                    .iter()
                    .map(|id| json!({ "id": id, "op": "ADD", "type": "song" }))
                    .collect();
                let body = json!({
                    "items": items,
                    "n": song_count,
                });
                let val =
                    send_request(&client, Method::POST, url, &config.token, Some(body)).await?;
                let results = val.get("results").cloned().unwrap_or(val);
                let songs: Vec<AudioMuseSong> = serde_json::from_value(results).map_err(|_| {
                    "AudioMuse returned an unsupported response. Check its version and music server selection.".to_string()
                })?;
                let seed_set: HashSet<String> = seeds.into_iter().collect();
                let without_seeds: Vec<AudioMuseSong> = songs
                    .into_iter()
                    .filter(|s| !seed_set.contains(&s.id))
                    .collect();
                validate_and_deduplicate_songs(without_seeds, song_count as usize)
            }
        }

        "artist" => {
            let artist_ref = request
                .artist_id
                .or(request.artist_name)
                .unwrap_or_default();
            if artist_ref.trim().is_empty() {
                return Err("Pick an artist to build a playlist from.".to_string());
            }

            let client = build_client(config, 60)?;
            let url = build_endpoint(&base_url, "api/alchemy", &config.server_name, &[])?;
            let body = json!({
                "items": [{ "id": artist_ref, "op": "ADD", "type": "artist" }],
                "n": song_count,
            });
            let val = send_request(&client, Method::POST, url, &config.token, Some(body)).await?;
            let results = val.get("results").cloned().unwrap_or(val);
            let songs: Vec<AudioMuseSong> = serde_json::from_value(results).map_err(|_| {
                "AudioMuse returned an unsupported response. Check its version and music server selection.".to_string()
            })?;
            validate_and_deduplicate_songs(songs, song_count as usize)
        }

        _ => Err(format!("Unsupported AudioMuse mode: {}", request.mode)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_addresses_or_tokens() {
        let mut config = AudioMuseConfig {
            address: "ftp://example.com".to_string(),
            ..Default::default()
        };
        assert!(validate_config(&config).is_err());

        config.address = "http://user:pass@example.com".to_string();
        assert!(validate_config(&config).is_err());

        config.address = "http://example.com/api?foo=bar".to_string();
        assert!(validate_config(&config).is_err());

        config.address = "https://example.com:8000".to_string();
        config.token = "valid-token\n".to_string();
        assert!(validate_config(&config).is_err());

        config.token = "valid-token\r".to_string();
        assert!(validate_config(&config).is_err());

        config.token = "valid-token-123".to_string();
        assert!(validate_config(&config).is_ok());
    }

    #[test]
    fn validates_and_deduplicates_songs() {
        let raw = vec![
            AudioMuseSong {
                id: "song-1".to_string(),
                title: "One".to_string(),
                artist: "Artist".to_string(),
            },
            AudioMuseSong {
                id: "song-1".to_string(),
                title: "One".to_string(),
                artist: "Artist".to_string(),
            },
            AudioMuseSong {
                id: "song-2".to_string(),
                title: "Two".to_string(),
                artist: "Artist".to_string(),
            },
            AudioMuseSong {
                id: "song-3".to_string(),
                title: "Three".to_string(),
                artist: "Artist".to_string(),
            },
        ];
        let valid = validate_and_deduplicate_songs(raw, 2).expect("should succeed");
        assert_eq!(valid.len(), 2);
        assert_eq!(valid[0].id, "song-1");
        assert_eq!(valid[1].id, "song-2");

        let bad_fp = vec![AudioMuseSong {
            id: "fp_123".to_string(),
            title: "".to_string(),
            artist: "".to_string(),
        }];
        assert!(validate_and_deduplicate_songs(bad_fp, 10).is_err());

        let bad_ext = vec![AudioMuseSong {
            id: "ext-yt-123".to_string(),
            title: "".to_string(),
            artist: "".to_string(),
        }];
        assert!(validate_and_deduplicate_songs(bad_ext, 10).is_err());

        let empty = vec![];
        assert!(validate_and_deduplicate_songs(empty, 10).is_err());
    }

    #[test]
    fn builds_endpoints_with_query_and_server_name() {
        let base = Url::parse("https://audiomuse.local:8080/prefix/").unwrap();
        let url = build_endpoint(
            &base,
            "api/search_tracks",
            "navidrome_main",
            &[("query", "jazz"), ("count", "10")],
        )
        .unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("audiomuse.local"));
        assert_eq!(url.port(), Some(8080));
        assert_eq!(url.path(), "/prefix/api/search_tracks");
        let query_str = url.query().unwrap();
        assert!(query_str.contains("query=jazz"));
        assert!(query_str.contains("count=10"));
        assert!(query_str.contains("server=navidrome_main"));
    }

    #[test]
    fn journey_requires_start_and_end_songs() {
        let req = AudioMuseGenerateRequest {
            config: AudioMuseConfig {
                address: "https://audiomuse.local".to_string(),
                ..Default::default()
            },
            mode: "journey".to_string(),
            prompt: None,
            start_song_id: Some("song-1".to_string()),
            end_song_id: None,
            seed_song_ids: None,
            artist_id: None,
            artist_name: None,
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt.block_on(audiomuse_generate(req));
        assert!(res.is_err());
        assert_eq!(
            res.unwrap_err(),
            "Pick a first and a last song to build a journey."
        );
    }

    #[test]
    fn prompt_requires_non_empty_prompt() {
        let req = AudioMuseGenerateRequest {
            config: AudioMuseConfig {
                address: "https://audiomuse.local".to_string(),
                ..Default::default()
            },
            mode: "prompt".to_string(),
            prompt: Some("   ".to_string()),
            start_song_id: None,
            end_song_id: None,
            seed_song_ids: None,
            artist_id: None,
            artist_name: None,
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt.block_on(audiomuse_generate(req));
        assert!(res.is_err());
        assert_eq!(
            res.unwrap_err(),
            "Describe a sound, a mood or a moment in your own words."
        );
    }

    #[test]
    fn similar_requires_at_least_one_seed() {
        let req = AudioMuseGenerateRequest {
            config: AudioMuseConfig {
                address: "https://audiomuse.local".to_string(),
                ..Default::default()
            },
            mode: "similar".to_string(),
            prompt: None,
            start_song_id: None,
            end_song_id: None,
            seed_song_ids: Some(vec![]),
            artist_id: None,
            artist_name: None,
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt.block_on(audiomuse_generate(req));
        assert!(res.is_err());
        assert_eq!(res.unwrap_err(), "Pick at least one seed song.");
    }
}
