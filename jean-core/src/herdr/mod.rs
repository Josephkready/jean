pub mod transcript;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::chat::types::ChatMessage;
use crate::platform::{output_with_timeout, silent_command};
use crate::AppHandle;

use transcript::{
    claude_projects_root, file_mtime_secs, parse_claude_transcript_file, parse_iso8601_secs,
    resolve_transcript_path, validate_session_id,
};

/// Default retention window (days) before closed herdr panes are hidden.
pub const DEFAULT_HERDR_HIDE_CLOSED_DAYS: u32 = 7;

/// Short timeout for `herdr agent list` so a hung socket never blocks Jean.
const HERDR_LIST_TIMEOUT: Duration = Duration::from_secs(5);

/// Local cache file inside Jean's app data dir used to track recently closed
/// panes so they remain readable for `herdr_hide_closed_days`.
const HERDR_CACHE_FILENAME: &str = "herdr-sessions-cache.json";

/// Serializes the cache load/modify/save cycle so overlapping polls cannot interleave.
static HERDR_CACHE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HerdrSession {
    pub session_id: String,
    pub pane_id: String,
    pub workspace_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_name: Option<String>,
    pub title: String,
    pub agent: String,
    /// `idle` | `working` | `blocked` | `done` | `closed` | `unknown`
    pub status: String,
    pub cwd: String,
    pub is_live: bool,
    /// Unix timestamp in seconds of the most recent transcript or pane activity.
    pub last_activity_at: u64,
    /// Unix timestamp in seconds when the pane was first observed closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HerdrSessionsResponse {
    pub installed: bool,
    pub available: bool,
    pub sessions: Vec<HerdrSession>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HerdrTranscriptResponse {
    pub session_id: String,
    pub cwd: String,
    pub messages: Vec<ChatMessage>,
    pub last_activity_at: u64,
    pub transcript_found: bool,
    /// Older history was left out of `messages`.
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct HerdrSessionsCache {
    sessions: HashMap<String, HerdrSession>,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Resolve the `herdr` executable path.
///
/// Precedence:
/// 1. `JEAN_HERDR_BIN` environment variable (used by test fixtures / isolated runs).
/// 2. Explicit `configured_path` preference (`AppPreferences.herdr_cli_path`).
/// 3. `PATH` lookup + common user bin directories (`~/.local/bin`, `~/.cargo/bin`,
///    `/usr/local/bin`, `/opt/homebrew/bin`).
pub fn resolve_herdr_binary(configured_path: Option<&str>) -> Option<PathBuf> {
    if let Some(env_bin) = std::env::var_os("JEAN_HERDR_BIN") {
        let env_str = env_bin.to_string_lossy();
        let trimmed = env_str.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            return is_executable_file(&path).then_some(path);
        }
    }

    if let Some(raw) = configured_path {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            return is_executable_file(&path).then_some(path);
        }
    }

    #[cfg(target_os = "macos")]
    crate::platform::ensure_macos_path();

    let binary_name = if cfg!(windows) { "herdr.exe" } else { "herdr" };

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(binary_name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }

    if let Some(home) = dirs::home_dir() {
        for rel in [".local/bin", ".cargo/bin"] {
            let candidate = home.join(rel).join(binary_name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }

    for dir in ["/usr/local/bin", "/opt/homebrew/bin"] {
        let candidate = Path::new(dir).join(binary_name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }

    None
}

fn normalize_status(raw: Option<&str>, explicitly_closed: bool) -> (String, bool) {
    if explicitly_closed {
        return ("closed".to_string(), false);
    }
    let normalized = raw.unwrap_or("unknown").trim().to_ascii_lowercase();
    match normalized.as_str() {
        "idle" | "working" | "blocked" | "done" | "unknown" => (normalized, true),
        "closed" | "exited" | "dead" => ("closed".to_string(), false),
        "" => ("unknown".to_string(), true),
        other => (other.to_string(), true),
    }
}

fn extract_json_timestamp_secs(obj: &Value) -> Option<u64> {
    for key in [
        "last_activity_at",
        "lastActivityAt",
        "updated_at",
        "updatedAt",
        "last_activity",
    ] {
        if let Some(val) = obj.get(key) {
            if let Some(num) = val.as_u64() {
                return Some(if num > 10_000_000_000 {
                    num / 1000
                } else {
                    num
                });
            }
            if let Some(text) = val.as_str() {
                if let Some(secs) = parse_iso8601_secs(text) {
                    return Some(secs);
                }
            }
        }
    }
    None
}

fn fallback_title_from_cwd(cwd: &str) -> String {
    Path::new(cwd)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| "Claude session".to_string())
}

fn extract_pane_entries(root: &Value) -> Option<&Vec<Value>> {
    if let Some(arr) = root.as_array() {
        return Some(arr);
    }
    // herdr wraps the list: {"id":"…","result":{"type":"agent_list","agents":[…]}}
    if let Some(arr) = root.pointer("/result/agents").and_then(Value::as_array) {
        return Some(arr);
    }
    for key in ["agents", "panes", "items", "data", "sessions"] {
        if let Some(arr) = root.get(key).and_then(Value::as_array) {
            return Some(arr);
        }
    }
    None
}

fn parse_herdr_list_json(
    stdout: &str,
    projects_root: Option<&Path>,
    now_secs: u64,
) -> Result<Vec<HerdrSession>, String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let root: Value = serde_json::from_str(trimmed)
        .map_err(|error| format!("Failed to parse herdr agent list JSON: {error}"))?;
    let Some(entries) = extract_pane_entries(&root) else {
        return Err("Unexpected JSON shape from herdr agent list".to_string());
    };

    let mut sessions = Vec::new();
    for item in entries {
        let agent = item
            .get("agent")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if agent != "claude" {
            continue;
        }

        let Some(agent_session) = item.get("agent_session") else {
            continue;
        };
        if let Some(kind) = agent_session.get("kind").and_then(Value::as_str) {
            if !kind.eq_ignore_ascii_case("id") {
                continue;
            }
        }
        let Some(raw_session_id) = agent_session.get("value").and_then(Value::as_str) else {
            continue;
        };
        let Ok(session_id) = validate_session_id(raw_session_id) else {
            continue;
        };

        let cwd = item
            .get("cwd")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if cwd.is_empty() {
            continue;
        }

        let pane_id = item
            .get("pane_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let workspace_id = item
            .get("workspace_id")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .trim()
            .to_string();
        let workspace_name = item
            .get("workspace_name")
            .or_else(|| item.get("workspace_title"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        let title = item
            .get("terminal_title_stripped")
            .or_else(|| item.get("terminal_title"))
            .or_else(|| item.get("title"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| fallback_title_from_cwd(&cwd));

        let explicitly_closed = item.get("closed").and_then(Value::as_bool) == Some(true)
            || item.get("is_live").and_then(Value::as_bool) == Some(false);
        let (status, is_live) = normalize_status(
            item.get("agent_status")
                .or_else(|| item.get("status"))
                .and_then(Value::as_str),
            explicitly_closed,
        );

        let transcript_mtime = projects_root
            .and_then(|root| {
                resolve_transcript_path(root, &cwd, &session_id)
                    .ok()
                    .flatten()
            })
            .map(|path| file_mtime_secs(&path))
            .unwrap_or(0);

        let json_ts = extract_json_timestamp_secs(item).unwrap_or(0);
        let last_activity_at = transcript_mtime.max(json_ts).max(
            if is_live && transcript_mtime == 0 && json_ts == 0 {
                now_secs
            } else {
                0
            },
        );

        let closed_at = if is_live {
            None
        } else {
            item.get("closed_at")
                .or_else(|| item.get("closedAt"))
                .and_then(|v| {
                    v.as_u64()
                        .map(|n| if n > 10_000_000_000 { n / 1000 } else { n })
                        .or_else(|| v.as_str().and_then(parse_iso8601_secs))
                })
                // Not `now`: a pane herdr keeps reporting would return after every
                // retention prune.
                .or(Some(if last_activity_at > 0 {
                    last_activity_at
                } else {
                    now_secs
                }))
        };

        sessions.push(HerdrSession {
            session_id,
            pane_id,
            workspace_id,
            workspace_name,
            title,
            agent: "claude".to_string(),
            status,
            cwd,
            is_live,
            last_activity_at,
            closed_at,
        });
    }

    Ok(sessions)
}

fn load_cache(cache_path: Option<&Path>) -> HerdrSessionsCache {
    let Some(path) = cache_path else {
        return HerdrSessionsCache::default();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str::<HerdrSessionsCache>(&contents).ok())
        .unwrap_or_default()
}

fn save_cache(cache_path: Option<&Path>, cache: &HerdrSessionsCache) {
    let Some(path) = cache_path else {
        return;
    };
    let Ok(json) = serde_json::to_string_pretty(cache) else {
        return;
    };
    if let Some(parent) = path.parent() {
        if let Err(error) = fs::create_dir_all(parent) {
            log::warn!(
                "Failed to create herdr cache dir {}: {error}",
                parent.display()
            );
        }
    }
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    if let Err(error) = fs::write(&tmp, json).and_then(|()| fs::rename(&tmp, path)) {
        log::warn!("Failed to write herdr cache {}: {error}", path.display());
    }
}

fn should_keep_session(session: &HerdrSession, hide_closed_days: u32, now_secs: u64) -> bool {
    if session.is_live {
        return true;
    }
    if hide_closed_days == 0 {
        return false;
    }
    let max_age_secs = u64::from(hide_closed_days).saturating_mul(86_400);
    let cutoff = now_secs.saturating_sub(max_age_secs);
    let reference_ts = session
        .closed_at
        .unwrap_or(session.last_activity_at)
        .max(session.last_activity_at);
    reference_ts >= cutoff
}

fn sort_sessions(sessions: &mut [HerdrSession]) {
    sessions.sort_by(|a, b| {
        b.last_activity_at
            .cmp(&a.last_activity_at)
            .then_with(|| b.is_live.cmp(&a.is_live))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
            .then_with(|| a.session_id.cmp(&b.session_id))
    });
}

/// Core testable implementation of `list_herdr_sessions`.
pub fn list_herdr_sessions_with_config(
    binary: Option<&Path>,
    projects_root: Option<&Path>,
    cache_path: Option<&Path>,
    hide_closed_days: u32,
    now_secs: u64,
    timeout: Duration,
) -> HerdrSessionsResponse {
    log::debug!(
        "herdr list: hide_closed_days={}, binary={:?}",
        hide_closed_days,
        binary.map(|b| b.display().to_string())
    );
    let Some(bin) = binary else {
        log::debug!("herdr not installed; returning empty session list");
        return HerdrSessionsResponse {
            installed: false,
            available: false,
            sessions: Vec::new(),
        };
    };

    let mut cmd = silent_command(bin);
    cmd.args(["agent", "list"]);

    let (available, fetched) = match output_with_timeout(&mut cmd, timeout) {
        Ok((output, timed_out)) => {
            if timed_out {
                log::warn!("herdr agent list timed out after {:?}", timeout);
                (false, None)
            } else if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                log::warn!("herdr agent list exited non-zero: {}", stderr.trim());
                (false, None)
            } else {
                let stdout = String::from_utf8_lossy(&output.stdout);
                match parse_herdr_list_json(&stdout, projects_root, now_secs) {
                    Ok(parsed) => (true, Some(parsed)),
                    Err(error) => {
                        log::warn!("{error}");
                        (false, None)
                    }
                }
            }
        }
        Err(error) => {
            log::warn!("Failed to spawn herdr binary {}: {error}", bin.display());
            (false, None)
        }
    };

    let _cache_guard = HERDR_CACHE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut cache = load_cache(cache_path);

    if let Some(current_sessions) = fetched {
        let mut current_map: HashMap<String, HerdrSession> = HashMap::new();
        for session in current_sessions {
            current_map.insert(session.session_id.clone(), session);
        }

        // Transition previously live sessions that disappeared into closed panes.
        for (id, cached) in cache.sessions.iter_mut() {
            if !current_map.contains_key(id) {
                if cached.is_live {
                    cached.is_live = false;
                    cached.status = "closed".to_string();
                    cached.closed_at = Some(now_secs);
                }
                if let Some(root) = projects_root {
                    if let Ok(Some(path)) =
                        resolve_transcript_path(root, &cached.cwd, &cached.session_id)
                    {
                        let mtime = file_mtime_secs(&path);
                        if mtime > cached.last_activity_at {
                            cached.last_activity_at = mtime;
                        }
                    }
                }
            }
        }

        // Upsert current sessions into cache, preserving the first-observed closed_at.
        for (id, mut session) in current_map {
            if !session.is_live {
                if let Some(prev_closed_at) =
                    cache.sessions.get(&id).and_then(|prev| prev.closed_at)
                {
                    session.closed_at = Some(prev_closed_at);
                }
            }
            cache.sessions.insert(id, session);
        }

        // Prune expired closed sessions from cache.
        cache
            .sessions
            .retain(|_, session| should_keep_session(session, hide_closed_days, now_secs));
        save_cache(cache_path, &cache);
    }

    let mut sessions: Vec<HerdrSession> = cache
        .sessions
        .into_values()
        .filter(|session| should_keep_session(session, hide_closed_days, now_secs))
        .collect();
    sort_sessions(&mut sessions);
    log::debug!(
        "herdr list: returning {} sessions, available={}",
        sessions.len(),
        available
    );

    HerdrSessionsResponse {
        installed: true,
        available,
        sessions,
    }
}

/// Core testable implementation of `read_herdr_session`.
pub fn read_herdr_session_with_root(
    projects_root: Option<&Path>,
    session_id: &str,
    cwd: &str,
) -> Result<HerdrTranscriptResponse, String> {
    let canonical_id = validate_session_id(session_id)?;
    let trimmed_cwd = cwd.trim();
    if trimmed_cwd.is_empty() || trimmed_cwd.contains('\0') {
        return Err("Invalid herdr working directory".to_string());
    }

    let Some(root) = projects_root else {
        return Ok(HerdrTranscriptResponse {
            session_id: canonical_id,
            cwd: trimmed_cwd.to_string(),
            messages: Vec::new(),
            last_activity_at: 0,
            transcript_found: false,
            truncated: false,
        });
    };

    let Some(transcript_path) = resolve_transcript_path(root, trimmed_cwd, &canonical_id)? else {
        return Ok(HerdrTranscriptResponse {
            session_id: canonical_id,
            cwd: trimmed_cwd.to_string(),
            messages: Vec::new(),
            last_activity_at: 0,
            transcript_found: false,
            truncated: false,
        });
    };

    let last_activity_at = file_mtime_secs(&transcript_path);
    let (messages, truncated) = parse_claude_transcript_file(&transcript_path, &canonical_id)?;

    Ok(HerdrTranscriptResponse {
        session_id: canonical_id,
        cwd: trimmed_cwd.to_string(),
        messages,
        last_activity_at,
        transcript_found: true,
        truncated,
    })
}

/// Tauri / WebSocket command: list recent herdr Claude sessions.
pub async fn list_herdr_sessions(app: AppHandle) -> Result<HerdrSessionsResponse, String> {
    let prefs = crate::load_preferences(app.clone())
        .await
        .unwrap_or_default();
    let cache_path = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(HERDR_CACHE_FILENAME));

    tokio::task::spawn_blocking(move || {
        let binary = resolve_herdr_binary(prefs.herdr_cli_path.as_deref());
        let projects_root = claude_projects_root();
        list_herdr_sessions_with_config(
            binary.as_deref(),
            projects_root.as_deref(),
            cache_path.as_deref(),
            prefs.herdr_hide_closed_days,
            now_unix_secs(),
            HERDR_LIST_TIMEOUT,
        )
    })
    .await
    .map_err(|error| format!("Failed to list herdr sessions: {error}"))
}

/// Tauri / WebSocket command: read a herdr Claude session transcript safely.
pub async fn read_herdr_session(
    _app: AppHandle,
    session_id: String,
    cwd: String,
) -> Result<HerdrTranscriptResponse, String> {
    tokio::task::spawn_blocking(move || {
        let projects_root = claude_projects_root();
        read_herdr_session_with_root(projects_root.as_deref(), &session_id, &cwd)
    })
    .await
    .map_err(|error| format!("Failed to read herdr session transcript: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use transcript::{escape_claude_project_dir, parse_claude_transcript_lines};

    fn fixture_fake_herdr() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-herdr")
    }

    /// The shape real `herdr agent list` prints.
    fn envelope(agents: Value) -> String {
        serde_json::json!({
            "id": "cli:agent:list",
            "result": { "type": "agent_list", "agents": agents }
        })
        .to_string()
    }

    fn write_transcript(
        projects_root: &Path,
        cwd: &str,
        session_id: &str,
        lines: &[&str],
    ) -> PathBuf {
        let slug = escape_claude_project_dir(cwd);
        let dir = projects_root.join(slug);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{session_id}.jsonl"));
        let mut file = fs::File::create(&path).unwrap();
        for line in lines {
            writeln!(file, "{line}").unwrap();
        }
        path
    }

    #[test]
    fn validate_session_id_accepts_canonical_uuid_and_rejects_traversal() {
        assert_eq!(
            validate_session_id("7683367F-22F3-48D5-B264-C558A57357EB").unwrap(),
            "7683367f-22f3-48d5-b264-c558a57357eb"
        );
        for bad in [
            "",
            "../etc/passwd",
            "7683367f-22f3-48d5-b264-c558a57357eb/../../secret",
            "7683367f22f348d5b264c558a57357eb",
            "{7683367f-22f3-48d5-b264-c558a57357eb}",
            "not-a-uuid-at-all-0000-000000000000",
            "7683367f-22f3-48d5-b264-c558a57357eb\n",
        ] {
            assert!(
                validate_session_id(bad).is_err(),
                "expected error for {bad:?}"
            );
        }
    }

    #[test]
    fn resolve_transcript_path_blocks_traversal_and_symlink_escape() {
        let temp = tempfile::tempdir().unwrap();
        let projects_root = temp.path().join("projects");
        fs::create_dir_all(&projects_root).unwrap();
        let outside_file = temp.path().join("secret.jsonl");
        fs::write(
            &outside_file,
            r#"{"type":"user","message":{"content":"secret"}}"#,
        )
        .unwrap();

        let uuid = "11111111-2222-3333-4444-555555555555";
        let cwd = "/tmp/fake-workspace/app";
        let slug_dir = projects_root.join(escape_claude_project_dir(cwd));
        fs::create_dir_all(&slug_dir).unwrap();

        // Attempt path traversal through cwd: resolves to a benign escaped slug, never escapes root.
        assert_eq!(
            resolve_transcript_path(&projects_root, "../../../etc", uuid).unwrap(),
            None
        );
        // Attempt traversal through session id: rejected at UUID validation.
        assert!(resolve_transcript_path(&projects_root, cwd, "../secret").is_err());

        // Attempt symlink escape pointing outside projects_root.
        #[cfg(unix)]
        {
            let link_path = slug_dir.join(format!("{uuid}.jsonl"));
            std::os::unix::fs::symlink(&outside_file, &link_path).unwrap();
            let err = resolve_transcript_path(&projects_root, cwd, uuid).unwrap_err();
            assert!(err.contains("escapes"), "unexpected error: {err}");
        }
    }

    #[test]
    fn not_installed_returns_empty_without_error() {
        let response = list_herdr_sessions_with_config(
            None,
            None,
            None,
            DEFAULT_HERDR_HIDE_CLOSED_DAYS,
            1_700_000_000,
            Duration::from_secs(2),
        );
        assert!(!response.installed);
        assert!(!response.available);
        assert!(response.sessions.is_empty());
    }

    #[test]
    fn lists_claude_sessions_from_fake_herdr_sorted_newest_first_and_tracks_closed_panes() {
        let temp = tempfile::tempdir().unwrap();
        let projects_root = temp.path().join("projects");
        let cache_path = temp.path().join("herdr-cache.json");
        let response_file = temp.path().join("herdr-response.json");

        let sid_1 = "11111111-1111-4111-8111-111111111111";
        let sid_2 = "22222222-2222-4222-8222-222222222222";
        let sid_agy = "33333333-3333-4333-8333-333333333333";

        let now = 1_750_000_000u64;
        fs::write(
            &response_file,
            envelope(serde_json::json!([
                {
                    "agent": "claude",
                    "agent_session": { "kind": "id", "value": sid_1 },
                    "agent_status": "idle",
                    "cwd": "/tmp/invented/api-service",
                    "pane_id": "w1:p1",
                    "workspace_id": "w1",
                    "terminal_title_stripped": "Refactor billing webhook",
                    "last_activity_at": now - 600
                },
                {
                    "agent": "claude",
                    "agent_session": { "kind": "id", "value": sid_2 },
                    "agent_status": "working",
                    "cwd": "/tmp/invented/web-app",
                    "pane_id": "w2:p4",
                    "workspace_id": "w2",
                    "terminal_title_stripped": "Fix mobile drawer swipe",
                    "last_activity_at": now - 60
                },
                {
                    "agent": "agy",
                    "agent_session": { "kind": "id", "value": sid_agy },
                    "agent_status": "idle",
                    "cwd": "/tmp/invented/other",
                    "pane_id": "w2:p9",
                    "workspace_id": "w2",
                    "terminal_title_stripped": "Should be ignored"
                },
                {
                    "agent": "claude",
                    "agent_session": { "kind": "id", "value": "../not-a-uuid" },
                    "agent_status": "idle",
                    "cwd": "/tmp/invented/bad",
                    "pane_id": "w2:p10",
                    "workspace_id": "w2",
                    "terminal_title_stripped": "Invalid UUID ignored"
                }
            ])),
        )
        .unwrap();

        // Create a dedicated wrapper script pointing at our response file so tests run in parallel safely without mutating process env.
        let fake_bin = temp.path().join("fake-herdr-run.sh");
        fs::write(
            &fake_bin,
            format!(
                "#!/bin/sh\nFAKE_HERDR_RESPONSE_FILE='{}' exec '{}'\n",
                response_file.display(),
                fixture_fake_herdr().display()
            ),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();
        }

        let res = list_herdr_sessions_with_config(
            Some(&fake_bin),
            Some(&projects_root),
            Some(&cache_path),
            7,
            now,
            Duration::from_secs(2),
        );
        assert!(res.installed);
        assert!(res.available);
        assert_eq!(res.sessions.len(), 2);
        // Newest first!
        assert_eq!(res.sessions[0].session_id, sid_2);
        assert_eq!(res.sessions[0].status, "working");
        assert!(res.sessions[0].is_live);
        assert_eq!(res.sessions[1].session_id, sid_1);
        assert_eq!(res.sessions[1].workspace_name, None);

        // Now sid_1 closes (disappears from herdr agent list).
        fs::write(
            &response_file,
            envelope(serde_json::json!([
                {
                    "agent": "claude",
                    "agent_session": { "kind": "id", "value": sid_2 },
                    "agent_status": "idle",
                    "cwd": "/tmp/invented/web-app",
                    "pane_id": "w2:p4",
                    "workspace_id": "w2",
                    "terminal_title_stripped": "Fix mobile drawer swipe",
                    "last_activity_at": now + 10
                }
            ])),
        )
        .unwrap();

        let after_close = list_herdr_sessions_with_config(
            Some(&fake_bin),
            Some(&projects_root),
            Some(&cache_path),
            7,
            now + 60,
            Duration::from_secs(2),
        );
        assert_eq!(after_close.sessions.len(), 2);
        let closed = after_close
            .sessions
            .iter()
            .find(|s| s.session_id == sid_1)
            .expect("closed pane kept within retention window");
        assert!(!closed.is_live);
        assert_eq!(closed.status, "closed");

        // After 8 days (beyond 7-day retention), the closed pane is hidden.
        let after_expiry = list_herdr_sessions_with_config(
            Some(&fake_bin),
            Some(&projects_root),
            Some(&cache_path),
            7,
            now + 60 + 8 * 86_400,
            Duration::from_secs(2),
        );
        assert_eq!(after_expiry.sessions.len(), 1);
        assert_eq!(after_expiry.sessions[0].session_id, sid_2);
    }

    #[test]
    fn timeout_marks_herdr_unavailable_without_hanging() {
        let temp = tempfile::tempdir().unwrap();
        let slow_bin = temp.path().join("slow-herdr.sh");
        fs::write(
            &slow_bin,
            format!(
                "#!/bin/sh\nFAKE_HERDR_SLEEP_SECS=5 exec '{}'\n",
                fixture_fake_herdr().display()
            ),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&slow_bin, fs::Permissions::from_mode(0o755)).unwrap();
        }

        let start = std::time::Instant::now();
        let res = list_herdr_sessions_with_config(
            Some(&slow_bin),
            None,
            None,
            7,
            1_750_000_000,
            Duration::from_millis(250),
        );
        assert!(start.elapsed() < Duration::from_secs(3));
        assert!(res.installed);
        assert!(!res.available);
        assert!(res.sessions.is_empty());
    }

    #[test]
    fn reads_and_parses_invented_claude_transcript_with_thinking_and_tools() {
        let temp = tempfile::tempdir().unwrap();
        let projects_root = temp.path().join("projects");
        let cwd = "/tmp/invented/web-app";
        let sid = "44444444-4444-4444-8444-444444444444";

        write_transcript(
            &projects_root,
            cwd,
            sid,
            &[
                r#"{"type":"file-history-snapshot","snapshot":{}}"#,
                r#"{"type":"user","uuid":"u1","sessionId":"44444444-4444-4444-8444-444444444444","cwd":"/tmp/invented/web-app","timestamp":"2026-12-30T10:00:00Z","message":{"role":"user","content":"Check why the sidebar flickers on mobile."}}"#,
                r#"{"type":"assistant","uuid":"a1","sessionId":"44444444-4444-4444-8444-444444444444","timestamp":"2026-12-30T10:00:05Z","message":{"id":"msg_01","role":"assistant","model":"claude-sonnet-4-6","content":[{"type":"thinking","thinking":"Inspecting MobileLeftSidebar drag transition."},{"type":"text","text":"I will read MobileLeftSidebar.tsx first."},{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"src/components/layout/MobileLeftSidebar.tsx"}}],"usage":{"input_tokens":120,"output_tokens":45}}}"#,
                r#"{"type":"user","uuid":"u2","sessionId":"44444444-4444-4444-8444-444444444444","timestamp":"2026-12-30T10:00:06Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"export function MobileLeftSidebar() { ... }","is_error":false}]}}"#,
                r#"{"type":"assistant","uuid":"a2","sessionId":"44444444-4444-4444-8444-444444444444","timestamp":"2026-12-30T10:00:12Z","message":{"id":"msg_02","role":"assistant","model":"claude-sonnet-4-6","content":[{"type":"text","text":"Found it: the open animation re-triggered after drag end."}],"usage":{"input_tokens":200,"output_tokens":30}}}"#,
                r#"{"type":"user","uuid":"u3","isSidechain":true,"message":{"role":"user","content":"Sidechain prompt should be skipped"}}"#,
            ],
        );

        let response = read_herdr_session_with_root(Some(&projects_root), sid, cwd).unwrap();
        assert!(response.transcript_found);
        assert_eq!(response.session_id, sid);
        assert_eq!(response.messages.len(), 2);

        let user_msg = &response.messages[0];
        assert_eq!(user_msg.role, crate::chat::types::MessageRole::User);
        assert_eq!(
            user_msg.content,
            "Check why the sidebar flickers on mobile."
        );

        let assistant_msg = &response.messages[1];
        assert_eq!(
            assistant_msg.role,
            crate::chat::types::MessageRole::Assistant
        );
        assert!(assistant_msg.content.contains("MobileLeftSidebar.tsx"));
        assert!(assistant_msg
            .content
            .contains("open animation re-triggered"));
        assert_eq!(assistant_msg.tool_calls.len(), 1);
        assert_eq!(assistant_msg.tool_calls[0].name, "Read");
        assert_eq!(
            assistant_msg.tool_calls[0].output.as_deref(),
            Some("export function MobileLeftSidebar() { ... }")
        );
        assert_eq!(assistant_msg.content_blocks.len(), 4); // Thinking, Text, ToolUse, Text
        let usage = assistant_msg.usage.as_ref().unwrap();
        assert_eq!(usage.input_tokens, 320);
        assert_eq!(usage.output_tokens, 75);
    }

    #[test]
    fn dedupes_repeated_message_id_snapshots_in_transcript() {
        let lines = vec![
            r#"{"type":"user","uuid":"u1","timestamp":"2026-12-30T10:00:00Z","message":{"role":"user","content":"Hi"}}"#.to_string(),
            r#"{"type":"assistant","uuid":"a1","timestamp":"2026-12-30T10:00:01Z","message":{"id":"msg_same","role":"assistant","content":[{"type":"thinking","thinking":"Plan"}],"usage":{"input_tokens":10,"output_tokens":5}}}"#.to_string(),
            r#"{"type":"assistant","uuid":"a2","timestamp":"2026-12-30T10:00:02Z","message":{"id":"msg_same","role":"assistant","content":[{"type":"thinking","thinking":"Plan"},{"type":"text","text":"Hello!"}],"usage":{"input_tokens":10,"output_tokens":5}}}"#.to_string(),
        ];
        let msgs = parse_claude_transcript_lines(lines, "55555555-5555-4555-8555-555555555555");
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1].content, "Hello!");
        assert_eq!(msgs[1].content_blocks.len(), 2);
        assert_eq!(msgs[1].usage.as_ref().unwrap().input_tokens, 10);
    }

    #[test]
    fn resolve_herdr_binary_honors_configured_path_and_rejects_missing_path() {
        let fake = fixture_fake_herdr();
        let resolved = resolve_herdr_binary(Some(fake.to_str().unwrap()));
        assert_eq!(resolved.as_deref(), Some(fake.as_path()));

        let missing = resolve_herdr_binary(Some("/nonexistent/path/to/herdr-does-not-exist"));
        assert!(missing.is_none());
    }

    #[test]
    fn parse_herdr_list_json_accepts_wrapper_object_shape() {
        let stdout = r#"{"panes":[{"agent":"claude","agent_session":{"kind":"id","value":"11111111-1111-4111-8111-111111111111"},"agent_status":"idle","cwd":"/tmp/invented/wrap","pane_id":"w1:p1","workspace_id":"w1","terminal_title_stripped":"Wrapped","last_activity_at":1750000000}]}"#;
        let sessions = parse_herdr_list_json(stdout, None, 1_750_000_060).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(
            sessions[0].session_id,
            "11111111-1111-4111-8111-111111111111"
        );
        assert_eq!(sessions[0].title, "Wrapped");
        assert!(sessions[0].is_live);
    }

    #[test]
    fn parse_herdr_list_json_skips_non_id_agent_session_kind() {
        let stdout = r#"[{"agent":"claude","agent_session":{"kind":"other","value":"11111111-1111-4111-8111-111111111111"},"cwd":"/tmp/invented/skip","pane_id":"w1:p1","workspace_id":"w1"}]"#;
        let sessions = parse_herdr_list_json(stdout, None, 1_750_000_060).unwrap();
        assert!(sessions.is_empty());
    }

    #[test]
    fn parse_herdr_list_json_closed_flag_marks_session_closed_with_closed_at() {
        let stdout = r#"[{"agent":"claude","agent_session":{"kind":"id","value":"22222222-2222-4222-8222-222222222222"},"closed":true,"cwd":"/tmp/invented/closed","pane_id":"w1:p2","workspace_id":"w1","last_activity_at":1750000000}]"#;
        let sessions = parse_herdr_list_json(stdout, None, 1_750_000_060).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, "closed");
        assert!(!sessions[0].is_live);
        assert!(sessions[0].closed_at.is_some());
    }

    #[test]
    fn parse_herdr_list_json_exited_agent_status_normalizes_to_closed() {
        let stdout = r#"[{"agent":"claude","agent_session":{"kind":"id","value":"33333333-3333-4333-8333-333333333333"},"agent_status":"exited","cwd":"/tmp/invented/exited","pane_id":"w1:p3","workspace_id":"w1","last_activity_at":1750000000}]"#;
        let sessions = parse_herdr_list_json(stdout, None, 1_750_000_060).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, "closed");
        assert!(!sessions[0].is_live);
    }

    #[test]
    fn parse_herdr_list_json_empty_stdout_returns_empty_ok() {
        let sessions = parse_herdr_list_json("   \n", None, 1_750_000_060).unwrap();
        assert!(sessions.is_empty());
    }

    #[test]
    fn normalize_status_table_covers_live_closed_and_unknown_inputs() {
        assert_eq!(
            normalize_status(Some("Working"), false),
            ("working".to_string(), true)
        );
        assert_eq!(normalize_status(None, false), ("unknown".to_string(), true));
        assert_eq!(
            normalize_status(Some(""), false),
            ("unknown".to_string(), true)
        );
        assert_eq!(
            normalize_status(Some("dead"), false),
            ("closed".to_string(), false)
        );
        assert_eq!(
            normalize_status(Some("idle"), true),
            ("closed".to_string(), false)
        );
    }

    #[test]
    fn hide_closed_days_zero_hides_closed_panes_immediately() {
        let session = HerdrSession {
            session_id: "66666666-6666-4666-8666-666666666666".to_string(),
            pane_id: "w1:p1".to_string(),
            workspace_id: "w1".to_string(),
            workspace_name: None,
            title: "Closed pane".to_string(),
            agent: "claude".to_string(),
            status: "closed".to_string(),
            cwd: "/tmp/demo".to_string(),
            is_live: false,
            last_activity_at: 1_750_000_000,
            closed_at: Some(1_750_000_000),
        };
        assert!(!should_keep_session(&session, 0, 1_750_000_000));
        assert!(should_keep_session(&session, 1, 1_750_000_000));
    }

    #[test]
    #[ignore = "live: requires a real herdr binary on this machine; run with --ignored"]
    fn live_herdr_agent_list_returns_valid_claude_sessions() {
        let Some(bin) = resolve_herdr_binary(None) else {
            eprintln!("skipping: herdr binary not found");
            return;
        };
        let temp = tempfile::tempdir().unwrap();
        let cache_path = temp.path().join("herdr-live-cache.json");
        let response = list_herdr_sessions_with_config(
            Some(&bin),
            None,
            Some(&cache_path),
            DEFAULT_HERDR_HIDE_CLOSED_DAYS,
            now_unix_secs(),
            HERDR_LIST_TIMEOUT,
        );
        assert!(response.installed);
        assert!(response.available, "herdr output was not understood");
        for session in &response.sessions {
            assert_eq!(session.session_id.len(), 36);
            assert!(validate_session_id(&session.session_id).is_ok());
            assert!(!session.cwd.is_empty());
        }
    }

    #[test]
    fn app_preferences_herdr_fields_have_sensible_defaults() {
        let prefs: crate::AppPreferences = serde_json::from_str("{}").unwrap();
        assert_eq!(prefs.herdr_cli_path, None);
        assert_eq!(prefs.herdr_hide_closed_days, DEFAULT_HERDR_HIDE_CLOSED_DAYS);

        let custom: crate::AppPreferences = serde_json::from_str(
            r#"{"herdr_cli_path":"/tmp/fake-herdr","herdr_hide_closed_days":14}"#,
        )
        .unwrap();
        assert_eq!(custom.herdr_cli_path.as_deref(), Some("/tmp/fake-herdr"));
        assert_eq!(custom.herdr_hide_closed_days, 14);
    }

    #[test]
    fn lists_sessions_from_the_real_envelope_shape() {
        let response = list_herdr_sessions_with_config(
            Some(&fixture_fake_herdr()),
            None,
            None,
            7,
            1_750_000_000,
            Duration::from_secs(5),
        );
        assert!(response.available);
        let mut titles: Vec<&str> = response.sessions.iter().map(|s| s.title.as_str()).collect();
        titles.sort_unstable();
        // The pane without `agent_session` is skipped.
        assert_eq!(
            titles,
            [
                "Add rate-limit headers to /v2/orders",
                "Investigate mobile drawer swipe jitter"
            ]
        );
    }

    fn closed_pane(last_activity_at: Option<u64>) -> String {
        let mut pane = serde_json::json!({
            "agent": "claude",
            "agent_session": { "kind": "id", "value": "77777777-7777-4777-8777-777777777777" },
            "closed": true,
            "cwd": "/tmp/invented/old",
            "pane_id": "w1:p1",
            "workspace_id": "w1"
        });
        if let Some(ts) = last_activity_at {
            pane["last_activity_at"] = ts.into();
        }
        envelope(serde_json::json!([pane]))
    }

    fn fake_printing(dir: &Path, stdout: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let response = dir.join("response.json");
        fs::write(&response, stdout).unwrap();
        let bin = dir.join("herdr.sh");
        fs::write(&bin, format!("#!/bin/sh\ncat '{}'\n", response.display())).unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).unwrap();
        bin
    }

    fn poll(bin: &Path, cache: &Path, now: u64) -> Vec<HerdrSession> {
        list_herdr_sessions_with_config(
            Some(bin),
            None,
            Some(cache),
            7,
            now,
            Duration::from_secs(5),
        )
        .sessions
    }

    #[cfg(unix)]
    #[test]
    fn expired_closed_pane_still_reported_by_herdr_does_not_come_back() {
        let temp = tempfile::tempdir().unwrap();
        let now = 1_750_000_000;
        let bin = fake_printing(temp.path(), &closed_pane(Some(now - 30 * 86_400)));
        let cache = temp.path().join("cache.json");
        assert!(poll(&bin, &cache, now).is_empty());
        assert!(poll(&bin, &cache, now + 10).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn first_observed_closed_at_holds_across_polls() {
        let temp = tempfile::tempdir().unwrap();
        let now = 1_750_000_000;
        let bin = fake_printing(temp.path(), &closed_pane(None));
        let cache = temp.path().join("cache.json");
        assert_eq!(poll(&bin, &cache, now)[0].closed_at, Some(now));
        assert_eq!(poll(&bin, &cache, now + 3600)[0].closed_at, Some(now));
        assert!(poll(&bin, &cache, now + 8 * 86_400).is_empty());
    }

    fn user_line(uuid: &str, text: &str) -> String {
        serde_json::json!({
            "type": "user",
            "uuid": uuid,
            "message": { "role": "user", "content": text }
        })
        .to_string()
    }

    fn read_invented(lines: &[u8]) -> HerdrTranscriptResponse {
        let temp = tempfile::tempdir().unwrap();
        let cwd = "/tmp/invented/big";
        let sid = "88888888-8888-4888-8888-888888888888";
        let path = write_transcript(temp.path(), cwd, sid, &[]);
        fs::write(path, lines).unwrap();
        read_herdr_session_with_root(Some(temp.path()), sid, cwd).unwrap()
    }

    #[test]
    fn large_transcript_reads_only_the_tail_even_when_cut_inside_a_character() {
        // A first line of 3-byte characters, longer than the window. The three
        // paddings put the seek on each byte of a character.
        for pad in 0..3 {
            let mut data = user_line("big", &"€".repeat(3 * 1024 * 1024)).into_bytes();
            data.push(b'\n');
            data.extend(user_line("tail", &"x".repeat(pad + 1)).bytes());
            data.push(b'\n');
            let response = read_invented(&data);
            assert!(response.truncated);
            assert_eq!(response.messages.len(), 1);
            assert_eq!(response.messages[0].id, "tail");
        }
    }

    #[test]
    fn invalid_utf8_line_does_not_stop_the_read() {
        let mut data = b"\xff\xfe broken\n".to_vec();
        data.extend(user_line("after", "still here").bytes());
        let response = read_invented(&data);
        assert!(!response.truncated);
        assert_eq!(response.messages.len(), 1);
        assert_eq!(response.messages[0].content, "still here");
    }

    #[test]
    fn keeps_only_the_last_200_messages() {
        let data: String = (0..250)
            .map(|i| user_line(&format!("u{i}"), "hi") + "\n")
            .collect();
        let response = read_invented(data.as_bytes());
        assert!(response.truncated);
        assert_eq!(response.messages.len(), 200);
        assert_eq!(response.messages[0].id, "u50");
    }

    #[test]
    fn long_text_thinking_and_tool_fields_are_capped_on_char_boundaries() {
        let long = "€".repeat(40_000);
        let assistant = serde_json::json!({
            "type": "assistant",
            "uuid": "a1",
            "message": { "content": [
                { "type": "thinking", "thinking": long },
                { "type": "text", "text": long },
                { "type": "tool_use", "id": "t1", "name": "Write",
                  "input": { "content": long, "nested": [long] } }
            ] }
        });
        let result = serde_json::json!({
            "type": "user",
            "message": { "content": [
                { "type": "tool_result", "tool_use_id": "t1", "content": long }
            ] }
        });
        let data = format!("{}\n{assistant}\n{result}\n", user_line("u1", &long));
        let response = read_invented(data.as_bytes());

        let capped =
            |text: &str, max: usize| text.ends_with("[... truncated]") && text.len() < max + 32;
        assert!(capped(&response.messages[0].content, 64 * 1024));
        let reply = &response.messages[1];
        assert!(capped(&reply.content, 64 * 1024));
        let json = serde_json::to_value(&reply.content_blocks).unwrap();
        assert!(capped(json[0]["thinking"].as_str().unwrap(), 64 * 1024));
        let tool = &reply.tool_calls[0];
        assert!(capped(tool.output.as_deref().unwrap(), 16 * 1024));
        assert!(capped(tool.input["content"].as_str().unwrap(), 16 * 1024));
        assert!(capped(tool.input["nested"][0].as_str().unwrap(), 16 * 1024));
    }
}
