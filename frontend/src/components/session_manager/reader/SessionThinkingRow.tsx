// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionThinkingRow.tsx
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from react (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo } from "react";

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../compat/utils (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { useReaderContext } from "./context";
import { useReaderT } from "./i18n";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { GlyphCell, stripBold } from "./rowStyles";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { BlockText } from "./SessionStepDetails";
import { formatDuration, summarizeThinking } from "./toolSummary";
import type { ThinkingStep } from "./turns";

/** 字数显示：860 / 1.2k */
const formatChars = (count: number) =>
  count >= 1000 ? `${Number((count / 1000).toFixed(1))}k` : String(count);

export interface SessionThinkingRowProps {
  step: ThinkingStep;
  expanded: boolean;
  onToggle: (id: string, expanded: boolean) => void;
}

/**
 * 思考行（规则 8、决策 D6）：默认一行「✻ 思考中… · 1.2k 字 · 8s」，有 summary 直接显示；
 * 点开斜体全文，预览之外按需取全文。redacted 只显示「思考内容不可见」，不可展开。
 */
export const SessionThinkingRow = memo(function SessionThinkingRow({
  step,
  expanded,
  onToggle,
}: SessionThinkingRowProps) {
  const rt = useReaderT();
  const { style } = useReaderContext();
  const info = summarizeThinking(step.block);
  const label = rt(style.thinkingLabelKey);
  const summary = info.summary ? stripBold(info.summary) : "";
  const duration =
    info.durationMs !== undefined && info.durationMs > 0
      ? formatDuration(info.durationMs)
      : null;
  const glyph = <GlyphCell glyph={style.thinkingGlyph} /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */ />;

  if (info.redacted || (!step.block.text && !step.block.full)) {
    return (
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */>
        {glyph}
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0, "fontStyle": 'italic', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>{label}</span>
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
          {summary || rt("thinkingRedacted")}
        </span>
        {duration && (
          <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineStart": 'auto', "flexShrink": 0, "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
            {duration}
          </span>
        )}
      </div>
    );
  }

  const chars = formatChars(info.chars);
  const meta = duration
    ? rt("thinkingMeta", { chars, duration })
    : rt("thinkingChars", { chars });
  const regionId = `reader-thinking-${step.id}`;

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? regionId : undefined}
        onClick={() => onToggle(step.id, expanded)}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {glyph}
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0, "fontStyle": 'italic', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>{label}</span>
        {summary && (
          <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */ title={summary}>
            {summary}
          </span>
        )}
        <span
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"flexShrink": 0, "fontVariantNumeric": 'tabular-nums', "color": c.textMuted}), ...((summary ? {"marginInlineStart": 'auto'} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {summary ? meta : `· ${meta}`}
        </span>
      </button>
      {expanded && (
        <div
          id={regionId}
          role="region"
          aria-label={label}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingBottom": 8, "paddingInlineEnd": 6, "paddingInlineStart": 32, "paddingTop": 2})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <BlockText
            preview={step.block.text}
            truncated={Boolean(step.block.full)}
            full={step.block.full}
            previewLines={Number.MAX_SAFE_INTEGER}
            variant="thinking"
          />
        </div>
      )}
    </div>
  );
});
