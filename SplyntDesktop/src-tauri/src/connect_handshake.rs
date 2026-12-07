//! The saved-address handshake from `docs/connect/WIRE-V1.md`.
//!
//! A device met on another network (a tailnet, a VPN, another VLAN) is dialed
//! at an address saved earlier, and that address may belong to someone else by
//! now. The v1 fingerprint is a replayable secret, so these connections never
//! send it. Each side proves it knows the fingerprint with an HMAC over fresh
//! nonces and both device ids, and the connection then carries a session token
//! derived the same way. The dialer proves first, so a listener never answers a
//! stranger with anything derived from the secret.

use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;

pub(crate) const VERSION: u8 = 2;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hello {
    pub(crate) version: u8,
    pub(crate) stage: String,
    #[serde(rename = "deviceID")]
    pub(crate) device_id: String,
    pub(crate) nonce: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) proof: Option<String>,
}

impl Hello {
    pub(crate) fn new(stage: &str, device_id: &str, nonce: &str, proof: Option<String>) -> Self {
        Self {
            version: VERSION,
            stage: stage.to_string(),
            device_id: device_id.to_string(),
            nonce: nonce.to_string(),
            proof,
        }
    }

    /// The shape every stage shares. A stage that needs a proof checks for it
    /// itself.
    pub(crate) fn valid(&self, stage: &str) -> bool {
        self.version == VERSION
            && self.stage == stage
            && !self.device_id.is_empty()
            && self.device_id.len() <= 1_024
            && is_nonce(&self.nonce)
            && self.proof.as_deref().is_none_or(is_nonce)
    }
}

/// 64 lowercase hex characters, which is also the shape of a proof.
fn is_nonce(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(crate) fn nonce() -> String {
    let mut bytes = [0_u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex(&bytes)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `Pd`, `Pl` or the session token, by label.
pub(crate) fn derive(
    fingerprint: &str,
    label: &str,
    dialer_nonce: &str,
    listener_nonce: &str,
    dialer_id: &str,
    listener_id: &str,
) -> String {
    // HMAC takes a key of any length, so this cannot fail.
    let mut mac = Hmac::<Sha256>::new_from_slice(fingerprint.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(
        format!(
            "splynt-connect-v2|{label}\n{dialer_nonce}\n{listener_nonce}\n{dialer_id}\n{listener_id}"
        )
        .as_bytes(),
    );
    hex(&mac.finalize().into_bytes())
}

/// Compares in time that does not depend on where the strings differ.
pub(crate) fn same(left: &str, right: &str) -> bool {
    left.len() == right.len()
        && left
            .bytes()
            .zip(right.bytes())
            .fold(0_u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The known answer in `docs/connect/WIRE-V1.md`. The Swift side derives
    /// the same three values, so the two cannot drift apart unnoticed.
    #[test]
    fn derivation_matches_the_documented_known_answer() {
        let fp = crate::connect::fingerprint("music.example.test", "testuser", "correct horse");
        assert_eq!(
            fp,
            "8788aa22cab6738dfc207f6b81618e6a1815da9a91f340ca2c9784d565d610c5"
        );
        let nd = "11".repeat(32);
        let nl = "22".repeat(32);
        let derive = |label| derive(&fp, label, &nd, &nl, "dialer-device", "listener-device");
        assert_eq!(
            derive("dialer"),
            "de9cc08a6c060a254ed9fd3b13d94bba2c9bc436b22e384a7b20212986cb1091"
        );
        assert_eq!(
            derive("listener"),
            "fe078e9fc02e4ca65ce54779bedaa368baae8be1c7f0777888f9363d6518ab52"
        );
        assert_eq!(
            derive("session"),
            "aa6600aaeab3fb46081ba518925a09191e57d21bdd634346e2d5ef11b4b2b1cc"
        );
    }
}
