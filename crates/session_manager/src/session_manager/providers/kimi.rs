// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src-tauri/src/session_manager/providers/kimi.rs
// Ported into filebox; local edits and deletions are delimited by <FILEBOX_SPECIFIC_CODE> and </FILEBOX_SPECIFIC_CODE> markers.
//! Read Kimi Code's session metadata and committed main-agent wire history.
use super::{blocks, utils};
use crate::kimi_session::RequestIndex;
use crate::session_manager::model::{ContentRef, MessageMeta, SessionBlock, ToolStatus};
use crate::session_manager::{SessionMessage, SessionMeta};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) fn session_roots() -> Vec<PathBuf> {
    vec![crate::kimi_config::data_dir().join("sessions")]
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan(&crate::kimi_config::data_dir())
}

fn scan(home: &Path) -> Vec<SessionMeta> {
    let mut sessions = Vec::new();
    let Ok(workspaces) = fs::read_dir(home.join("sessions")) else {
        return sessions;
    };
    for workspace in workspaces.flatten() {
        let Ok(entries) = fs::read_dir(workspace.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            let state = [dir.join("state.json"), dir.join("session-meta/state.json")]
                .into_iter()
                .find_map(|path| {
                    fs::read(path)
                        .ok()
                        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                });
            let Some(state) = state else {
                continue;
            };
            if state.get("archived").and_then(Value::as_bool) == Some(true)
                || state
                    .pointer("/custom/session_kind")
                    .and_then(Value::as_str)
                    == Some("child")
            {
                continue;
            }
            let wire = dir.join("agents/main/wire.jsonl");
            if !wire.is_file() {
                continue;
            }
            let id = entry.file_name().to_string_lossy().into_owned();
            let command = resume_command(home, &id);
            sessions.push(SessionMeta {
                provider_id: "kimi".into(),
                session_id: id,
                title: state
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                summary: state
                    .get("lastPrompt")
                    .and_then(Value::as_str)
                    .map(|text| text.chars().take(200).collect()),
                project_dir: state
                    .get("cwd")
                    .or_else(|| state.get("workDir"))
                    .or_else(|| state.pointer("/custom/cwd"))
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                created_at: state
                    .get("createdAt")
                    .and_then(utils::parse_timestamp_to_ms),
                last_active_at: state
                    .get("updatedAt")
                    .and_then(utils::parse_timestamp_to_ms),
                source_path: Some(wire.to_string_lossy().into_owned()),
                resume_command: command,
            });
        }
    }
    sessions
}

fn resume_command(home: &Path, id: &str) -> Option<String> {
    if !is_valid_session_id(id) {
        return None;
    }
    #[cfg(windows)]
    let command = format!(
        "$env:KIMI_CODE_HOME = '{}'; kimi --session {id}",
        home.to_string_lossy().replace('\'', "''")
    );
    #[cfg(not(windows))]
    let command = format!(
        "env KIMI_CODE_HOME={} kimi --session {id}",
        crate::session_manager::terminal::shell_escape(&home.to_string_lossy())
    );
    Some(command)
}

/// Resolve branch switches before projecting messages, so undone/forked turns stay hidden.
struct BranchSegment {
    start: usize,
    end: usize,
    base: Option<(String, usize)>,
}

