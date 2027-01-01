// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Kimi wire reader compatibility tests.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use serde_json::{json, Value};
use session_manager::session_manager::cache::Transcript;
use session_manager::session_manager::providers::kimi::load_messages;

fn write_wire(lines: &[Value]) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("wire.jsonl");
    let body = lines.iter().map(|l| format!("{l}\n")).collect::<String>();
    std::fs::write(&path, body).unwrap();
    (dir, path)
}

#[test]
fn legacy_committed_projection_keeps_upstream_behavior() {
    let (_dir, path) = write_wire(&[
        json!({"type":"metadata","protocol_version":"1.5"}),
        json!({"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":"duplicate"}]}}),
        json!({"type":"agent.message.appended","message":{"message":{"role":"user","content":[{"type":"text","text":"Fix this"}]}}}),
        json!({"type":"agent.message.appended","message":{"message":{"role":"assistant","content":[{"type":"text","text":"Fixed"}],"toolCalls":[]},"meta":{"messageId":"m-1","model":{"model":"vendor/model"},"usage":{"inputOther":10,"output":20}}}}),
    ]);
    let messages = load_messages(&path).unwrap();
    assert_eq!(messages.len(), 2, "{messages:?}");
    assert_eq!(messages[0].content, "Fix this");
    assert_eq!(messages[1].content, "Fixed");
    assert_eq!(messages[1].meta.as_ref().unwrap().model.as_deref(), Some("vendor/model"));
}

#[test]
fn legacy_branch_switch_omits_abandoned_messages() {
    let msg = |text: &str| json!({"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":text}]}});
    let (_dir, path) = write_wire(&[
        msg("keep"),
        msg("undone"),
        json!({"type":"agent.switched","branch":"fork","base":{"branch":"main","line":1}}),
        msg("replacement"),
    ]);
    let messages = load_messages(&path).unwrap();
    let texts: Vec<_> = messages.iter().map(|m| m.content.as_str()).collect();
    assert_eq!(texts, vec!["keep", "replacement"]);
}

