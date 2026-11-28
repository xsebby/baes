//! Discord Rich Presence over Discord's local IPC (a named pipe on Windows, a
//! Unix socket elsewhere). Frames are: u32 LE opcode, u32 LE length, JSON.
//! Runs on its own thread; `Presence::set` never blocks the UI.

use std::io::{Read, Write};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{json, Value};

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const RETRY: Duration = Duration::from_secs(15);
/// Discord allows about 5 activity updates per 20 s; coalesce to stay under it.
const MIN_GAP: Duration = Duration::from_secs(4);

/// What the page reports (see apps/web/src/player.tsx, `NowPlaying`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub art_url: Option<String>,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub rate: f64,
    pub tuning: Option<f64>,
}

trait Pipe: Read + Write + Send {}
impl<T: Read + Write + Send> Pipe for T {}

#[cfg(windows)]
fn open_pipe() -> Option<Box<dyn Pipe>> {
    (0..10).find_map(|i| {
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(format!(r"\\?\pipe\discord-ipc-{i}"))
            .ok()
            .map(|f| Box::new(f) as Box<dyn Pipe>)
    })
}

#[cfg(unix)]
fn open_pipe() -> Option<Box<dyn Pipe>> {
    let dirs = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .chain(std::iter::once("/tmp".to_string()));
    for dir in dirs {
        for i in 0..10 {
            let path = std::path::Path::new(&dir).join(format!("discord-ipc-{i}"));
            if let Ok(s) = std::os::unix::net::UnixStream::connect(path) {
                let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
                return Some(Box::new(s));
            }
        }
    }
    None
}

fn write_frame(pipe: &mut dyn Pipe, op: u32, payload: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(payload)?;
    let mut buf = Vec::with_capacity(8 + body.len());
    buf.extend_from_slice(&op.to_le_bytes());
    buf.extend_from_slice(&(body.len() as u32).to_le_bytes());
    buf.extend_from_slice(&body);
    pipe.write_all(&buf)?;
    pipe.flush()
}

fn read_frame(pipe: &mut dyn Pipe) -> std::io::Result<(u32, Value)> {
    let mut head = [0u8; 8];
    pipe.read_exact(&mut head)?;
    let op = u32::from_le_bytes(head[0..4].try_into().unwrap());
    let len = u32::from_le_bytes(head[4..8].try_into().unwrap()) as usize;
    if len > 1 << 20 {
        return Err(std::io::Error::other("frame too large"));
    }
    let mut body = vec![0u8; len];
    pipe.read_exact(&mut body)?;
    Ok((op, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

/// Discord wants 2–128 characters per field.
fn field(s: &str) -> String {
    let mut t: String = s.chars().take(128).collect();
    while t.chars().count() < 2 {
        t.push('\u{200b}');
    }
    t
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

pub fn to_activity(np: &NowPlaying) -> Value {
    let rate = if np.rate > 0.0 { np.rate } else { 1.0 };
    let start = now_ms() - (np.position_sec.max(0.0) / rate) * 1000.0;
    let artist = np.artist.as_deref().filter(|a| !a.is_empty());
    let album = np.album.as_deref().filter(|a| !a.is_empty());
    // The line under your name: "808 - Lil Uzi Vert".
    let details = match artist {
        Some(a) => format!("{} - {a}", np.title),
        None => np.title.clone(),
    };
    // The card's second line: album (or artist), plus the tuning if one is on.
    let mut state = album.or(artist).unwrap_or("Unknown artist").to_string();
    if let Some(hz) = np.tuning.filter(|hz| *hz > 0.0) {
        state = format!("{state} · {hz} Hz");
    }
    let timestamps = if np.duration_sec > 0.0 {
        json!({ "start": start.round() as i64, "end": (start + np.duration_sec / rate * 1000.0).round() as i64 })
    } else {
        json!({ "start": start.round() as i64 })
    };
    let mut activity = json!({
        "type": 2, // "Listening to"
        // Show the song, not "bæs", next to your name in member lists.
        "status_display_type": 2, // 0 = app name, 1 = state, 2 = details
        "details": field(&details),
        "state": field(&state),
        "timestamps": timestamps,
        "instance": false,
    });
    // Discord fetches https images itself; without a cover it shows the app icon.
    if let Some(art) = np.art_url.as_deref().filter(|u| u.starts_with("https://")) {
        let text = np.album.as_deref().filter(|a| !a.is_empty()).unwrap_or(&np.title);
        activity["assets"] = json!({ "large_image": art, "large_text": field(text) });
    }
    activity
}

pub struct Presence {
    tx: Sender<Option<Value>>,
}

impl Presence {
    pub fn start(client_id: &'static str) -> Self {
        let (tx, rx) = channel::<Option<Value>>();
        thread::spawn(move || {
            let mut pipe: Option<Box<dyn Pipe>> = None;
            let mut wanted: Option<Value> = None;
            let mut dirty = false;
            let mut sent_at = Instant::now() - MIN_GAP;
            let mut tried_at = Instant::now() - RETRY;
            let mut nonce: u64 = 0;
            loop {
                match rx.recv_timeout(Duration::from_millis(500)) {
                    Ok(activity) => {
                        wanted = activity;
                        dirty = true;
                        // Take whatever else is queued; only the newest counts.
                        while let Ok(a) = rx.try_recv() {
                            wanted = a;
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                if pipe.is_none() {
                    if !dirty || tried_at.elapsed() < RETRY {
                        continue;
                    }
                    tried_at = Instant::now();
                    pipe = connect(client_id);
                    if cfg!(debug_assertions) {
                        eprintln!("discord connected: {}", pipe.is_some());
                    }
                    if pipe.is_none() {
                        continue;
                    }
                }
                if !dirty || sent_at.elapsed() < MIN_GAP {
                    continue;
                }
                nonce += 1;
                let payload = json!({
                    "cmd": "SET_ACTIVITY",
                    "args": { "pid": std::process::id(), "activity": wanted },
                    "nonce": nonce.to_string(),
                });
                let p = pipe.as_mut().unwrap();
                let reply = write_frame(p.as_mut(), OP_FRAME, &payload).and_then(|_| read_frame(p.as_mut()));
                if cfg!(debug_assertions) {
                    eprintln!("discord reply: {reply:?}");
                }
                let ok = reply.is_ok();
                if ok {
                    dirty = false;
                    sent_at = Instant::now();
                } else {
                    // Discord closed or restarted; reconnect and resend.
                    pipe = None;
                }
            }
        });
        Presence { tx }
    }

    /// Show an activity, or clear it with None. Safe to call often.
    pub fn set(&self, activity: Option<Value>) {
        let _ = self.tx.send(activity);
    }
}

fn connect(client_id: &str) -> Option<Box<dyn Pipe>> {
    let mut pipe = open_pipe()?;
    write_frame(pipe.as_mut(), OP_HANDSHAKE, &json!({ "v": 1, "client_id": client_id })).ok()?;
    // Discord answers with READY (or closes on a bad client id).
    let (op, _) = read_frame(pipe.as_mut()).ok()?;
    (op == OP_FRAME).then_some(pipe)
}
