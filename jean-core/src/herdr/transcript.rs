use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::Value;

use crate::chat::types::{
    is_claude_compaction_summary_text, is_claude_queue_ack, Backend, ChatMessage, ContentBlock,
    MessageRole, ToolCall, UsageData,
};

/// Claude Code truncates encoded project folder names longer than this and
/// appends a hash of the full path.
const CLAUDE_PROJECT_DIR_MAX_LEN: usize = 200;

/// Only the end of a transcript is read; real ones exceed 100 MB.
const TRANSCRIPT_TAIL_BYTES: u64 = 8 * 1024 * 1024;

/// Most recent messages returned to the client.
const TRANSCRIPT_MAX_MESSAGES: usize = 200;

/// Per-string cap for tool outputs and tool input values.
const TOOL_FIELD_MAX_BYTES: usize = 16 * 1024;

/// Per-block cap for user text, assistant text and thinking.
const TEXT_BLOCK_MAX_BYTES: usize = 64 * 1024;

const TRUNCATION_MARKER: &str = "\n[... truncated]";

fn truncate_field(mut text: String, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text.push_str(TRUNCATION_MARKER);
    text
}

fn truncate_strings(value: &mut Value) {
    match value {
        Value::String(text) => {
            *text = truncate_field(std::mem::take(text), TOOL_FIELD_MAX_BYTES);
        }
        Value::Array(items) => items.iter_mut().for_each(truncate_strings),
        Value::Object(map) => map.values_mut().for_each(truncate_strings),
        _ => {}
    }
}

/// Strict canonical UUID validation (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).
///
/// Rejects path separators, dots, braces, whitespace, or non-canonical forms so
/// session IDs arriving over the HTTP/WebSocket server can never escape the
/// Claude projects directory.
pub fn validate_session_id(session_id: &str) -> Result<String, String> {
    let bytes = session_id.as_bytes();
    if bytes.len() != 36 {
        return Err(format!(
            "Invalid herdr session ID '{session_id}': expected canonical UUID"
        ));
    }
    for (idx, &b) in bytes.iter().enumerate() {
        let valid = match idx {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        };
        if !valid {
            return Err(format!(
                "Invalid herdr session ID '{session_id}': expected canonical UUID"
            ));
        }
    }
    let parsed = uuid::Uuid::parse_str(session_id)
        .map_err(|_| format!("Invalid herdr session ID '{session_id}': expected canonical UUID"))?;
    Ok(parsed.hyphenated().to_string())
}

/// Encode a working directory into Claude Code's `~/.claude/projects/<slug>`
/// folder name by replacing every non-ASCII-alphanumeric character (per UTF-16
/// unit) with `-`.
///
/// Output contains only `[A-Za-z0-9-]`, so it can never contain path separators
/// or traversal components.
pub fn escape_claude_project_dir(path: &str) -> String {
    path.trim_end_matches(['/', '\\'])
        .chars()
        .flat_map(|c| {
            let (ch, count) = if c.is_ascii_alphanumeric() {
                (c, 1)
            } else {
                ('-', c.len_utf16())
            };
            std::iter::repeat_n(ch, count)
        })
        .collect()
}

/// Resolve the Claude projects root directory.
///
/// Honors `JEAN_CLAUDE_PROJECTS_DIR` when set so tests and isolated dev servers
/// can point at invented transcripts without touching `~/.claude/projects`.
pub fn claude_projects_root() -> Option<PathBuf> {
    if let Some(override_dir) = std::env::var_os("JEAN_CLAUDE_PROJECTS_DIR") {
        let path = PathBuf::from(override_dir);
        if !path.as_os_str().is_empty() {
            return Some(path);
        }
    }
    dirs::home_dir().map(|home| home.join(".claude").join("projects"))
}

fn is_single_normal_component(name: &OsStr) -> bool {
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
}

