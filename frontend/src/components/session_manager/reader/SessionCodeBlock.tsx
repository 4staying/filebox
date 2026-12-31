// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionCodeBlock.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useCallback, type ReactNode } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "../i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { copyText } from "../compat/clipboard";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { toast } from "../compat/toast";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE> Removed unused cn import after inline style conversion. </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { highlightText } from "../utils";

/** 行内 `code` 与代码块共用的边框与底色，保证两处观感一致 */
export const SESSION_CODE_SURFACE = /* <FILEBOX_SPECIFIC_CODE> */({"borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.bgSubtle}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

/** 行内代码样式（Markdown 正文与纯文本提问共用） */
export const SESSION_INLINE_CODE_CLASS: CSSProperties = {
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: c.border,
  background: c.bgSubtle,
  borderRadius: "4px",
  paddingLeft: "4px",
  paddingRight: "4px",
  paddingTop: 1,
  paddingBottom: 1,
  fontFamily: font.mono,
  fontSize: "0.92em",
  color: c.text,
};

export interface SessionCodeBlockProps {
  /** 代码原文（不含围栏） */
  code: string;
  /** 围栏上的语言标记；为空时标签显示 `text` */
  language?: string;
  /** 搜索词：命中部分用 `<mark>` 高亮 */
  searchQuery?: string;
  /** 自定义复制行为；不传时写入剪贴板并弹 toast */
  onCopy?: (code: string) => void;
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}

/**
 * 会话阅读页的代码块：顶栏显示语言标签与复制按钮，正文横向滚动。
 * Markdown 渲染、纯文本提问里的围栏代码、步骤详情都用它。
 */
export const SessionCodeBlock = memo(function SessionCodeBlock({
  code,
  language,
  searchQuery,
  onCopy,
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: SessionCodeBlockProps) {
  const { t } = useTranslation();
  const label = language?.trim() || "text";

  const handleCopy = useCallback(async () => {
    if (onCopy) {
      onCopy(code);
      return;
    }
    try {
      await copyText(code);
      toast.success(
        t("sessionManager.codeCopied", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Code copied" /* </FILEBOX_SPECIFIC_CODE> */ }),
      );
    } catch {
      toast.error(t("common.error", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Error" /* </FILEBOX_SPECIFIC_CODE> */ }));
    }
  }, [code, onCopy, t]);

  let body: ReactNode = code;
  if (searchQuery) body = highlightText(code, searchQuery);

  return (
    <div
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"marginTop": 8, "marginBottom": 8, "maxWidth": '100%', "overflow": 'hidden', "borderRadius": "8px"}), ...((SESSION_CODE_SURFACE)), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": "30px", "alignItems": 'center', "justifyContent": 'space-between', "borderBottomWidth": 1, "borderBottomStyle": 'solid', "borderColor": c.border, "paddingInlineEnd": 4, "paddingInlineStart": 12})}/* </FILEBOX_SPECIFIC_CODE> */>
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontFamily": font.mono, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
          {label}
        </span>
        <button
          type="button"
          aria-label={t("sessionManager.copyCode", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy code" /* </FILEBOX_SPECIFIC_CODE> */,
          })}
          onClick={() => void handleCopy()}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 24, "flexShrink": 0, "borderRadius": radius.sm, "paddingLeft": 8, "paddingRight": 8, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {t("sessionManager.copyShort", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy" /* </FILEBOX_SPECIFIC_CODE> */ })}
        </button>
      </div>
      <div
        tabIndex={0}
        role="region"
        aria-label={t("sessionManager.codeRegion", {
          defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{lang}} code" /* </FILEBOX_SPECIFIC_CODE> */,
          lang: label,
        })}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"overflowX": 'auto', "paddingLeft": 12, "paddingRight": 12, "paddingTop": 8, "paddingBottom": 8, "outline": 'none'})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <pre /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "whiteSpace": 'pre', "fontFamily": font.mono, "fontSize": 12, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
          <code data-language={language || undefined}>{body}</code>
        </pre>
      </div>
    </div>
  );
});
