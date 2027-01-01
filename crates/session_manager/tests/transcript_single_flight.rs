// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); TranscriptCache single-flight test.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};
use std::time::Duration;

use session_manager::session_manager::cache::{Fingerprint, Transcript, TranscriptCache};

#[test]
fn concurrent_cold_reads_of_same_session_parse_once() {
    let cache = Arc::new(TranscriptCache::new(8, 64 * 1024 * 1024));
    let calls = Arc::new(AtomicUsize::new(0));
    let barrier = Arc::new(Barrier::new(4));
    let key = ("kimi".to_string(), "wire.jsonl".to_string());
    let fingerprint = Fingerprint { len: 42, modified: None };

    let handles: Vec<_> = (0..4)
        .map(|_| {
            let cache = Arc::clone(&cache);
            let calls = Arc::clone(&calls);
            let barrier = Arc::clone(&barrier);
            let key = key.clone();
            std::thread::spawn(move || {
                barrier.wait();
                let (transcript, cached) = cache
                    .get_or_load(key, fingerprint, || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(80));
                        Ok(Transcript::new(Vec::new()))
                    })
                    .unwrap();
                (Arc::as_ptr(&transcript) as usize, cached)
            })
        })
        .collect();

    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(calls.load(Ordering::SeqCst), 1, "cold parse must run exactly once");
    assert!(results.iter().all(|(ptr, _)| *ptr == results[0].0), "all callers share the cached Arc");
    assert!(results.iter().skip(1).any(|(_, cached)| *cached) || results[0].1);
}
// </FILEBOX_SPECIFIC_CODE>