fn find_claude_project_dir(projects_root: &Path, cwd: &str) -> Option<PathBuf> {
    let escaped = escape_claude_project_dir(cwd);
    if escaped.is_empty() || !is_single_normal_component(OsStr::new(&escaped)) {
        return None;
    }

    let exact = projects_root.join(&escaped);
    if exact.is_dir() {
        return Some(exact);
    }

    let wanted = escaped.to_lowercase();
    let truncated_prefix = (wanted.len() > CLAUDE_PROJECT_DIR_MAX_LEN)
        .then(|| format!("{}-", &wanted[..CLAUDE_PROJECT_DIR_MAX_LEN]));

    fs::read_dir(projects_root)
        .ok()?
        .flatten()
        .find(|entry| {
            if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                return false;
            }
            let file_name = entry.file_name();
            if !is_single_normal_component(&file_name) {
                return false;
            }
            let name = file_name.to_string_lossy().to_lowercase();
            match &truncated_prefix {
                Some(prefix) => name.starts_with(prefix.as_str()),
                None => name == wanted,
            }
        })
        .map(|entry| entry.path())
}

/// Safely resolve `<projects_root>/<cwd-slug>/<session-id>.jsonl`.
///
/// Guarantees:
/// - `session_id` is a strict canonical UUID.
/// - `cwd` cannot traverse out of `projects_root`.
/// - Symlinks resolving outside `projects_root` are rejected.
pub fn resolve_transcript_path(
    projects_root: &Path,
    cwd: &str,
    session_id: &str,
) -> Result<Option<PathBuf>, String> {
    let canonical_id = validate_session_id(session_id)?;
    let trimmed_cwd = cwd.trim();
    if trimmed_cwd.is_empty() || trimmed_cwd.contains('\0') {
        return Err("Invalid herdr working directory".to_string());
    }

    if !projects_root.is_dir() {
        return Ok(None);
    }

    let canonical_root = fs::canonicalize(projects_root)
        .map_err(|error| format!("Failed to resolve Claude projects directory: {error}"))?;

    let Some(project_dir) = find_claude_project_dir(&canonical_root, trimmed_cwd) else {
        return Ok(None);
    };

    let expected_filename = format!("{canonical_id}.jsonl");
    let candidate = project_dir.join(&expected_filename);
    if !candidate.exists() {
        return Ok(None);
    }

    let canonical_file = fs::canonicalize(&candidate)
        .map_err(|error| format!("Failed to resolve transcript path: {error}"))?;

    if !canonical_file.starts_with(&canonical_root) {
        return Err("Transcript path escapes Claude projects directory".to_string());
    }
    if !canonical_file.is_file() {
        return Err("Transcript path is not a regular file".to_string());
    }
    if canonical_file.file_name() != Some(OsStr::new(&expected_filename)) {
        return Err("Transcript filename does not match session ID".to_string());
    }

    Ok(Some(canonical_file))
}

pub fn file_mtime_secs(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

pub fn parse_iso8601_secs(s: &str) -> Option<u64> {
    fn part(s: &str, a: usize, b: usize) -> Option<i64> {
        s.get(a..b)?.parse::<i64>().ok()
    }
    if s.len() < 19 {
        return None;
    }
    let year = part(s, 0, 4)?;
    let month = part(s, 5, 7)?;
    let day = part(s, 8, 10)?;
    let hour = part(s, 11, 13)?;
    let minute = part(s, 14, 16)?;
    let second = part(s, 17, 19)?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=60).contains(&second)
    {
        return None;
    }
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let total_secs = days * 86400 + hour * 3600 + minute * 60 + second;
    u64::try_from(total_secs).ok()
}

fn tool_result_content_to_string(content: &Value) -> String {
    if let Some(text) = content.as_str() {
        return text.to_string();
    }
    if let Some(items) = content.as_array() {
        let mut parts = Vec::new();
        for item in items {
            if let Some(text) = item.as_str() {
                if !text.is_empty() {
                    parts.push(text.to_string());
                }
            } else if item.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(text) = item.get("text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        parts.push(text.to_string());
                    }
                }
            }
        }
        return parts.join("\n");
    }
    String::new()
}

fn is_internal_claude_user_text(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed.is_empty()
        || is_claude_compaction_summary_text(trimmed)
        || trimmed.starts_with("<local-command-caveat>")
        || trimmed.starts_with("<local-command-stdout>")
        || trimmed.starts_with("<command-name>")
}

struct PendingAssistant {
    message: ChatMessage,
    seen_tool_use_ids: HashSet<String>,
    seen_text_by_msg_id: HashMap<String, HashSet<String>>,
    seen_thinking_by_msg_id: HashMap<String, HashSet<String>>,
    counted_usage_msg_ids: HashSet<String>,
}

