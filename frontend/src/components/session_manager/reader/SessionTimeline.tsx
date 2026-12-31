// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionTimeline.tsx
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from react (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, radius } from "../../../theme";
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
import { ChevronRight, Copy } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { HoverTip } from "../ui/hover-tip";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useMoneyFormat } from "../compat/useMoneyFormat";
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
import { useReaderT } from "./i18n";
import { formatDuration, formatTokens, type TurnSummary } from "./toolSummary";

export interface SessionTimelineProps {
  turnKey: string;
  summary: TurnSummary;
  /** 本轮 steps 总数（只有思考 / 说明、没有工具时用它当步数） */
  stepTotal: number;
  expanded: boolean;
  /** 折叠态下没列出的失败步骤数（超过 5 条时） */
  hiddenFailures: number;
  /** 这一轮没有最终回复（且没中断） */
  noFinal: boolean;
  onToggle: (turnKey: string, expanded: boolean) => void;
  onCopyTurn: (turnKey: string) => void;
}

/**
 * 执行过程的折叠摘要行（规则 1）：
 * `执行过程 · 14 步 · 9 个命令 · 改了 2 个文件 · 1 个失败 · ⏱ 2m14s`，为 0 的项不写。
 * 受控 expanded；失败步骤由行模型在下面逐条常显。
 */
export const SessionTimeline = memo(function SessionTimeline({
  turnKey,
  summary,
  stepTotal,
  expanded,
  hiddenFailures,
  noFinal,
  onToggle,
  onCopyTurn,
}: SessionTimelineProps) {
  const rt = useReaderT();
  const { moneyCompact } = useMoneyFormat();
  const parts: { key: string; text: string; danger?: boolean }[] = [];
  if (summary.commandCount > 0) {
    parts.push({
      key: "cmd",
      text: rt("summaryCommands", { count: summary.commandCount }),
    });
  }
  if (summary.filesChanged > 0) {
    parts.push({
      key: "files",
      text: rt("summaryFiles", { count: summary.filesChanged }),
    });
  }
  if (summary.errorCount > 0) {
    parts.push({
      key: "err",
      text: rt("summaryErrors", { count: summary.errorCount }),
      danger: true,
    });
  }
  if (summary.durationMs !== undefined && summary.durationMs > 0) {
    parts.push({
      key: "dur",
      text: rt("summaryDuration", {
        duration: formatDuration(summary.durationMs),
      }),
    });
  }
  if (summary.tokens !== undefined) {
    parts.push({
      key: "tok",
      text: rt("summaryTokens", { tokens: formatTokens(summary.tokens) }),
    });
  }
  if (summary.costUsd !== undefined) {
    parts.push({ key: "cost", text: moneyCompact(summary.costUsd) });
  }
  const steps = summary.stepCount || stepTotal;
  const actionLabel = expanded ? rt("collapseTimeline") : rt("expandTimeline");

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "alignItems": 'center', "gap": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`${actionLabel}：${rt("timelineSummary", { steps })}`}
        onClick={() => onToggle(turnKey, expanded)}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 32, "minWidth": 0, "flex": '1 1 0%', "alignItems": 'center', "gap": 8, "borderRadius": radius.sm, "paddingLeft": 6, "paddingRight": 6, "textAlign": 'left', "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <ChevronRight
          aria-hidden
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 16, "width": 16, "flexShrink": 0, "color": c.textMuted}), ...((expanded ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
        />
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontVariantNumeric": 'tabular-nums'})}/* </FILEBOX_SPECIFIC_CODE> */>
          <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontWeight": 500, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
            {rt("timelineSummary", { steps })}
          </span>
          {parts.map((part) => (
            <span key={part.key}>
              <span aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": 6, "marginRight": 6, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                ·
              </span>
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((part.danger ? {"color": c.danger} : {}))}/* </FILEBOX_SPECIFIC_CODE> */>
                {part.text}
              </span>
            </span>
          ))}
          {hiddenFailures > 0 && (
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineStart": 8, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
              {rt("moreFailures", { count: hiddenFailures })}
            </span>
          )}
          {noFinal && (
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineStart": 8, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("noFinalReply")}</span>
          )}
        </span>
      </button>
      <HoverTip content={rt("copyTurn")}>
        <button
          type="button"
          aria-label={rt("copyTurn")}
          onClick={() => onCopyTurn(turnKey)}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "height": 28, "width": 28, "flexShrink": 0, "alignItems": 'center', "justifyContent": 'center', "borderRadius": radius.sm, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <Copy aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
        </button>
      </HoverTip>
    </div>
  );
});
