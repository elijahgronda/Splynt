//! Passive Bonjour observations. No socket-opening operations belong here.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_BYTES: usize = 1_048_576;
const LIFETIME: f64 = 180.0 * 86_400.0;

pub(crate) fn address(value: &str) -> Option<String> {
    if value.len() > 45 || value.contains('%') {
        return None;
    }
    let ip: IpAddr = value.parse().ok()?;
    let valid = match ip {
        IpAddr::V4(ip) => {
            let b = ip.octets();
            b[0] != 0 && b[0] != 127 && b[0] < 224 && !(b[0] == 169 && b[1] == 254)
        }
        IpAddr::V6(ip) => {
            let b = ip.octets();
            !ip.is_unspecified()
                && !ip.is_loopback()
                && !ip.is_multicast()
                && !(b[0] == 0xfe && b[1] & 0xc0 == 0x80)
                && ip.to_ipv4_mapped().is_none()
        }
    };
    valid.then(|| ip.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Discovery {
    pub(crate) version: u8,
    pub(crate) listener_port: u16,
    pub(crate) addresses: Vec<String>,
}
impl Discovery {
    pub(crate) fn validated(mut self) -> Option<Self> {
        if self.version != 1 || self.listener_port == 0 || self.addresses.len() > 8 {
            return None;
        }
        self.addresses = self
            .addresses
            .iter()
            .map(|ip| address(ip))
            .collect::<Option<Vec<_>>>()?;
        self.addresses.sort();
        self.addresses.dedup();
        Some(self)
    }
    pub(crate) fn local(port: u16) -> Option<Self> {
        // The existing desktop listener accepts IPv4 only.
        let mut addresses: Vec<_> = if_addrs::get_if_addrs()
            .unwrap_or_default()
            .into_iter()
            .filter(|interface| interface.is_oper_up() && !interface.is_loopback())
            .filter_map(|interface| {
                if interface.ip().is_ipv4() {
                    address(&interface.ip().to_string())
                } else {
                    None
                }
            })
            .collect();
        addresses.sort();
        addresses.dedup();
        addresses.truncate(8);
        Self {
            version: 1,
            listener_port: port,
            addresses,
        }
        .validated()
    }
}

pub(crate) fn decode_discovery<'de, D: serde::Deserializer<'de>>(
    decoder: D,
) -> Result<Option<Discovery>, D::Error> {
    let value = serde_json::Value::deserialize(decoder)?;
    Ok(serde_json::from_value::<Discovery>(value)
        .ok()
        .and_then(Discovery::validated))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
enum Provenance {
    Observed,
    PeerAdvertised,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    address: String,
    port: u16,
    provenance: Provenance,
    observed_at: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    id: String,
    name: String,
    platform: String,
    first_seen: f64,
    last_seen: f64,
    discovery_version: Option<u8>,
    candidates: Vec<Candidate>,
}
#[derive(Serialize, Deserialize)]
struct File {
    version: u8,
    scope: String,
    devices: Vec<Device>,
}

pub(crate) struct Encounter {
    pub(crate) local_id: String,
    pub(crate) peer_id: String,
    pub(crate) name: String,
    pub(crate) platform: String,
    pub(crate) bonjour: bool,
    pub(crate) observed: Option<SocketAddr>,
    pub(crate) discovery: Option<Discovery>,
}

enum Request {
    Activate(String, u64),
    Stop(u64),
    Remove(String),
    Record(u64, Encounter),
    Devices(u64, mpsc::Sender<Vec<SavedDevice>>),
    #[cfg(test)]
    Snapshot(mpsc::Sender<(Vec<Device>, usize)>),
}
#[derive(Clone)]
pub(crate) struct Store {
    sender: mpsc::Sender<Request>,
}
#[derive(Clone)]
pub(crate) struct Session {
    store: Store,
    token: u64,
}
impl Session {
    pub(crate) fn record(&self, encounter: Encounter) {
        let _ = self
            .store
            .sender
            .send(Request::Record(self.token, encounter));
    }
    pub(crate) fn stop(&self) {
        let _ = self.store.sender.send(Request::Stop(self.token));
    }
    /// The saved devices and where they were last seen, for the dialer. Empty
    /// if this session is no longer the active one.
    pub(crate) fn devices(&self) -> Vec<SavedDevice> {
        let (sender, receiver) = mpsc::channel();
        if self
            .store
            .sender
            .send(Request::Devices(self.token, sender))
            .is_err()
        {
            return vec![];
        }
        receiver
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap_or_default()
    }
}

/// A saved device as the dialer sees it: its id and every address and
/// listener port it was seen at, newest first.
pub(crate) struct SavedDevice {
    pub(crate) id: String,
    pub(crate) candidates: Vec<(IpAddr, u16)>,
}
fn scope(account_id: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("splynt-known-devices-v1\0{account_id}"))
    )
}
fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}
fn label(value: &str) -> String {
    value
        .chars()
        .scan(0, |size, c| {
            *size += c.len_utf8();
            (*size <= 256).then_some(c)
        })
        .collect()
}

