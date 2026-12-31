// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionQuestion.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useState } from "react";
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
import { formatMessageTime } from "../utils";
import { useReaderContext } from "./context";
import { useReaderT } from "./i18n";
import {
  createCollapsedMarkdownPreview,
  SessionPlainText,
} from "./SessionMarkdown";
import { SessionImageGrid } from "./SessionImage";
import type { TurnQuestion } from "./turns";

/** 超过 3000 字折叠到 1500 字（§6.4 提问 / 规则 11） */
export const COLLAPSE_THRESHOLD = 3000;
export const COLLAPSED_LENGTH = 1500;

export const formatCharCount = (count: number) =>
  count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);

export const rowIconButton =
  /* <FILEBOX_SPECIFIC_CODE> */({"display": 'inline-flex', "height": 24, "width": 24, "flexShrink": 0, "alignItems": 'center', "justifyContent": 'center', "borderRadius": radius.sm, "color": c.textMuted}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

/** 长内容的「展开完整内容 / 收起」 */
export const CollapseToggle = ({
  expanded,
  total,
  onToggle,
}: {
  expanded: boolean;
  total: number;
  onToggle: () => void;
}) => {
  const rt = useReaderT();
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 6, "display": 'inline-flex', "alignItems": 'center', "gap": 4, "borderRadius": "2px", "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {expanded ? (
        rt("collapseContent")
      ) : (
        <>
          {rt("expandContent")}
          <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
            ({formatCharCount(total)})
          </span>
        </>
      )}
    </button>
  );
};

export interface SessionQuestionProps {
  question: TurnQuestion;
  /** 查找命中：长提问自动展开 */
  forceExpanded: boolean;
}

/**
 * 提问气泡：靠右显示（左右对话布局），时间和复制按钮在气泡外上方；气泡只放正文，
 * 底色是 Agent 主题色的浅色，右上角收小做出尖角。纯文本 + 围栏代码（决策 D7）、贴图缩略图。
 */
export const SessionQuestion = memo(function SessionQuestion({
  question,
  forceExpanded,
}: SessionQuestionProps) {
  const { t } = useTranslation();
  const { searchQuery, onCopy } = useReaderContext();
  const [expanded, setExpanded] = useState(false);
  const text = question.text;
  const long = text.length > COLLAPSE_THRESHOLD;
  const open = expanded || forceExpanded;
  const shown =
    long && !open
      ? createCollapsedMarkdownPreview(text, COLLAPSED_LENGTH)
      : text;

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "flexDirection": 'column', "alignItems": 'flex-end', "gap": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
      {/* 时间与复制放在气泡外：气泡里只放正文；靠右本身就表示「你」，读屏另给文字 */}
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 20, "alignItems": 'center', "gap": 4, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
          {t("sessionManager.you", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "You" /* </FILEBOX_SPECIFIC_CODE> */ })}
        </span>
        <HoverTip
          content={t("sessionManager.copyShort", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy" /* </FILEBOX_SPECIFIC_CODE> */ })}
        >
          <button
            type="button"
            aria-label={t("sessionManager.copyQuestion", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy this prompt" /* </FILEBOX_SPECIFIC_CODE> */,
            })}
            onClick={() =>
              onCopy(
                text,
                t("sessionManager.messageCopied", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Message copied" /* </FILEBOX_SPECIFIC_CODE> */,
                }),
              )
            }
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((rowIconButton)), ...({"height": 20, "width": 20})})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            <Copy aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
          </button>
        </HoverTip>
        {question.ts ? (
          <time
            dateTime={new Date(question.ts).toISOString()}
            title={new Date(question.ts).toLocaleString("en-US")}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontVariantNumeric": 'tabular-nums'})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            {formatMessageTime(question.ts)}
          </time>
        ) : null}
      </div>
      <div
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "maxWidth": '100%', "borderRadius": "16px", "borderTopRightRadius": '4px', "paddingLeft": 14, "paddingRight": 14, "paddingTop": 8, "paddingBottom": 8, "color": c.text}, {
          // Agent 主题色铺一层浅色：深浅两套下都和左侧无底色的 Agent 输出区分开
          background:
            "color-mix(in srgb, var(--reader-accent) 14%, var(--bg-subtle))",
        })}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {text && <SessionPlainText content={shown} searchQuery={searchQuery} />}
        {long && !forceExpanded && (
          <CollapseToggle
            expanded={expanded}
            total={text.length}
            onToggle={() => setExpanded((value) => !value)}
          />
        )}
        <SessionImageGrid
          images={question.images}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((text ? {"marginTop": 8} : {}))}/* </FILEBOX_SPECIFIC_CODE> */
        />
      </div>
    </div>
  );
});