fn active_records(records: &[(utils::JsonlSpan, Value)]) -> Result<Vec<usize>, String> {
    let switches: Vec<_> = records
        .iter()
        .enumerate()
        .filter(|(_, (_, record))| record["type"] == "agent.switched")
        .collect();
    let mut active = Vec::new();
    let mut segments = std::collections::HashMap::new();
    let mut branch = "main".to_string();
    let mut start = 0;
    let mut base = None;
    for (index, (_, record)) in switches {
        segments.insert(
            branch,
            BranchSegment {
                start,
                end: index,
                base,
            },
        );
        branch = record
            .get("branch")
            .and_then(Value::as_str)
            .ok_or("Invalid Kimi branch")?
            .into();
        base = Some((
            record
                .pointer("/base/branch")
                .and_then(Value::as_str)
                .ok_or("Invalid Kimi branch base")?
                .into(),
            record
                .pointer("/base/line")
                .and_then(Value::as_u64)
                .ok_or("Invalid Kimi branch line")? as usize,
        ));
        start = index + 1;
    }
    segments.insert(
        branch.clone(),
        BranchSegment {
            start,
            end: records.len(),
            base,
        },
    );
    let mut chain = Vec::new();
    let mut limit = records.len();
    let mut visited = std::collections::HashSet::new();
    loop {
        if !visited.insert(branch.clone()) {
            return Err("Kimi branch chain contains a cycle".into());
        }
        let segment = segments.get(&branch).ok_or("Unknown Kimi branch")?;
        chain.push((segment.start, segment.end.min(limit)));
        if let Some((parent, line)) = &segment.base {
            branch = parent.clone();
            limit = *line;
        } else {
            break;
        }
    }
    for (start, end) in chain.into_iter().rev() {
        active.extend(start..end);
    }
    Ok(active)
}

// <FILEBOX_SPECIFIC_CODE>
// Support both committed-message wires and protocol 1.5 wires (human prompts via
// human.agent.message.appended / context.append_message; assistant text/think/tool
// calls in context.append_loop_event content.part/tool.call with usage on step.end).
use std::collections::{HashMap, HashSet};

fn jsonl_ref(span_offset: u64, span_len: u32, pointer: String) -> Option<ContentRef> {
    Some(ContentRef::Jsonl { offset: span_offset, len: span_len, pointer })
}

fn is_main(record: &Value) -> bool {
    record["agentId"].as_str().map_or(true, |id| id == "main")
}

