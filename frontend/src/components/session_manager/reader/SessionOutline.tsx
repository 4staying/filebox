// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionOutline.tsx
// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from react (no remaining references).
import { c, radius } from "../../../theme";
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
import { memo, useEffect, useMemo, useRef, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
import { useLayoutEffect } from "react";
import { Bookmark, X } from "../icons";
import { useTranslation } from "../i18n";
// </FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../compat/utils (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
// </FILEBOX_SPECIFIC_CODE>
import { formatMessageTime } from "../utils";
import { useReaderT } from "./i18n";
import { SessionAgentAvatar } from "./SessionAgentAvatar";
import { isFailureStep } from "./toolSummary";
import type { SessionTurn, TurnChapter } from "./turns";

/** 目录里每条最多显示的字数：再多也只是两行截断，没必要整段传给 DOM */
const SNIPPET_CHARS = 160;

/** 去掉 Markdown 记号，只留可读文字作目录摘要 */
const toSnippet = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // 只去掉 Markdown 记号；_ 和 - 常在标识符里（tokio_util、foo-bar），保留
    .replace(/[#>*`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SNIPPET_CHARS);

interface OutlineEntry {
  turn: SessionTurn;
  question?: string;
  reply?: string;
  steps: number;
  failed: boolean;
}

export interface SessionOutlineProps {
  /* <FILEBOX_SPECIFIC_CODE> */onDismiss?: () => void;/* </FILEBOX_SPECIFIC_CODE> */
  turns: SessionTurn[];
  /** 正文当前停在哪一轮（turns 下标），高亮并滚到可见 */
  activeTurn: number;
  onJumpQuestion: (turn: SessionTurn) => void;
  onJumpReply: (turn: SessionTurn) => void;
  onJumpChapter: (turn: SessionTurn, chapter: TurnChapter) => void;
}

/**
 * 右侧对话目录：每轮拆成「你」和 Agent 两条，和正文一样人靠右、Agent 靠左，
 * 一眼分清谁说了什么；点哪条跳到正文对应位置，滚动正文时跟着高亮当前轮。
 * 有章节标记的轮，章节标题列在这一轮最前面，点了跳到正文里的章节行。
 */
export const SessionOutline = memo(function SessionOutline({
  turns,
  activeTurn,
  onJumpQuestion,
  onJumpReply,
  onJumpChapter,
  /* <FILEBOX_SPECIFIC_CODE> */onDismiss,/* </FILEBOX_SPECIFIC_CODE> */
}: SessionOutlineProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const listRef = useRef<HTMLOListElement>(null);
  // 长会话里章节散在几百轮中间：可以只留章节，当成一份章节列表用
  const [chaptersOnly, setChaptersOnly] = useState(false);

  const entries = useMemo<OutlineEntry[]>(
    () =>
      turns
        // 只有事件（模型切换、压缩等）、没有提问也没有 Agent 输出的轮不进目录
        .filter(
          (turn) =>
            turn.question ||
            turn.final ||
            turn.steps.length > 0 ||
            turn.chapters.length > 0 ||
            turn.aborted,
        )
        .map((turn) => ({
          turn,
          question: turn.question ? toSnippet(turn.question.text) : undefined,
          reply: turn.final ? toSnippet(turn.final.text) : undefined,
          steps: turn.steps.length,
          failed: turn.aborted || turn.steps.some(isFailureStep),
        })),
    [turns],
  );
  const chapterCount = useMemo(
    () => turns.reduce((count, turn) => count + turn.chapters.length, 0),
    [turns],
  );
  const onlyChapters = chaptersOnly && chapterCount > 0;
  const shown = useMemo(
    () =>
      onlyChapters
        ? entries.filter((entry) => entry.turn.chapters.length > 0)
        : entries,
    [entries, onlyChapters],
  );

  // 正文滚到别的轮时，把目录里对应的条目滚进视野；只滚目录自己，不带动外层容器
  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>(
      `[data-outline-turn="${activeTurn}"]`,
    );
    if (!list || !item) return;
    const top = item.offsetTop - list.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) {
      list.scrollTop = top;
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [activeTurn, onlyChapters]);

  // <FILEBOX_SPECIFIC_CODE>
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [onDismiss]);

  const panel = (
    // </FILEBOX_SPECIFIC_CODE>
    <nav
      aria-label={rt("outlineTitle")}
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minHeight": 0, "width": onDismiss ? "100%" : "260px", "height": onDismiss ? "100%" : undefined, "flexShrink": 0, "flexDirection": 'column', "borderInlineStartWidth": 1, "borderInlineStartStyle": 'solid', "borderColor": c.border})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 36, "flexShrink": 0, "alignItems": 'center', "paddingLeft": 16, "paddingRight": 16, "fontSize": 12, "fontWeight": 600, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
        {rt("outlineTitle")}
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineStart": 6, "fontWeight": 400, "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
          {entries.length}
        </span>
        {chapterCount > 0 && (
          <button
            type="button"
            aria-pressed={onlyChapters}
            onClick={() => setChaptersOnly((only) => !only)}
            title={rt("outlineChaptersOnly")}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"marginInlineStart": 'auto', "display": 'flex', "alignItems": 'center', "gap": 4, "borderRadius": radius.sm, "paddingLeft": 6, "paddingRight": 6, "paddingTop": 2, "paddingBottom": 2, "fontSize": '11px', "fontWeight": 400, "fontVariantNumeric": 'tabular-nums'}), ...((onlyChapters ? {"background": c.bgSubtle, "color": c.text} : {"color": c.textMuted}))})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            <Bookmark aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 12, "width": 12})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={2} />
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("outlineChaptersOnly")}</span>
            {chapterCount}
          </button>
        )}
        {/* <FILEBOX_SPECIFIC_CODE> */}
        {onDismiss && (
          <button type="button" aria-label="Close conversation outline" onClick={onDismiss}
            style={{ marginInlineStart: "auto", display: "inline-flex", alignItems: "center", justifyContent: "center", width: 28, height: 28 }}>
            <X style={{ width: 16, height: 16 }} />
          </button>
        )}
        {/* </FILEBOX_SPECIFIC_CODE> */}
      </div>
      <ol
        ref={listRef}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "minHeight": 0, "flex": '1 1 0%', "listStyle": 'none', "overflowY": 'auto', "paddingLeft": 8, "paddingRight": 8, "paddingBottom": 16})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {shown.map((entry) => {
          const active = entry.turn.index === activeTurn;
          return (
            <li
              key={entry.turn.key}
              data-outline-turn={entry.turn.index}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'relative', "marginBottom": 4, "display": 'flex', "flexDirection": 'column', "gap": 4, "borderRadius": radius.lg, "paddingLeft": 6, "paddingRight": 6, "paddingTop": 6, "paddingBottom": 6}), ...((active ? {"background": c.bgSubtle} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {active && (
                <span
                  aria-hidden
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "top": 8, "bottom": 8, "insetInlineStart": 0, "width": "2px", "borderRadius": radius.pill, "background": 'var(--reader-accent)'})}/* </FILEBOX_SPECIFIC_CODE> */
                />
              )}

              {entry.turn.chapters.map((chapter) => (
                <button
                  key={chapter.id}
                  type="button"
                  /* <FILEBOX_SPECIFIC_CODE> */onClick={() => { onDismiss?.(); onJumpChapter(entry.turn, chapter); }}/* </FILEBOX_SPECIFIC_CODE> */
                  title={chapter.summary}
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "alignItems": 'center', "gap": 6, "borderRadius": radius.sm, "paddingTop": 2, "paddingBottom": 2, "textAlign": 'start'})}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  <Bookmark
                    aria-hidden
                    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 12, "width": 12, "flexShrink": 0, "color": 'var(--reader-accent)'})}/* </FILEBOX_SPECIFIC_CODE> */
                    strokeWidth={2}
                  />
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("chapter")}：</span>
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 12, "fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {chapter.title}
                  </span>
                </button>
              ))}

              {!onlyChapters && entry.question !== undefined && (
                <button
                  type="button"
                  /* <FILEBOX_SPECIFIC_CODE> */onClick={() => { onDismiss?.(); onJumpQuestion(entry.turn); }}/* </FILEBOX_SPECIFIC_CODE> */
                  aria-current={active ? "true" : undefined}
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "flexDirection": 'column', "alignItems": 'flex-end', "gap": 2, "alignSelf": 'flex-end', "borderRadius": radius.sm, "textAlign": 'end'})}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": '11px', "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {t("sessionManager.you", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "You" /* </FILEBOX_SPECIFIC_CODE> */ })}
                    {entry.turn.question?.ts
                      ? ` · ${formatMessageTime(entry.turn.question.ts)}`
                      : ""}
                  </span>
                  {/* 人的输入：靠右的小气泡，和正文提问同色 */}
                  <span
                    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"maxWidth": "200px", "overflowWrap": 'anywhere', "borderRadius": "10px", "borderTopRightRadius": '3px', "paddingLeft": 8, "paddingRight": 8, "paddingTop": 4, "paddingBottom": 4, "textAlign": 'start', "fontSize": 12, "color": c.text}, {
                      background:
                        "color-mix(in srgb, var(--reader-accent) 14%, var(--bg-subtle))",
                    })}/* </FILEBOX_SPECIFIC_CODE> */
                  >
                    {entry.question || rt("outlineEmptyQuestion")}
                  </span>
                </button>
              )}

              {!onlyChapters && (
                <button
                  type="button"
                  /* <FILEBOX_SPECIFIC_CODE> */onClick={() => { onDismiss?.(); onJumpReply(entry.turn); }}/* </FILEBOX_SPECIFIC_CODE> */
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "alignItems": 'flex-start', "gap": 6, "borderRadius": radius.sm, "textAlign": 'start'})}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  {/* AI 的输出：靠左，带 Agent 头像，正文不加底色 */}
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 2})}/* </FILEBOX_SPECIFIC_CODE> */>
                    <SessionAgentAvatar />
                  </span>
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "flex": '1 1 0%', "flexDirection": 'column', "gap": 2})}/* </FILEBOX_SPECIFIC_CODE> */>
                    <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "alignItems": 'center', "gap": 4, "fontSize": '11px', "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                      {entry.steps > 0 &&
                        rt("outlineSteps", { count: entry.steps })}
                      {entry.failed && (
                        <span
                          aria-label={rt("outlineFailed")}
                          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 6, "width": 6, "borderRadius": radius.pill, "background": c.danger})}/* </FILEBOX_SPECIFIC_CODE> */
                        />
                      )}
                    </span>
                    <span
                      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"overflowWrap": 'anywhere', "fontSize": 12}), ...((entry.reply ? {"color": c.textSecondary} : {"fontStyle": 'italic', "color": c.textMuted}))})}/* </FILEBOX_SPECIFIC_CODE> */
                    >
                      {entry.reply ||
                        (entry.turn.aborted
                          ? rt("outlineAborted")
                          : rt("outlineNoReply"))}
                    </span>
                  </span>
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
  // <FILEBOX_SPECIFIC_CODE>
  if (!onDismiss) return panel;
  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-label={rt("outlineToggle")}
      onCancel={onDismiss}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
      style={{
        position: "fixed", inset: 0, margin: 0, marginInlineStart: "auto",
        width: "min(88vw, 340px)", maxWidth: "100%", height: "100%", maxHeight: "100%",
        background: c.surface, color: c.text, border: 0, padding: 0, overflow: "hidden",
      }}
    >
      {panel}
    </dialog>
  );
  // </FILEBOX_SPECIFIC_CODE>
});
