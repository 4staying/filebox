// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/rowStyles.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, type ReactNode } from "react";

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
import { type StatusTone, type StepMeta, formatDuration, formatTokens } from "./toolSummary";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useMoneyFormat } from "../compat/useMoneyFormat";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { useReaderT } from "./i18n";

/**
 * 阅读页各行共用的样式片段：统一行高 32、glyph 列宽 16、状态色语义（§6.6「统一的部分」）。
 */

/** 可展开的一行：步骤、思考、折叠摘要 */
export const ROW_BUTTON =
  "group/row flex h-8 w-full min-w-0 items-center gap-2 rounded-control px-1.5 text-left text-caption transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** 不可展开的一行（redacted 思考等） */
export const ROW_STATIC =
  "flex h-8 w-full min-w-0 items-center gap-2 px-1.5 text-caption";

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
export const TONE_CLASS: Record<StatusTone, CSSProperties> = {
  success: { color: c.success },
  danger: { color: c.danger },
  warning: { color: c.warning },
  muted: { color: c.textMuted },
  neutral: { color: c.textSecondary },
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

/** 行首符号列：固定宽度保证各行标题对齐；符号只是装饰，读屏靠文字 */
export const GlyphCell = ({
  glyph,
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: {
  glyph: string;
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}) => (
  <span
    aria-hidden
    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'inline-flex', "width": 16, "flexShrink": 0, "userSelect": 'none', "justifyContent": 'center', "fontFamily": font.mono}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
  >
    {glyph}
  </span>
);

const Dot = () => (
  <span aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
    ·
  </span>
);

/** 步骤元信息：exit N · 12s · 88 行 / +3 −1 · 28.5k tok · $0.012（tabular-nums） */
export const StepMetaText = memo(function StepMetaText({
  meta,
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: {
  meta: StepMeta;
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}) {
  const rt = useReaderT();
  const { moneyCompact } = useMoneyFormat();
  const parts: ReactNode[] = [];
  if (meta.exitCode !== undefined) {
    parts.push(
      <span
        key="exit"
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((meta.exitCode === 0 ? {} : {"color": c.danger}))}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {rt("exitCode", { code: meta.exitCode })}
      </span>,
    );
  }
  if (meta.diff) {
    parts.push(
      <span key="diff">
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.success})}/* </FILEBOX_SPECIFIC_CODE> */>+{meta.diff.added}</span>{" "}
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.danger})}/* </FILEBOX_SPECIFIC_CODE> */>−{meta.diff.removed}</span>
      </span>,
    );
  }
  if (meta.durationMs !== undefined && meta.durationMs > 0) {
    parts.push(<span key="dur">{formatDuration(meta.durationMs)}</span>);
  }
  if (meta.lineCount !== undefined) {
    parts.push(
      <span key="lines">{rt("lines", { count: meta.lineCount })}</span>,
    );
  }
  if (meta.tokens !== undefined) {
    parts.push(
      <span key="tok">
        {rt("summaryTokens", { tokens: formatTokens(meta.tokens) })}
      </span>,
    );
  }
  if (meta.costUsd !== undefined) {
    parts.push(<span key="cost">{moneyCompact(meta.costUsd)}</span>);
  }
  if (parts.length === 0) return null;
  return (
    <span
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex', "flexShrink": 0, "alignItems": 'center', "gap": 4, "whiteSpace": 'nowrap', "fontVariantNumeric": 'tabular-nums', "color": c.textMuted}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {parts.flatMap((part, index) =>
        index === 0 ? [part] : [<Dot key={`dot${index}`} />, part],
      )}
    </span>
  );
});

/** 去掉 Codex reasoning 摘要里的 `**粗体**` 标记 */
export const stripBold = (text: string) =>
  text.replace(/\*\*(.+?)\*\*/g, "$1").trim();
