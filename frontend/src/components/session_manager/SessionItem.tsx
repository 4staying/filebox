// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/SessionItem.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */import { c, font, radius, shadow } from "../../theme";/* </FILEBOX_SPECIFIC_CODE> */
// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "./styleUtils";
import { useCompactSessions } from "./compat/sessionLayout";
// </FILEBOX_SPECIFIC_CODE>
import { useId, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
import { Copy, Folder, MoreHorizontal } from "./icons";
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "./i18n";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { HoverTip } from "./ui/hover-tip";
import { AppGlyph } from "./compat/AppGlyph";
// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ./compat/utils (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
import type { SessionContentHit, SessionMeta } from "./types";
// </FILEBOX_SPECIFIC_CODE>
import {
  // <FILEBOX_SPECIFIC_CODE> Deleted canDeleteSession and nativeDeleteHintKey imports. // </FILEBOX_SPECIFIC_CODE>
  formatRelativeTime,
  formatSessionTitle,
  formatShortDateTime,
  getBaseName,
  getSessionLastText,
  /* <FILEBOX_SPECIFIC_CODE> */
  getSessionPreviewKind,
  /* </FILEBOX_SPECIFIC_CODE> */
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

// <FILEBOX_SPECIFIC_CODE>
// Deleted selectionMode branches from the snippet count and row height.
const extraSnippetsOf = (hit?: SessionContentHit) => hit?.snippets.slice(1) ?? [];
// </FILEBOX_SPECIFIC_CODE>

/** 虚拟列表用：与 SessionItem 实际渲染的高度一致 */
export const getSessionRowHeight = (
  contentHit: SessionContentHit | undefined,
  // <FILEBOX_SPECIFIC_CODE> Deleted selectionMode parameter. // </FILEBOX_SPECIFIC_CODE>
) => {
  /* <FILEBOX_SPECIFIC_CODE> */const extras = extraSnippetsOf(contentHit).length;/* </FILEBOX_SPECIFIC_CODE> */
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
  // <FILEBOX_SPECIFIC_CODE> Deleted selectionMode and isChecked. // </FILEBOX_SPECIFIC_CODE>
  searchQuery?: string;
  /** 正文搜索命中：第二行改显示最相关的摘录，其余摘录列在行下方 */
  contentHit?: SessionContentHit;
  /** 点行下方的摘录：打开会话并跳到那条消息 */
  onOpenAt?: (messageIndex: number) => void;
  /** 一键恢复用的终端名；为空表示这个平台不能一键恢复 */
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // </FILEBOX_SPECIFIC_CODE>
  bordered: boolean;
  openButtonId: string;
  onOpen: () => void;
  // <FILEBOX_SPECIFIC_CODE> Deleted onToggleChecked and onStartSelect. // </FILEBOX_SPECIFIC_CODE>
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // </FILEBOX_SPECIFIC_CODE>
  onCopyResume: () => void;
  onCopyId: () => void;
  onCopySource: () => void;
  // <FILEBOX_SPECIFIC_CODE> Deleted onDelete. // </FILEBOX_SPECIFIC_CODE>
}

export function SessionItem({
  session,
  showAppIcon,
  showDir,
  // <FILEBOX_SPECIFIC_CODE> Deleted selectionMode and isChecked. // </FILEBOX_SPECIFIC_CODE>
  searchQuery,
  contentHit,
  onOpenAt,
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // </FILEBOX_SPECIFIC_CODE>
  bordered,
  openButtonId,
  onOpen,
  // <FILEBOX_SPECIFIC_CODE> Deleted onToggleChecked and onStartSelect. // </FILEBOX_SPECIFIC_CODE>
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // </FILEBOX_SPECIFIC_CODE>
  onCopyResume,
  onCopyId,
  onCopySource,
  // <FILEBOX_SPECIFIC_CODE> Deleted onDelete. // </FILEBOX_SPECIFIC_CODE>
}: SessionItemProps) {
  const { t } = useTranslation();
  const metaId = useId();
  // <FILEBOX_SPECIFIC_CODE> Deleted checkbox and deletion hint IDs. // </FILEBOX_SPECIFIC_CODE>
  const [menuOpen, setMenuOpen] = useState(false);
  // <FILEBOX_SPECIFIC_CODE>
  const compact = useCompactSessions();
  // Restore upstream group-hover and focus-within without global CSS.
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [touch] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(hover: none)").matches);
  const active = menuOpen || hover || focus;
  const showActions = compact || touch || active;
  // </FILEBOX_SPECIFIC_CODE>

  const title = formatSessionTitle(session);
  const untitled = !session.title && !session.projectDir;
  /* <FILEBOX_SPECIFIC_CODE> */
  const previewText = getSessionLastText(session);
  const previewKind = getSessionPreviewKind(session.providerId);
  /* </FILEBOX_SPECIFIC_CODE> */
  const primarySnippet = contentHit?.snippets[0];
  const snippet = primarySnippet?.text;
  /* <FILEBOX_SPECIFIC_CODE> */const extraSnippets = extraSnippetsOf(contentHit);/* </FILEBOX_SPECIFIC_CODE> */
  const archived = isArchivedSession(session);
  // <FILEBOX_SPECIFIC_CODE> Deleted deletable and blocked flags. // </FILEBOX_SPECIFIC_CODE>
  const hasCommand = Boolean(session.resumeCommand);
  const lastActive = session.lastActiveAt ?? session.createdAt;
  const dirName = session.projectDir
    ? getBaseName(session.projectDir)
    : t("sessionManager.unknownDirectory", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Unknown directory" /* </FILEBOX_SPECIFIC_CODE> */ });
  const hasMeta =
    /* <FILEBOX_SPECIFIC_CODE> */showDir || Boolean(snippet || previewText) || archived;/* </FILEBOX_SPECIFIC_CODE> */
  const appId = isSessionAppId(session.providerId) ? session.providerId : null;

  const tip = [
    title,
    snippet ?? previewText,
    t("sessionManager.rowTimes", {
      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Last active {{last}}, Created {{created}}" /* </FILEBOX_SPECIFIC_CODE> */,
      last: formatShortDateTime(lastActive) || "-",
      created: formatShortDateTime(session.createdAt) || "-",
    }),
  ]
    .filter(Boolean)
    .join("\n");

  // <FILEBOX_SPECIFIC_CODE> Deleted provider-specific deletion hint and MiniMax fallback. // </FILEBOX_SPECIFIC_CODE>

  const row = (
    <div
      /* <FILEBOX_SPECIFIC_CODE> */
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      }}
      /* </FILEBOX_SPECIFIC_CODE> */
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'relative', "display": 'flex', "height": 56, "alignItems": 'center', "gap": compact ? 6 : 10, "background": c.surface, "paddingInlineEnd": compact ? 6 : 12, "paddingInlineStart": compact ? 10 : 16}), ...((bordered ? {"borderTopWidth": 1, "borderTopStyle": 'solid', "borderColor": c.border} : {})), ...((active ? {"background": c.bgSubtle} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): selection mode label and checkbox. </FILEBOX_SPECIFIC_CODE> */}
      <button
        type="button"
        id={openButtonId}
        aria-label={title}
        aria-describedby={hasMeta ? metaId : undefined}
        title={tip}
        onClick={onOpen}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "top": 0, "right": 0, "bottom": 0, "left": 0, "cursor": 'pointer', "borderRadius": 0})}/* </FILEBOX_SPECIFIC_CODE> */
      />
      {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): checkbox for entering selection mode. </FILEBOX_SPECIFIC_CODE> */}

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
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": "hidden", "textOverflow": "ellipsis"})}/* </FILEBOX_SPECIFIC_CODE> */>{dirName}</span>
                {(snippet || previewText) && (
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
              previewText && (
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                  {/* <FILEBOX_SPECIFIC_CODE> */}
                  {previewKind === "first"
                    ? t("sessionManager.firstPrefix", {
                        defaultValue: "First: {{text}}",
                        text: previewText,
                      })
                    : previewKind === "last"
                      ? t("sessionManager.lastPrefix", {
                          defaultValue: "Last: {{text}}",
                          text: previewText,
                        })
                      : previewText}
                  {/* </FILEBOX_SPECIFIC_CODE> */}
                </span>
              )
            )}
            {archived && (
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "height": "18px", "flexShrink": 0, "alignItems": 'center', "borderRadius": radius.pill, "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "paddingLeft": 6, "paddingRight": 6, "fontSize": 11, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
                {t("sessionManager.archived", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Archived" /* </FILEBOX_SPECIFIC_CODE> */ })}
              </span>
            )}
            {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): blocked deletion reason. </FILEBOX_SPECIFIC_CODE> */}
          </div>
        )}
      </div>

      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "width": compact ? (hasCommand ? 60 : 30) : "92px", "flexShrink": 0, "alignSelf": 'stretch'})}/* </FILEBOX_SPECIFIC_CODE> */>
        <span
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"pointerEvents": 'none', "position": 'absolute', "insetInlineEnd": 0, "whiteSpace": 'nowrap', "fontSize": 12, "fontVariantNumeric": 'tabular-nums', "color": c.textSecondary}), ...((hasMeta ? {"top": "9px"} : {"top": "18px"})), ...(showActions ? { visibility: "hidden" } : {})})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {lastActive ? formatRelativeTime(lastActive, t) : ""}
        </span>
        {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): selection mode action guard. </FILEBOX_SPECIFIC_CODE> */}
        <div
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"position": 'absolute', "insetInlineEnd": 2, "top": 14, "zIndex": "1", "display": 'flex', "gap": 2}), opacity: showActions ? 1 : 0})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {/* <FILEBOX_SPECIFIC_CODE> Deleted launchTerminal conditional button block </FILEBOX_SPECIFIC_CODE> */}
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
              {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): separator, Delete action and native app hint. </FILEBOX_SPECIFIC_CODE> */}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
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
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"margin": 0, "listStyle": 'none', "paddingBottom": 6, "paddingInlineEnd": 12}), paddingInlineStart: (compact ? 10 : 16) + (showAppIcon ? 24 : 0)})}/* </FILEBOX_SPECIFIC_CODE> */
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
