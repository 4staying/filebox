// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionStep.tsx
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
import { ChevronRight } from "../icons";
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
import { highlightText } from "../utils";
import type { AgentReaderStyle } from "./agentStyles";
import { useReaderContext } from "./context";
import { useReaderT } from "./i18n";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { GlyphCell, StepMetaText, TONE_CLASS } from "./rowStyles";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { SessionEventRow } from "./SessionEventRow";
import { SessionImage } from "./SessionImage";
import { SessionNoteRow } from "./SessionNoteRow";
import { SessionStepDetails } from "./SessionStepDetails";
import { SessionThinkingRow } from "./SessionThinkingRow";
import {
  formatMergedTitle,
  formatStepMeta,
  formatStepTitle,
  shortenPath,
  type StepTitle,
  type Translate,
} from "./toolSummary";
import type { MergedStep, TimelineStep, ToolStep } from "./turns";

export type StepToggle = (id: string, expanded: boolean) => void;

/** 标题：动作（品牌字面）+ 对象；call 格式包括号，icon 格式前置符号 */
const TitleText = ({
  title,
  style,
  query,
}: {
  title: StepTitle;
  style: AgentReaderStyle;
  query?: string;
}) => {
  const target = query ? highlightText(title.target, query) : title.target;
  const targetClass = /* <FILEBOX_SPECIFIC_CODE> */({...({"color": c.text}), ...((style.monoTitles ? {} : {"fontFamily": font.mono}))}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;
  return (
    <span
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'}), ...((style.monoTitles ? {"fontFamily": font.mono} : {"fontFamily": font.sans}))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {title.icon && <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineEnd": 6, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>{title.icon}</span>}
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>{title.verb}</span>
      {title.target &&
        (style.titleFormat === "call" ? (
          <>
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>(</span>
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((targetClass))}/* </FILEBOX_SPECIFIC_CODE> */>{target}</span>
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>)</span>
          </>
        ) : (
          <>
            {" "}
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((targetClass))}/* </FILEBOX_SPECIFIC_CODE> */>{target}</span>
          </>
        ))}
    </span>
  );
};

const mergedDetail = (step: MergedStep, rt: Translate) => {
  if (step.mergeKind !== "explored") return undefined;
  const title = formatMergedTitle(step);
  return rt("merged.explored", {
    files: title.reads,
    searches: title.searches,
  });
};

interface ToolRowProps {
  step: ToolStep | MergedStep;
  expanded: boolean;
  previewLines: number;
  onToggle: StepToggle;
}

/** 工具步骤 / 合并步骤的一行：glyph、标题、detail、状态、元信息；点开看详情 */
const ToolRow = memo(function ToolRow({
  step,
  expanded,
  previewLines,
  onToggle,
}: ToolRowProps) {
  const rt = useReaderT();
  const { style, projectDir, searchQuery } = useReaderContext();
  const title = useMemo(
    () =>
      step.kind === "merged"
        ? formatMergedTitle(step)
        : formatStepTitle(step, style, { projectDir, t: rt }),
    [projectDir, rt, step, style],
  );
  const meta = useMemo(() => formatStepMeta(step, style), [step, style]);
  let detail = step.kind === "merged" ? mergedDetail(step, rt) : title.detail;
  if (detail && step.kind === "tool") {
    // workdir 之类的路径缩短；就是项目目录本身时不再重复
    const short = shortenPath(detail, projectDir);
    detail = short === "." ? undefined : short;
  }
  const statusText = rt(`status.${step.status}`);
  const regionId = `reader-step-${step.id}`;
  const fullTitle = [title.text, detail].filter(Boolean).join(" · ");
  const failure = step.status === "error" || step.status === "interrupted";

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded && step.kind === "tool" ? regionId : undefined}
        aria-label={
          expanded
            ? `${rt("stepCollapse")} ${fullTitle}（${statusText}）`
            : rt("stepExpand", { title: `${fullTitle}（${statusText}）` })
        }
        title={fullTitle}
        onClick={() => onToggle(step.id, expanded)}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <GlyphCell glyph={meta.glyph} /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((TONE_CLASS[meta.tone]))}/* </FILEBOX_SPECIFIC_CODE> */ />
        <TitleText title={title} style={style} query={searchQuery} />
        {detail && (
          <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "maxWidth": "40%", "flexShrink": 1, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
            {detail}
          </span>
        )}
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineStart": 'auto', "display": 'flex', "flexShrink": 0, "alignItems": 'center', "gap": 6, "paddingInlineStart": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
          {failure && (
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"fontWeight": 500}), ...((TONE_CLASS[meta.tone]))})}/* </FILEBOX_SPECIFIC_CODE> */>
              {statusText}
            </span>
          )}
          <StepMetaText meta={meta} />
          <ChevronRight
            aria-hidden
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 14, "width": 14, "color": c.textMuted}), ...((expanded ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
          />
        </span>
      </button>
      {expanded && step.kind === "tool" && (
        <SessionStepDetails
          id={regionId}
          label={fullTitle}
          step={step}
          style={style}
          previewLines={previewLines}
        />
      )}
    </div>
  );
});

export interface SessionStepProps {
  step: TimelineStep;
  expanded: boolean;
  previewLines: number;
  onToggle: StepToggle;
}

/** 执行过程里的一步：按类型分派到工具行 / 思考 / 说明 / 图片 / 事件 */
export const SessionStep = memo(function SessionStep({
  step,
  expanded,
  previewLines,
  onToggle,
}: SessionStepProps) {
  const rt = useReaderT();
  switch (step.kind) {
    case "tool":
    case "merged":
      return (
        <ToolRow
          step={step}
          expanded={expanded}
          previewLines={previewLines}
          onToggle={onToggle}
        />
      );
    case "thinking":
      return (
        <SessionThinkingRow
          step={step}
          expanded={expanded}
          onToggle={onToggle}
        />
      );
    case "note":
      return (
        <SessionNoteRow step={step} expanded={expanded} onToggle={onToggle} />
      );
    case "image":
      return (
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "gap": 8, "paddingLeft": 6, "paddingRight": 6, "paddingTop": 6, "paddingBottom": 6})}/* </FILEBOX_SPECIFIC_CODE> */>
          <GlyphCell glyph="▣" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 24, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */ />
          <SessionImage
            image={step.image}
            variant="result"
            alt={step.image.alt || rt("image.alt", { index: 1 })}
          />
        </div>
      );
    case "event":
      return (
        <SessionEventRow block={step.block} body={step.body} variant="inline" />
      );
  }
});
