//! The sampler and HTTP readers only touch the bounded in-memory window.
//! One background writer owns SQLite. Wakeups coalesce; on a failed write
//! the next transaction includes all unsaved minutes still in the window.
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use tokio::sync::{mpsc, oneshot};

use super::Bytes;

const WINDOW: i64 = 24 * 60;

// Retain the original path for the default deployment. Keep the entire
// custom filename so configurations with the same stem stay independent.
// A listen override can run multiple instances from the same config.
pub fn database_path(config: Option<&Path>, address: SocketAddr, separate_listener: bool) -> PathBuf {
    let endpoint = address.to_string().replace(':', "-");
    let Some(config) = config else {
        return PathBuf::from(format!("activity-dev-{endpoint}.sqlite"));
    };
    if !separate_listener && config.file_name().is_some_and(|n| n == "hub.json") {
        return config.with_file_name("activity.sqlite");
    }
    let mut path = config.as_os_str().to_owned();
    if separate_listener {
        path.push(format!(".activity-{endpoint}.sqlite"));
    } else {
        path.push(".activity.sqlite");
    }
    path.into()
}

#[derive(Clone, Copy, Default, Serialize, PartialEq)]
pub(super) struct Minute {
    #[serde(flatten)]
    pub bytes: Bytes,
    pub observed_s: u64,
}

impl Minute {
    fn add(&mut self, other: Self) {
        self.bytes.add(other.bytes);
        self.observed_s = (self.observed_s + other.observed_s).min(60);
    }
}

#[derive(Default)]
pub(super) struct History {
    rows: BTreeMap<i64, Minute>,
    pub unavailable: bool,
}

impl History {
    pub fn record(&mut self, minute: i64, sample: Minute) {
        self.rows.entry(minute).or_default().add(sample);
        while self.rows.first_key_value().is_some_and(|(&t, _)| t <= minute - WINDOW) {
            self.rows.pop_first();
        }
        // Bound retained data even after the host clock moves backwards.
        while self.rows.last_key_value().is_some_and(|(&t, _)| t > minute) {
            self.rows.pop_last();
        }
    }

    pub fn snapshot(&self, now: i64, hours: i64) -> (Bytes, Vec<Minute>) {
        let width = match hours { 1 => 1, 6 => 5, _ => 15 };
        let start = now + 1 - hours * 60;
        let mut buckets = vec![Minute::default(); (hours * 60 / width) as usize];
        let mut total = Bytes::default();
        for (&minute, row) in self.rows.range(now + 1 - WINDOW..=now) {
            total.add(row.bytes);
            if minute >= start {
                let slot = &mut buckets[((minute - start) / width) as usize];
                slot.bytes.add(row.bytes);
                slot.observed_s += row.observed_s;
            }
        }
        (total, buckets)
    }
}

fn open(path: &Path) -> rusqlite::Result<Connection> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        if let Err(error) = std::fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(path) {
            if error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(rusqlite::Error::InvalidPath(path.to_owned()));
            }
        }
    }
    // Resolve directory aliases (e.g. /var on macOS) without following a
    // symlink at the final filename. NOFOLLOW checks every path component.
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let parent = parent.canonicalize().map_err(|_| rusqlite::Error::InvalidPath(path.to_owned()))?;
    let db = Connection::open_with_flags(parent.join(path.file_name().unwrap()),
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NOFOLLOW)?;
    db.busy_timeout(Duration::from_secs(1))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS traffic_minute (
        minute_utc INTEGER PRIMARY KEY, file_out INTEGER NOT NULL, file_in INTEGER NOT NULL,
        web_out INTEGER NOT NULL, web_in INTEGER NOT NULL, observed_s INTEGER NOT NULL
    )")?;
    Ok(db)
}

