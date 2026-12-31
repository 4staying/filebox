// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionDiff.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useMemo } from "react";

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../compat/utils (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { ToolCallBlock } from "../types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { highlightText } from "../utils";

/**
 * 改动渲染：unified diff / apply_patch 文本 →
 * 行号 + `+` success-soft / `-` danger-soft，hunk 之间用 `⋮` 隔开，多文件各有小标题。
 */

export type DiffLine =
  | { type: "file"; path: string }
  | { type: "gap" }
  | {
      type: "add" | "del" | "context";
      text: string;
      oldNo?: number;
      newNo?: number;
    };

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/;

/** 解析 unified diff（git diff、Codex FileChange）与 Codex apply_patch 文本 */
export const parseDiff = (text: string): DiffLine[] => {
  const lines: DiffLine[] = [];
  let oldNo: number | undefined;
  let newNo: number | undefined;
  let hunks = 0;
  const pushFile = (path: string) => {
    const last = lines[lines.length - 1];
    if (last?.type === "file" && last.path === path) return;
    lines.push({ type: "file", path });
    hunks = 0;
  };

  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .forEach((raw, index, all) => {
      // `--- a` / `+++ b` 只在成对出现时算文件头，否则是内容以 `--`、`++` 开头的改动行
      const fileHeaderOld =
        raw.startsWith("--- ") && all[index + 1]?.startsWith("+++ ");
      const fileHeaderNew =
        raw.startsWith("+++ ") && all[index - 1]?.startsWith("--- ");
      if (raw.startsWith("diff --git ")) {
        hunks = 0;
        return;
      }
      if (
        (raw.startsWith("index ") && hunks === 0) ||
        fileHeaderOld ||
        raw.startsWith("*** Begin Patch") ||
        raw.startsWith("*** End Patch") ||
        raw.startsWith("\\ No newline")
      ) {
        return;
      }
      if (fileHeaderNew) {
        const path = raw.slice(4).replace(/^b\//, "").trim();
        if (path && path !== "/dev/null") pushFile(path);
        return;
      }
      const patchFile = PATCH_FILE.exec(raw);
      if (patchFile) {
        pushFile(patchFile[1].trim());
        oldNo = undefined;
        newNo = undefined;
        return;
      }
      if (raw.startsWith("*** Move to: ")) {
        pushFile(raw.slice("*** Move to: ".length).trim());
        return;
      }
      if (raw.startsWith("@@")) {
        if (hunks > 0) lines.push({ type: "gap" });
        hunks += 1;
        const match = HUNK_HEADER.exec(raw);
        oldNo = match ? Number(match[1]) : undefined;
        newNo = match ? Number(match[2]) : undefined;
        return;
      }
      if (raw.startsWith("+")) {
        lines.push({ type: "add", text: raw.slice(1), newNo });
        if (newNo !== undefined) newNo += 1;
        return;
      }
      if (raw.startsWith("-")) {
        lines.push({ type: "del", text: raw.slice(1), oldNo });
        if (oldNo !== undefined) oldNo += 1;
        return;
      }
      if (raw === "" && lines.length === 0) return;
      lines.push({
        type: "context",
        text: raw.startsWith(" ") ? raw.slice(1) : raw,
        oldNo,
        newNo,
      });
      if (oldNo !== undefined) oldNo += 1;
      if (newNo !== undefined) newNo += 1;
    });

  // 末尾的空上下文行（文本以换行结尾）不显示
  while (lines.length > 0) {
    const last = lines[lines.length - 1];
    if (last.type === "context" && last.text === "") lines.pop();
    else break;
  }
  return lines;
};

const pickString = (input: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string") return value;
  }
  return undefined;
};

const splitLines = (text: string) =>
  text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");

const OLD_KEYS = [
  "old_string",
  "oldString",
  "oldText",
  "old_str",
  "TargetContent",
  "Target",
];

const NEW_KEYS = [
  "new_string",
  "newString",
  "newText",
  "new_str",
  "ReplacementContent",
  "Replacement",
];

const CONTENT_KEYS = [
  "content",
  "contents",
  "file_text",
  "text",
  "Content",
  "CodeContent",
];

/**
 * 没有 unified diff 全文时，从调用参数还原改动：Edit 类的 old/new 字符串、Write 类的 content。
 * 参数预览被截断（JSON 不完整）时返回 null。
 */
export const buildInputDiff = (call: ToolCallBlock): string | null => {
  if (call.kind !== "edit" && call.kind !== "write") return null;
  if (call.inputPreview.length < call.inputTotalLen) return null;
  let input: unknown;
  try {
    input = JSON.parse(call.inputPreview);
  } catch {
    return null;
  }
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const pairs: { old: string; next: string }[] = [];
  if (Array.isArray(record.ReplacementChunks)) {
    for (const chunk of record.ReplacementChunks) {
      if (!chunk || typeof chunk !== "object") return null;
      const item = chunk as Record<string, unknown>;
      const oldText = pickString(item, OLD_KEYS);
      const newText = pickString(item, NEW_KEYS);
      if (oldText === undefined || newText === undefined) return null;
      pairs.push({ old: oldText, next: newText });
    }
    if (pairs.length === 0) return null;
  } else {
    const edits = Array.isArray(record.edits) ? record.edits : [record];
    edits.forEach((edit) => {
      if (!edit || typeof edit !== "object") return;
      const item = edit as Record<string, unknown>;
      const oldText = pickString(item, OLD_KEYS);
      const newText = pickString(item, NEW_KEYS);
      if (oldText !== undefined || newText !== undefined) {
        pairs.push({ old: oldText ?? "", next: newText ?? "" });
      }
    });
  }
  if (pairs.length === 0) {
    const content = pickString(record, CONTENT_KEYS);
    if (content === undefined) return null;
    pairs.push({ old: "", next: content });
  }
  if (pairs.every(({ old, next }) => old === "" && next === "")) return null;
  return pairs
    .map(
      ({ old, next }) =>
        `@@\n${[
          ...splitLines(old).map((line) => `-${line}`),
          ...splitLines(next).map((line) => `+${line}`),
        ].join("\n")}`,
    )
    .join("\n");
};

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
const ROW_TONE: Record<string, CSSProperties> = {
  add: { backgroundColor: c.bgSubtle },
  del: { backgroundColor: c.bgMuted },
  context: {},
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

const SIGN = { add: "+", del: "−", context: " " } as const;

export interface SessionDiffProps {
  /** unified diff / apply_patch 文本 */
  text: string;
  searchQuery?: string;
  /** 文件小标题显示用（相对路径） */
  formatPath?: (path: string) => string;
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}

/** unified diff 渲染：只读、横向滚动、最高 480px */
export const SessionDiff = memo(function SessionDiff({
  text,
  searchQuery,
  formatPath,
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: SessionDiffProps) {
  const lines = useMemo(() => parseDiff(text), [text]);
  const hasNumbers = lines.some(
    (line) =>
      (line.type === "add" || line.type === "del" || line.type === "context") &&
      (line.oldNo !== undefined || line.newNo !== undefined),
  );

  return (
    <div
      tabIndex={0}
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"maxHeight": "480px", "overflow": 'auto', "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.surface, "fontFamily": font.mono, "fontSize": 12, "outline": 'none'}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 'max-content', "paddingTop": 4, "paddingBottom": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
        {lines.map((line, index) => {
          if (line.type === "file") {
            return (
              <div
                key={index}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'sticky', "left": 0, "borderBottomWidth": 1, "borderBottomStyle": 'solid', "borderColor": c.border, "background": c.bgSubtle, "paddingLeft": 12, "paddingRight": 12, "paddingTop": 4, "paddingBottom": 4, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                {formatPath ? formatPath(line.path) : line.path}
              </div>
            );
          }
          if (line.type === "gap") {
            return (
              <div
                key={index}
                aria-hidden
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"userSelect": 'none', "paddingLeft": 12, "paddingRight": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                ⋮
              </div>
            );
          }
          return (
            <div
              key={index}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex'}), ...((ROW_TONE[line.type]))})}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {hasNumbers && (
                <>
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": 40, "flexShrink": 0, "userSelect": 'none', "paddingInlineEnd": 8, "textAlign": 'right', "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {line.type === "add" ? "" : (line.oldNo ?? "")}
                  </span>
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": 40, "flexShrink": 0, "userSelect": 'none', "paddingInlineEnd": 8, "textAlign": 'right', "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {line.type === "del" ? "" : (line.newNo ?? "")}
                  </span>
                </>
              )}
              <span
                aria-hidden
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"width": 20, "flexShrink": 0, "userSelect": 'none', "textAlign": 'center'}), ...((line.type === "add" ? {"color": c.success} : {})), ...((line.type === "del" ? {"color": c.danger} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                {SIGN[line.type]}
              </span>
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                {line.type === "add" ? "+" : line.type === "del" ? "-" : ""}
              </span>
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"whiteSpace": 'pre', "paddingInlineEnd": 12, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
                {searchQuery
                  ? highlightText(line.text, searchQuery)
                  : line.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
});
