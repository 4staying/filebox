// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/SessionDialogs.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font, radius } from "../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "./styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "./i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Button } from "./ui/button";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { AppGlyph, APP_DISPLAY_NAME } from "./compat/AppGlyph";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { SessionMeta } from "./types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import {
  formatSessionTitle,
  isSessionAppId,
  SESSION_APP_IDS,
  SESSION_SOURCE_PATHS,
  type SessionAppId,
} from "./utils";

const dialogClass =
  /* <FILEBOX_SPECIFIC_CODE> */({"maxWidth": "480px", "gap": 16, "borderRadius": radius.lg, "borderColor": c.border, "background": c.surface, "padding": 24}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

interface SessionDeleteDialogProps {
  targets: SessionMeta[] | null;
  archiveSelection?: { status: string; query: string; hiddenCount: number };
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 删除确认：按应用写清删了什么、没删什么。会话删除不经过废纸篓，不给撤销。 */
export function SessionDeleteDialog({
  targets,
  archiveSelection,
  pending,
  onConfirm,
  onCancel,
}: SessionDeleteDialogProps) {
  const { t } = useTranslation();
  const list = targets ?? [];
  const single = list.length === 1;

  const perApp = new Map<string, number>();
  list.forEach((session) =>
    perApp.set(session.providerId, (perApp.get(session.providerId) ?? 0) + 1),
  );
  const apps = [
    ...SESSION_APP_IDS.filter((app) => perApp.has(app)),
    ...Array.from(perApp.keys()).filter((app) => !isSessionAppId(app)),
  ];

  // 只有删除范围和「删一个会话文件」不一样的应用才单独说明；
  // 其余应用的后果就是上方那句「永久删除」，不再逐行重复
  const consequence = (app: string) => {
    switch (app) {
      case "claude":
        return t("sessionManager.consequenceClaude", {
          defaultValue:
            /* <FILEBOX_SPECIFIC_CODE> */ "Deletes the session file and its same-named folder. Claude Code’s Agents panel may still list it." /* </FILEBOX_SPECIFIC_CODE> */,
        });
      case "codex":
        return t("sessionManager.consequenceCodex", {
          defaultValue:
            /* <FILEBOX_SPECIFIC_CODE> */ "Deletes only this session file. The Codex desktop app may still list it and say it can’t be continued." /* </FILEBOX_SPECIFIC_CODE> */,
        });
      case "grokbuild":
        return t("sessionManager.consequenceGrok", {
          defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Deletes this session’s entire folder." /* </FILEBOX_SPECIFIC_CODE> */,
        });
      default:
        return null;
    }
  };

  return (
    <Dialog
      open={list.length > 0}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      {list.length > 0 && (
        <DialogContent
          role="alertdialog"
          zIndex="alert"
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((dialogClass))}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "flexDirection": 'column', "gap": 6})}/* </FILEBOX_SPECIFIC_CODE> */>
            <DialogTitle /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 14, "color": c.text, "overflowWrap": 'anywhere'})}/* </FILEBOX_SPECIFIC_CODE> */>
              {single
                ? t("sessionManager.deleteOneTitle", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete session “{{title}}”?" /* </FILEBOX_SPECIFIC_CODE> */,
                    title: formatSessionTitle(list[0]),
                  })
                : t("sessionManager.deleteManyTitle", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete {{count}} sessions?" /* </FILEBOX_SPECIFIC_CODE> */,
                    count: list.length,
                  })}
            </DialogTitle>
            <DialogDescription /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 13, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.deleteLead", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "They’ll be permanently deleted from disk, skipping the Trash. This can’t be undone." /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </DialogDescription>
            {archiveSelection && (
              <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "overflowWrap": 'anywhere', "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
                {archiveSelection.status}
                {archiveSelection.query && (
                  <>
                    {" · "}
                    <q>{archiveSelection.query}</q>
                  </>
                )}
                {" · "}
                {t("sessionManager.selectedSessions", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{count}} sessions selected" /* </FILEBOX_SPECIFIC_CODE> */,
                  count: list.length,
                })}
                {archiveSelection.hiddenCount > 0 &&
                  t("sessionManager.hiddenSelected", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ ", {{count}} not in the current results" /* </FILEBOX_SPECIFIC_CODE> */,
                    count: archiveSelection.hiddenCount,
                  })}
              </p>
            )}
          </div>
          <ul /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "display": 'flex', "minHeight": 0, "flex": '1 1 auto', "listStyle": 'none', "flexDirection": 'column', "gap": 10, "overflowY": 'auto', "borderRadius": radius.lg, "background": c.bgSubtle, "paddingLeft": 14, "paddingRight": 14, "paddingTop": 12, "paddingBottom": 12})}/* </FILEBOX_SPECIFIC_CODE> */>
            {apps.map((app) => {
              const name = isSessionAppId(app)
                ? APP_DISPLAY_NAME[app as SessionAppId]
                : app;
              const detail = consequence(app);
              return (
                <li key={app} /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "alignItems": 'flex-start', "gap": 10, "fontSize": 12})}/* </FILEBOX_SPECIFIC_CODE> */>
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": "18px", "width": 16, "flexShrink": 0, "alignItems": 'center'})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {isSessionAppId(app) && (
                      <AppGlyph
                        app={app}
                        size={14}
                        badgeClassName="bg-subtle"
                      />
                    )}
                  </span>
                  <span>
                    <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
                      {single
                        ? name
                        : t("sessionManager.deleteAppCount", {
                            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{app}} ({{count}})" /* </FILEBOX_SPECIFIC_CODE> */,
                            app: name,
                            count: perApp.get(app),
                          })}
                    </span>
                    {detail && <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>：{detail}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "flexWrap": 'wrap', "justifyContent": 'flex-end', "gap": 8, "paddingTop": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
            <Button
              variant="neutral"
              size="regular"
              autoFocus
              disabled={pending}
              onClick={onCancel}
            >
              {t("common.cancel", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Cancel" /* </FILEBOX_SPECIFIC_CODE> */ })}
            </Button>
            <Button
              variant="destructive"
              size="regular"
              disabled={pending}
              onClick={onConfirm}
            >
              {single
                ? t("sessionManager.deleteConfirmAction", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete session" /* </FILEBOX_SPECIFIC_CODE> */,
                  })
                : t("sessionManager.deleteManyAction", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete {{count}} sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                    count: list.length,
                  })}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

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
