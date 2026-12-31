// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionFinalReply.tsx
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from react (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useCallback, useMemo, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Copy } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "../i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { HoverTip } from "../ui/hover-tip";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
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
import type { SessionTextRange } from "../types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import {
  createHighlightedSnippet,
  findTextMatches,
  highlightTextRanges,
} from "../utils";
import { useReaderContext } from "./context";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useMoneyFormat } from "../compat/useMoneyFormat";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { useReaderT } from "./i18n";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { COLLAPSE_THRESHOLD, COLLAPSED_LENGTH, CollapseToggle } from "./SessionQuestion";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { SessionImage, SessionImageGrid } from "./SessionImage";
import {
  createCollapsedMarkdownPreview,
  hasHighlightableMarkdownMatch,
  SessionMarkdown,
} from "./SessionMarkdown";
import { formatTokens } from "./toolSummary";
import type { TurnFinal } from "./turns";

const SNIPPET_RADIUS = 60;

/** 原文中命中处前后各 60 字（命中藏在链接地址等不可见位置时兜底展示） */
const rawSnippets = (text: string, query: string, limit = 3) => {
  const snippets: ReturnType<typeof createHighlightedSnippet>[] = [];
  const matches = findTextMatches(text, query);
  let next = matches.next();
  let highlights: SessionTextRange[] = [];
  while (!next.done && snippets.length < limit) {
    const match = next.value;
    let start = Math.max(0, match.start - SNIPPET_RADIUS);
    let end = Math.min(text.length, match.end + SNIPPET_RADIUS);
    // 上下文边界也要保留完整码点，避免把 emoji 等代理对从中间切开。
    if (start > 0 && text.codePointAt(start - 1)! > 0xffff) start -= 1;
    if (end < text.length && text.codePointAt(end - 1)! > 0xffff) end += 1;
    // 相邻摘录的上下文可能重叠，保留上个窗口中仍可见的命中。
    highlights = highlights.filter((range) => range.end > start);
    while (!next.done && next.value.start < end) {
      highlights.push(next.value);
      next = matches.next();
    }
    snippets.push(createHighlightedSnippet(text, highlights, start, end));
  }
  return snippets;
};

export interface SessionFinalReplyProps {
  final: TurnFinal;
  /** 查找命中：长回复自动展开（规则 11） */
  forceExpanded: boolean;
}

/**
 * 最终回复：角色行（glyph + Agent 名 + 时间 + 模型）、Markdown 正文（视觉重点，无底色）、
 * 超过 3000 字折叠到 1500 字、复制。
 */
export const SessionFinalReply = memo(function SessionFinalReply({
  final,
  forceExpanded,
}: SessionFinalReplyProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const { moneyCompact } = useMoneyFormat();
  const { style, projectDir, searchQuery, onCopy } = useReaderContext();
  const [expanded, setExpanded] = useState(false);
  const text = final.text;
  const long = text.length > COLLAPSE_THRESHOLD;
  const open = expanded || forceExpanded;
  const shown =
    long && !open
      ? createCollapsedMarkdownPreview(text, COLLAPSED_LENGTH)
      : text;

  const hiddenMatches = useMemo(() => {
    const query = searchQuery?.trim();
    if (!query || !text.toLowerCase().includes(query.toLowerCase())) return [];
    if (hasHighlightableMarkdownMatch(text, query, projectDir)) return [];
    return rawSnippets(text, query);
  }, [projectDir, searchQuery, text]);

  const renderLocalImage = useCallback(
    (path: string, alt: string) => (
      <SessionImage
        image={{
          source: { kind: "local_file", path },
          mediaType: "",
          size: 0,
          alt,
        }}
        alt={alt || path}
        variant="result"
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 4, "marginBottom": 4})}/* </FILEBOX_SPECIFIC_CODE> */
      />
    ),
    [],
  );

  const cost = style.showStepCost ? final.cost : undefined;

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "minWidth": 0, "paddingLeft": 6, "paddingRight": 6, "paddingTop": 4, "paddingBottom": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
      {/* Agent 名、时间、模型已在头像旁那一行显示；这里只留悬停出现的复制 */}
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "insetInlineEnd": 0, "top": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
        <HoverTip
          content={t("sessionManager.copyShort", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy" /* </FILEBOX_SPECIFIC_CODE> */ })}
        >
          <button
            type="button"
            aria-label={t("sessionManager.copyReply", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy this reply" /* </FILEBOX_SPECIFIC_CODE> */,
            })}
            onClick={() =>
              onCopy(
                text,
                t("sessionManager.messageCopied", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Message copied" /* </FILEBOX_SPECIFIC_CODE> */,
                }),
              )
            }
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...({})})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            <Copy aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
          </button>
        </HoverTip>
      </div>
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingInlineEnd": 28})}/* </FILEBOX_SPECIFIC_CODE> */>
        {text && (
          <SessionMarkdown
            content={shown}
            searchQuery={searchQuery}
            projectDir={projectDir}
            renderLocalImage={renderLocalImage}
          />
        )}
        {long && !forceExpanded && (
          <CollapseToggle
            expanded={expanded}
            total={text.length}
            onToggle={() => setExpanded((value) => !value)}
          />
        )}
        <SessionImageGrid
          images={final.images}
          variant="result"
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 8})}/* </FILEBOX_SPECIFIC_CODE> */
        />
        {cost && (cost.tokens !== undefined || cost.costUsd !== undefined) && (
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 6, "fontSize": 12, "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
            {cost.tokens !== undefined &&
              rt("summaryTokens", { tokens: formatTokens(cost.tokens) })}
            {cost.tokens !== undefined && cost.costUsd !== undefined && " · "}
            {cost.costUsd !== undefined && moneyCompact(cost.costUsd)}
          </div>
        )}
        {hiddenMatches.length > 0 && searchQuery && (
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 8, "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "paddingLeft": 12, "paddingRight": 12, "paddingTop": 8, "paddingBottom": 8, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
            <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginBottom": 4, "fontWeight": 500, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("rawMatch")}</div>
            {hiddenMatches.map((snippet, index) => (
              <p
                key={index}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "overflowWrap": 'anywhere', "fontFamily": font.mono})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                {highlightTextRanges(snippet.text, snippet.highlights)}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
