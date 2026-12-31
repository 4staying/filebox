// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionChapterRow.tsx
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
import { Bookmark } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

import { highlightText } from "../utils";
import { useReaderContext } from "./context";
import { useReaderT } from "./i18n";
import type { TurnChapter } from "./turns";

export interface SessionChapterRowProps {
  chapter: TurnChapter;
}

/**
 * 章节行：Claude Code desktop 里模型用 `mark_chapter` 打的导航点。
 * 像小标题一样横在时间线里，不能展开；摘要跟在标题后面，放不下就截断。
 */
export const SessionChapterRow = memo(function SessionChapterRow({
  chapter,
}: SessionChapterRowProps) {
  const rt = useReaderT();
  const { searchQuery } = useReaderContext();
  const mark = (text: string) =>
    searchQuery ? highlightText(text, searchQuery) : text;

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "alignItems": 'center', "gap": 8, "borderBottomWidth": 1, "borderBottomStyle": 'solid', "borderColor": c.border, "paddingLeft": 6, "paddingRight": 6, "paddingBottom": 6, "paddingTop": 10})}/* </FILEBOX_SPECIFIC_CODE> */>
      <Bookmark
        aria-hidden
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14, "flexShrink": 0, "color": 'var(--reader-accent)'})}/* </FILEBOX_SPECIFIC_CODE> */
        strokeWidth={2}
      />
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("chapter")}：</span>
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flexShrink": 1, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 13, "fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
        {mark(chapter.title)}
      </span>
      {chapter.summary && (
        <span
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%', "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
          title={chapter.summary}
        >
          {mark(chapter.summary)}
        </span>
      )}
    </div>
  );
});
