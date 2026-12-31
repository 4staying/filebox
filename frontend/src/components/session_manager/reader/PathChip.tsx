// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/PathChip.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted @tauri-apps/api/core invoke import (desktop reveal_session_path removed).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { FileText } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { memo, useCallback, type ReactNode } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "../i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE> Removed unused HoverTip import after Finder button removal. </FILEBOX_SPECIFIC_CODE>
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
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../compat/utils (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { highlightText } from "../utils";

const MAX_DISPLAY_LENGTH = 48;

/** 把 `file://` URL 转成本地路径；不是 file URL 时原样返回 */
export const fileUrlToPath = (value: string) => {
  if (!/^file:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    const pathname = decodeURIComponent(url.pathname);
    // file:///C:/foo → /C:/foo，去掉盘符前多余的斜杠
    const local = /^\/[A-Za-z]:[\\/]/.test(pathname)
      ? pathname.slice(1)
      : pathname;
    return url.host ? `//${url.host}${local}` : local;
  } catch {
    return value.replace(/^file:\/\//i, "");
  }
};

/**
 * 缩短显示用路径：位于 projectDir 下时显示相对路径，位于用户目录下时
 * 换成 `~`，仍然过长则只保留最后三段。
 */
export const shortenPath = (path: string, projectDir?: string) => {
  const normalized = path.replace(/\\/g, "/");
  let display = normalized;

  const root = projectDir?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (root && normalized.startsWith(`${root}/`)) {
    display = normalized.slice(root.length + 1);
  } else {
    const home =
      /^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)\//.exec(
        normalized,
      );
    if (home) display = `~/${normalized.slice(home[0].length)}`;
  }

  if (display.length <= MAX_DISPLAY_LENGTH) return display;
  const segments = display.split("/").filter(Boolean);
  return segments.length > 3 ? `…/${segments.slice(-3).join("/")}` : display;
};

export interface PathChipProps {
  /** 本地绝对路径（`file://` URL 也可，会自动转换） */
  path: string;
  /** 会话所在项目目录，用来把路径显示成相对路径 */
  projectDir?: string;
  /** 自定义显示内容；不传时显示缩短后的路径 */
  label?: ReactNode;
  searchQuery?: string;
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}

/**
 * 本地路径胶囊：显示缩短后的路径，悬停看全路径，点击复制，旁边的按钮在
 * Finder 中显示。不做任何文件读取。
 */
export const PathChip = memo(function PathChip({
  path,
  projectDir,
  label,
  searchQuery,
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: PathChipProps) {
  const { t } = useTranslation();
  const localPath = fileUrlToPath(path);
  const display = shortenPath(localPath, projectDir);

  const handleCopy = useCallback(async () => {
    try {
      await copyText(localPath);
      toast.success(
        t("sessionManager.pathCopied", {
          defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copied {{path}}" /* </FILEBOX_SPECIFIC_CODE> */,
          path: localPath,
        }),
      );
    } catch {
      toast.error(t("common.error", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Error" /* </FILEBOX_SPECIFIC_CODE> */ }));
    }
  }, [localPath, t]);

  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted handleReveal (Tauri reveal_session_path / Finder bridge); remote browsers only copy paths here.
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

  const copyLabel = t("sessionManager.reader.path.copy", {
    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy path" /* </FILEBOX_SPECIFIC_CODE> */,
  });
  // <FILEBOX_SPECIFIC_CODE> Deleted revealLabel (Finder reveal tooltip). </FILEBOX_SPECIFIC_CODE>

  return (
    <span
      data-path-chip=""
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'inline-flex', "maxWidth": '100%', "alignItems": 'center', "borderRadius": radius.sm, "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.bgSubtle, "verticalAlign": 'baseline', "fontSize": 12, "color": c.text}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      <button
        type="button"
        title={localPath}
        aria-label={`${copyLabel}: ${localPath}`}
        onClick={() => void handleCopy()}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "minWidth": 0, "alignItems": 'center', "gap": 4, "borderStartStartRadius": radius.sm, "borderEndStartRadius": radius.sm, "paddingTop": 1, "paddingBottom": 1, "paddingInlineEnd": 4, "paddingInlineStart": 6, "fontFamily": font.mono})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <FileText aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": 12, "height": 12, "flexShrink": 0, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */ />
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
          {label ??
            (searchQuery ? highlightText(display, searchQuery) : display)}
        </span>
      </button>
      {/* <FILEBOX_SPECIFIC_CODE> Deleted Finder reveal button (revealLabel + FolderOpen button). </FILEBOX_SPECIFIC_CODE> */}
    </span>
  );
});
