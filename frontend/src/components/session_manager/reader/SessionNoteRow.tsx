// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionNoteRow.tsx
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
import { GlyphCell } from "./rowStyles";
import { SessionMarkdown } from "./SessionMarkdown";
import type { NoteStep } from "./turns";

/** 超过 3 行或 240 字才折叠（规则 10） */
const isLongNote = (text: string) =>
  text.length > 240 || text.split("\n").length > 3;

export interface SessionNoteRowProps {
  step: NoteStep;
  expanded: boolean;
  onToggle: (id: string, expanded: boolean) => void;
}

/** 过程中的助手说明：小字次级色 Markdown，默认前 3 行，点开全文 */
export const SessionNoteRow = memo(function SessionNoteRow({
  step,
  expanded,
  onToggle,
}: SessionNoteRowProps) {
  const rt = useReaderT();
  const { projectDir, searchQuery } = useReaderContext();
  const long = isLongNote(step.text);
  const clamped = long && !expanded;
  const regionId = `reader-note-${step.id}`;

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "gap": 8, "paddingLeft": 6, "paddingRight": 6, "paddingTop": 6, "paddingBottom": 6})}/* </FILEBOX_SPECIFIC_CODE> */>
      <GlyphCell glyph="◦" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": "18px", "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */ />
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%'})}/* </FILEBOX_SPECIFIC_CODE> */>
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{rt("note")}：</span>
        <div
          id={regionId}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'relative'}), ...((clamped ? {"maxHeight": "54px", "overflow": 'hidden'} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <SessionMarkdown
            content={step.text}
            variant="note"
            searchQuery={searchQuery}
            projectDir={projectDir}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
          />
        </div>
        {long && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={regionId}
            onClick={() => onToggle(step.id, expanded)}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 2, "borderRadius": "2px", "fontSize": 12, "color": c.textMuted, "textDecoration": 'underline'})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            {expanded ? rt("collapseContent") : rt("noteExpand")}
          </button>
        )}
      </div>
    </div>
  );
});
