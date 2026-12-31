// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), src-tauri/src/services/session_usage.rs (estimated_latency_ms pure calculation).
// Pure helper functions only; cc-switch DB/network imports omitted inside marked block.
// <FILEBOX_SPECIFIC_CODE>
const MIN_PLAUSIBLE_LATENCY_MS: i64 = 100;
const MAX_PLAUSIBLE_LATENCY_MS: i64 = 60 * 60 * 1000;

/// 会话日志没有请求计时，耗时只能拿两个时间戳相减估出来（含首字等待）。
/// 落在合理范围之外的返回 None，入库时写 0，表示没有计时。
///
/// Shared by the Claude and Codex session parsers.
pub(crate) fn estimated_latency_ms(start_ms: i64, end_ms: i64) -> Option<i64> {
    let latency = end_ms.checked_sub(start_ms)?;
    (MIN_PLAUSIBLE_LATENCY_MS..=MAX_PLAUSIBLE_LATENCY_MS)
        .contains(&latency)
        .then_some(latency)
}
// </FILEBOX_SPECIFIC_CODE>