impl Store {
    pub(crate) fn new(directory: PathBuf) -> Self {
        Self::with_clock(directory, now)
    }
    fn with_clock(directory: PathBuf, clock: fn() -> f64) -> Self {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let mut worker = Worker {
                directory,
                active: None,
                devices: vec![],
                checkpoints: HashMap::new(),
                writes: 0,
                clock,
            };
            for request in receiver {
                worker.handle(request);
            }
        });
        Self { sender }
    }
    pub(crate) fn activate(&self, account_id: &str) -> Session {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let token = NEXT.fetch_add(1, Ordering::Relaxed);
        let _ = self
            .sender
            .send(Request::Activate(scope(account_id), token));
        Session {
            store: self.clone(),
            token,
        }
    }
    pub(crate) fn remove(&self, account_id: &str) {
        let _ = self.sender.send(Request::Remove(scope(account_id)));
    }
    #[cfg(test)]
    fn snapshot(&self) -> (Vec<Device>, usize) {
        let (sender, receiver) = mpsc::channel();
        self.sender.send(Request::Snapshot(sender)).unwrap();
        receiver.recv().unwrap()
    }
}
struct Worker {
    directory: PathBuf,
    active: Option<(String, u64)>,
    devices: Vec<Device>,
    checkpoints: HashMap<String, f64>,
    writes: usize,
    clock: fn() -> f64,
}
fn event(name: &str, count: usize) {
    crate::diagnostics::log_detail(
        name,
        serde_json::Map::from_iter([("count".into(), count.into())]),
    );
}
impl Worker {
    fn handle(&mut self, request: Request) {
        match request {
            Request::Activate(scope, token) => {
                self.devices = self.load(&scope);
                self.checkpoints = self
                    .devices
                    .iter()
                    .map(|d| (d.id.clone(), d.last_seen))
                    .collect();
                self.active = Some((scope, token));
            }
            Request::Stop(token) => {
                if self
                    .active
                    .as_ref()
                    .is_some_and(|(_, current)| *current == token)
                {
                    self.active = None;
                    self.devices.clear();
                    self.checkpoints.clear();
                }
            }
            Request::Remove(scope) => {
                if self
                    .active
                    .as_ref()
                    .is_some_and(|(current, _)| *current == scope)
                {
                    self.active = None;
                    self.devices.clear();
                    self.checkpoints.clear();
                }
                let _ = fs::remove_file(self.path(&scope));
            }
            Request::Record(token, encounter) => self.record(token, encounter),
            Request::Devices(token, reply) => {
                let active = self
                    .active
                    .as_ref()
                    .is_some_and(|(_, current)| *current == token);
                let devices = if active {
                    self.devices
                        .iter()
                        .map(|device| SavedDevice {
                            id: device.id.clone(),
                            candidates: device
                                .candidates
                                .iter()
                                .filter_map(|c| Some((c.address.parse().ok()?, c.port)))
                                .collect(),
                        })
                        .collect()
                } else {
                    vec![]
                };
                let _ = reply.send(devices);
            }
            #[cfg(test)]
            Request::Snapshot(reply) => {
                let _ = reply.send((self.devices.clone(), self.writes));
            }
        }
    }
    fn path(&self, scope: &str) -> PathBuf {
        self.directory.join(format!("{scope}.json"))
    }
    fn prune(&self, mut devices: Vec<Device>) -> Vec<Device> {
        let now = (self.clock)();
        let mut seen = HashSet::new();
        devices.retain(|d| {
            !d.id.is_empty()
                && d.id.len() <= 1024
                && seen.insert(d.id.clone())
                && d.first_seen.is_finite()
                && d.last_seen.is_finite()
                && d.first_seen <= d.last_seen
                && d.last_seen <= now
                && now - d.last_seen < LIFETIME
        });
        for d in &mut devices {
            d.name = label(&d.name);
            d.platform = label(&d.platform);
            d.candidates.retain(|c| {
                c.port != 0
                    && address(&c.address).as_deref() == Some(c.address.as_str())
                    && c.observed_at.is_finite()
                    && c.observed_at <= now
                    && now - c.observed_at < LIFETIME
            });
            d.candidates.truncate(8);
        }
        devices.sort_by(|a, b| b.last_seen.total_cmp(&a.last_seen));
        devices.truncate(32);
        devices
    }
    fn load(&self, scope: &str) -> Vec<Device> {
        let file = match fs::File::open(self.path(scope)) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return vec![],
            Err(_) => {
                event("connect_known_load_failed", 1);
                return vec![];
            }
        };
        let mut bytes = Vec::new();
        let result = file
            .take((MAX_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .ok()
            .filter(|_| bytes.len() <= MAX_BYTES)
            .and_then(|_| serde_json::from_slice::<File>(&bytes).ok())
            .filter(|f| f.version == 1 && f.scope == scope);
        match result {
            Some(file) => {
                let count = file.devices.len();
                let devices = self.prune(file.devices);
                event("connect_known_loaded", devices.len());
                if count != devices.len() {
                    event("connect_known_pruned", count - devices.len());
                }
                devices
            }
            None => {
                event("connect_known_load_failed", 1);
                vec![]
            }
        }
    }
    fn save(&mut self, scope: &str) -> bool {
        let result = (|| -> Result<(), Box<dyn std::error::Error>> {
            let bytes = serde_json::to_vec(&File {
                version: 1,
                scope: scope.into(),
                devices: self.devices.clone(),
            })?;
            if bytes.len() > MAX_BYTES {
                return Err("oversized observations".into());
            }
            fs::create_dir_all(&self.directory)?;
            let path = self.path(scope);
            let temporary = path.with_extension("tmp");
            fs::write(&temporary, bytes)?;
            fs::rename(temporary, path)?;
            Ok(())
        })();
        if result.is_ok() {
            self.writes += 1;
            true
        } else {
            event("connect_known_save_failed", 1);
            false
        }
    }
    fn record(&mut self, token: u64, e: Encounter) {
        let Some((scope, active_token)) = self.active.clone() else {
            return;
        };
        if token != active_token
            || !e.bonjour
            || e.local_id == e.peer_id
            || e.peer_id.is_empty()
            || e.peer_id.len() > 1024
        {
            return;
        }
        let now = (self.clock)();
        if !now.is_finite() {
            return;
        }
        let count = self.devices.len();
        let old_devices = std::mem::take(&mut self.devices);
        self.devices = self.prune(old_devices);
        if count != self.devices.len() {
            event("connect_known_pruned", count - self.devices.len());
        }
        let previous = self.devices.iter().find(|d| d.id == e.peer_id).cloned();
        let mut next = previous.clone().unwrap_or(Device {
            id: e.peer_id.clone(),
            name: String::new(),
            platform: String::new(),
            first_seen: now,
            last_seen: now,
            discovery_version: None,
            candidates: vec![],
        });
        next.name = label(&e.name);
        next.platform = label(&e.platform);
        next.last_seen = now;
        let hints = e.discovery.and_then(Discovery::validated);
        if hints.is_some() {
            next.discovery_version = Some(1);
        }
        let mut merge = |ip: &str, port: u16, provenance: Provenance| {
            if port == 0 {
                return;
            }
            let Some(ip) = address(ip) else { return };
            next.candidates
                .retain(|c| c.address != ip || c.provenance != provenance);
            next.candidates.push(Candidate {
                address: ip,
                port,
                provenance,
                observed_at: now,
            });
        };
        if let Some(hints) = hints {
            for ip in hints.addresses {
                merge(&ip, hints.listener_port, Provenance::PeerAdvertised);
            }
        }
        if let Some(observed) = e.observed {
            merge(
                &observed.ip().to_string(),
                observed.port(),
                Provenance::Observed,
            );
        }
        next.candidates.sort_by(|a, b| {
            a.provenance
                .cmp(&b.provenance)
                .then_with(|| b.observed_at.total_cmp(&a.observed_at))
                .then_with(|| a.address.cmp(&b.address))
        });
        next.candidates.truncate(8);
        let signatures = |d: &Device| {
            let mut values: Vec<_> = d
                .candidates
                .iter()
                .map(|c| (c.address.clone(), c.port, c.provenance.clone()))
                .collect();
            values.sort();
            values
        };
        let changed = previous.as_ref().is_none_or(|p| {
            p.name != next.name
                || p.platform != next.platform
                || p.discovery_version != next.discovery_version
                || signatures(p) != signatures(&next)
        });
        self.devices.retain(|d| d.id != e.peer_id);
        self.devices.push(next);
        self.devices.sort_by(|a, b| {
            b.last_seen
                .total_cmp(&a.last_seen)
                .then_with(|| (b.id == e.peer_id).cmp(&(a.id == e.peer_id)))
                .then_with(|| a.id.cmp(&b.id))
        });
        self.devices.truncate(32);
        if (changed
            || count != self.devices.len()
            || now - self.checkpoints.get(&e.peer_id).copied().unwrap_or(0.0) >= 3600.0)
            && self.save(&scope)
        {
            self.checkpoints.insert(e.peer_id, now);
            event(
                if previous.is_none() {
                    "connect_known_learned"
                } else {
                    "connect_known_refreshed"
                },
                1,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Directory(PathBuf);
    impl Directory {
        fn new() -> Self {
            Self(
                std::env::temp_dir().join(format!("splynt-connect-known-{}", uuid::Uuid::new_v4())),
            )
        }
    }
    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn fixed_now() -> f64 {
        1_800_000_000.0
    }
    fn encounter(id: &str, port: u16) -> Encounter {
        Encounter {
            local_id: "phone".into(),
            peer_id: id.into(),
            name: "Studio".into(),
            platform: "macOS".into(),
            bonjour: true,
            observed: Some("192.168.1.8:5000".parse().unwrap()),
            discovery: Some(Discovery {
                version: 1,
                listener_port: port,
                addresses: vec!["100.80.1.2".into()],
            }),
        }
    }
    #[test]
    fn connect_restart_and_merge_without_heartbeat_writes() {
        let dir = Directory::new();
        let store = Store::with_clock(dir.0.clone(), fixed_now);
        let session = store.activate("account-a");
        for _ in 0..20 {
            session.record(encounter("mac", 5000));
        }
        let (devices, writes) = store.snapshot();
        assert_eq!(devices.len(), 1);
        assert_eq!(writes, 1);
        assert_eq!(devices[0].candidates.len(), 2);
        let restored = Store::with_clock(dir.0.clone(), fixed_now);
        let session = restored.activate("account-a");
        assert_eq!(restored.snapshot().0.len(), 1);
        session.record(encounter("mac", 6000));
        let (devices, writes) = restored.snapshot();
        assert_eq!(writes, 1);
        assert!(devices[0]
            .candidates
            .iter()
            .any(|c| c.port == 6000 && c.provenance == Provenance::PeerAdvertised));
        assert!(!devices[0]
            .candidates
            .iter()
            .any(|c| c.port == 5000 && c.provenance == Provenance::PeerAdvertised));
        let text = fs::read_to_string(dir.0.join(format!("{}.json", scope("account-a")))).unwrap();
        for secret in [
            "account-a",
            "authentication",
            "password",
            "playback",
            "queue",
        ] {
            assert!(!text.contains(secret));
        }
    }
    #[test]
    fn connect_ineligible_and_inbound_do_not_save_source_ports() {
        let dir = Directory::new();
        let store = Store::with_clock(dir.0.clone(), fixed_now);
        let session = store.activate("a");
        let mut e = encounter("unsolicited", 5);
        e.bonjour = false;
        session.record(e);
        session.record(encounter("phone", 5));
        Session {
            store: store.clone(),
            token: 0,
        }
        .record(encounter("stale", 5));
        assert!(store.snapshot().0.is_empty());
        let mut inbound = encounter("inbound", 5);
        inbound.observed = None;
        inbound.discovery = None;
        session.record(inbound);
        let devices = store.snapshot().0;
        assert_eq!(devices.len(), 1);
        assert!(devices[0].candidates.is_empty());
    }
    #[test]
    fn connect_account_switch_and_deletion_cannot_resurrect_records() {
        let dir = Directory::new();
        let store = Store::with_clock(dir.0.clone(), fixed_now);
        let a = store.activate("a");
        a.record(encounter("mac", 5));
        let b = store.activate("b");
        a.record(encounter("late", 5));
        assert!(store.snapshot().0.is_empty());
        b.record(encounter("b-device", 5));
        store.remove("a");
        assert_eq!(store.snapshot().0[0].id, "b-device");
        store.remove("b");
        b.record(encounter("resurrected", 5));
        assert!(store.snapshot().0.is_empty());
        store.activate("a");
        assert!(store.snapshot().0.is_empty());
        store.activate("b");
        assert!(store.snapshot().0.is_empty());
    }
    #[test]
    fn connect_corrupt_unsupported_oversized_and_wrong_scope_files_are_ignored() {
        let dir = Directory::new();
        fs::create_dir_all(&dir.0).unwrap();
        let path = dir.0.join(format!("{}.json", scope("a")));
        for bytes in [
            b"broken".to_vec(),
            br#"{"version":99,"scope":"x","devices":[]}"#.to_vec(),
            br#"{"version":1,"scope":"wrong","devices":[]}"#.to_vec(),
            vec![32; MAX_BYTES + 1],
        ] {
            fs::write(&path, bytes).unwrap();
            let store = Store::with_clock(dir.0.clone(), fixed_now);
            let session = store.activate("a");
            assert!(store.snapshot().0.is_empty());
            session.record(encounter("mac", 5));
            assert_eq!(store.snapshot().0.len(), 1);
        }
    }
    #[test]
    fn connect_limits_expiration_and_hourly_checkpoint() {
        let dir = Directory::new();
        let mut worker = Worker {
            directory: dir.0.clone(),
            active: None,
            devices: vec![],
            checkpoints: HashMap::new(),
            writes: 0,
            clock: fixed_now,
        };
        worker.handle(Request::Activate(scope("a"), 1));
        worker.record(1, encounter("mac", 5));
        worker.clock = || 1_800_003_601.0;
        worker.record(1, encounter("mac", 5));
        assert_eq!(worker.writes, 2);
        for i in 0..35 {
            worker.record(1, encounter(&format!("mac-{i}"), 5));
        }
        assert_eq!(worker.devices.len(), 32);
        assert!(worker.devices.iter().any(|d| d.id == "mac-34"));
        worker.clock = || 1_800_000_000.0 + LIFETIME + 10_000.0;
        worker.record(1, encounter("fresh", 5));
        assert_eq!(worker.devices.len(), 1);
        assert_eq!(worker.devices[0].id, "fresh");
    }
    #[test]
    fn connect_invalid_addresses_are_not_hints() {
        for value in [
            "0.0.0.0",
            "127.0.0.1",
            "169.254.1.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "ff02::1",
            "fe80::1",
            "fe80::1%en0",
            "::ffff:127.0.0.1",
            "host.local",
        ] {
            assert!(address(value).is_none(), "{value}");
        }
        assert_eq!(address("100.80.1.2").as_deref(), Some("100.80.1.2"));
        assert_eq!(
            address("FD7A:115C:A1E0::1").as_deref(),
            Some("fd7a:115c:a1e0::1")
        );
        assert!(Discovery {
            version: 1,
            listener_port: 0,
            addresses: vec![]
        }
        .validated()
        .is_none());
        assert!(Discovery {
            version: 1,
            listener_port: 5,
            addresses: vec!["10.0.0.1".into(); 9]
        }
        .validated()
        .is_none());
    }
}
