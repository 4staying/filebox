// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/SessionDialogs.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
// <FILEBOX_SPECIFIC_CODE>
import { c, font, radius } from "../../theme";
import { mergeStyles } from "./styleUtils";
import { useTranslation } from "./i18n";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";
import { AppGlyph, APP_DISPLAY_NAME } from "./compat/AppGlyph";
// </FILEBOX_SPECIFIC_CODE>
import {
  // <FILEBOX_SPECIFIC_CODE> Deleted formatSessionTitle and isSessionAppId imports. // </FILEBOX_SPECIFIC_CODE>
  SESSION_APP_IDS,
  SESSION_SOURCE_PATHS,
  // <FILEBOX_SPECIFIC_CODE> Deleted SessionAppId import. // </FILEBOX_SPECIFIC_CODE>
} from "./utils";

const dialogClass =
  /* <FILEBOX_SPECIFIC_CODE> */({"maxWidth": "480px", "gap": 16, "borderRadius": radius.lg, "borderColor": c.border, "background": c.surface, "padding": 24}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

// <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): SessionDeleteDialog props, provider consequences and confirmation modal. // </FILEBOX_SPECIFIC_CODE>

interface SessionSourcesDialogProps {
  open: boolean;
  onClose: () => void;
}

/** 「会话记录在哪里」：列出 18 个来源的默认位置。 */
export function SessionSourcesDialog({
  open,
  onClose,
}: SessionSourcesDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {open && (
        <DialogContent
          zIndex="alert"
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...(((dialogClass))), ...({"maxWidth": "560px"})})}/* </FILEBOX_SPECIFIC_CODE> */
          onInteractOutside={() => onClose()}
        >
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "flexDirection": 'column', "gap": 6})}/* </FILEBOX_SPECIFIC_CODE> */>
            <DialogTitle /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 14, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.whereTitle", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Where sessions are stored" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </DialogTitle>
            <DialogDescription /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 13, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.whereLead", {
                defaultValue:
                  /* <FILEBOX_SPECIFIC_CODE> */ "CC Switch reads sessions from these locations. Claude Desktop has no session records of its own." /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </DialogDescription>
          </div>
          <ul /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "display": 'flex', "minHeight": 0, "flex": '1 1 auto', "listStyle": 'none', "flexDirection": 'column', "gap": 8, "overflowY": 'auto', "padding": 0, "paddingRight": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
            {SESSION_APP_IDS.map((app) => (
              <li key={app} /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "alignItems": 'flex-start', "gap": 10, "fontSize": 13})}/* </FILEBOX_SPECIFIC_CODE> */>
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 20, "width": 16, "flexShrink": 0, "alignItems": 'center'})}/* </FILEBOX_SPECIFIC_CODE> */>
                  <AppGlyph app={app} size={14} badgeClassName="bg-surface" />
                </span>
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": "120px", "flexShrink": 0, "whiteSpace": 'nowrap', "fontWeight": 500, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
                  {APP_DISPLAY_NAME[app]}
                </span>
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "flex": '1 1 0%', "flexWrap": 'wrap', "columnGap": 12})}/* </FILEBOX_SPECIFIC_CODE> */>
                  {SESSION_SOURCE_PATHS[app].map((path) => (
                    <code
                      key={path}
                      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontFamily": font.mono, "fontSize": 12, "color": c.textSecondary, "overflowWrap": 'anywhere'})}/* </FILEBOX_SPECIFIC_CODE> */
                    >
                      {path}
                    </code>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "flexShrink": 0, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
            {t("sessionManager.whereNote", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Apps with a custom config directory in Settings are read from that directory." /* </FILEBOX_SPECIFIC_CODE> */,
            })}
          </p>
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "justifyContent": 'flex-end'})}/* </FILEBOX_SPECIFIC_CODE> */>
            <Button
              variant="neutral"
              size="regular"
              autoFocus
              onClick={onClose}
            >
              {t("common.close", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Close" /* </FILEBOX_SPECIFIC_CODE> */ })}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