#[test]
fn protocol_15_human_only_projection_with_loop_assistant_parts_shows_full_reply() {
    // Reproduces the reported bug: newer Kimi wires only emit a human projection plus
    // context.append_loop_event content.part / step.end; assistant agent.message.appended is absent.
    let (_dir, path) = write_wire(&[
        json!({"type":"metadata","protocol_version":"1.5"}),
        json!({"type":"context.append_message","time":1_700_000_000_000i64,"message":{"role":"user","content":[{"type":"text","text":"看一下进展"}]}}),
        json!({"type":"human.agent.message.appended","time":1_700_000_000_010i64,"message":{"message":{"role":"user","content":[{"type":"text","text":"看一下进展"}]},"meta":{}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_100i64,"event":{"type":"step.begin","uuid":"step-1","turnId":"0","step":1}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_200i64,"event":{"type":"content.part","stepUuid":"step-1","part":{"type":"think","think":"先检查目录"}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_300i64,"event":{"type":"content.part","stepUuid":"step-1","part":{"type":"text","text":"目前进展："}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_350i64,"event":{"type":"content.part","stepUuid":"step-1","part":{"type":"text","text":"已经完成实验 A。"}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_360i64,"event":{"type":"tool.call","stepUuid":"step-1","call":{"id":"call-1","name":"Bash","arguments":{"command":"ls"}}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_500i64,"event":{"type":"step.end","uuid":"step-1","messageId":"resp-1","llmFirstTokenLatencyMs":200,"llmStreamDurationMs":200,"usage":{"inputOther":100,"output":50,"inputCacheRead":20}}}),
        json!({"type":"context.append_message","time":1_700_000_000_600i64,"message":{"role":"tool","toolCallId":"call-1","content":[{"type":"text","text":"file.txt"}]}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_700i64,"event":{"type":"step.begin","uuid":"step-2","turnId":"0","step":2}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_900i64,"event":{"type":"content.part","stepUuid":"step-2","part":{"type":"text","text":"总结：实验 A 已完成，结果符合预期。"}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_001_000i64,"event":{"type":"step.end","uuid":"step-2","messageId":"resp-2","llmFirstTokenLatencyMs":150,"llmStreamDurationMs":150,"usage":{"inputOther":120,"output":40}}}),
    ]);
    let messages = load_messages(&path).unwrap();
    let roles: Vec<_> = messages.iter().map(|m| m.role.as_str()).collect();
    assert_eq!(roles, vec!["user", "assistant", "tool", "assistant"], "{messages:?}");
    assert_eq!(messages[0].content, "看一下进展");
    assert!(messages[1].content.contains("目前进展："), "{}", messages[1].content);
    assert!(messages[1].content.contains("已经完成实验 A。"), "{}", messages[1].content);
    assert!(messages[3].content.contains("总结：实验 A 已完成"), "{}", messages[3].content);
    let meta = messages[1].meta.as_ref().unwrap();
    assert_eq!(meta.input_tokens, Some(100));
    assert_eq!(meta.output_tokens, Some(50));
    let transcript = Transcript::new(messages);
    assert_eq!(transcript.turns.len(), 1);
    assert!(transcript.turns[0].has_final_reply, "turn index must mark a final reply so the outline is not 'No reply'");
}

#[test]
fn flat_human_projection_and_string_assistant_content_are_not_dropped() {
    let (_dir, path) = write_wire(&[
        json!({"type":"human.agent.message.appended","time":1_700_000_000_000i64,"message":{"role":"user","content":"用字符串内容提问"}}),
        json!({"type":"context.append_message","time":1_700_000_000_001i64,"message":{"role":"user","content":"用字符串内容提问"}}),
        json!({"type":"context.append_message","time":1_700_000_000_100i64,"message":{"role":"assistant","content":"这是字符串形式的助手回复"}}),
    ]);
    let messages = load_messages(&path).unwrap();
    let roles: Vec<_> = messages.iter().map(|m| m.role.as_str()).collect();
    assert_eq!(roles, vec!["user", "assistant"], "{messages:?}");
    assert_eq!(messages[1].content, "这是字符串形式的助手回复");
}

#[test]
fn committed_assistant_projection_does_not_duplicate_with_loop_parts() {
    let (_dir, path) = write_wire(&[
        json!({"type":"agent.message.appended","time":1_700_000_000_000i64,"message":{"message":{"role":"user","content":[{"type":"text","text":"Hi"}]}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_100i64,"event":{"type":"step.begin","uuid":"s1"}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_200i64,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"Same answer"}}}),
        json!({"type":"context.append_loop_event","time":1_700_000_000_300i64,"event":{"type":"step.end","uuid":"s1","messageId":"m1"}}),
        json!({"type":"agent.message.appended","time":1_700_000_000_310i64,"message":{"message":{"role":"assistant","content":[{"type":"text","text":"Same answer"}]},"meta":{"messageId":"m1"}}}),
        json!({"type":"context.append_message","time":1_700_000_000_320i64,"message":{"role":"assistant","content":[{"type":"text","text":"Same answer"}]}}),
    ]);
    let messages = load_messages(&path).unwrap();
    let roles: Vec<_> = messages.iter().map(|m| m.role.as_str()).collect();
    assert_eq!(roles, vec!["user", "assistant"], "{messages:?}");
    assert_eq!(messages[1].content, "Same answer");
}

fn validate(path: &std::path::Path) -> session_manager::session_manager::content::ValidatedSource {
    use session_manager::session_manager::content::{SourceLocation, ValidatedSource};
    let root = path.parent().unwrap().to_path_buf();
    ValidatedSource {
        provider_id: "kimi".to_string(),
        raw: path.to_string_lossy().into_owned(),
        location: SourceLocation::Path { path: path.to_path_buf(), root },
    }
}

#[test]
fn truncated_loop_blocks_resolve_to_exact_source_nodes() {
    use session_manager::session_manager::content::resolve_content_ref;
    use session_manager::session_manager::model::{ContentRef, SessionBlock};

    let long_args = "x".repeat(600);
    let long_out = "line\n".repeat(400);
    let long_think = "thinking text ".repeat(60);
    let (_dir, path) = write_wire(&[
        json!({"type":"profile.bind","time":1,"modelAlias":"prov/kimi-k2"}),
        json!({"type":"context.append_loop_event","time":100,"event":{"type":"step.begin","uuid":"s1"}}),
        json!({"type":"context.append_loop_event","time":110,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"thinking","thinking":long_think}}}),
        json!({"type":"context.append_loop_event","time":120,"event":{"type":"tool.call","stepUuid":"s1","call":{"id":"c1","name":"Bash","arguments":{"command":long_args}}}}),
        json!({"type":"context.append_loop_event","time":130,"event":{"type":"tool.result","stepUuid":"s1","result":{"toolCallId":"c1","output":long_out}}}),
        json!({"type":"context.append_loop_event","time":140,"event":{"type":"step.end","uuid":"s1","messageId":"m1"}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 2, "{msgs:?}");
    let source = validate(&path);
    let mut resolved = Vec::new();
    for block in &msgs[0].blocks {
        match block {
            SessionBlock::Thinking { full: Some(ContentRef::Jsonl { pointer, .. }), .. } => {
                assert_eq!(pointer, "/event/part/thinking");
                resolved.push(resolve_content_ref(&source, &block_content_ref(block)).unwrap());
            }
            SessionBlock::ToolCall { input_full: Some(r), .. } => {
                resolved.push(resolve_content_ref(&source, r).unwrap());
            }
            _ => {}
        }
    }
    if let Some(SessionBlock::ToolResult { full: Some(r), .. }) = msgs[1].blocks.first() {
        resolved.push(resolve_content_ref(&source, r).unwrap());
    }
    assert_eq!(resolved.len(), 3, "{msgs:?}");
    assert!(resolved[0].contains("thinking text"), "think pointer mismatch");
    assert!(resolved[1].contains(&long_args), "args pointer mismatch");
    assert!(resolved[2].contains("line\nline\n"), "result pointer mismatch");
}

fn block_content_ref(block: &session_manager::session_manager::model::SessionBlock) -> session_manager::session_manager::model::ContentRef {
    match block {
        session_manager::session_manager::model::SessionBlock::Thinking { full: Some(r), .. } => r.clone(),
        _ => panic!("expected thinking ref"),
    }
}

#[test]
fn non_main_agent_records_do_not_suppress_or_leak_into_main() {
    let (_dir, path) = write_wire(&[
        json!({"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":"main prompt"}]}}),
        json!({"type":"context.append_message","agentId":"sub-1","message":{"role":"assistant","content":[{"type":"text","text":"subagent reply must not show"}]}}),
        json!({"type":"agent.message.appended","agentId":"sub-1","message":{"message":{"role":"assistant","content":[{"type":"text","text":"subagent projection"}]},"meta":{"messageId":"sub-m"}}}),
        json!({"type":"context.append_message","message":{"role":"assistant","content":[{"type":"text","text":"main reply"}]}}),
        json!({"type":"context.append_loop_event","agentId":"sub-1","event":{"type":"content.part","stepUuid":"sub-s","part":{"type":"text","text":"subagent loop"}}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    let texts: Vec<_> = msgs.iter().map(|m| m.content.as_str()).collect();
    assert_eq!(texts, vec!["main prompt", "main reply"], "{msgs:?}");
}

#[test]
fn stray_step_end_is_ignored_and_late_parts_join_same_step() {
    let (_dir, path) = write_wire(&[
        json!({"type":"context.append_loop_event","time":10,"event":{"type":"step.begin","uuid":"s1"}}),
        json!({"type":"context.append_loop_event","time":20,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"part one"}}}),
        // Abandoned step.end from an aborted attempt with a different uuid.
        json!({"type":"context.append_loop_event","time":25,"event":{"type":"step.end","uuid":"abandoned","messageId":"wrong-m","usage":{"output":999}}}),
        json!({"type":"context.append_loop_event","time":30,"event":{"type":"step.end","uuid":"s1","messageId":"right-m","usage":{"inputOther":11,"output":22}}}),
        // Late part for s1 arriving after step.end must join the same step, not create a second message.
        json!({"type":"context.append_loop_event","time":40,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"part two"}}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 1, "{msgs:?}");
    assert_eq!(msgs[0].id.as_deref(), Some("right-m"));
    assert_eq!(msgs[0].meta.as_ref().unwrap().output_tokens, Some(22));
    assert!(msgs[0].content.contains("part one") && msgs[0].content.contains("part two"), "{}", msgs[0].content);
}

#[test]
fn tool_results_across_sources_are_emitted_once() {
    // Loop tool.result first, then context.append_message and agent.message.appended copies.
    let (_dir, path) = write_wire(&[
        json!({"type":"context.append_loop_event","time":10,"event":{"type":"tool.result","result":{"toolCallId":"t1","output":"out"}}}),
        json!({"type":"context.append_message","time":20,"message":{"role":"tool","toolCallId":"t1","content":[{"type":"text","text":"out"}]}}),
        json!({"type":"agent.message.appended","time":30,"message":{"message":{"role":"tool","toolCallId":"t1","content":[{"type":"text","text":"out"}]}}}),
        // Projection comes before context for t2: context copy must also be skipped.
        json!({"type":"agent.message.appended","time":40,"message":{"message":{"role":"tool","toolCallId":"t2","content":[{"type":"text","text":"out2"}]}}}),
        json!({"type":"context.append_message","time":50,"message":{"role":"tool","toolCallId":"t2","content":[{"type":"text","text":"out2"}]}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 2, "{msgs:?}");
    assert!(msgs.iter().all(|m| m.role == "tool"));
}

#[test]
fn loop_tool_call_merges_into_committed_text_only_message_with_matching_id() {
    let (_dir, path) = write_wire(&[
        json!({"type":"agent.message.appended","time":10,"message":{"message":{"role":"assistant","content":[{"type":"text","text":"Checking"}]},"meta":{"messageId":"m1","usage":{"inputOther":5,"output":3}}}}),
        json!({"type":"context.append_loop_event","time":20,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"Checking"}}}),
        json!({"type":"context.append_loop_event","time":30,"event":{"type":"tool.call","stepUuid":"s1","call":{"id":"tc-1","name":"Read","arguments":{"path":"a.rs"}}}}),
        json!({"type":"context.append_loop_event","time":40,"event":{"type":"step.end","uuid":"s1","messageId":"m1"}}),
        // Tool-call-only context message with same tool id must not duplicate the merged call.
        json!({"type":"context.append_message","time":50,"message":{"role":"assistant","content":[],"toolCalls":[{"id":"tc-1","name":"Read","arguments":{"path":"a.rs"}}]}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 1, "{msgs:?}");
    let calls = msgs[0].blocks.iter().filter(|b| matches!(b, session_manager::session_manager::model::SessionBlock::ToolCall { .. })).count();
    assert_eq!(calls, 1, "{msgs:?}");
    assert_eq!(msgs[0].meta.as_ref().unwrap().input_tokens, Some(5));
}

#[test]
fn loop_only_wire_uses_model_alias_from_profile_bind() {
    let (_dir, path) = write_wire(&[
        json!({"type":"profile.bind","time":1,"modelAlias":"provider-a/kimi-k2-thinking"}),
        json!({"type":"context.append_loop_event","time":10,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"Hi there"}}}),
        json!({"type":"context.append_loop_event","time":20,"event":{"type":"step.end","uuid":"s1","messageId":"m1","usage":{"output":7}}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0].meta.as_ref().unwrap().model.as_deref(), Some("kimi-k2-thinking"));
}

#[test]
fn empty_loop_tool_result_does_not_suppress_later_non_empty_result() {
    let (_dir, path) = write_wire(&[
        json!({"type":"context.append_loop_event","time":10,"event":{"type":"tool.result","result":{"toolCallId":"t1","output":""}}}),
        json!({"type":"context.append_loop_event","time":20,"event":{"type":"tool.result","result":{"toolCallId":"t1","output":"actual output"}}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 1, "{msgs:?}");
    assert_eq!(msgs[0].role, "tool");
    assert!(msgs[0].content.contains("actual output"), "{msgs:?}");
}

#[test]
fn flat_loop_tool_events_use_event_prefixed_pointers() {
    use session_manager::session_manager::content::resolve_content_ref;
    use session_manager::session_manager::model::{ContentRef, SessionBlock};

    let long_args = "a".repeat(600);
    let long_out = "b\n".repeat(400);
    let (_dir, path) = write_wire(&[
        json!({"type":"context.append_loop_event","time":10,"event":{"type":"step.begin","uuid":"s1"}}),
        json!({"type":"context.append_loop_event","time":20,"event":{"type":"tool.call","stepUuid":"s1","id":"c1","name":"Bash","arguments":{"command":long_args}}}),
        json!({"type":"context.append_loop_event","time":30,"event":{"type":"tool.result","toolCallId":"c1","output":long_out}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 2, "{msgs:?}");
    let source = validate(&path);
    let Some(SessionBlock::ToolCall { input_full: Some(ref args_ref), .. }) = msgs[0].blocks.first() else {
        panic!("expected truncated tool call ref: {:?}", msgs[0].blocks);
    };
    assert!(matches!(args_ref, ContentRef::Jsonl { pointer, .. } if pointer == "/event/arguments"), "{args_ref:?}");
    assert!(resolve_content_ref(&source, args_ref).unwrap().contains(&long_args));

    let Some(SessionBlock::ToolResult { full: Some(ref out_ref), .. }) = msgs[1].blocks.first() else {
        panic!("expected truncated tool result ref: {:?}", msgs[1].blocks);
    };
    assert!(matches!(out_ref, ContentRef::Jsonl { pointer, .. } if pointer == "/event/output"), "{out_ref:?}");
    assert!(resolve_content_ref(&source, out_ref).unwrap().contains("b\nb\n"));
}

#[test]
fn late_step_uuid_event_does_not_rewind_last_slot_or_empty_message_id() {
    let (_dir, path) = write_wire(&[
        json!({"type":"context.append_loop_event","time":10,"event":{"type":"step.begin","uuid":"s1"}}),
        json!({"type":"context.append_loop_event","time":20,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"step1-a"}}}),
        json!({"type":"context.append_loop_event","time":30,"event":{"type":"step.begin","uuid":"s2"}}),
        json!({"type":"context.append_loop_event","time":40,"event":{"type":"content.part","stepUuid":"s2","part":{"type":"text","text":"step2-a"}}}),
        // Late part for s1 must not rewind last_slot away from s2.
        json!({"type":"context.append_loop_event","time":50,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"step1-b"}}}),
        // Untagged part and step.end should still attach to s2.
        json!({"type":"context.append_loop_event","time":60,"event":{"type":"content.part","part":{"type":"text","text":"step2-b"}}}),
        json!({"type":"context.append_loop_event","time":70,"event":{"type":"step.end","messageId":""}}),
        json!({"type":"context.append_loop_event","time":80,"event":{"type":"step.end","messageId":"m-s2"}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 2, "{msgs:?}");
    assert!(msgs[0].content.contains("step1-a") && msgs[0].content.contains("step1-b"), "{msgs:?}");
    assert!(msgs[1].content.contains("step2-a") && msgs[1].content.contains("step2-b"), "{msgs:?}");
    assert_eq!(msgs[1].id.as_deref(), Some("m-s2"));
}

#[test]
fn merge_by_message_id_updates_content_and_dedup_state() {
    let (_dir, path) = write_wire(&[
        json!({"type":"agent.message.appended","time":10,"message":{"message":{"role":"assistant","content":[{"type":"text","text":"Done."}]},"meta":{"messageId":"m1"}}}),
        json!({"type":"agent.message.appended","time":20,"message":{"message":{"role":"assistant","content":[{"type":"text","text":"Done."}]},"meta":{"messageId":"m2"}}}),
        // Loop step matching m1 adds tool call tc-1.
        json!({"type":"context.append_loop_event","time":30,"event":{"type":"content.part","stepUuid":"s1","part":{"type":"text","text":"Done."}}}),
        json!({"type":"context.append_loop_event","time":40,"event":{"type":"tool.call","stepUuid":"s1","call":{"id":"tc-1","name":"Read","arguments":{"path":"a.rs"}}}}),
        json!({"type":"context.append_loop_event","time":50,"event":{"type":"step.end","uuid":"s1","messageId":"m1"}}),
        // Loop step matching m2 consumes m2's text count.
        json!({"type":"context.append_loop_event","time":52,"event":{"type":"content.part","stepUuid":"s2m","part":{"type":"text","text":"Done."}}}),
        json!({"type":"context.append_loop_event","time":54,"event":{"type":"step.end","uuid":"s2m","messageId":"m2"}}),
        // Separate tool-call-only step referencing tc-1 must be deduped against the merged call.
        json!({"type":"context.append_loop_event","time":60,"event":{"type":"tool.call","stepUuid":"s2","call":{"id":"tc-1","name":"Read","arguments":{"path":"a.rs"}}}}),
        // Third distinct loop step with the same text "Done." must survive because m1 and m2 already matched.
        json!({"type":"context.append_loop_event","time":70,"event":{"type":"content.part","stepUuid":"s3","part":{"type":"text","text":"Done."}}}),
        json!({"type":"context.append_loop_event","time":80,"event":{"type":"step.end","uuid":"s3","messageId":"m3"}}),
    ]);
    let msgs = load_messages(&path).unwrap();
    assert_eq!(msgs.len(), 3, "{msgs:?}");
    let m1 = msgs.iter().find(|m| m.id.as_deref() == Some("m1")).unwrap();
    assert!(m1.content.contains("[Tool: Read]"), "merged content should be recomputed: {}", m1.content);
    let total_calls: usize = msgs.iter()
        .flat_map(|m| &m.blocks)
        .filter(|b| matches!(b, session_manager::session_manager::model::SessionBlock::ToolCall { .. }))
        .count();
    assert_eq!(total_calls, 1, "merged tc-1 must dedup subsequent tool-call-only loop step");
}
// </FILEBOX_SPECIFIC_CODE>