fn normalize_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn raw_text_parts(raw: &Value) -> String {
    if let Some(text) = raw["content"].as_str() {
        return normalize_ws(text);
    }
    normalize_ws(
        &raw["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|part| match part["type"].as_str() {
                Some("text") => part["text"].as_str(),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

fn message_parts<'a>(record: &'a Value) -> Option<(&'a Value, &'a Value, &'static str)> {
    let outer = &record["message"];
    if outer.pointer("/message/role").and_then(Value::as_str).is_some() {
        let meta = if outer["meta"].is_object() { &outer["meta"] } else { &record["meta"] };
        return Some((meta, &outer["message"], "/message/message"));
    }
    if outer.get("role").and_then(Value::as_str).is_some() {
        let meta = if outer["meta"].is_object() { &outer["meta"] } else { &record["meta"] };
        return Some((meta, outer, "/message"));
    }
    None
}

fn think_text<'a>(part: &'a Value) -> (Option<&'a str>, &'static str) {
    if let Some(text) = part["think"].as_str() {
        (Some(text), "think")
    } else {
        (part["thinking"].as_str(), "thinking")
    }
}

fn build_raw_message_blocks(
    raw: &Value,
    span_offset: u64,
    span_len: u32,
    pointer: &str,
) -> Vec<SessionBlock> {
    let mut message_blocks = Vec::new();
    if raw["role"].as_str() == Some("tool") {
        let text = utils::extract_text(&raw["content"]);
        let is_error = raw["isError"].as_bool() == Some(true) || raw["is_error"].as_bool() == Some(true);
        message_blocks.push(blocks::tool_result_block(
            raw["toolCallId"].as_str().unwrap_or_default(),
            if is_error { ToolStatus::Error } else { ToolStatus::Success },
            &text,
            || jsonl_ref(span_offset, span_len, format!("{pointer}/content")),
        ));
        return message_blocks;
    }
    if let Some(text) = raw["content"].as_str() {
        if !text.is_empty() {
            message_blocks.push(SessionBlock::text(text));
        }
    } else {
        for (i, part) in raw["content"].as_array().into_iter().flatten().enumerate() {
            match part["type"].as_str() {
                Some("text") => {
                    if let Some(text) = part["text"].as_str().filter(|t| !t.is_empty()) {
                        message_blocks.push(SessionBlock::text(text));
                    }
                }
                Some("think" | "thinking") => {
                    let (think, key) = think_text(part);
                    if let Some(think) = think.filter(|t| !t.trim().is_empty()) {
                        message_blocks.push(blocks::thinking_block(
                            think,
                            None,
                            None,
                            || jsonl_ref(span_offset, span_len, format!("{pointer}/content/{i}/{key}")),
                        ));
                    }
                }
                _ => {}
            }
        }
    }
    for (i, call) in raw["toolCalls"].as_array().into_iter().flatten().enumerate() {
        let (args_value, args_key) = if call.get("arguments").is_some() {
            (&call["arguments"], "arguments")
        } else {
            (&call["input"], "input")
        };
        message_blocks.push(blocks::tool_call_block(
            blocks::ToolSource::Generic,
            call["id"].as_str().or_else(|| call["toolCallId"].as_str()).unwrap_or_default(),
            call["name"].as_str().unwrap_or_default(),
            &blocks::parse_arguments(args_value),
            || jsonl_ref(span_offset, span_len, format!("{pointer}/toolCalls/{i}/{args_key}")),
        ));
    }
    message_blocks
}

fn build_from_raw_message(
    requests: &RequestIndex,
    fallback_model: Option<&str>,
    record: &Value,
    meta: &Value,
    raw: &Value,
    span_offset: u64,
    span_len: u32,
    pointer: &str,
) -> Option<SessionMessage> {
    let role @ ("user" | "assistant" | "tool" | "system") = raw["role"].as_str()? else {
        return None;
    };
    let message_blocks = build_raw_message_blocks(raw, span_offset, span_len, pointer);
    if message_blocks.is_empty() {
        return None;
    }
    let mut message = SessionMessage::from_blocks(
        role,
        record.get("time").and_then(utils::parse_timestamp_to_ms),
        message_blocks,
    );
    message.id = meta["messageId"].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    message.injected = role == "system"
        || matches!(
            meta.pointer("/origin/kind")
                .or_else(|| raw.pointer("/origin/kind"))
                .and_then(Value::as_str),
            Some("injection" | "system_trigger" | "retry" | "compaction_summary")
        );
    let usage = meta.get("usage");
    let model = requests
        .model(meta)
        .map(str::to_owned)
        .or_else(|| fallback_model.map(str::to_owned));
    let latency_ms = requests.get(meta).map(|info| info.latency_ms).filter(|ms| *ms > 0);
    if role == "assistant" && (usage.is_some() || model.is_some() || latency_ms.is_some()) {
        message.meta = Some(MessageMeta {
            model,
            input_tokens: usage.and_then(|u| u["inputOther"].as_u64()),
            output_tokens: usage.and_then(|u| u["output"].as_u64()),
            cache_read_tokens: usage.and_then(|u| u["inputCacheRead"].as_u64()),
            cache_write_tokens: usage.and_then(|u| u["inputCacheCreation"].as_u64()),
            duration_ms: latency_ms.map(|ms| ms as u64),
            ..Default::default()
        });
    }
    Some(message)
}

struct LoopStepBuild {
    uuid: Option<String>,
    last_idx: usize,
    seq: usize,
    blocks: Vec<SessionBlock>,
    message_id: Option<String>,
    ts: Option<i64>,
    usage: Option<Value>,
}

fn block_tool_ids(blocks: &[SessionBlock]) -> Vec<String> {
    blocks
        .iter()
        .filter_map(|block| match block {
            SessionBlock::ToolCall { id, .. } => Some(id.clone()),
            _ => None,
        })
        .collect()
}

fn text_blocks_only(blocks: &[SessionBlock]) -> String {
    normalize_ws(
        &blocks
            .iter()
            .filter_map(|block| match block {
                SessionBlock::Text { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

fn merge_meta_from(target: &mut Option<MessageMeta>, source: &Option<MessageMeta>) {
    let Some(source) = source else { return };
    let target = target.get_or_insert_with(MessageMeta::default);
    if target.model.is_none() { target.model = source.model.clone(); }
    if target.input_tokens.is_none() { target.input_tokens = source.input_tokens; }
    if target.output_tokens.is_none() { target.output_tokens = source.output_tokens; }
    if target.cache_read_tokens.is_none() { target.cache_read_tokens = source.cache_read_tokens; }
    if target.cache_write_tokens.is_none() { target.cache_write_tokens = source.cache_write_tokens; }
    if target.duration_ms.is_none() { target.duration_ms = source.duration_ms; }
}

pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    let mut records = Vec::new();
    let file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut lines = utils::LineSpans::new(std::io::BufReader::new(file));
    while let Some(line) = lines.next_line().map_err(|error| error.to_string())? {
        // Keep physical line positions for agent.switched base.line, including malformed tails.
        records.push((
            line.span,
            serde_json::from_slice::<Value>(line.bytes).unwrap_or(Value::Null),
        ));
    }
    let active = active_records(&records)?;
    let mut requests = RequestIndex::default();
    for index in &active {
        requests.observe(&records[*index].1);
    }

    let mut has_agent_assistant_projection = false;
    let mut has_human_projection = false;
    let mut agent_user_texts: HashMap<String, usize> = HashMap::new();
    let mut context_tool_ids: HashSet<String> = HashSet::new();
    let mut projection_tool_ids: HashSet<String> = HashSet::new();

    for index in &active {
        let record = &records[*index].1;
        if !is_main(record) {
            continue;
        }
        match record["type"].as_str() {
            Some("agent.message.appended" | "human.agent.message.appended") => {
                if let Some((_, raw, _)) = message_parts(record) {
                    match raw["role"].as_str() {
                        Some("assistant") if record["type"] == "agent.message.appended" => {
                            has_agent_assistant_projection = true;
                        }
                        Some("user") => {
                            has_human_projection = true;
                            if record["type"] == "agent.message.appended" {
                                let text = raw_text_parts(raw);
                                if !text.is_empty() {
                                    *agent_user_texts.entry(text).or_insert(0) += 1;
                                }
                            }
                        }
                        Some("tool") if record["type"] == "agent.message.appended" => {
                            if let Some(call_id) = raw["toolCallId"].as_str().filter(|s| !s.is_empty()) {
                                projection_tool_ids.insert(call_id.to_string());
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some("context.append_message") if record["message"]["role"].as_str() == Some("tool") => {
                if let Some(call_id) = record["message"]["toolCallId"].as_str().filter(|s| !s.is_empty()) {
                    context_tool_ids.insert(call_id.to_string());
                }
            }
            _ => {}
        }
    }

    let mut seq_counter = 0usize;
    let mut next_seq = || {
        seq_counter += 1;
        seq_counter
    };

    // Pass 1: non-loop records. Committed/context records keep their richer meta.
    let mut out_items: Vec<(usize, usize, SessionMessage)> = Vec::new();
    let mut human_user_consumed: HashMap<String, usize> = HashMap::new();
    let mut emitted_tool_ids: HashSet<String> = HashSet::new();
    let mut model_by_index: HashMap<usize, Option<String>> = HashMap::new();
    let mut running_model: Option<String> = None;

    for index in &active {
        let (span, record) = &records[*index];
        if !is_main(record) {
            continue;
        }
        if matches!(record["type"].as_str(), Some("profile.bind" | "config.update")) {
            if let Some(alias) = record["modelAlias"].as_str().filter(|s| !s.is_empty()) {
                running_model = Some(crate::kimi_session::alias_model(alias).to_string());
            }
        }
        model_by_index.insert(*index, running_model.clone());

        match record["type"].as_str() {
            Some(kind @ ("agent.message.appended" | "human.agent.message.appended")) => {
                let Some((meta, raw, pointer)) = message_parts(record) else { continue };
                let role = raw["role"].as_str().unwrap_or_default();
                if kind == "human.agent.message.appended" && role == "user" {
                    let text = raw_text_parts(raw);
                    let seen = human_user_consumed.get(&text).copied().unwrap_or(0);
                    if agent_user_texts.get(&text).copied().unwrap_or(0) > seen {
                        human_user_consumed.insert(text, seen + 1);
                        continue;
                    }
                }
                if role == "tool" {
                    if let Some(call_id) = raw["toolCallId"].as_str().filter(|s| !s.is_empty()) {
                        if !emitted_tool_ids.insert(call_id.to_string()) {
                            continue;
                        }
                    }
                }
                let fallback_model = model_by_index.get(index).and_then(|m| m.as_deref());
                if let Some(msg) = build_from_raw_message(
                    &requests, fallback_model, record, meta, raw, span.offset, span.len, pointer,
                ) {
                    out_items.push((*index, next_seq(), msg));
                }
            }
            Some("context.append_message") => {
                let raw = &record["message"];
                let Some(role @ ("user" | "assistant" | "tool" | "system")) = raw["role"].as_str() else { continue };
                if role == "user" && has_human_projection {
                    continue;
                }
                if role == "assistant" && has_agent_assistant_projection {
                    continue;
                }
                if role == "tool" {
                    if let Some(call_id) = raw["toolCallId"].as_str().filter(|s| !s.is_empty()) {
                        if projection_tool_ids.contains(call_id) || !emitted_tool_ids.insert(call_id.to_string()) {
                            continue;
                        }
                    }
                }
                let fallback_model = model_by_index.get(index).and_then(|m| m.as_deref());
                if let Some(msg) = build_from_raw_message(
                    &requests, fallback_model, record, &record["meta"], raw, span.offset, span.len, "/message",
                ) {
                    out_items.push((*index, next_seq(), msg));
                }
            }
            _ => {}
        }
    }

    // Index non-loop assistant messages for merging/dedup against loop steps.
    let mut assistant_item_by_id: HashMap<String, usize> = HashMap::new();
    let mut assistant_text_counts: HashMap<String, usize> = HashMap::new();
    let mut assistant_tool_ids: HashSet<String> = HashSet::new();
    for (pos, (_, _, msg)) in out_items.iter().enumerate() {
        if msg.role != "assistant" {
            continue;
        }
        if let Some(id) = &msg.id {
            assistant_item_by_id.entry(id.clone()).or_insert(pos);
        }
        let text = text_blocks_only(&msg.blocks);
        if !text.is_empty() {
            *assistant_text_counts.entry(text).or_insert(0) += 1;
        }
        for tid in block_tool_ids(&msg.blocks) {
            assistant_tool_ids.insert(tid);
        }
    }

    // Pass 2: loop events. Steps are keyed by uuid and finalized once at the end so
    // stray/mismatched step.end or late content.part never corrupts another step.
    let mut loop_items: Vec<(usize, usize, SessionMessage)> = Vec::new();
    let mut steps: Vec<LoopStepBuild> = Vec::new();
    let mut slot_by_uuid: HashMap<String, usize> = HashMap::new();
    let mut last_slot: Option<usize> = None;

    for index in &active {
        let (span, record) = &records[*index];
        if record["type"].as_str() != Some("context.append_loop_event") || !is_main(record) {
            continue;
        }
        let event = &record["event"];
        let offset = span.offset;
        let len = span.len;
        match event["type"].as_str().unwrap_or_default() {
            "step.begin" => {
                let uuid = event["uuid"].as_str().map(str::to_owned);
                let slot = steps.len();
                if let Some(u) = &uuid {
                    slot_by_uuid.insert(u.clone(), slot);
                }
                last_slot = Some(slot);
                steps.push(LoopStepBuild {
                    uuid,
                    last_idx: *index,
                    seq: next_seq(),
                    blocks: Vec::new(),
                    message_id: None,
                    ts: None,
                    usage: None,
                });
            }
            "content.part" | "tool.call" => {
                let step_uuid = event["stepUuid"].as_str();
                let target_slot = match step_uuid {
                    Some(u) => slot_by_uuid.get(u).copied(),
                    None => last_slot,
                };
                let slot = match target_slot {
                    Some(slot) => slot,
                    None => {
                        let new_slot = steps.len();
                        if let Some(u) = step_uuid {
                            slot_by_uuid.insert(u.to_string(), new_slot);
                        }
                        steps.push(LoopStepBuild {
                            uuid: step_uuid.map(str::to_owned),
                            last_idx: *index,
                            seq: next_seq(),
                            blocks: Vec::new(),
                            message_id: None,
                            ts: None,
                            usage: None,
                        });
                        // Only advance last_slot when allocating a new step so late
                        // parts for an older stepUuid never hijack subsequent untagged events.
                        last_slot = Some(new_slot);
                        new_slot
                    }
                };
                if step_uuid.is_none() || last_slot.is_none() {
                    last_slot = Some(slot);
                }
                let cur = &mut steps[slot];
                cur.last_idx = (*index).max(cur.last_idx);
                if event["type"].as_str() == Some("content.part") {
                    let part = &event["part"];
                    match part["type"].as_str() {
                        Some("text") => {
                            if let Some(text) = part["text"].as_str().filter(|t| !t.is_empty()) {
                                cur.blocks.push(SessionBlock::text(text));
                            }
                        }
                        Some("think" | "thinking") => {
                            let (think, key) = think_text(part);
                            if let Some(think) = think.filter(|t| !t.trim().is_empty()) {
                                cur.blocks.push(blocks::thinking_block(
                                    think,
                                    None,
                                    None,
                                    || jsonl_ref(offset, len, format!("/event/part/{key}")),
                                ));
                            }
                        }
                        _ => {}
                    }
                } else {
                    let (call, call_ptr) = if event.get("call").is_some() {
                        (&event["call"], "/event/call")
                    } else if event.get("toolCall").is_some() {
                        (&event["toolCall"], "/event/toolCall")
                    } else {
                        (event, "/event")
                    };
                    let name = call["name"]
                        .as_str()
                        .or_else(|| call["toolName"].as_str())
                        .unwrap_or_default();
                    if !name.is_empty() {
                        let call_id = call["id"]
                            .as_str()
                            .or_else(|| call["toolCallId"].as_str())
                            .or_else(|| event["toolCallId"].as_str())
                            .unwrap_or_default();
                        let (raw_args, args_key) = if call.get("arguments").is_some() {
                            (&call["arguments"], "arguments")
                        } else if call.get("input").is_some() {
                            (&call["input"], "input")
                        } else {
                            (&Value::Null, "arguments")
                        };
                        let args_ptr = format!("{call_ptr}/{args_key}");
                        cur.blocks.push(blocks::tool_call_block(
                            blocks::ToolSource::Generic,
                            call_id,
                            name,
                            &blocks::parse_arguments(raw_args),
                            || jsonl_ref(offset, len, args_ptr),
                        ));
                    }
                }
            }
            "tool.result" => {
                let (result, result_ptr) = if event.get("result").is_some() {
                    (&event["result"], "/event/result")
                } else if event.get("toolResult").is_some() {
                    (&event["toolResult"], "/event/toolResult")
                } else {
                    (event, "/event")
                };
                let call_id = result["toolCallId"]
                    .as_str()
                    .or_else(|| result["callId"].as_str())
                    .or_else(|| result["id"].as_str())
                    .or_else(|| event["toolCallId"].as_str())
                    .unwrap_or_default();
                if !call_id.is_empty()
                    && (context_tool_ids.contains(call_id)
                        || projection_tool_ids.contains(call_id)
                        || emitted_tool_ids.contains(call_id))
                {
                    continue;
                }
                let (content_val, content_key) = if result.get("output").is_some() {
                    (&result["output"], "output")
                } else if result.get("content").is_some() {
                    (&result["content"], "content")
                } else {
                    (&result["text"], "text")
                };
                let text = utils::extract_text(content_val);
                if text.is_empty() {
                    continue;
                }
                if !call_id.is_empty() {
                    emitted_tool_ids.insert(call_id.to_string());
                }
                let output_ptr = format!("{result_ptr}/{content_key}");
                let is_error = result["isError"].as_bool() == Some(true)
                    || result["is_error"].as_bool() == Some(true)
                    || event["isError"].as_bool() == Some(true);
                let block = blocks::tool_result_block(
                    call_id,
                    if is_error { ToolStatus::Error } else { ToolStatus::Success },
                    &text,
                    || jsonl_ref(offset, len, output_ptr),
                );
                let msg = SessionMessage::from_blocks(
                    "tool",
                    record.get("time").and_then(utils::parse_timestamp_to_ms),
                    vec![block],
                );
                loop_items.push((*index, next_seq(), msg));
            }
            "step.end" => {
                let ev_uuid = event["uuid"].as_str();
                let target = match ev_uuid {
                    Some(u) => slot_by_uuid.get(u).copied(),
                    None => last_slot,
                };
                if let Some(slot) = target {
                    let cur = &mut steps[slot];
                    if cur.message_id.is_none() {
                        cur.message_id = event["messageId"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned);
                    }
                    if cur.ts.is_none() {
                        cur.ts = record.get("time").and_then(utils::parse_timestamp_to_ms);
                    }
                    if event["usage"].is_object() {
                        cur.usage = Some(event["usage"].clone());
                    }
                }
            }
            _ => {}
        }
    }

    for step in steps {
        if step.blocks.is_empty() {
            continue;
        }
        let mut message = SessionMessage::from_blocks("assistant", step.ts, step.blocks);
        message.id = step.message_id.filter(|mid| !mid.is_empty());
        let mut meta_val = serde_json::json!({});
        if let Some(mid) = &message.id {
            meta_val["messageId"] = serde_json::json!(mid);
        }
        if let Some(usage) = &step.usage {
            meta_val["usage"] = usage.clone();
        }
        let model = requests
            .model(&meta_val)
            .map(str::to_owned)
            .or_else(|| model_by_index.get(&step.last_idx).cloned().flatten());
        let latency_ms = requests
            .get(&meta_val)
            .map(|info| info.latency_ms)
            .filter(|ms| *ms > 0);
        if model.is_some() || step.usage.is_some() || latency_ms.is_some() {
            message.meta = Some(MessageMeta {
                model,
                input_tokens: step.usage.as_ref().and_then(|u| u["inputOther"].as_u64()),
                output_tokens: step.usage.as_ref().and_then(|u| u["output"].as_u64()),
                cache_read_tokens: step.usage.as_ref().and_then(|u| u["inputCacheRead"].as_u64()),
                cache_write_tokens: step.usage.as_ref().and_then(|u| u["inputCacheCreation"].as_u64()),
                duration_ms: latency_ms.map(|ms| ms as u64),
                ..Default::default()
            });
        }
        loop_items.push((step.last_idx, step.seq, message));
    }

    // Merge loop steps that duplicate committed/context assistant messages instead
    // of dropping missing tool calls or discarding richer committed meta.
    for (idx, seq, msg) in loop_items {
        if msg.role != "assistant" {
            out_items.push((idx, seq, msg));
            continue;
        }
        let text = text_blocks_only(&msg.blocks);
        if let Some(mid) = &msg.id {
            if let Some(&pos) = assistant_item_by_id.get(mid) {
                let mut existing_ids: HashSet<String> =
                    block_tool_ids(&out_items[pos].2.blocks).into_iter().collect();
                let mut added_block = false;
                for block in msg.blocks {
                    if let SessionBlock::ToolCall { ref id, .. } = block {
                        if existing_ids.insert(id.clone()) {
                            assistant_tool_ids.insert(id.clone());
                            out_items[pos].2.blocks.push(block);
                            added_block = true;
                        }
                    }
                }
                if added_block {
                    out_items[pos].2.content =
                        crate::session_manager::model::project_content(&out_items[pos].2.blocks);
                }
                let target_text = text_blocks_only(&out_items[pos].2.blocks);
                if !target_text.is_empty() {
                    if let Some(count) = assistant_text_counts.get_mut(&target_text) {
                        if *count > 0 {
                            *count -= 1;
                        }
                    }
                }
                merge_meta_from(&mut out_items[pos].2.meta, &msg.meta);
                continue;
            }
        }
        if !text.is_empty() {
            if let Some(count) = assistant_text_counts.get_mut(&text) {
                if *count > 0 {
                    *count -= 1;
                    continue;
                }
            }
        }
        let tool_ids = block_tool_ids(&msg.blocks);
        if text.is_empty()
            && !tool_ids.is_empty()
            && tool_ids.iter().all(|id| assistant_tool_ids.contains(id))
        {
            continue;
        }
        for tid in &tool_ids {
            assistant_tool_ids.insert(tid.clone());
        }
        out_items.push((idx, seq, msg));
    }

    out_items.sort_by_key(|(idx, seq, _)| (*idx, *seq));
    let mut messages: Vec<SessionMessage> = out_items.into_iter().map(|(_, _, msg)| msg).collect();
    blocks::assign_turn_ids(&mut messages);
    Ok(messages)
}
// </FILEBOX_SPECIFIC_CODE>

fn is_valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

/// Mirror Kimi Code's native delete: remove `sessions/<workspace>/<id>/`, then append the
/// `{sessionId, deleted}` tombstone to `session_index.jsonl` and drop an `.index-dirty` mark
/// so a running Kimi reconciles its index. Kimi also compacts stale index entries on its own,
/// so the index updates are best-effort once the directory is gone.
pub fn delete_session(root: &Path, path: &Path, session_id: &str) -> Result<bool, String> {
    if !is_valid_session_id(session_id) {
        return Err("Invalid Kimi session ID".into());
    }
    let session_dir = path
        .strip_prefix(root)
        .ok()
        .filter(|rel| {
            let parts: Vec<_> = rel.components().map(|c| c.as_os_str()).collect();
            parts.len() == 5 && parts[2..] == ["agents", "main", "wire.jsonl"]
        })
        .and_then(|_| path.ancestors().nth(3))
        .ok_or_else(|| format!("Unexpected Kimi session source: {}", path.display()))?;
    if session_dir.file_name().and_then(|name| name.to_str()) != Some(session_id) {
        return Err(format!(
            "Kimi session directory does not match session ID: {}",
            session_dir.display()
        ));
    }
    fs::remove_dir_all(session_dir).map_err(|e| {
        format!(
            "Failed to delete Kimi session directory {}: {e}",
            session_dir.display()
        )
    })?;

    if let Err(e) = append_index_tombstone(root, session_id) {
        log::warn!("Failed to record Kimi session deletion in session_index.jsonl: {e}");
    }
    let mark = root.join(".index-dirty").join(format!(
        "{session_id}.{}",
        chrono::Utc::now().timestamp_millis()
    ));
    if let Err(e) =
        fs::create_dir_all(root.join(".index-dirty")).and_then(|_| fs::write(&mark, b""))
    {
        log::warn!("Failed to mark Kimi session index dirty: {e}");
    }
    Ok(true)
}

fn append_index_tombstone(root: &Path, session_id: &str) -> std::io::Result<()> {
    use std::io::Write;
    let Some(home) = root.parent() else {
        return Ok(());
    };
    let line = serde_json::json!({ "sessionId": session_id, "deleted": true });
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home.join("session_index.jsonl"))?;
    writeln!(file, "{line}")
}

// <FILEBOX_SPECIFIC_CODE>
// Deleted upstream #[cfg(test)] block(s): 165 source lines of cc-switch test modules/helpers (test harness and Chinese test fixtures omitted).
// Full upstream source stays in the cc-switch reference repo for sync diffs.
// </FILEBOX_SPECIFIC_CODE>
