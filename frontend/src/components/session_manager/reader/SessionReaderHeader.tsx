// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionReaderHeader.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, radius, shadow } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, type ReactNode, type RefObject } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "../i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { ArrowDown, ArrowLeft, ArrowUp, ChevronLeft, ChevronRight, Copy, MoreHorizontal, Search, SlidersHorizontal, X, PanelRight, Download } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { AppGlyph } from "../compat/AppGlyph";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { AppPageHeader } from "../compat/AppPageHeader";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Button } from "../ui/button";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { HoverTip } from "../ui/hover-tip";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { SegmentedControl } from "../ui/segmented-control";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../ui/input (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useSessionUsageSummary } from "../compat/usage";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { DRAG_REGION_ATTR } from "../compat/platform";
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
import type { SessionMeta, TurnIndex } from "../types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  fmtInt,
  formatTokensCompact,
  getLocaleFromLanguage,
  getResolvedLang,
  parseFiniteNumber,
} from "../compat/format";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../SessionItem (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { canDeleteSession, nativeDeleteHintKey, formatClock, formatShortDateTime, isSessionAppId } from "../utils";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { useReaderT } from "./i18n";
import { PathChip } from "./PathChip";
import { formatDuration } from "./toolSummary";
import type { ReaderFilter } from "./turns";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useMoneyFormat } from "../compat/useMoneyFormat";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

