// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionStepDetails.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useMemo, useState, type ReactNode } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { ChevronRight } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useBlockContent } from "../query/sessions";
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
import type { ContentRef, ToolCallBlock, ToolStatus } from "../types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { highlightText } from "../utils";
import type { AgentReaderStyle } from "./agentStyles";
import { useReaderContext } from "./context";
import { useReaderT } from "./i18n";
import { PathChip } from "./PathChip";
import { SessionCodeBlock } from "./SessionCodeBlock";
import { buildInputDiff, SessionDiff } from "./SessionDiff";
import { SessionImageGrid } from "./SessionImage";
import { isFailureStatus, shortenPath } from "./toolSummary";
import type { ToolStep } from "./turns";

const linkButton =
  /* <FILEBOX_SPECIFIC_CODE> */({"borderRadius": "2px", "fontSize": 12, "color": c.textSecondary, "textDecoration": 'underline'}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

/** 状态色：Gemini 的框线、Pi 的竖条用 */
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
export const STATUS_BORDER: Record<ToolStatus, CSSProperties> = {
  success: { borderColor: c.success },
  error: { borderColor: c.danger },
  interrupted: { borderColor: c.warning },
  pending: { borderColor: c.border },
  unknown: { borderColor: c.border },
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

/** 同上，只给起始边（Gemini 的框线左侧加粗着色）；Tailwind 需要完整类名字面量 */
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
const STATUS_BORDER_START: Record<ToolStatus, CSSProperties> = {
  success: { borderInlineStartColor: c.success },
  error: { borderInlineStartColor: c.danger },
  interrupted: { borderInlineStartColor: c.warning },
  pending: { borderInlineStartColor: c.border },
  unknown: { borderInlineStartColor: c.border },
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// ─── 可按需取全文的文本块 ─────────────────────────────────────────────────

export interface BlockTextProps {
  /** 预览文本（后端已截断到 12 行 / 1200 字） */
  preview: string;
  /** 全文行数；缺省按预览计 */
  lineCount?: number;
  /** 预览之后还有内容，需要按 full 取全文 */
  truncated: boolean;
  full?: ContentRef;
  /** 折叠时显示的行数 */
  previewLines: number;
  variant: "output" | "params" | "thinking" | "plain";
  /** 自定义全文展示（参数 JSON 美化等） */
  format?: (text: string) => string;
  /** 失败输出用正文色，其余次级色 */
  emphasis?: boolean;
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
const VARIANT_CLASS: Record<string, CSSProperties> = {
  output: { whiteSpace: "pre", borderRadius: "8px", background: c.bgSubtle, padding: "8px 12px", fontFamily: font.mono, fontSize: "12px" },
  params: { whiteSpace: "pre", borderRadius: "8px", background: c.bgSubtle, padding: "8px 12px", fontFamily: font.mono, fontSize: "12px" },
  thinking: { whiteSpace: "pre-wrap", overflowWrap: "break-word", fontSize: "12px", fontStyle: "italic" },
  plain: { whiteSpace: "pre-wrap", overflowWrap: "break-word", fontSize: "12px" },
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

/**
 * 输出 / 参数 / 思考的文本块：默认显示前 N 行，「显示全部」时预览已完整就直接展开，
 * 否则按 ContentRef 取全文（512K 一页，「加载更多」；累计超过 2MB 提示复制源文件路径）。
 */
export const BlockText = memo(function BlockText({
  preview,
  lineCount,
  truncated,
  full,
  previewLines,
  variant,
  format,
  emphasis,
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: BlockTextProps) {
  const rt = useReaderT();
  const { providerId, sourcePath, searchQuery, onCopy } = useReaderContext();
  const [showAll, setShowAll] = useState(false);
  const needsFetch = truncated && Boolean(full);
  const content = useBlockContent(providerId, sourcePath, full, {
    enabled: showAll && needsFetch,
  });

  const previewRows = useMemo(() => preview.split("\n"), [preview]);
  const totalLines = Math.max(lineCount ?? 0, previewRows.length);
  const fullText = showAll && needsFetch && content.text ? content.text : null;
  let shown: string;
  if (fullText !== null) {
    shown = fullText;
  } else if (showAll) {
    shown = preview;
  } else {
    shown = previewRows.slice(0, previewLines).join("\n");
  }
  if (format) shown = format(shown);
  const hiddenLines = showAll
    ? 0
    : totalLines - Math.min(previewLines, previewRows.length);
  const canExpand = hiddenLines > 0 || (truncated && Boolean(full));

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"minWidth": 0}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */>
      <pre
        tabIndex={variant === "thinking" || variant === "plain" ? undefined : 0}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"margin": 0, "maxHeight": "480px", "overflow": 'auto', "outline": 'none'}), ...((VARIANT_CLASS[variant])), ...((emphasis ? {"color": c.text} : {"color": c.textSecondary}))})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {searchQuery ? highlightText(shown, searchQuery) : shown}
        {!showAll && hiddenLines <= 0 && truncated && "…"}
      </pre>
      {(canExpand || showAll) && (
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 4, "display": 'flex', "flexWrap": 'wrap', "alignItems": 'center', "columnGap": 8, "rowGap": 4, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
          {!showAll && hiddenLines > 0 && (
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontVariantNumeric": 'tabular-nums'})}/* </FILEBOX_SPECIFIC_CODE> */>
              …{rt("moreLines", { count: hiddenLines })}
            </span>
          )}
          {!showAll && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((linkButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {rt("showAll")}
            </button>
          )}
          {showAll && needsFetch && content.isLoading && (
            <span role="status">{rt("loading")}</span>
          )}
          {showAll && needsFetch && Boolean(content.error) && (
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.danger})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("loadFailed")}</span>
          )}
          {showAll && content.hasMore && (
            <button
              type="button"
              disabled={content.isFetchingMore}
              onClick={content.loadMore}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((linkButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {rt("loadMore")}
            </button>
          )}
          {showAll && content.tooLarge && (
            <>
              <span>{rt("tooLarge")}</span>
              {sourcePath && (
                <button
                  type="button"
                  onClick={() =>
                    onCopy(
                      sourcePath,
                      rt("sessionManager.sourcePathCopied", {
                        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Source file path copied" /* </FILEBOX_SPECIFIC_CODE> */,
                      }),
                    )
                  }
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((linkButton))}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  {rt("sessionManager.copySourcePath", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy source file path" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </button>
              )}
            </>
          )}
          {showAll && (
            <button
              type="button"
              onClick={() => setShowAll(false)}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((linkButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {rt("collapseContent")}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

// ─── 参数 ─────────────────────────────────────────────────────────────────

const prettyJson = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};

/** 从完整的参数 JSON 里取 shell 命令全文（多行命令的标题只有首行） */
const fullCommand = (call: ToolCallBlock) => {
  if (call.inputPreview.length < call.inputTotalLen) return null;
  try {
    const input = JSON.parse(call.inputPreview) as Record<string, unknown>;
    for (const key of ["command", "cmd", "script", "CommandLine"]) {
      const value = input[key];
      if (typeof value === "string") return value;
      if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
        return value.join(" ");
      }
    }
  } catch {
    // 不是 JSON（Codex exec 的 JS 源码等）：没有可取的命令
  }
  return null;
};

const Section = ({
  label,
  children,
  collapsible,
  defaultOpen = true,
}: {
  label: string;
  children: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
}) => {
  const [open, setOpen] = useState(defaultOpen);
  if (!collapsible) {
    return (
      <section /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
        <h4 /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginBottom": 4, "fontSize": 12, "fontWeight": 500, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>{label}</h4>
        {children}
      </section>
    );
  }
  return (
    <section /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineStart": -4, "marginBottom": 4, "display": 'inline-flex', "height": 24, "alignItems": 'center', "gap": 2, "borderRadius": radius.sm, "paddingInlineEnd": 6, "paddingInlineStart": 2, "fontSize": 12, "fontWeight": 500, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <ChevronRight
          aria-hidden
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 14, "width": 14}), ...((open ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
        />
        {label}
      </button>
      {open && children}
    </section>
  );
};

// ─── 改动 ─────────────────────────────────────────────────────────────────

const DiffFromRef = ({
  diffRef,
  formatPath,
}: {
  diffRef: ContentRef;
  formatPath: (path: string) => string;
}) => {
  const rt = useReaderT();
  const { providerId, sourcePath, searchQuery } = useReaderContext();
  const content = useBlockContent(providerId, sourcePath, diffRef);
  if (content.isLoading) {
    return (
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 64, "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.bgSubtle})}/* </FILEBOX_SPECIFIC_CODE> */ />
    );
  }
  if (content.error || !content.text) {
    return <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("loadFailed")}</p>;
  }
  return (
    <SessionDiff
      text={content.text}
      searchQuery={searchQuery}
      formatPath={formatPath}
    />
  );
};

const DiffSection = ({ call }: { call: ToolCallBlock }) => {
  const rt = useReaderT();
  const { projectDir, searchQuery } = useReaderContext();
  const formatPath = (path: string) => shortenPath(path, projectDir);
  const diff = call.diff;
  const inputDiff = useMemo(
    () => (diff?.full ? null : buildInputDiff(call)),
    [call, diff?.full],
  );
  const hasFileList = Boolean(diff && diff.files.length > 1);
  if (!hasFileList && !diff?.full && !inputDiff) return null;

  return (
    <Section label={rt("diff")}>
      {hasFileList && diff && (
        <ul /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginBottom": 6, "listStyle": 'none', "rowGap": 2, "padding": 0, "fontFamily": font.mono, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
          {diff.files.map((file) => (
            <li key={file.path} /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "alignItems": 'center', "gap": 6})}/* </FILEBOX_SPECIFIC_CODE> */>
              <span aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                └
              </span>
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{formatPath(file.path)}</span>
              {file.added + file.removed > 0 && (
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0, "fontVariantNumeric": 'tabular-nums'})}/* </FILEBOX_SPECIFIC_CODE> */>
                  (<span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.success})}/* </FILEBOX_SPECIFIC_CODE> */>+{file.added}</span>{" "}
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.danger})}/* </FILEBOX_SPECIFIC_CODE> */>−{file.removed}</span>)
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {diff?.full ? (
        <DiffFromRef diffRef={diff.full} formatPath={formatPath} />
      ) : inputDiff ? (
        <SessionDiff
          text={inputDiff}
          searchQuery={searchQuery}
          formatPath={formatPath}
        />
      ) : null}
    </Section>
  );
};

// ─── 详情 ─────────────────────────────────────────────────────────────────

export interface SessionStepDetailsProps {
  step: ToolStep;
  style: AgentReaderStyle;
  /** 输出预览行数（失败自动展开 6，其余 12） */
  previewLines: number;
  id: string;
  label: string;
}

/**
 * 步骤展开区（规则 6、7）：参数（失败时展开，成功时折叠在「参数」下；shell 显示完整命令）、
 * 改动、输出预览 + 显示全部、结果图片、落盘路径。结果引出符随风格：tree / box / none。
 */
export const SessionStepDetails = memo(function SessionStepDetails({
  step,
  style,
  previewLines,
  id,
  label,
}: SessionStepDetailsProps) {
  const rt = useReaderT();
  const { projectDir } = useReaderContext();
  const { call, result, status } = step;
  const failure = isFailureStatus(status);

  const command = call?.kind === "shell" ? fullCommand(call) : null;
  const hasCommand = Boolean(command && command.trim() !== "");
  const showCommand = Boolean(
    hasCommand && command!.trim() !== call?.title.trim(),
  );
  // shell 一般直接显示完整命令；参数超过预览上限或不含命令字段（如 manage_task）时给出「参数」区
  const shellTruncated =
    call?.kind === "shell" && call.inputPreview.length < call.inputTotalLen;
  const hasParams =
    Boolean(call) &&
    call!.inputPreview.trim() !== "" &&
    (call!.kind !== "shell" || !hasCommand || shellTruncated);

  const output = result && (result.preview || result.totalLen > 0) && (
    <BlockText
      preview={result.preview}
      lineCount={result.lineCount}
      truncated={result.truncated}
      full={result.full}
      previewLines={previewLines}
      variant="output"
      emphasis={failure}
    />
  );

  const framed =
    style.resultFrame === "tree" && output ? (
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "gap": 6})}/* </FILEBOX_SPECIFIC_CODE> */>
        <span
          aria-hidden
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": 16, "flexShrink": 0, "userSelect": 'none', "paddingTop": 6, "textAlign": 'center', "fontFamily": font.mono, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {style.resultConnector}
        </span>
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%'})}/* </FILEBOX_SPECIFIC_CODE> */>{output}</div>
      </div>
    ) : (
      output
    );

  return (
    <div
      id={id}
      role="region"
      aria-label={label}
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"minWidth": 0, "rowGap": 8, "paddingBottom": 8, "paddingTop": 2}), ...((style.resultFrame === "box" ? {...({"marginInlineStart": 24, "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderInlineStartWidth": 2, "borderInlineStartStyle": 'solid', "borderColor": c.border, "padding": 10}), ...((STATUS_BORDER_START[status]))} : (style.resultFrame === "none" ? {...({"marginInlineStart": 24, "borderInlineStartWidth": 2, "borderInlineStartStyle": 'solid', "paddingInlineStart": 12}), ...((STATUS_BORDER[status]))} : {"paddingInlineStart": 24})))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {showCommand && command && (
        <SessionCodeBlock code={command} language="sh" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 0, "marginBottom": 0})}/* </FILEBOX_SPECIFIC_CODE> */ />
      )}
      {hasParams && call && (
        <Section
          label={rt("params")}
          collapsible
          defaultOpen={failure || !result || shellTruncated}
        >
          <BlockText
            preview={call.inputPreview}
            truncated={call.inputPreview.length < call.inputTotalLen}
            full={call.inputFull}
            previewLines={24}
            variant="params"
            format={prettyJson}
          />
        </Section>
      )}
      {call && <DiffSection call={call} />}
      {framed}
      {result?.images && result.images.length > 0 && (
        <SessionImageGrid
          images={result.images}
          variant="result"
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingInlineStart": 24})}/* </FILEBOX_SPECIFIC_CODE> */
        />
      )}
      {result?.savedPath && (
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "alignItems": 'center', "gap": 6, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
          <span>{rt("output")}</span>
          <PathChip path={result.savedPath} projectDir={projectDir} />
        </div>
      )}
    </div>
  );
});