impl PendingAssistant {
    fn new(id: String, session_id: &str, timestamp: u64) -> Self {
        Self {
            message: ChatMessage {
                id,
                session_id: session_id.to_string(),
                role: MessageRole::Assistant,
                content: String::new(),
                timestamp,
                tool_calls: Vec::new(),
                content_blocks: Vec::new(),
                backend: Some(Backend::Claude),
                ..Default::default()
            },
            seen_tool_use_ids: HashSet::new(),
            seen_text_by_msg_id: HashMap::new(),
            seen_thinking_by_msg_id: HashMap::new(),
            counted_usage_msg_ids: HashSet::new(),
        }
    }

    fn is_empty(&self) -> bool {
        self.message.content.trim().is_empty()
            && self.message.tool_calls.is_empty()
            && self.message.content_blocks.is_empty()
    }
}

fn extract_usage(message_obj: &Value) -> Option<UsageData> {
    let usage = message_obj.get("usage")?;
    let input_tokens = usage
        .get("input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = usage
        .get("output_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_read_input_tokens = usage
        .get("cache_read_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_creation_input_tokens = usage
        .get("cache_creation_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if input_tokens == 0
        && output_tokens == 0
        && cache_read_input_tokens == 0
        && cache_creation_input_tokens == 0
    {
        return None;
    }
    Some(UsageData {
        input_tokens,
        output_tokens,
        cache_read_input_tokens,
        cache_creation_input_tokens,
        cost_usd: None,
    })
}

fn attach_tool_result(
    pending: &mut Option<PendingAssistant>,
    messages: &mut [ChatMessage],
    tool_index: &HashMap<String, (usize, usize)>,
    tool_id: &str,
    output: String,
    is_error: bool,
) {
    if tool_id.is_empty() {
        return;
    }
    if let Some(active) = pending.as_mut() {
        if let Some(tc) = active
            .message
            .tool_calls
            .iter_mut()
            .find(|t| t.id == tool_id)
        {
            tc.output = Some(output);
            tc.is_error = is_error.then_some(true);
            return;
        }
    }
    if let Some(&(msg_idx, tc_idx)) = tool_index.get(tool_id) {
        if let Some(tc) = messages
            .get_mut(msg_idx)
            .and_then(|msg| msg.tool_calls.get_mut(tc_idx))
        {
            tc.output = Some(output);
            tc.is_error = is_error.then_some(true);
        }
    }
}

/// Parse lines from a Claude Code on-disk JSONL transcript into Jean
/// `ChatMessage` entries (user prompts, assistant replies with text, thinking
/// blocks, and tool calls with matched tool results).
pub fn parse_claude_transcript_lines<I>(lines: I, session_id: &str) -> Vec<ChatMessage>
where
    I: IntoIterator<Item = String>,
{
    let mut messages: Vec<ChatMessage> = Vec::new();
    let mut pending_assistant: Option<PendingAssistant> = None;
    let mut last_timestamp: u64 = 0;
    let mut seq: usize = 0;
    let mut tool_index: HashMap<String, (usize, usize)> = HashMap::new();
    let mut skipped_lines: usize = 0;

    let flush_assistant = |pending: &mut Option<PendingAssistant>, out: &mut Vec<ChatMessage>| {
        if let Some(active) = pending.take() {
            if !active.is_empty() {
                out.push(active.message);
            }
        }
    };

    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(trimmed) else {
            skipped_lines += 1;
            continue;
        };

        if entry.get("_run_meta").and_then(Value::as_bool) == Some(true)
            || entry.get("isSidechain").and_then(Value::as_bool) == Some(true)
            || entry.get("isMeta").and_then(Value::as_bool) == Some(true)
            || is_claude_queue_ack(&entry)
        {
            continue;
        }

        if let Some(ts_str) = entry.get("timestamp").and_then(Value::as_str) {
            if let Some(ts) = parse_iso8601_secs(ts_str) {
                last_timestamp = ts;
            }
        }

        let entry_type = entry.get("type").and_then(Value::as_str).unwrap_or("");
        match entry_type {
            "user" => {
                let Some(message_obj) = entry.get("message") else {
                    continue;
                };
                let Some(content) = message_obj.get("content") else {
                    continue;
                };

                let mut user_text_parts: Vec<String> = Vec::new();
                if let Some(text) = content.as_str() {
                    if !is_internal_claude_user_text(text) {
                        user_text_parts.push(text.to_string());
                    }
                } else if let Some(blocks) = content.as_array() {
                    for block in blocks {
                        let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
                        match block_type {
                            "tool_result" => {
                                let tool_id = block
                                    .get("tool_use_id")
                                    .and_then(Value::as_str)
                                    .unwrap_or("");
                                let output = block
                                    .get("content")
                                    .map(tool_result_content_to_string)
                                    .unwrap_or_default();
                                let is_error = block
                                    .get("is_error")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(false);
                                let output = truncate_field(output, TOOL_FIELD_MAX_BYTES);
                                attach_tool_result(
                                    &mut pending_assistant,
                                    &mut messages,
                                    &tool_index,
                                    tool_id,
                                    output,
                                    is_error,
                                );
                            }
                            "text" => {
                                if let Some(text) = block.get("text").and_then(Value::as_str) {
                                    if !is_internal_claude_user_text(text) {
                                        user_text_parts.push(text.to_string());
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }

                if !user_text_parts.is_empty() {
                    flush_assistant(&mut pending_assistant, &mut messages);
                    seq += 1;
                    let id = entry
                        .get("uuid")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned)
                        .unwrap_or_else(|| format!("{session_id}-u-{seq}"));
                    messages.push(ChatMessage {
                        id,
                        session_id: session_id.to_string(),
                        role: MessageRole::User,
                        content: truncate_field(user_text_parts.join("\n"), TEXT_BLOCK_MAX_BYTES),
                        timestamp: last_timestamp,
                        backend: Some(Backend::Claude),
                        ..Default::default()
                    });
                }
            }
            "assistant" => {
                if entry.get("error").and_then(Value::as_str).is_some()
                    && entry
                        .get("parent_tool_use_id")
                        .and_then(Value::as_str)
                        .is_none()
                {
                    continue;
                }
                let Some(message_obj) = entry.get("message") else {
                    continue;
                };
                let Some(blocks) = message_obj.get("content").and_then(Value::as_array) else {
                    continue;
                };

                let parent_tool_use_id = entry
                    .get("parent_tool_use_id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let is_subagent = parent_tool_use_id.is_some();

                let api_msg_id = message_obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);

                let active = pending_assistant.get_or_insert_with(|| {
                    seq += 1;
                    let id = entry
                        .get("uuid")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned)
                        .or_else(|| api_msg_id.clone())
                        .unwrap_or_else(|| format!("{session_id}-a-{seq}"));
                    PendingAssistant::new(id, session_id, last_timestamp)
                });

                if last_timestamp > 0 {
                    active.message.timestamp = last_timestamp;
                }
                if active.message.model.is_none() {
                    active.message.model = message_obj
                        .get("model")
                        .and_then(Value::as_str)
                        .filter(|m| !m.is_empty() && *m != "<synthetic>")
                        .map(ToOwned::to_owned);
                }

                for block in blocks {
                    let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
                    match block_type {
                        "thinking" if !is_subagent => {
                            if let Some(thinking) = block
                                .get("thinking")
                                .and_then(Value::as_str)
                                .filter(|t| !t.is_empty())
                            {
                                let duplicate = api_msg_id.as_ref().is_some_and(|mid| {
                                    !active
                                        .seen_thinking_by_msg_id
                                        .entry(mid.clone())
                                        .or_default()
                                        .insert(thinking.to_string())
                                });
                                if !duplicate {
                                    active.message.content_blocks.push(ContentBlock::Thinking {
                                        thinking: truncate_field(
                                            thinking.to_string(),
                                            TEXT_BLOCK_MAX_BYTES,
                                        ),
                                    });
                                }
                            }
                        }
                        "text" if !is_subagent => {
                            if let Some(text) = block.get("text").and_then(Value::as_str) {
                                if text.trim().is_empty()
                                    || text == "(no content)"
                                    || is_claude_compaction_summary_text(text)
                                {
                                    continue;
                                }
                                let duplicate = api_msg_id.as_ref().is_some_and(|mid| {
                                    !active
                                        .seen_text_by_msg_id
                                        .entry(mid.clone())
                                        .or_default()
                                        .insert(text.to_string())
                                });
                                if !duplicate {
                                    let text =
                                        truncate_field(text.to_string(), TEXT_BLOCK_MAX_BYTES);
                                    if !active.message.content.is_empty() {
                                        active.message.content.push_str("\n\n");
                                    }
                                    active.message.content.push_str(&text);
                                    active
                                        .message
                                        .content_blocks
                                        .push(ContentBlock::Text { text });
                                }
                            }
                        }
                        "tool_use" => {
                            let id = block
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            if !id.is_empty() && !active.seen_tool_use_ids.insert(id.clone()) {
                                continue;
                            }
                            let name = block
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let mut input = block.get("input").cloned().unwrap_or(Value::Null);
                            truncate_strings(&mut input);
                            tool_index.insert(
                                id.clone(),
                                (messages.len(), active.message.tool_calls.len()),
                            );
                            active.message.tool_calls.push(ToolCall {
                                id: id.clone(),
                                name,
                                input,
                                output: None,
                                parent_tool_use_id: parent_tool_use_id.clone(),
                                is_error: None,
                                subagent_usage: None,
                            });
                            active
                                .message
                                .content_blocks
                                .push(ContentBlock::ToolUse { tool_call_id: id });
                        }
                        _ => {}
                    }
                }

                if let Some(usage) = extract_usage(message_obj) {
                    let should_count = match &api_msg_id {
                        Some(mid) => active.counted_usage_msg_ids.insert(mid.clone()),
                        None => true,
                    };
                    if should_count {
                        let current = active.message.usage.get_or_insert_with(UsageData::default);
                        current.input_tokens += usage.input_tokens;
                        current.output_tokens += usage.output_tokens;
                        current.cache_read_input_tokens += usage.cache_read_input_tokens;
                        current.cache_creation_input_tokens += usage.cache_creation_input_tokens;
                    }
                }
            }
            _ => {}
        }
    }

    flush_assistant(&mut pending_assistant, &mut messages);
    if skipped_lines > 0 {
        log::warn!(
            "Skipped {} malformed transcript lines for session {}",
            skipped_lines,
            session_id
        );
    }
    messages
}

/// Parse the tail of a transcript file. Returns the most recent messages and
/// whether older history was left out.
pub fn parse_claude_transcript_file(
    path: &Path,
    session_id: &str,
) -> Result<(Vec<ChatMessage>, bool), String> {
    let mut file =
        fs::File::open(path).map_err(|error| format!("Failed to open transcript file: {error}"))?;
    let len = file
        .metadata()
        .map_err(|error| format!("Failed to stat transcript file: {error}"))?
        .len();

    // Start one byte before the window so a line that begins exactly on the
    // boundary survives the partial-line skip below.
    let cut = len > TRANSCRIPT_TAIL_BYTES;
    let start = if cut {
        len - TRANSCRIPT_TAIL_BYTES - 1
    } else {
        0
    };
    file.seek(SeekFrom::Start(start))
        .map_err(|error| format!("Failed to seek transcript file: {error}"))?;
    // `take` bounds memory even for one giant line or a file that is growing.
    let mut reader = BufReader::new(file.take(TRANSCRIPT_TAIL_BYTES + 1));

    let mut buffer = Vec::new();
    if cut {
        reader
            .read_until(b'\n', &mut buffer)
            .map_err(|error| format!("Failed to read transcript file: {error}"))?;
    }
    let lines = std::iter::from_fn(|| {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer) {
            Ok(0) => None,
            Ok(_) => Some(String::from_utf8_lossy(&buffer).into_owned()),
            Err(error) => {
                log::warn!(
                    "Stopped reading herdr transcript {}: {error}",
                    path.display()
                );
                None
            }
        }
    });

    let mut messages = parse_claude_transcript_lines(lines, session_id);
    let excess = messages.len().saturating_sub(TRANSCRIPT_MAX_MESSAGES);
    messages.drain(..excess);
    Ok((messages, cut || excess > 0))
}