export const readerIconButton =
  /* <FILEBOX_SPECIFIC_CODE> */({"display": 'inline-flex', "height": 28, "width": 28, "flexShrink": 0, "alignItems": 'center', "justifyContent": 'center', "borderRadius": radius.sm, "color": c.textSecondary}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

// ─── 页头：返回、标题、上一个 / 下一个、恢复、⋯ ───────────────────────────

export interface SessionReaderHeaderProps {
  session: SessionMeta;
  title: string;
  appName: string;
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  hasPrev: boolean;
  hasNext: boolean;
  canCopyMarkdown: boolean;
  includeThinking: boolean;
  onIncludeThinkingChange: (value: boolean) => void;
  onPrev: () => void;
  onNext: () => void;
  onBack: () => void;
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  onCopy: (text: string, message: string) => void;
  onCopyMarkdown: () => void;
  onExportMarkdown: () => void;
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  onReload: () => void;
  onDelete: () => void;
}

export const SessionReaderHeader = memo(function SessionReaderHeader({
  session,
  title,
  appName,
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  hasPrev,
  hasNext,
  canCopyMarkdown,
  includeThinking,
  onIncludeThinkingChange,
  onPrev,
  onNext,
  onBack,
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  onCopy,
  onCopyMarkdown,
  onExportMarkdown,
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  onReload,
  onDelete,
}: SessionReaderHeaderProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const appId = isSessionAppId(session.providerId) ? session.providerId : null;
  // <FILEBOX_SPECIFIC_CODE> Deleted unused isCodex flag after external resume removal. // </FILEBOX_SPECIFIC_CODE>
  const command = session.resumeCommand;
  const deletable = canDeleteSession(session);
  // 只能在原软件里删的会话：说明去哪里删（与列表项的提示同一来源）
  const deleteHintKey = nativeDeleteHintKey(session);

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted all launch-in-app/terminal resume UI: launchLabel, split Play Resume button, terminal dropdown,
// onLaunch menu item, change-terminal item, codex resume note, and launchTerminal icon fallback.
// Retained below: clipboard-only Copy resume command button.
const copyResume = () =>
  command &&
  onCopy(command, t("sessionManager.resumeCommandCopied", { defaultValue: "Resume command copied" }));

const resume: ReactNode = command ? (
  <Button variant="neutral" size="regular" onClick={copyResume} style={{ flexShrink: 0 }}>
    <Copy style={{ width: 14, height: 14 }} strokeWidth={1.8} />
    {t("sessionManager.copyResumeCommand", { defaultValue: "Copy resume command" })}
  </Button>
) : null;
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

  const moreMenu = (
    <DropdownMenu>
      <HoverTip content={t("common.more", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "More" /* </FILEBOX_SPECIFIC_CODE> */ })}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            id="session-reader-more"
            aria-label={t("sessionManager.moreFor", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "More actions for {{title}}" /* </FILEBOX_SPECIFIC_CODE> */,
              title,
            })}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((readerIconButton)), ...({"height": 32, "width": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            <MoreHorizontal /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
          </button>
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent
        align="end"
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": "230px", "borderRadius": radius.lg, "padding": 4, "boxShadow": shadow.md})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <DropdownMenuItem
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
          disabled={!canCopyMarkdown}
          onSelect={onCopyMarkdown}
        >
          {t("sessionManager.copyAsMarkdown", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy as Markdown" /* </FILEBOX_SPECIFIC_CODE> */,
          })}
        </DropdownMenuItem>
        <DropdownMenuItem
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
          disabled={!canCopyMarkdown}
          onSelect={onExportMarkdown}
        >
          {rt("exportMarkdown")}
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem
          // 左边留出勾选标记的位置，避免和文字重叠
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...({"paddingInlineStart": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
          checked={includeThinking}
          onCheckedChange={(value) => onIncludeThinkingChange(value === true)}
          onSelect={(event) => event.preventDefault()}
        >
          {rt("copyWithThinking")}
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
          onSelect={() =>
            onCopy(
              session.sessionId,
              t("sessionManager.sessionIdCopied", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Session ID copied" /* </FILEBOX_SPECIFIC_CODE> */,
              }),
            )
          }
        >
          {t("sessionManager.copySessionId", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy session ID" /* </FILEBOX_SPECIFIC_CODE> */ })}
        </DropdownMenuItem>
        <DropdownMenuItem
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
          disabled={!session.sourcePath}
          onSelect={() =>
            session.sourcePath &&
            onCopy(
              session.sourcePath,
              t("sessionManager.sourcePathCopied", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Source file path copied" /* </FILEBOX_SPECIFIC_CODE> */,
              }),
            )
          }
        >
          {t("sessionManager.copySourcePath", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy source file path" /* </FILEBOX_SPECIFIC_CODE> */,
          })}
        </DropdownMenuItem>
        <DropdownMenuItem /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */ onSelect={onReload}>
          {t("sessionManager.reload", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Reload" /* </FILEBOX_SPECIFIC_CODE> */ })}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...((deletable ? {"color": c.danger} : {"color": c.textMuted}))})}/* </FILEBOX_SPECIFIC_CODE> */
          disabled={!deletable}
          onSelect={onDelete}
        >
          {t("sessionManager.deleteEllipsis", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete" /* </FILEBOX_SPECIFIC_CODE> */ })}
        </DropdownMenuItem>
        {!deletable && deleteHintKey && (
          <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingLeft": 10, "paddingRight": 10, "paddingBottom": 6, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
            {t(deleteHintKey)}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <AppPageHeader
      variant="app"
      truncateTitle
      leading={
        <HoverTip content={t("sessionManager.back", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Back" /* </FILEBOX_SPECIFIC_CODE> */ })}>
          <button
            type="button"
            id="session-reader-back"
            aria-label={t("sessionManager.backToList", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Back to sessions" /* </FILEBOX_SPECIFIC_CODE> */,
            })}
            onClick={onBack}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((readerIconButton))}/* </FILEBOX_SPECIFIC_CODE> */
          >
            <ArrowLeft /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
          </button>
        </HoverTip>
      }
      icon={
        appId ? (
          <AppGlyph app={appId} size={16} badgeClassName="bg-app" />
        ) : undefined
      }
      title={
        <span {...DRAG_REGION_ATTR} title={title}>
          {title}
        </span>
      }
      titleExtra={
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
          {t("sessionManager.sessionOf", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{app}} session" /* </FILEBOX_SPECIFIC_CODE> */,
            app: appName,
          })}
        </span>
      }
      actions={
        <>
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "alignItems": 'center'})}/* </FILEBOX_SPECIFIC_CODE> */>
            <HoverTip
              content={t("sessionManager.prevShort", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Previous" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            >
              <button
                type="button"
                aria-label={t("sessionManager.prevSession", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Previous session" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                disabled={!hasPrev}
                onClick={onPrev}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((readerIconButton)), ...({"height": 32, "width": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <ChevronLeft /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
              </button>
            </HoverTip>
            <HoverTip
              content={t("sessionManager.nextShort", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Next" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            >
              <button
                type="button"
                aria-label={t("sessionManager.nextSession", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Next session" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                disabled={!hasNext}
                onClick={onNext}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((readerIconButton)), ...({"height": 32, "width": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <ChevronRight /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
              </button>
            </HoverTip>
          </div>
          {resume}
          {moreMenu}
        </>
      }
    />
  );
});

// ─── 信息栏 + 阅读工具 ────────────────────────────────────────────────────

/** 「10月2日 15:25 → 17:33」+ 时长 */
const formatRange = (created?: number, last?: number) => {
  if (!created && !last) return { range: "", duration: null };
  if (!created || !last || created === last) {
    return { range: formatShortDateTime(last ?? created), duration: null };
  }
  const sameDay =
    new Date(created).toDateString() === new Date(last).toDateString();
  return {
    range: `${formatShortDateTime(created)} → ${
      sameDay ? formatClock(last) : formatShortDateTime(last)
    }`,
    duration: last > created ? formatDuration(last - created) : null,
  };
};

export interface FindState {
  open: boolean;
  query: string;
  current: number;
  total: number;
}

export interface SessionReaderToolbarProps {
  session: SessionMeta;
  failed: boolean;
  /** 轮次索引（提问目录、次数统计） */
  turnIndex: TurnIndex[];
  messageCount: number;
  model?: string;
  progress: { loaded: number; total: number | null } | null;
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: noResumeReason
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  filter: ReaderFilter;
  onFilterChange: (filter: ReaderFilter) => void;
  expandAll: boolean;
  onExpandAllChange: (value: boolean) => void;
  showInjected: boolean;
  onShowInjectedChange: (value: boolean) => void;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  find: FindState;
  findInputRef: RefObject<HTMLInputElement | null>;
  findButtonRef: RefObject<HTMLButtonElement | null>;
  onOpenFind: () => void;
  onCloseFind: () => void;
  onFindQueryChange: (query: string) => void;
  onStepFind: (delta: number) => void;
  /** 当前视图有没有可导出的内容 */
  canExportMarkdown: boolean;
  /** 导出为 Markdown 文件（和查找、显示选项放在同一行） */
  onExportMarkdown: () => void;
}

/**
 * 这个会话的总 Token 和 API 价花费，口径同用量统计（会话日志导入的用量）。
 * 没导入过（扫描关着、超过 30 天被汇总、应用没有用量来源）时不显示。
 */
function SessionUsageSummary({ session }: { session: SessionMeta }) {
  const { i18n } = useTranslation();
  const { money } = useMoneyFormat();
  const rt = useReaderT();
  const { data } = useSessionUsageSummary(
    session.providerId,
    session.sessionId,
  );
  if (!data || data.totalRequests === 0) return null;

  const locale = getLocaleFromLanguage(getResolvedLang(i18n));
  const cost = parseFiniteNumber(data.totalCost);
  const tokens = (value: number | null | undefined) => formatTokensCompact(value, locale);
  return (
    <span
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "flexWrap": 'wrap', "alignItems": 'center', "columnGap": 6, "rowGap": 4})}/* </FILEBOX_SPECIFIC_CODE> */
      title={rt("usage.detail", {
        requests: fmtInt(data.totalRequests, locale),
        input: tokens(data.totalInputTokens),
        output: tokens(data.totalOutputTokens),
        cacheWrite: tokens(data.totalCacheCreationTokens),
        cacheRead: tokens(data.totalCacheReadTokens),
      })}
    >
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
        {rt("usage.tokens", { tokens: tokens(data.realTotalTokens) })}
      </span>
      {cost !== null && (
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{money(cost, 2)}</span>
      )}
    </span>
  );
}

export const SessionReaderToolbar = memo(function SessionReaderToolbar({
  session,
  failed,
  turnIndex,
  messageCount,
  model,
  progress,
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: noResumeReason
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
  filter,
  onFilterChange,
  expandAll,
  onExpandAllChange,
  showInjected,
  onShowInjectedChange,
  outlineOpen,
  onToggleOutline,
  find,
  findInputRef,
  findButtonRef,
  onOpenFind,
  onCloseFind,
  onFindQueryChange,
  onStepFind,
  canExportMarkdown,
  onExportMarkdown,
}: SessionReaderToolbarProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const { range, duration } = formatRange(
    session.createdAt,
    session.lastActiveAt,
  );
  const toolCount = turnIndex.reduce((sum, item) => sum + item.stepCount, 0);

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "flexDirection": 'column', "gap": 6, "borderBottomWidth": 1, "borderBottomStyle": 'solid', "borderColor": c.border, "paddingTop": 8, "paddingBottom": 8, "paddingInlineEnd": 16, "paddingInlineStart": 24})}/* </FILEBOX_SPECIFIC_CODE> */>
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minHeight": 32, "flexWrap": 'wrap', "alignItems": 'center', "columnGap": 16, "rowGap": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%', "flexBasis": 288})}/* </FILEBOX_SPECIFIC_CODE> */>
          {session.projectDir ? (
            <PathChip path={session.projectDir} /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"maxWidth": '100%'})}/* </FILEBOX_SPECIFIC_CODE> */ />
          ) : (
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.unknownDirectory", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Unknown directory" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </span>
          )}
        </div>

        {!failed && (
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "alignItems": 'center', "gap": 2})}/* </FILEBOX_SPECIFIC_CODE> */>
            <HoverTip content={rt("outlineToggle")}>
              <button
                type="button"
                aria-label={rt("outlineToggle")}
                aria-pressed={outlineOpen}
                onClick={onToggleOutline}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((readerIconButton)), ...({"height": 32, "width": 32}), ...((outlineOpen ? {"background": c.bgMuted, "color": c.text} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <PanelRight /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
              </button>
            </HoverTip>
            {/* 全部 / 对话 / 改动 三选一（原来两个互斥的开关），省出信息栏的宽度 */}
            <SegmentedControl<ReaderFilter>
              size="sm"
              aria-label={rt("filterLabel")}
              value={filter}
              onValueChange={onFilterChange}
              items={[
                { value: "all", label: rt("filterAll") },
                { value: "conversation", label: rt("filterChat") },
                { value: "changes", label: rt("filterChanges") },
              ]}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": 4, "marginRight": 4})}/* </FILEBOX_SPECIFIC_CODE> */
            />
            <DropdownMenu>
              <HoverTip content={rt("viewOptions")}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={rt("viewOptions")}
                    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((readerIconButton)), ...({"height": 32, "width": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
                  >
                    <SlidersHorizontal /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
                  </button>
                </DropdownMenuTrigger>
              </HoverTip>
              <DropdownMenuContent
                align="end"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": "220px", "borderRadius": radius.lg, "padding": 4, "boxShadow": shadow.md})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <DropdownMenuCheckboxItem
                  // 左边留出勾选标记的位置，避免和文字重叠
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...({"paddingInlineStart": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
                  checked={expandAll}
                  onCheckedChange={(value) => onExpandAllChange(value === true)}
                  onSelect={(event) => event.preventDefault()}
                >
                  {rt("expandAllTimelines")}
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem
                  // 左边留出勾选标记的位置，避免和文字重叠
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...({"paddingInlineStart": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
                  checked={showInjected}
                  onCheckedChange={(value) =>
                    onShowInjectedChange(value === true)
                  }
                  onSelect={(event) => event.preventDefault()}
                >
                  {rt("injectedToggle")}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <HoverTip content={rt("exportMarkdown")}>
              <button
                type="button"
                aria-label={rt("exportMarkdown")}
                disabled={!canExportMarkdown}
                onClick={onExportMarkdown}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((readerIconButton)), ...({"height": 32, "width": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <Download /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
              </button>
            </HoverTip>
            {!find.open && (
              <HoverTip
                content={t("sessionManager.findShort", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Find" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
              >
                <button
                  ref={findButtonRef}
                  type="button"
                  aria-label={t("sessionManager.findInSession", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Find in session" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                  aria-expanded={false}
                  onClick={onOpenFind}
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((readerIconButton)), ...({"height": 32, "width": 32})})}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  <Search /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
                </button>
              </HoverTip>
            )}
          </div>
        )}
        {find.open && !failed && (
          <div
            role="search"
            aria-label={t("sessionManager.findInSession", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Find in session" /* </FILEBOX_SPECIFIC_CODE> */,
            })}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "alignItems": 'center', "gap": 2})}/* </FILEBOX_SPECIFIC_CODE> */
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                onCloseFind();
              } else if (event.key === "Enter") {
                event.preventDefault();
                onStepFind(event.shiftKey ? -1 : 1);
              }
            }}
          >
            <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "width": "148px"})}/* </FILEBOX_SPECIFIC_CODE> */>
              <Search
                aria-hidden="true"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"pointerEvents": 'none', "position": 'absolute', "insetInlineStart": 8, "top": "50%", "height": 14, "width": 14, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
                strokeWidth={1.5}
              />
              <input
                ref={findInputRef}
                type="text"
                value={find.query}
                onChange={(event) => onFindQueryChange(event.target.value)}
                aria-label={t("sessionManager.findLabel", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Find text" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                placeholder={t("sessionManager.findShort", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Find" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                autoComplete="off"
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...({"height": 28, "paddingInlineEnd": 8, "paddingInlineStart": 28, "fontSize": 12})})}/* </FILEBOX_SPECIFIC_CODE> */
              />
            </div>
            <span
              role="status"
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 48, "textAlign": 'center', "fontSize": 12, "fontVariantNumeric": 'tabular-nums', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {find.query.trim() ? `${find.current} / ${find.total}` : ""}
            </span>
            <button
              type="button"
              aria-label={t("sessionManager.findPrev", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Previous match" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
              disabled={!find.total}
              onClick={() => onStepFind(-1)}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((readerIconButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              <ArrowUp /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": "15px", "width": "15px"})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label={t("sessionManager.findNext", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Next match" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
              disabled={!find.total}
              onClick={() => onStepFind(1)}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((readerIconButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              <ArrowDown /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": "15px", "width": "15px"})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label={t("sessionManager.findClose", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Close find" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
              onClick={onCloseFind}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((readerIconButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              <X /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />
            </button>
          </div>
        )}
      </div>

      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "flexWrap": 'wrap', "alignItems": 'center', "columnGap": 16, "rowGap": 4, "fontSize": 12, "fontVariantNumeric": 'tabular-nums', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
        {range && (
          <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "minWidth": 0, "flexWrap": 'wrap', "alignItems": 'center', "columnGap": 6})}/* </FILEBOX_SPECIFIC_CODE> */>
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"overflowWrap": 'anywhere'})}/* </FILEBOX_SPECIFIC_CODE> */>{range}</span>
            {duration && (
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>({duration})</span>
            )}
          </span>
        )}
        {!failed && progress && (
          <span role="status">
            {progress.total !== null
              ? rt("loadingProgress", {
                  loaded: progress.loaded,
                  total: progress.total,
                })
              : t("sessionManager.loadingMessages", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Loading transcript..." /* </FILEBOX_SPECIFIC_CODE> */,
                })}
          </span>
        )}
        {!failed && !progress && messageCount > 0 && (
          <span
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "flexWrap": 'wrap', "alignItems": 'center', "columnGap": 6, "rowGap": 4})}/* </FILEBOX_SPECIFIC_CODE> */
            title={rt("turnsCount", {
              turns: turnIndex.length,
              messages: messageCount,
            })}
          >
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
              {/* <FILEBOX_SPECIFIC_CODE> */}{turnIndex.length === 1 ? rt("questionsCount", { count: 1 }).replace("prompts", "prompt") : rt("questionsCount", { count: turnIndex.length })}{/* </FILEBOX_SPECIFIC_CODE> */}
            </span>
            {toolCount > 0 && (
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                {rt("toolsCount", { count: toolCount })}
              </span>
            )}
          </span>
        )}
        {model && (
          <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflowWrap": 'anywhere'})}/* </FILEBOX_SPECIFIC_CODE> */>{model}</span>
        )}
        <SessionUsageSummary session={session} />
      </div>

      {/* <FILEBOX_SPECIFIC_CODE> */}{/* Deleted noResumeReason banner block */}{/* </FILEBOX_SPECIFIC_CODE> */}
    </div>
  );
});
