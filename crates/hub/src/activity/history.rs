//! The sampler and HTTP readers only touch the bounded in-memory window.
//! One background writer owns SQLite. Wakeups coalesce; on a failed write
//! the next transaction includes all unsaved minutes still in the window.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use tokio::sync::{mpsc, oneshot};

use super::Bytes;

const WINDOW: i64 = 24 * 60;

#[derive(Clone, Copy, Default, Serialize)]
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

fn restore(db: &Connection, history: &Mutex<History>, now: i64) -> rusqlite::Result<()> {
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
    // Merge exactly once, including an earlier process's partial last minute.
    let mut window = history.lock().unwrap();
    for (t, row) in rows {
        window.rows.entry(t).or_default().add(row);
    }
    Ok(())
}

fn save(db: &mut Connection, history: &Mutex<History>, since: i64) -> rusqlite::Result<i64> {
    let (latest, rows) = {
        let window = history.lock().unwrap();
        let latest = *window.rows.keys().next_back().unwrap_or(&since);
        let rows = window.rows.range(since.min(latest)..)
            .map(|(&t, &m)| (t, m)).collect::<Vec<_>>();
        (latest, rows)
    };
    let tx = db.transaction()?;
    tx.execute("DELETE FROM traffic_minute WHERE minute_utc <= ?1 OR minute_utc > ?2",
        params![latest - WINDOW, latest])?;
    {
        let mut insert = tx.prepare("INSERT OR REPLACE INTO traffic_minute
            (minute_utc, file_out, file_in, web_out, web_in, observed_s)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
        for (minute, row) in rows {
            let b = row.bytes;
            insert.execute(params![minute, b.file_out, b.file_in, b.web_out, b.web_in, row.observed_s])?;
        }
    }
    tx.commit()?;
    // The latest minute is still open. Replace it on the next flush.
    Ok(latest)
}

pub(super) fn writer(
    path: PathBuf,
    history: Arc<Mutex<History>>,
) -> (mpsc::Sender<()>, oneshot::Receiver<()>) {
    let (signal, mut rx) = mpsc::channel(1);
    let (done, finished) = oneshot::channel();
    let worker = std::thread::Builder::new().name("activity-db".into()).spawn(move || {
        let mut loaded = false;
        let mut since = 0;
        loop {
            let closing = rx.blocking_recv().is_none();
            let result = (|| {
                let mut db = open(&path)?;
                if !loaded {
                    restore(&db, &history, super::now_sec() / 60)?;
                    loaded = true;
                }
                save(&mut db, &history, since)
            })();
            let mut window = history.lock().unwrap();
            match result {
                Ok(latest) => {
                    since = latest;
                    window.unavailable = false;
                }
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
        save(&mut db, &h, 0).unwrap();
        drop(db);
        let mut db = open(&path).unwrap();
        let h = Mutex::new(History::default());
        h.lock().unwrap().record(1000, sample(45));
        restore(&db, &h, 1000).unwrap();
        save(&mut db, &h, 0).unwrap();
        save(&mut db, &h, 1000).unwrap();
        let row: (u64, u64) = db.query_row("SELECT file_out, observed_s FROM traffic_minute", [],
            |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(row, (168, 60));
        h.lock().unwrap().record(2440, sample(25));
        save(&mut db, &h, 1000).unwrap();
        let rows: u64 = db.query_row("SELECT sum(file_out) FROM traffic_minute", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 25);
    }
}
