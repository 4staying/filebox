// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/SessionItem.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */import { c, font, radius, shadow } from "../../theme";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "./styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { useId, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Copy, Folder, MoreHorizontal } from "./icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "./i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Checkbox } from "./ui/checkbox";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { HoverTip } from "./ui/hover-tip";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { AppGlyph } from "./compat/AppGlyph";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ./compat/utils (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { SessionContentHit, SessionMeta } from "./types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import {
  canDeleteSession,
  nativeDeleteHintKey,
  formatRelativeTime,
  formatSessionTitle,
  formatShortDateTime,
  getBaseName,
  getSessionLastText,
  highlightText,
  highlightTextRanges,
  isArchivedSession,
  isSessionAppId,
} from "./utils";

const rowIconButton =
  /* <FILEBOX_SPECIFIC_CODE> */({"display": 'inline-flex', "height": 28, "width": 28, "alignItems": 'center', "justifyContent": 'center', "borderRadius": radius.sm, "color": c.textSecondary}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

export const sessionMenuItemClass = /* <FILEBOX_SPECIFIC_CODE> */({"height": 32, "borderRadius": radius.sm, "paddingLeft": 10, "paddingRight": 10, "fontSize": 13}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

/** 会话行高；正文命中的第 2、3 条摘录列在行下方，每条一行 */
const SESSION_ROW_HEIGHT = 56;
const EXTRA_SNIPPET_HEIGHT = 20;
const EXTRA_SNIPPETS_PADDING = 6;

const extraSnippetsOf = (
  contentHit: SessionContentHit | undefined,
  selectionMode: boolean,
) => (selectionMode ? [] : (contentHit?.snippets.slice(1) ?? []));

/** 虚拟列表用：与 SessionItem 实际渲染的高度一致 */
export const getSessionRowHeight = (
  contentHit: SessionContentHit | undefined,
  selectionMode: boolean,
) => {
  const extras = extraSnippetsOf(contentHit, selectionMode).length;
  return extras
    ? SESSION_ROW_HEIGHT +
        extras * EXTRA_SNIPPET_HEIGHT +
        EXTRA_SNIPPETS_PADDING
    : SESSION_ROW_HEIGHT;
};

interface SessionItemProps {
  session: SessionMeta;
  /** 选了「全部应用」时行首显示应用图标 */
  showAppIcon: boolean;
  /** 按时间模式在第二行先写项目目录名 */
  showDir: boolean;
  selectionMode: boolean;
  isChecked: boolean;
  searchQuery?: string;
  /** 正文搜索命中：第二行改显示最相关的摘录，其余摘录列在行下方 */
  contentHit?: SessionContentHit;
  /** 点行下方的摘录：打开会话并跳到那条消息 */
  onOpenAt?: (messageIndex: number) => void;
  /** 一键恢复用的终端名；为空表示这个平台不能一键恢复 */
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  bordered: boolean;
  openButtonId: string;
  onOpen: () => void;
  onToggleChecked: (checked: boolean) => void;
  onStartSelect: () => void;
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  onCopyResume: () => void;
  onCopyId: () => void;
  onCopySource: () => void;
  onDelete: () => void;
}

export function SessionItem({
  session,
  showAppIcon,
  showDir,
  selectionMode,
  isChecked,
  searchQuery,
  contentHit,
  onOpenAt,
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  bordered,
  openButtonId,
  onOpen,
  onToggleChecked,
  onStartSelect,
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  onCopyResume,
  onCopyId,
  onCopySource,
  onDelete,
}: SessionItemProps) {
  const { t } = useTranslation();
  const metaId = useId();
  const whyId = useId();
  const checkboxId = useId();
  const [menuOpen, setMenuOpen] = useState(false);

  const title = formatSessionTitle(session);
  const untitled = !session.title && !session.projectDir;
  const lastText = getSessionLastText(session);
  const primarySnippet = contentHit?.snippets[0];
  const snippet = primarySnippet?.text;
  const extraSnippets = extraSnippetsOf(contentHit, selectionMode);
  const archived = isArchivedSession(session);
  const deletable = canDeleteSession(session);
  const blocked = selectionMode && !deletable;
  const hasCommand = Boolean(session.resumeCommand);
  const lastActive = session.lastActiveAt ?? session.createdAt;
  const dirName = session.projectDir
    ? getBaseName(session.projectDir)
    : t("sessionManager.unknownDirectory", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Unknown directory" /* </FILEBOX_SPECIFIC_CODE> */ });
  const hasMeta =
    showDir || Boolean(snippet || lastText) || archived || blocked;
  const appId = isSessionAppId(session.providerId) ? session.providerId : null;

  const tip = [
    title,
    snippet ?? lastText,
    t("sessionManager.rowTimes", {
      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Last active {{last}}, Created {{created}}" /* </FILEBOX_SPECIFIC_CODE> */,
      last: formatShortDateTime(lastActive) || "-",
      created: formatShortDateTime(session.createdAt) || "-",
    }),
  ]
    .filter(Boolean)
    .join("\n");

  const deleteReason = !deletable
    ? t(nativeDeleteHintKey(session) ?? "sessionManager.mcodeDeleteHint", {
        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete it in MiniMax Code" /* </FILEBOX_SPECIFIC_CODE> */,
      })
    : null;

  const row = (
    <div
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'relative', "display": 'flex', "height": 56, "alignItems": 'center', "gap": 10, "background": c.surface, "paddingInlineEnd": 12, "paddingInlineStart": 16}), ...((bordered ? {"borderTopWidth": 1, "borderTopStyle": 'solid', "borderColor": c.border} : {})), ...((menuOpen ? {"background": c.bgSubtle} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {selectionMode ? (
        <>
          <label
            htmlFor={checkboxId}
            title={tip}
            aria-hidden="true"
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'absolute', "top": 0, "right": 0, "bottom": 0, "left": 0}), ...((deletable ? {"cursor": 'pointer'} : {"cursor": 'not-allowed'}))})}/* </FILEBOX_SPECIFIC_CODE> */
          />
          <Checkbox
            id={checkboxId}
            checked={isChecked}
            aria-label={t("sessionManager.selectSessionLabel", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Select {{title}}" /* </FILEBOX_SPECIFIC_CODE> */,
              title,
            })}
            aria-disabled={deletable ? undefined : true}
            aria-describedby={deletable ? undefined : whyId}
            onCheckedChange={(checked) => {
              if (deletable) onToggleChecked(checked);
            }}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'relative', "zIndex": "1"}), ...((!deletable ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
          />
        </>
      ) : (
        <>
          <button
            type="button"
            id={openButtonId}
            aria-label={title}
            aria-describedby={hasMeta ? metaId : undefined}
            title={tip}
            onClick={onOpen}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "top": 0, "right": 0, "bottom": 0, "left": 0, "cursor": 'pointer', "borderRadius": 0})}/* </FILEBOX_SPECIFIC_CODE> */
          />
          <Checkbox
            tabIndex={-1}
            checked={false}
            aria-label={t("sessionManager.selectSessionLabel", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Select {{title}}" /* </FILEBOX_SPECIFIC_CODE> */,
              title,
            })}
            onCheckedChange={onStartSelect}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "zIndex": "1"})}/* </FILEBOX_SPECIFIC_CODE> */
          />
        </>
      )}

      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"pointerEvents": 'none', "display": 'flex', "minWidth": 0, "flex": '1 1 0%', "flexDirection": 'column'})}/* </FILEBOX_SPECIFIC_CODE> */>
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "alignItems": 'center', "gap": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
          {showAppIcon && appId && (
            <AppGlyph
              app={appId}
              size={16}
              badgeClassName="bg-surface group-hover:bg-subtle group-focus-within:bg-subtle"
            />
          )}
          <span
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 13, "fontWeight": 500, "color": c.text}), ...((untitled ? {"fontFamily": font.mono} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            {searchQuery ? highlightText(title, searchQuery) : title}
          </span>
        </div>
        {hasMeta && (
          <div
            id={metaId}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex', "minHeight": "18px", "minWidth": 0, "alignItems": 'center', "gap": 6, "whiteSpace": 'nowrap', "fontSize": 12, "color": c.textSecondary}), ...((showAppIcon ? {"paddingInlineStart": 24} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            {showDir && (
              <>
                <Folder /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>{dirName}</span>
                {(snippet || lastText) && (
                  <span aria-hidden="true" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
                    ·
                  </span>
                )}
              </>
            )}
            {snippet ? (
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                {t("sessionManager.contentHitPrefix", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Text: " /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                {searchQuery && primarySnippet
                  ? highlightTextRanges(snippet, primarySnippet.highlights)
                  : snippet}
                {contentHit &&
                  contentHit.matchCount > 1 &&
                  t("sessionManager.contentHitMore", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ " ({{count}} messages match)" /* </FILEBOX_SPECIFIC_CODE> */,
                    count: contentHit.matchCount,
                  })}
              </span>
            ) : (
              lastText && (
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                  {t("sessionManager.lastPrefix", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Last: {{text}}" /* </FILEBOX_SPECIFIC_CODE> */,
                    text: lastText,
                  })}
                </span>
              )
            )}
            {archived && (
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "height": "18px", "flexShrink": 0, "alignItems": 'center', "borderRadius": radius.pill, "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "paddingLeft": 6, "paddingRight": 6, "fontSize": 11, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
                {t("sessionManager.archived", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Archived" /* </FILEBOX_SPECIFIC_CODE> */ })}
              </span>
            )}
            {blocked && (
              <span id={whyId} /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginInlineStart": 'auto', "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
                {deleteReason}
              </span>
            )}
          </div>
        )}
      </div>

      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "width": "92px", "flexShrink": 0, "alignSelf": 'stretch'})}/* </FILEBOX_SPECIFIC_CODE> */>
        <span
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"pointerEvents": 'none', "position": 'absolute', "insetInlineEnd": 0, "whiteSpace": 'nowrap', "fontSize": 12, "fontVariantNumeric": 'tabular-nums', "color": c.textSecondary}), ...((hasMeta ? {"top": "9px"} : {"top": "18px"})), ...((!selectionMode ? {} : {})), ...((!selectionMode && menuOpen ? {"visibility": 'hidden'} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {lastActive ? formatRelativeTime(lastActive, t) : ""}
        </span>
        {!selectionMode && (
          <div
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'absolute', "insetInlineEnd": 2, "top": 14, "zIndex": "1", "display": 'flex', "gap": 2}), ...((menuOpen ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            {/* <FILEBOX_SPECIFIC SPECIFIC_CODE> Deleted launchTerminal conditional button block */}
            {hasCommand && (
              <HoverTip
                content={t("sessionManager.copyResumeCommand", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy resume command" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
              >
                <button
                  type="button"
                  aria-label={t("sessionManager.copyResumeFor", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy the resume command for “{{title}}”" /* </FILEBOX_SPECIFIC_CODE> */,
                    title,
                  })}
                  onClick={onCopyResume}
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((rowIconButton))}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  <Copy /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": "15px", "width": "15px"})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
                </button>
              </HoverTip>
            )}
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <HoverTip content={t("common.more", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "More" /* </FILEBOX_SPECIFIC_CODE> */ })}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("sessionManager.moreFor", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "More actions for {{title}}" /* </FILEBOX_SPECIFIC_CODE> */,
                      title,
                    })}
                    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((rowIconButton))}/* </FILEBOX_SPECIFIC_CODE> */
                  >
                    <MoreHorizontal
                      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": "15px", "width": "15px"})}/* </FILEBOX_SPECIFIC_CODE> */
                      strokeWidth={1.5}
                    />
                  </button>
                </DropdownMenuTrigger>
              </HoverTip>
              <DropdownMenuContent
                align="end"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": "210px", "borderRadius": radius.lg, "padding": 4, "boxShadow": shadow.md})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <DropdownMenuItem
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((sessionMenuItemClass))}/* </FILEBOX_SPECIFIC_CODE> */
                  onSelect={onCopyId}
                >
                  {t("sessionManager.copySessionId", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy session ID" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </DropdownMenuItem>
                <DropdownMenuItem
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((sessionMenuItemClass))}/* </FILEBOX_SPECIFIC_CODE> */
                  disabled={!session.sourcePath}
                  onSelect={onCopySource}
                >
                  {t("sessionManager.copySourcePath", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy source file path" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((sessionMenuItemClass)), ...((deletable ? {"color": c.danger} : {"color": c.textMuted}))})}/* </FILEBOX_SPECIFIC_CODE> */
                  disabled={!deletable}
                  onSelect={onDelete}
                >
                  {t("sessionManager.deleteEllipsis", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </DropdownMenuItem>
                {deleteReason && (
                  <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingLeft": 10, "paddingRight": 10, "paddingBottom": 6, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {deleteReason}
                  </p>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>
  );

  if (extraSnippets.length === 0) return row;
  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"background": c.surface})}/* </FILEBOX_SPECIFIC_CODE> */>
      {row}
      <ul
        aria-label={t("sessionManager.moreContentHits", {
          defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "More text matches" /* </FILEBOX_SPECIFIC_CODE> */,
        })}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"margin": 0, "listStyle": 'none', "paddingBottom": 6, "paddingInlineEnd": 12}), ...((showAppIcon ? {"paddingInlineStart": "66px"} : {"paddingInlineStart": "42px"}))})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {extraSnippets.map((item) => (
          <li key={item.messageIndex}>
            <button
              type="button"
              title={item.text}
              onClick={() => onOpenAt?.(item.messageIndex)}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'block', "height": 20, "width": '100%', "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "borderRadius": radius.sm, "textAlign": 'left', "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {searchQuery
                ? highlightTextRanges(item.text, item.highlights)
                : item.text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
