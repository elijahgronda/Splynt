//! Finds a newer release on GitHub and installs it when the person asks.
//!
//! Before 1.3.1 there was no check at all, so a fix only reached people who
//! went back to the releases page on their own. The host checks a few seconds
//! after launch and every six hours after that, holds what it found, and tells
//! the webview. Nothing downloads until the banner's button is clicked, because
//! installing closes the app and stops playback.
//!
//! The release workflow signs each installer, and the updater refuses one
//! whose signature does not match the public key in `tauri.conf.json`.

use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Long enough for the window and the library to load first.
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(15);
const RECHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Default)]
pub(crate) struct UpdateState(Mutex<Option<Update>>);

#[derive(Clone, Serialize)]
pub(crate) struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

impl From<&Update> for UpdateInfo {
    fn from(update: &Update) -> Self {
        Self {
            version: update.version.clone(),
            notes: update.body.clone(),
        }
    }
}

/// Only installs that can replace themselves look for updates.
///
/// A `.deb` belongs to the package manager, and the updater can only swap an
/// AppImage, which it finds through the `APPIMAGE` variable the AppImage
/// runtime sets. The Mac builds are ad-hoc signed and added to each release by
/// a separate manual run, which makes no updater artifacts, so there is
/// nothing for them to find.
fn installed_copy_can_update() -> bool {
    if cfg!(debug_assertions) || cfg!(target_os = "macos") {
        return false;
    }
    if cfg!(target_os = "linux") {
        return std::env::var_os("APPIMAGE").is_some();
    }
    true
}

pub(crate) fn start(app: &AppHandle) {
    if !installed_copy_can_update() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        loop {
            check(&app).await;
            tokio::time::sleep(RECHECK_INTERVAL).await;
        }
    });
}

async fn check(app: &AppHandle) {
    let result = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(error) => Err(error),
    };
    match result {
        Ok(Some(update)) => {
            let info = UpdateInfo::from(&update);
            if let Ok(mut pending) = app.state::<UpdateState>().0.lock() {
                *pending = Some(update);
            }
            let mut detail = serde_json::Map::new();
            detail.insert("version".into(), info.version.clone().into());
            crate::diagnostics::log_detail("update_available", detail);
            let _ = app.emit("update-available", info);
        }
        Ok(None) => {}
        Err(error) => {
            // Offline, or GitHub unreachable. The next check tries again.
            let mut detail = serde_json::Map::new();
            detail.insert("error".into(), error.to_string().into());
            crate::diagnostics::log_detail("update_check_failed", detail);
        }
    }
}

/// What the last check found, for a webview that started listening after it.
#[tauri::command]
pub(crate) fn pending_update(state: State<'_, UpdateState>) -> Option<UpdateInfo> {
    state.0.lock().ok()?.as_ref().map(UpdateInfo::from)
}

#[tauri::command]
pub(crate) async fn install_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<(), String> {
    let update = state
        .0
        .lock()
        .map_err(|_| "The update could not be read.".to_string())?
        .clone()
        .ok_or_else(|| "No update is waiting.".to_string())?;
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|error| format!("The update could not be downloaded: {error}"))?;
    let mut detail = serde_json::Map::new();
    detail.insert("version".into(), update.version.clone().into());
    crate::diagnostics::log_detail("update_installing", detail);
    // The Windows installer ends this process itself, so no exit event runs.
    // Without this the next launch would report a crash that never happened.
    crate::diagnostics::mark_clean_exit();
    update
        .install(bytes)
        .map_err(|error| format!("The update could not be installed: {error}"))?;
    app.restart();
}
