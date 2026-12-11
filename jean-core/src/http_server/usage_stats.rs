//! Per-day counts of the commands that web clients invoke over the WebSocket.
//!
//! This answers "which Jean features do I actually use?" so features that are
//! rarely used can be loaded lazily (issue #75). Only command names and counts
//! are stored, never arguments. Internal callers (agents, MCP) do not go
//! through the WebSocket and are not counted.
//!
//! File: `<app_data_dir>/command-usage.json`
//! `{ "days": { "2026-12-11": { "send_chat_message": 12, ... } } }`
//! Read it with e.g. `jq '.days | to_entries | last' command-usage.json`.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

pub const USAGE_FILE_NAME: &str = "command-usage.json";
const FLUSH_INTERVAL: Duration = Duration::from_secs(60);
const KEEP_DAYS: usize = 120;

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandUsage {
    /// Local date (YYYY-MM-DD) -> command -> count.
    #[serde(default)]
    pub days: BTreeMap<String, BTreeMap<String, u64>>,
}

impl CommandUsage {
    pub fn bump(&mut self, day: &str, command: &str) {
        *self
            .days
            .entry(day.to_string())
            .or_default()
            .entry(command.to_string())
            .or_insert(0) += 1;
    }

    /// Keep only the newest `keep` days (dates sort as strings).
    pub fn prune(&mut self, keep: usize) {
        while self.days.len() > keep {
            let Some(oldest) = self.days.keys().next().cloned() else {
                break;
            };
            self.days.remove(&oldest);
        }
    }

    /// Add the counts of `other` (e.g. the file on disk) into `self`.
    pub fn merge(&mut self, other: CommandUsage) {
        for (day, commands) in other.days {
            let entry = self.days.entry(day).or_default();
            for (command, count) in commands {
                *entry.entry(command).or_insert(0) += count;
            }
        }
    }
}

struct Recorder {
    path: Option<PathBuf>,
    /// Counts not yet written to disk.
    pending: CommandUsage,
    last_flush: Instant,
}

static RECORDER: LazyLock<Mutex<Recorder>> = LazyLock::new(|| {
    Mutex::new(Recorder {
        path: None,
        pending: CommandUsage::default(),
        last_flush: Instant::now(),
    })
});

/// Count one invocation. Cheap: a mutex and a map update; the file is
/// written on the blocking pool at most once per `FLUSH_INTERVAL`.
pub fn record(app_data_dir: impl FnOnce() -> Option<PathBuf>, command: &str) {
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let Ok(mut rec) = RECORDER.lock() else {
        return;
    };
    if rec.path.is_none() {
        rec.path = app_data_dir().map(|dir| dir.join(USAGE_FILE_NAME));
    }
    rec.pending.bump(&day, command);
    if rec.last_flush.elapsed() < FLUSH_INTERVAL {
        return;
    }
    rec.last_flush = Instant::now();
    let Some(path) = rec.path.clone() else {
        return;
    };
    let batch = std::mem::take(&mut rec.pending);
    drop(rec);
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn_blocking(move || {
            if let Err(e) = flush_to(&path, batch) {
                log::warn!("command usage: failed to write {}: {e}", path.display());
            }
        });
    }
}

/// Merge `batch` into the file at `path` and write it atomically.
pub fn flush_to(path: &Path, batch: CommandUsage) -> std::io::Result<()> {
    let mut usage: CommandUsage = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    usage.merge(batch);
    usage.prune(KEEP_DAYS);
    let json = serde_json::to_vec_pretty(&usage).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bump_counts_per_day_and_command() {
        let mut u = CommandUsage::default();
        u.bump("2026-12-11", "send_chat_message");
        u.bump("2026-12-11", "send_chat_message");
        u.bump("2026-12-12", "start_terminal");
        assert_eq!(u.days["2026-12-11"]["send_chat_message"], 2);
        assert_eq!(u.days["2026-12-12"]["start_terminal"], 1);
    }

    #[test]
    fn prune_drops_the_oldest_days() {
        let mut u = CommandUsage::default();
        for day in ["2026-12-01", "2026-12-03", "2026-12-02"] {
            u.bump(day, "x");
        }
        u.prune(2);
        assert_eq!(
            u.days.keys().cloned().collect::<Vec<_>>(),
            vec!["2026-12-02", "2026-12-03"]
        );
    }

    #[test]
    fn flush_merges_with_counts_already_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(USAGE_FILE_NAME);
        let mut first = CommandUsage::default();
        first.bump("2026-12-11", "send_chat_message");
        flush_to(&path, first).unwrap();

        let mut second = CommandUsage::default();
        second.bump("2026-12-11", "send_chat_message");
        second.bump("2026-12-11", "get_git_diff");
        flush_to(&path, second).unwrap();

        let saved: CommandUsage = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.days["2026-12-11"]["send_chat_message"], 2);
        assert_eq!(saved.days["2026-12-11"]["get_git_diff"], 1);
    }

    #[test]
    fn flush_recovers_from_a_corrupt_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(USAGE_FILE_NAME);
        std::fs::write(&path, b"not json").unwrap();
        let mut batch = CommandUsage::default();
        batch.bump("2026-12-11", "load_preferences");
        flush_to(&path, batch).unwrap();
        let saved: CommandUsage = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.days["2026-12-11"]["load_preferences"], 1);
    }
}