fn read_window(db: &Connection, now: i64) -> rusqlite::Result<Vec<(i64, Minute)>> {
    let mut query = db.prepare("SELECT minute_utc, file_out, file_in, web_out, web_in, observed_s
        FROM traffic_minute WHERE minute_utc > ?1 AND minute_utc <= ?2")?;
    let rows = query.query_map(params![now - WINDOW, now], |row| {
        Ok((row.get::<_, i64>(0)?, Minute {
            bytes: Bytes {
                file_out: row.get(1)?, file_in: row.get(2)?,
                web_out: row.get(3)?, web_in: row.get(4)?,
            },
            observed_s: row.get::<_, u64>(5)?.min(60),
        }))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn restore(db: &Connection, history: &Mutex<History>, now: i64) -> rusqlite::Result<()> {
    let rows = read_window(db, now)?;
    // Merge exactly once, including an earlier process's partial last minute.
    let mut window = history.lock().unwrap();
    for (t, row) in rows {
        window.rows.entry(t).or_default().add(row);
    }
    Ok(())
}

fn save(db: &mut Connection, history: &Mutex<History>) -> rusqlite::Result<()> {
    // One bounded snapshot per minute, off the transfer path. The database
    // may have been moved, recreated or restored from an older backup since
    // the last flush. Reconcile by value instead of assuming a saved prefix.
    let mut pending = history.lock().unwrap().rows.clone();
    let Some(&latest) = pending.keys().next_back() else { return Ok(()); };
    let tx = db.transaction()?;
    tx.execute("DELETE FROM traffic_minute WHERE minute_utc <= ?1 OR minute_utc > ?2",
        params![latest - WINDOW, latest])?;
    for (minute, saved) in read_window(&tx, latest)? {
        match pending.get(&minute) {
            Some(current) if *current == saved => { pending.remove(&minute); }
            None => {
                tx.execute("DELETE FROM traffic_minute WHERE minute_utc = ?1", [minute])?;
            }
            _ => {}
        }
    }
    {
        let mut insert = tx.prepare("INSERT OR REPLACE INTO traffic_minute
            (minute_utc, file_out, file_in, web_out, web_in, observed_s)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
        for (minute, row) in pending {
            let b = row.bytes;
            insert.execute(params![minute, b.file_out, b.file_in, b.web_out, b.web_in, row.observed_s])?;
        }
    }
    tx.commit()
}

pub(super) fn writer(
    path: PathBuf,
    history: Arc<Mutex<History>>,
) -> (mpsc::Sender<()>, oneshot::Receiver<()>) {
    let (signal, mut rx) = mpsc::channel(1);
    let (done, finished) = oneshot::channel();
    let worker = std::thread::Builder::new().name("activity-db".into()).spawn(move || {
        let mut loaded = false;
        loop {
            let closing = rx.blocking_recv().is_none();
            let result = (|| {
                let mut db = open(&path)?;
                if !loaded {
                    restore(&db, &history, super::now_sec() / 60)?;
                    loaded = true;
                }
                save(&mut db, &history)
            })();
            let mut window = history.lock().unwrap();
            match result {
                Ok(()) => window.unavailable = false,
                Err(err) => {
                    let warn = !window.unavailable;
                    window.unavailable = true;
                    drop(window);
                    if warn {
                        tracing::warn!(%err, "Hub activity storage unavailable; keeping history in memory");
                    }
                }
            }
            if closing { break; }
        }
        let _ = done.send(());
    });
    if let Err(err) = worker {
        tracing::warn!(%err, "Could not start activity writer");
    }
    (signal, finished)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(n: u64) -> Minute {
        Minute { bytes: Bytes { file_out: n, ..Bytes::default() }, observed_s: 30 }
    }

    #[test]
    fn colocated_configs_and_listener_overrides_keep_independent_history() {
        let dir = tempfile::tempdir().unwrap();
        let a = "127.0.0.1:3000".parse().unwrap();
        let b = "127.0.0.1:3001".parse().unwrap();
        let c = "[::1]:3000".parse().unwrap();
        let default = dir.path().join("hub.json");
        let home = dir.path().join("home.json");
        let office = dir.path().join("office.json");
        assert_eq!(database_path(Some(&default), a, false), dir.path().join("activity.sqlite"));
        assert_ne!(database_path(None, a, false), database_path(None, b, false));
        assert_ne!(database_path(None, a, false), database_path(None, c, false));
        let paths = [
            database_path(Some(&default), a, false),
            database_path(Some(&home), a, false),
            database_path(Some(&office), a, false),
            database_path(Some(&office), a, true),
            database_path(Some(&office), b, true),
            database_path(Some(&office), c, true),
        ];
        for (index, path) in paths.iter().enumerate() {
            assert_eq!(path.parent(), Some(dir.path()));
            let h = Mutex::new(History::default());
            h.lock().unwrap().record(100, sample(1000 + index as u64));
            save(&mut open(path).unwrap(), &h).unwrap();
        }
        for (index, path) in paths.iter().enumerate() {
            let h = Mutex::new(History::default());
            restore(&open(path).unwrap(), &h, 100).unwrap();
            assert_eq!(h.lock().unwrap().snapshot(100, 1).0.file_out, 1000 + index as u64);
        }
    }

    #[test]
    fn recreated_or_stale_database_gets_the_whole_window_without_duplicate_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("activity.sqlite");
        let h = Mutex::new(History::default());
        for minute in 1..=60 { h.lock().unwrap().record(minute, sample(1000)); }
        save(&mut open(&path).unwrap(), &h).unwrap();
        std::fs::rename(&path, dir.path().join("previous.sqlite")).unwrap();
        h.lock().unwrap().record(61, sample(1024));
        let mut db = open(&path).unwrap();
        save(&mut db, &h).unwrap();
        let restored = Mutex::new(History::default());
        restore(&db, &restored, 61).unwrap();
        assert_eq!(restored.lock().unwrap().snapshot(61, 24).0.file_out, 61_024);

        // An older backup can have the same newest minute as the live DB.
        db.execute("DELETE FROM traffic_minute WHERE minute_utc = 2", []).unwrap();
        db.execute("UPDATE traffic_minute SET file_out = 17 WHERE minute_utc = 3", []).unwrap();
        let changes = db.total_changes();
        save(&mut db, &h).unwrap();
        assert_eq!(db.total_changes() - changes, 2);
        save(&mut db, &h).unwrap();
        assert_eq!(db.total_changes() - changes, 2);
        let recovered = Mutex::new(History::default());
        restore(&db, &recovered, 61).unwrap();
        assert_eq!(recovered.lock().unwrap().snapshot(61, 24).0.file_out, 61_024);
    }

    #[test]
    fn retention_gaps_and_ranges() {
        let mut h = History::default();
        for minute in 0..2880 { h.record(minute, sample(1)); }
        assert_eq!(h.rows.len(), 1440);
        for (hours, size) in [(1, 60), (6, 72), (24, 96)] {
            let (total, bars) = h.snapshot(2879, hours);
            assert_eq!(total.file_out, 1440);
            assert_eq!(bars.len(), size);
            assert_eq!(bars.iter().map(|m| m.bytes.file_out).sum::<u64>(), hours as u64 * 60);
        }
        h.record(2900, sample(0));
        let (_, bars) = h.snapshot(2900, 1);
        assert_eq!(bars[58].observed_s, 0);
        assert_eq!(bars[59].observed_s, 30);
        assert_eq!(bars[59].bytes, Bytes::default());
    }

    #[tokio::test]
    async fn file_streams_progress_while_sqlite_is_blocked() {
        use super::super::{now_sec, Activity};
        use axum::{body::Body, response::Response};
        use http_body_util::BodyExt;
        use std::time::Instant;

        // EXCLUSIVE blocks the initial restore. IMMEDIATE allows the restore
        // but prevents the worker from writing its first snapshot.
        for (lock, restored) in [("BEGIN EXCLUSIVE", 0), ("BEGIN IMMEDIATE", 8192)] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("activity.sqlite");
            let db = open(&path).unwrap();
            let now = now_sec();
            db.execute("INSERT INTO traffic_minute VALUES (?1, 8192, 0, 0, 0, 60)", [now / 60 - 1]).unwrap();
            db.execute_batch(lock).unwrap();
            let activity = Activity::default();
            activity.history.lock().unwrap().record(now / 60, Minute::default());
            let (wake, finished) = writer(path, activity.history.clone());
            // With a one-slot queue, the third send completes once the first
            // attempt has failed and the worker has taken the retry.
            tokio::time::timeout(Duration::from_secs(5), async {
                for _ in 0..3 { wake.send(()).await.unwrap(); }
            }).await.unwrap();
            assert!(activity.history.lock().unwrap().unavailable);

            let meter = activity.meter("login", "agent");
            let chunk = axum::body::Bytes::from(vec![42; 512 * 1024]);
            let body = || Body::from_stream(futures_util::stream::iter(
                vec![Ok::<_, std::convert::Infallible>(chunk.clone()); 16],
            ));
            let mut download = meter.clone().file_response(Response::new(body())).into_body();
            let mut upload = meter.upload(body());
            for _ in 0..16 {
                for stream in [&mut download, &mut upload] {
                    let frame = stream.frame().await.unwrap().unwrap();
                    assert_eq!(frame.data_ref().unwrap().len(), chunk.len());
                }
            }
            activity.sample(now, now + 1, Instant::now());
            let bytes = 16 * chunk.len() as u64;
            let live = activity.history.lock().unwrap().snapshot(now / 60, 1).0;
            assert_eq!((live.file_out, live.file_in), (restored + bytes, bytes));
            assert_eq!(wake.capacity(), 0, "streams waited for the SQLite retry");

            db.execute_batch("ROLLBACK").unwrap();
            drop(wake);
            tokio::time::timeout(Duration::from_secs(5), finished).await.unwrap().unwrap();
            let saved: (u64, u64) = db.query_row("SELECT sum(file_out), sum(file_in) FROM traffic_minute",
                [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
            assert_eq!(saved, (8192 + bytes, bytes));
        }
    }

    #[tokio::test]
    async fn writer_recovers_and_flushes_buffered_minutes_on_close() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing").join("activity.sqlite");
        let now = super::super::now_sec() / 60;
        let history = Arc::new(Mutex::new(History::default()));
        history.lock().unwrap().record(now - 1, sample(50));
        let (wake, finished) = writer(path.clone(), history.clone());
        wake.send(()).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !history.lock().unwrap().unavailable {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        history.lock().unwrap().record(now, sample(24));
        std::fs::create_dir(path.parent().unwrap()).unwrap();
        drop(wake);
        tokio::time::timeout(Duration::from_secs(5), finished).await.unwrap().unwrap();
        assert!(!history.lock().unwrap().unavailable);
        let db = open(&path).unwrap();
        let saved: u64 = db.query_row("SELECT sum(file_out) FROM traffic_minute", [], |r| r.get(0)).unwrap();
        assert_eq!(saved, 74);
    }

    #[test]
    fn restart_in_same_minute_merges_and_retries_replace() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("activity.sqlite");
        let h = Mutex::new(History::default());
        let mut db = open(&path).unwrap();
        h.lock().unwrap().record(1000, sample(123));
        save(&mut db, &h).unwrap();
        drop(db);
        let mut db = open(&path).unwrap();
        let h = Mutex::new(History::default());
        h.lock().unwrap().record(1000, sample(45));
        restore(&db, &h, 1000).unwrap();
        save(&mut db, &h).unwrap();
        save(&mut db, &h).unwrap();
        let row: (u64, u64) = db.query_row("SELECT file_out, observed_s FROM traffic_minute", [],
            |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(row, (168, 60));
        h.lock().unwrap().record(2440, sample(25));
        save(&mut db, &h).unwrap();
        let rows: u64 = db.query_row("SELECT sum(file_out) FROM traffic_minute", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 25);
    }
}
