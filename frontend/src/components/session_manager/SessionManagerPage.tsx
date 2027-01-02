// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/SessionManagerPage.tsx
/* <FILEBOX_SPECIFIC_CODE> */import { c, font, radius, shadow } from "../../theme";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */import { mergeStyles, hiddenStyle } from "./styleUtils";/* </FILEBOX_SPECIFIC_CODE> */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "./i18n";
import { CompactSessions, useSessionLayout } from "./compat/sessionLayout";
import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Range,
} from "./virtualizer";
import { toast } from "./compat/toast";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "./queryRuntime";
import {
  Check,
  ChevronDown,
  History,
  LayoutGrid,
  Loader2,
  MoreHorizontal,
} from "./icons";
import { useSessionSearch } from "./hooks/useSessionSearch";
import {
  getContentHitKey,
  useSessionContentSearch,
} from "./hooks/useSessionContentSearch";
import { useSettings } from "./compat/useSettings";
import {
  piKeys,
  useSessionsQuery,
  useSettingsQuery,
} from "./compat/query";
// <FILEBOX_SPECIFIC_CODE>
import { useSessionsApi, type AppId } from "./compat/api";
// </FILEBOX_SPECIFIC_CODE>
import type { SessionMeta } from "./types";
import { isAppManaged, resolveVisibleApps } from "./compat/appConfig";
import { Button } from "./ui/button";
import { HelpTip } from "./ui/help-tip";
import { Notice } from "./ui/notice";
import { SegmentedControl } from "./ui/segmented-control";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { HoverTip } from "./ui/hover-tip";
import { AppPageHeader } from "./compat/AppPageHeader";
import { AppGlyph, APP_DISPLAY_NAME } from "./compat/AppGlyph";
import { extractErrorMessage } from "./compat/errors";
import { copyText as copyToClipboard } from "./compat/clipboard";
// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ./compat/platform (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
import { SearchField } from "./ui/search-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ./compat/utils (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
import { getSessionRowHeight, SessionItem } from "./SessionItem";
// </FILEBOX_SPECIFIC_CODE>
import { SessionReader } from "./reader/SessionReader";
// <FILEBOX_SPECIFIC_CODE>
import { useSessionTranscript } from "./query/sessions";
import { ScanProgress } from "./ScanProgress";
// </FILEBOX_SPECIFIC_CODE>
/* <FILEBOX_SPECIFIC_CODE> */import { SessionSourcesDialog } from "./SessionDialogs";/* </FILEBOX_SPECIFIC_CODE> */
import {
  // <FILEBOX_SPECIFIC_CODE> Deleted canDeleteSession import. // </FILEBOX_SPECIFIC_CODE>
  formatRelativeTime,
  getSessionKey,
  groupSessionsByProject,
  groupSessionsByTime,
  isArchivedSession,
  isSessionAppId,
  SESSION_APP_IDS,
  SESSION_SOURCE_PATHS,
  shortenHomePath,
  sortSessionsByTime,
  type SessionAppId,
  type SessionTimeBucket,
} from "./utils";

const CONTENT_SEARCH_TOGGLE_KEY = ["sessionContentSearchToggle"] as const;

/* <FILEBOX_SPECIFIC_CODE> */ const GROUP_MODE_STORAGE_KEY = "filebox.sessionManager.groupMode"; /* </FILEBOX_SPECIFIC_CODE> */
// 按项目分组时默认全部收起，只记住用户手动展开过的项目。
// 换了新键：旧的 collapsedProjects 记的是「收起了哪些」，语义相反，直接弃用。
/* <FILEBOX_SPECIFIC_CODE> */ const EXPANDED_STORAGE_KEY = "filebox.sessionManager.expandedProjects"; /* </FILEBOX_SPECIFIC_CODE> */

type AppFilter = SessionAppId | "all";
type ArchiveFilter = "all" | "archived" | "unarchived";
type GroupMode = "time" | "project";
// <FILEBOX_SPECIFIC_CODE> Deleted DeleteSource. // </FILEBOX_SPECIFIC_CODE>

// 没有会话的应用（或明确传 "all"）落到「全部应用」
const toAppFilter = (appId: string): AppFilter =>
  isSessionAppId(appId) ? appId : "all";

const readGroupMode = (): GroupMode => {
  try {
    const stored = window.localStorage.getItem(GROUP_MODE_STORAGE_KEY);
    return stored === "time" ? "time" : "project";
  } catch {
    return "project";
  }
};

const readExpanded = (): Set<string> => {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(EXPANDED_STORAGE_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((v): v is string => typeof v === "string")
        : [],
    );
  } catch {
    return new Set();
  }
};

const openButtonId = (key: string) => `session-open-${encodeURIComponent(key)}`;

const focusSoon = (ids: string[]) => {
  window.setTimeout(() => {
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) {
        el.focus();
        return;
      }
    }
  }, 0);
};

type SessionListRow =
  | { kind: "time"; key: string; bucket: SessionTimeBucket; first: boolean }
  | {
      kind: "project";
      key: string;
      group: ReturnType<typeof groupSessionsByProject>[number];
      first: boolean;
    }
  | { kind: "session"; key: string; session: SessionMeta; bordered: boolean };

/** 虚拟列表每种行的固定高度：时间分组标题 h-7、项目分组标题 h-9、会话行 h-14 */
const LIST_ROW_HEIGHT = { time: 28, project: 36, session: 56 } as const;

// <FILEBOX_SPECIFIC_CODE> Deleted linkButton used by batch selection. // </FILEBOX_SPECIFIC_CODE>

interface SessionManagerPageProps {
  /** 初始的应用筛选：侧栏进来是 "all"，应用页 ⋯ 进来是那个应用 */
  appId: string;
  /** 侧栏上当前的应用（从 Claude Desktop 进来时要提示一句） */
  fromApp?: AppId;
  /** 打开设置里的「首选终端」 */
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // </FILEBOX_SPECIFIC_CODE>
}

export function SessionManagerPage({
  appId,
  fromApp,
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // </FILEBOX_SPECIFIC_CODE>
}: SessionManagerPageProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // <FILEBOX_SPECIFIC_CODE>
  const sessionsApi = useSessionsApi();
  const supportsScanTasks = sessionsApi.supportsScanTasks;
  // </FILEBOX_SPECIFIC_CODE>
  // <FILEBOX_SPECIFIC_CODE>
  const [readerKey, setReaderKey] = useState<string | null>(null);
  const { data, dataUpdatedAt, isSuccess, isLoading, error: listError, refetch } =
    useSessionsQuery({ defer: Boolean(readerKey) });
  // </FILEBOX_SPECIFIC_CODE>
  const sessions = useMemo(() => data ?? [], [data]);
  const { data: settings } = useSettingsQuery();
  // <FILEBOX_SPECIFIC_CODE>
  const { autoSaveSettings } = useSettings({
    loadDirectories: false,
    loadMetadata: false,
  });
  // </FILEBOX_SPECIFIC_CODE>
  const contentSearchEnabled = settings?.sessionContentSearchEnabled ?? false;

  const [appFilter, setAppFilter] = useState<AppFilter>(() =>
    toAppFilter(appId),
  );
  const [query, setQuery] = useState("");
  const [archiveFilter, setArchiveFilter] = useState<ArchiveFilter>("all");
  const activeArchiveFilter = appFilter === "codex" ? archiveFilter : "all";
  const archiveScopedSessions = useMemo(
    () =>
      activeArchiveFilter === "all"
        ? sessions
        : sessions.filter(
            (session) =>
              session.providerId === "codex" &&
              isArchivedSession(session) ===
                (activeArchiveFilter === "archived"),
          ),
    [sessions, activeArchiveFilter],
  );
  const [groupMode, setGroupMode] = useState<GroupMode>(readGroupMode);
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  // <FILEBOX_SPECIFIC_CODE>
  // readerKey is declared above useSessionsQuery so deferred refreshes flush on close.
  // </FILEBOX_SPECIFIC_CODE>
  // 点了行下方某条摘录打开的：跳到那条消息，而不是最相关的那条
  const [readerJump, setReaderJump] = useState<{
    key: string;
    messageIndex: number;
  } | null>(null);
  // <FILEBOX_SPECIFIC_CODE> Deleted batch selection, delete targets, source and pending state. // </FILEBOX_SPECIFIC_CODE>
  const [whereOpen, setWhereOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  // <FILEBOX_SPECIFIC_CODE>
  const { pageRef, compact } = useSessionLayout();
  const gutter = compact ? 12 : 24;
  // </FILEBOX_SPECIFIC_CODE>

  useEffect(() => {
    setAppFilter(toAppFilter(appId));
  }, [appId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(GROUP_MODE_STORAGE_KEY, groupMode);
    } catch {
      // 存不了就算了，下次用默认值
    }
  }, [groupMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        EXPANDED_STORAGE_KEY,
        JSON.stringify(Array.from(expanded).sort()),
      );
    } catch {
      // 同上
    }
  }, [expanded]);

  const piSessionDiscovery = useQuery({
    queryKey: piKeys.sessionDiscovery,
    queryFn: /* <FILEBOX_SPECIFIC_CODE> */ ({ signal }) => sessionsApi.getPiSessionDiscovery(signal) /* </FILEBOX_SPECIFIC_CODE> */,
    enabled: appFilter === "pi",
    staleTime: 30 * 1000,
  });

  // 下拉里只列「应用」页设为显示的应用；Claude Code 的会话在 Claude Desktop 显示时也算
  // （Claude Code 只是从侧栏隐藏时；停用了就不借用），
  // DeepSeek Harness（Web 与 Desktop 共用会话目录，合并成一项）在 Desktop 显示时也算
  const availableApps = useMemo(() => {
    const visible = resolveVisibleApps(settings);
    return SESSION_APP_IDS.filter(
      (app) =>
        visible[app] ||
        (app === "claude" &&
          visible["claude-desktop"] &&
          isAppManaged(settings, "claude")) ||
        app === appFilter,
    );
  }, [settings, appFilter]);

  const scopedSessions = useMemo(
    () =>
      sessions.filter((session) =>
        (availableApps as string[]).includes(session.providerId),
      ),
    [sessions, availableApps],
  );

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    scopedSessions.forEach((session) =>
      map.set(session.providerId, (map.get(session.providerId) ?? 0) + 1),
    );
    return map;
  }, [scopedSessions]);

  const menuApps = useMemo(
    () =>
      [...availableApps].sort((a, b) => {
        const diff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
        return diff || SESSION_APP_IDS.indexOf(a) - SESSION_APP_IDS.indexOf(b);
      }),
    [availableApps, counts],
  );

  const { search: searchSessions } = useSessionSearch({
    sessions: archiveScopedSessions,
    providerFilter: appFilter,
    providerIds: availableApps,
  });
  const contentProviderIds = useMemo<string[]>(
    () => (appFilter === "all" ? availableApps : [appFilter]),
    [appFilter, availableApps],
  );
  const {
    hits: contentHits,
    status: indexStatus,
    isSearching: isSearchingContent,
    error: contentSearchError,
    retry: retryContentSearch,
    // <FILEBOX_SPECIFIC_CODE>
    controlIndex: controlContentIndex,
    // </FILEBOX_SPECIFIC_CODE>
  } = useSessionContentSearch({
    query,
    enabled: contentSearchEnabled,
    listIsSuccess: isSuccess,
    listUpdatedAt: dataUpdatedAt,
    providerIds: contentProviderIds,
  });
  const contentHitOf = useCallback(
    (session: SessionMeta) =>
      contentHits.get(getContentHitKey(session.providerId, session.sourcePath)),
    [contentHits],
  );
  const trimmedQuery = query.trim();
  // 搜索时全部展开，否则匹配到的会话会藏在收起的项目里
  const isGroupOpen = useCallback(
    (key: string) => trimmedQuery !== "" || expanded.has(key),
    [trimmedQuery, expanded],
  );
  // 元数据命中（前端子串扫描）+ 正文命中（后端索引），按会话去重
  const matches = useMemo(() => {
    const metaMatches = searchSessions(query);
    if (contentHits.size === 0) return sortSessionsByTime(metaMatches);
    const seen = new Set(metaMatches.map(getSessionKey));
    const contentOnly = archiveScopedSessions.filter(
      (session) =>
        contentProviderIds.includes(session.providerId) &&
        !seen.has(getSessionKey(session)) &&
        contentHitOf(session) !== undefined,
    );
    return sortSessionsByTime([...metaMatches, ...contentOnly]);
  }, [
    searchSessions,
    query,
    contentHits,
    archiveScopedSessions,
    contentProviderIds,
    contentHitOf,
  ]);

  // Keep persistence and index cleanup in one operation. Settings refresh before
  // autoSaveSettings finishes (e.g. tray updates); enabling in that gap could
  // rebuild an index which the older disable would then clear. The shared
  // mutation key also keeps the toggle locked if this page is remounted.
  const isTogglingContentSearch =
    useIsMutating({ mutationKey: CONTENT_SEARCH_TOGGLE_KEY }) > 0;
  const contentSearchToggle = useMutation({
    mutationKey: CONTENT_SEARCH_TOGGLE_KEY,
    mutationFn: async (enabled: boolean) => {
      const updates = { sessionContentSearchEnabled: enabled };
      // <FILEBOX_SPECIFIC_CODE>
      // Modern Agents clear locally in the same turn. Keep the original
      // follow-up for Agents that do not yet return a cleanup receipt.
      const saved = await autoSaveSettings(updates);
      if (!enabled && !saved.indexCleared) await sessionsApi.clearContentIndex();
      // Starting indexing is only done here on an explicit toggle-on, never
      // by mounting the page or refreshing the list.
      if (enabled) await sessionsApi.syncContentIndex();
      // </FILEBOX_SPECIFIC_CODE>
    },
    onError: (error) =>
      toast.error(
        t("sessionManager.contentSearchToggleFailed", {
          defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Couldn’t change the message text search setting: {{error}}" /* </FILEBOX_SPECIFIC_CODE> */,
          error: extractErrorMessage(error),
        }),
      ),
  });
  const toggleContentSearch = (enabled: boolean) => {
    // The mutation cache changes synchronously, before React disables the item.
    if (queryClient.isMutating({ mutationKey: CONTENT_SEARCH_TOGGLE_KEY }))
      return;
    contentSearchToggle.mutate(enabled);
  };

  const unknownLabel = t("sessionManager.unknownDirectory", {
    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Unknown directory" /* </FILEBOX_SPECIFIC_CODE> */,
  });
  const codexChatsLabel = t("sessionManager.codexChats", {
    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Codex chats" /* </FILEBOX_SPECIFIC_CODE> */,
  });
  const projectGroups = useMemo(
    () =>
      groupMode === "project"
        ? groupSessionsByProject(matches, unknownLabel, codexChatsLabel)
        : [],
    [groupMode, matches, unknownLabel, codexChatsLabel],
  );
  const timeGroups = useMemo(
    () => (groupMode === "time" ? groupSessionsByTime(matches) : []),
    [groupMode, matches],
  );
  // 阅读页的「上一个 / 下一个」按列表上的顺序走
  const orderedSessions = useMemo(
    () =>
      groupMode === "project"
        ? projectGroups.flatMap((group) => group.sessions)
        : matches,
    [groupMode, projectGroups, matches],
  );

  // <FILEBOX_SPECIFIC_CODE>
  const foundReaderSession = useMemo(
    () =>
      readerKey
        ? (sessions.find((session) => getSessionKey(session) === readerKey) ??
          null)
        : null,
    [sessions, readerKey],
  );
  const lastKnownReaderRef = useRef<{ key: string; session: SessionMeta } | null>(null);
  useEffect(() => {
    if (readerKey && foundReaderSession) {
      lastKnownReaderRef.current = { key: readerKey, session: foundReaderSession };
    }
  }, [readerKey, foundReaderSession]);
  const readerSession =
    foundReaderSession ??
    (readerKey && lastKnownReaderRef.current?.key === readerKey
      ? lastKnownReaderRef.current.session
      : null);
  // </FILEBOX_SPECIFIC_CODE>
  const readerIndex = readerSession
    ? orderedSessions.findIndex(
        (session) => getSessionKey(session) === readerKey,
      )
    : -1;

  // <FILEBOX_SPECIFIC_CODE>
  // Keep an open reader stable across background catalog pagination and 10k
  // window drift; navigation closes only via explicit back / next / prev.
  // </FILEBOX_SPECIFIC_CODE>

  // 从正文命中打开的会话：阅读页带上查询词，并跳到摘录所在的那条消息
  const readerHit = readerSession ? contentHitOf(readerSession) : undefined;
  const readerInitialFind = useMemo(() => {
    if (!trimmedQuery || !readerHit) return undefined;
    const messageIndex =
      readerJump && readerJump.key === readerKey
        ? readerJump.messageIndex
        : readerHit.snippets[0]?.messageIndex;
    return { query: trimmedQuery, messageIndex };
  }, [trimmedQuery, readerHit, readerJump, readerKey]);

  const transcript = useSessionTranscript(
    readerSession?.providerId,
    readerSession?.sourcePath,
  );

  // <FILEBOX_SPECIFIC_CODE> Deleted delete mutation and selection cleanup effect. // </FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// Deleted terminalName memo (preferredTerminal label lookup for one-click resume buttons).
// </FILEBOX_SPECIFIC_CODE>

  const copyText = useCallback(
    async (text: string, message: string) => {
      try {
        await copyToClipboard(text);
        toast.success(message);
      } catch (error) {
        toast.error(
          extractErrorMessage(error) ||
            t("common.error", { defaultValue: "Copy failed" }),
        );
      }
    },
    [t],
  );
  const handleCopy = useCallback(
    (text: string, message: string) => void copyText(text, message),
    [copyText],
  );

// <FILEBOX_SPECIFIC_CODE>
// Deleted handleLaunch (sessionsApi.launchTerminal, launch toasts, openTerminalSettings fallback).
// </FILEBOX_SPECIFIC_CODE>

  const openReader = (session: SessionMeta, messageIndex?: number) => {
    const key = getSessionKey(session);
    setReaderJump(messageIndex === undefined ? null : { key, messageIndex });
    setReaderKey(key);
    focusSoon(["session-reader-back"]);
  };

  const backToList = () => {
    const key = readerKey;
    setReaderKey(null);
    // 阅读页里翻过上一个 / 下一个时，原来那行可能已经滚出虚拟列表：先滚回去再把焦点放回去
    window.setTimeout(() => {
      const index = key
        ? listRows.findIndex((row) => row.kind === "session" && row.key === key)
        : -1;
      if (index >= 0) listVirtualizer.scrollToIndex(index, { align: "auto" });
      requestAnimationFrame(() =>
        focusSoon([key ? openButtonId(key) : "", "session-search"]),
      );
    }, 0);
  };

  // <FILEBOX_SPECIFIC_CODE>
  // Deleted selection, counts, delete confirmation handlers, single/batch delete
  // calls and their cache invalidation and toast logic (read-only filebox).
  // </FILEBOX_SPECIFIC_CODE>

  const toggleGroup = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const refreshList = async () => {
    // <FILEBOX_SPECIFIC_CODE>
    if (supportsScanTasks) {
      try { await sessionsApi.startScan({ force: false }); } catch { /* listPage still refreshes cache */ }
    }
    const result = await refetch();
    if (result.error) {
      toast.error(extractErrorMessage(result.error));
      return;
    }
    // </FILEBOX_SPECIFIC_CODE>
    toast.success(
      t("sessionManager.listRefreshed", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Session list refreshed" /* </FILEBOX_SPECIFIC_CODE> */ }),
    );
  };

  const reloadMessages = async () => {
    const result = (await transcript.refetch()) as { error?: unknown };
    if (!result.error) {
      toast.success(
        t("sessionManager.reloaded", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Session reloaded" /* </FILEBOX_SPECIFIC_CODE> */ }),
      );
    }
  };

  const handleRootKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        '[role="menu"],[role="dialog"],[role="alertdialog"],[role="search"]',
      )
    ) {
      return;
    }
    if (readerSession) {
      backToList();
    // <FILEBOX_SPECIFIC_CODE> Deleted Escape handling for batch selection. // </FILEBOX_SPECIFIC_CODE>
    }
  };

  const appName = (app: string) =>
    isSessionAppId(app) ? APP_DISPLAY_NAME[app] : app;
  const showAppIcon = appFilter === "all";
  const archiveLabels = {
    all: t("sessionManager.allArchiveStates", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "All statuses" /* </FILEBOX_SPECIFIC_CODE> */ }),
    archived: t("sessionManager.archived", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Archived" /* </FILEBOX_SPECIFIC_CODE> */ }),
    unarchived: t("sessionManager.unarchived", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Unarchived" /* </FILEBOX_SPECIFIC_CODE> */ }),
  };
  const totalCount = scopedSessions.length;
  const currentCount =
    appFilter === "all" ? totalCount : (counts.get(appFilter) ?? 0);
  const noSessionsLabel = t("sessionManager.noSessionsCount", {
    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "None" /* </FILEBOX_SPECIFIC_CODE> */,
  });
  const loadingSessionsLabel = t("sessionManager.loadingSessions", {
    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Loading sessions..." /* </FILEBOX_SPECIFIC_CODE> */,
  });
  // 首次加载时还不知道各应用有几条会话，计数位先转圈，别显示「0 / 无会话」
  const countSpinner = (
    <>
      <Loader2
        aria-hidden="true"
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 12, "width": 12, "flexShrink": 0, "animation": "spin 0.9s linear infinite"})}/* </FILEBOX_SPECIFIC_CODE> */
        strokeWidth={2}
      />
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{loadingSessionsLabel}</span>
    </>
  );

  // ─── 列表行 ────────────────────────────────────────────────────────────
  const renderRow = (session: SessionMeta, bordered: boolean) => {
    const key = getSessionKey(session);
    return (
      <SessionItem
        key={key}
        session={session}
        showAppIcon={showAppIcon}
        showDir={groupMode === "time"}
        /* <FILEBOX_SPECIFIC_CODE> Deleted selectionMode and isChecked (read-only filebox). </FILEBOX_SPECIFIC_CODE> */
        searchQuery={trimmedQuery}
        contentHit={trimmedQuery ? contentHitOf(session) : undefined}
        /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop launchTerminal= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
        bordered={bordered}
        openButtonId={openButtonId(key)}
        onOpen={() => openReader(session)}
        onOpenAt={(messageIndex) => openReader(session, messageIndex)}
        /* <FILEBOX_SPECIFIC_CODE> Deleted onToggleChecked and onStartSelect (read-only filebox). </FILEBOX_SPECIFIC_CODE> */
        /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop onLaunch= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
        /* <FILEBOX_SPECIFIC_CODE> */ /* Modified onCopyResume below */
        onCopyResume={() =>
          session.resumeCommand &&
          handleCopy(
            session.resumeCommand,
            t("sessionManager.resumeCommandCopied", { defaultValue: "Resume command copied" }),
          )
        }
        /* </FILEBOX_SPECIFIC_CODE> */
        onCopyId={() =>
          handleCopy(
            session.sessionId,
            t("sessionManager.sessionIdCopied", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Session ID copied" /* </FILEBOX_SPECIFIC_CODE> */,
            }),
          )
        }
        onCopySource={() =>
          session.sourcePath &&
          handleCopy(
            session.sourcePath,
            t("sessionManager.sourcePathCopied", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Source file path copied" /* </FILEBOX_SPECIFIC_CODE> */,
            }),
          )
        }
        /* <FILEBOX_SPECIFIC_CODE> Deleted onDelete (read-only filebox). </FILEBOX_SPECIFIC_CODE> */
      />
    );
  };

  const bucketLabel = (bucket: SessionTimeBucket) =>
    ({
      today: t("sessionManager.bucketToday", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Today" /* </FILEBOX_SPECIFIC_CODE> */ }),
      yesterday: t("sessionManager.bucketYesterday", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Yesterday" /* </FILEBOX_SPECIFIC_CODE> */ }),
      thisWeek: t("sessionManager.bucketThisWeek", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "This week" /* </FILEBOX_SPECIFIC_CODE> */ }),
      earlier: t("sessionManager.bucketEarlier", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Earlier" /* </FILEBOX_SPECIFIC_CODE> */ }),
    })[bucket];

  // 列表虚拟化：几千个会话也只渲染可视区域和前后几行。分组标题和会话行拍平成一列，
  // 项目分组的标题用 rangeExtractor 留在渲染范围里并吸顶（原来的 sticky 效果）。
  const listRows = useMemo<SessionListRow[]>(() => {
    const rows: SessionListRow[] = [];
    if (groupMode === "time") {
      timeGroups.forEach((group, groupIndex) => {
        rows.push({
          kind: "time",
          key: `time:${group.bucket}`,
          bucket: group.bucket,
          first: groupIndex === 0,
        });
        group.sessions.forEach((session, index) =>
          rows.push({
            kind: "session",
            key: getSessionKey(session),
            session,
            bordered: index > 0,
          }),
        );
      });
    } else {
      projectGroups.forEach((group, groupIndex) => {
        rows.push({
          kind: "project",
          key: `project:${group.key}`,
          group,
          first: groupIndex === 0,
        });
        if (!isGroupOpen(group.key)) return;
        group.sessions.forEach((session) =>
          rows.push({
            kind: "session",
            key: getSessionKey(session),
            session,
            bordered: true,
          }),
        );
      });
    }
    return rows;
  }, [groupMode, timeGroups, projectGroups, isGroupOpen]);

  const stickyIndexes = useMemo(
    () =>
      listRows.flatMap((row, index) => (row.kind === "project" ? [index] : [])),
    [listRows],
  );
  const activeStickyRef = useRef<number | null>(null);
  const rangeExtractor = useCallback(
    (range: Range) => {
      // <FILEBOX_SPECIFIC_CODE>
      let lo = 0;
      let hi = stickyIndexes.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (stickyIndexes[mid] <= range.startIndex) lo = mid + 1;
        else hi = mid;
      }
      const active = stickyIndexes[lo - 1];
      // </FILEBOX_SPECIFIC_CODE>
      activeStickyRef.current = active ?? null;
      const next = new Set(defaultRangeExtractor(range));
      if (active !== undefined) next.add(active);
      return [...next].sort((x, y) => x - y);
    },
    [stickyIndexes],
  );
  const listScrollRef = useRef<HTMLDivElement>(null);
  const listVirtualizer = useVirtualizer({
    /* <FILEBOX_SPECIFIC_CODE> */ rows: listRows, /* </FILEBOX_SPECIFIC_CODE> */
    count: listRows.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: (index) => {
      const row = listRows[index];
      if (row?.kind === "session" && trimmedQuery) {
        /* <FILEBOX_SPECIFIC_CODE> */return getSessionRowHeight(contentHitOf(row.session));/* </FILEBOX_SPECIFIC_CODE> */
      }
      return LIST_ROW_HEIGHT[row?.kind ?? "session"];
    },
    getItemKey: (index) => listRows[index]?.key ?? index,
    overscan: 10,
    rangeExtractor,
    // 阅读页打开时列表是 display:none，ResizeObserver 会报 0×0。照收的话虚拟列表把行全卸掉，
    // 返回时先画一帧空列表、等下一次测量才回来；忽略这种尺寸，原来的行一直留着
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => {
        if (rect.width === 0 && rect.height === 0) return;
        cb(rect);
      }),
  });
  // 正文命中改变了行高（行下方的摘录），已缓存的位置要重新算
  useEffect(() => {
    listVirtualizer.measure();
  /* <FILEBOX_SPECIFIC_CODE> */}, [listVirtualizer, contentHits, trimmedQuery]);/* </FILEBOX_SPECIFIC_CODE> */

  const renderProjectHeader = (
    group: (typeof projectGroups)[number],
    first: boolean,
  ) => {
    const open = isGroupOpen(group.key);
    const fullPath = group.projectDir ? shortenHomePath(group.projectDir) : "";
    const pathHead = fullPath.endsWith(group.label)
      ? fullPath.slice(0, fullPath.length - group.label.length)
      : fullPath;
    const pathTail = fullPath.endsWith(group.label) ? group.label : "";
    let meta: string;
    if (appFilter === "all") {
      const perApp = new Map<string, number>();
      group.sessions.forEach((session) =>
        perApp.set(
          session.providerId,
          (perApp.get(session.providerId) ?? 0) + 1,
        ),
      );
      meta = Array.from(perApp.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([app, count]) => `${appName(app)} ${count}`)
        .join(" · ");
    } else {
      meta = t("sessionManager.groupMeta", {
        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{count}} sessions, {{time}}" /* </FILEBOX_SPECIFIC_CODE> */,
        count: group.sessions.length,
        time: formatRelativeTime(group.latest, t),
      });
    }
    return (
      <div
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex', "height": 36, "alignItems": 'center', "gap": 12, "background": c.bgSubtle, "paddingInlineEnd": 12, "paddingInlineStart": 10}), ...((!first ? {"borderTopWidth": 1, "borderTopStyle": 'solid', "borderColor": c.border} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <h3 /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "display": 'flex', "minWidth": 0, "flex": '1 1 0%', "fontSize": 13, "fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => toggleGroup(group.key)}
            title={group.projectDir ?? undefined}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 28, "width": '100%', "minWidth": 0, "maxWidth": '100%', "alignItems": 'center', "gap": 10, "borderRadius": radius.sm, "paddingInlineEnd": 8, "paddingInlineStart": 6, "textAlign": 'left', "fontWeight": 600})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            <ChevronDown
              aria-hidden="true"
              strokeWidth={2}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 16, "width": 16, "flexShrink": 0, "color": c.textSecondary, "transition": "transform 120ms ease"}), ...(!open ? { transform: "rotate(-90deg)" } : {})})}/* </FILEBOX_SPECIFIC_CODE> */
            />
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": "hidden", "textOverflow": "ellipsis", "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{group.label}</span>
            {fullPath && (
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": compact ? "none" : "flex", "minWidth": 0, "overflow": "hidden", "whiteSpace": 'nowrap', "fontSize": 12, "fontWeight": 400, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{pathHead}</span>
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>{pathTail}</span>
              </span>
            )}
          </button>
        </h3>
        <span
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "maxWidth": compact ? "47%" : "55%", "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 12, "fontVariantNumeric": 'tabular-nums', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
          title={meta}
        >
          {meta}
        </span>
      </div>
    );
  };

  const renderList = () => (
    <div
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "width": '100%'}, { height: listVirtualizer.getTotalSize() })}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {listVirtualizer.getVirtualItems().map((item) => {
        const row = listRows[item.index];
        if (!row) return null;
        const sticky = activeStickyRef.current === item.index;
        return (
          <div
            key={item.key}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"left": 0, "right": 0, "top": 0}), ...((sticky ? {"position": 'sticky', "zIndex": "2"} : {"position": 'absolute'}))}, sticky ? undefined : { transform: `translateY(${item.start}px)` })}/* </FILEBOX_SPECIFIC_CODE> */
          >
            {row.kind === "time" ? (
              <h3
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"margin": 0, "display": 'flex', "height": 28, "alignItems": 'flex-end', "paddingLeft": 16, "paddingRight": 16, "paddingBottom": 2, "fontSize": 12, "fontWeight": 600, "color": c.textSecondary}), ...((!row.first ? {"borderTopWidth": 1, "borderTopStyle": 'solid', "borderColor": c.border} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                {bucketLabel(row.bucket)}
              </h3>
            ) : row.kind === "project" ? (
              renderProjectHeader(row.group, row.first)
            ) : (
              renderRow(row.session, row.bordered)
            )}
          </div>
        );
      })}
    </div>
  );

  // ─── 空状态 ────────────────────────────────────────────────────────────
  const renderEmpty = () => {
    // <FILEBOX_SPECIFIC_CODE>
    if (listError) {
      return <EmptyState title="Couldn’t load sessions" hint={extractErrorMessage(listError)}
        action="Retry" onAction={refreshList} />;
    }
    // </FILEBOX_SPECIFIC_CODE>
    if (trimmedQuery) {
      // 正文索引查不出来时，空结果不代表「正文里没有这个词」
      if (contentSearchEnabled && contentSearchError) {
        return (
          <EmptyState
            title={t("sessionManager.contentSearchFailed", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Text search failed, so only titles, folders and first/last messages can be searched right now" /* </FILEBOX_SPECIFIC_CODE> */,
            })}
            hint={contentSearchError}
            primaryAction={{
              label: t("common.retry", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Retry" /* </FILEBOX_SPECIFIC_CODE> */ }),
              onClick: retryContentSearch,
            }}
            action={t("sessionManager.clearSearchAction", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Clear search" /* </FILEBOX_SPECIFIC_CODE> */,
            })}
            onAction={() => {
              setQuery("");
              focusSoon(["session-search"]);
            }}
          />
        );
      }
      return (
        <EmptyState
          title={
            contentSearchEnabled
              ? t("sessionManager.emptySearchContent", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "No session title, folder or message text contains “{{query}}”" /* </FILEBOX_SPECIFIC_CODE> */,
                  query: trimmedQuery,
                })
              : t("sessionManager.emptySearch", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "No session titles, folders or first/last messages match “{{query}}”" /* </FILEBOX_SPECIFIC_CODE> */,
                  query: trimmedQuery,
                })
          }
          hint={
            contentSearchEnabled
              ? undefined
              : t("sessionManager.emptySearchEnableContentHint", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Turning this on builds a local index of message text" /* </FILEBOX_SPECIFIC_CODE> */,
                })
          }
          primaryAction={
            contentSearchEnabled
              ? undefined
              : {
                  label: t("sessionManager.emptySearchEnableContent", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Search message text" /* </FILEBOX_SPECIFIC_CODE> */,
                  }),
                  disabled: isTogglingContentSearch,
                  onClick: () => toggleContentSearch(true),
                }
          }
          action={t("sessionManager.clearSearchAction", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Clear search" /* </FILEBOX_SPECIFIC_CODE> */,
          })}
          onAction={() => {
            setQuery("");
            focusSoon(["session-search"]);
          }}
        />
      );
    }
    if (activeArchiveFilter !== "all") {
      return (
        <EmptyState
          title={t("sessionManager.noArchiveMatches", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "No sessions match this archive status." /* </FILEBOX_SPECIFIC_CODE> */,
          })}
          action={archiveLabels.all}
          onAction={() => setArchiveFilter("all")}
        />
      );
    }
    return (
      <EmptyState
        title={
          appFilter === "all"
            ? t("sessionManager.emptyAll", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "No sessions yet" /* </FILEBOX_SPECIFIC_CODE> */,
              })
            : t("sessionManager.emptyApp", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "No {{app}} sessions yet" /* </FILEBOX_SPECIFIC_CODE> */,
                app: appName(appFilter),
              })
        }
        hint={
          appFilter === "all"
            ? undefined
            : t("sessionManager.emptyAppHint", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Filebox reads session data from {{path}}" /* </FILEBOX_SPECIFIC_CODE> */,
                path: SESSION_SOURCE_PATHS[appFilter][0],
              })
        }
        action={t("common.refresh", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Refresh" /* </FILEBOX_SPECIFIC_CODE> */ })}
        onAction={() => void refreshList()}
      />
    );
  };

  const piStatus = piSessionDiscovery.data?.status;

  return (
    <div
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minHeight": 0, "flex": '1 1 0%', "flexDirection": 'column'})}/* </FILEBOX_SPECIFIC_CODE> */
      /* <FILEBOX_SPECIFIC_CODE> */ref={pageRef}/* </FILEBOX_SPECIFIC_CODE> */
      onKeyDown={handleRootKeyDown}
      onWheel={(event) => event.stopPropagation()}
    >
      {/* <FILEBOX_SPECIFIC_CODE> */}<CompactSessions.Provider value={compact}>{/* </FILEBOX_SPECIFIC_CODE> */}
      {/* 阅读页自己画页头（返回、会话名和会话的操作并在一条里），这里只在列表时画 */}
      {!readerSession && (
        <AppPageHeader
          icon={<History /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 20, "width": 20})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={1.5} />}
          title={t("nav.sessions", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Sessions" /* </FILEBOX_SPECIFIC_CODE> */ })}
          titleExtra={
            <HelpTip
              title={t("sessionManager.helpTitle", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Where sessions come from" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            >
              {t("sessionManager.helpBody", {
                defaultValue:
                  /* <FILEBOX_SPECIFIC_CODE> */ "Filebox reads the session records each app keeps on this computer. See “Where sessions are stored” in the ⋯ menu. Claude Desktop has no session records of its own." /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </HelpTip>
          }
          actions={
            <DropdownMenu>
              <HoverTip content={t("common.more", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "More" /* </FILEBOX_SPECIFIC_CODE> */ })}>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="quiet"
                    size="icon-compact"
                    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 32, "width": 32})}/* </FILEBOX_SPECIFIC_CODE> */
                    aria-label={t("sessionManager.moreActions", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "More session actions" /* </FILEBOX_SPECIFIC_CODE> */,
                    })}
                  >
                    <MoreHorizontal /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ />
                  </Button>
                </DropdownMenuTrigger>
              </HoverTip>
              <DropdownMenuContent
                align="end"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": "196px", "borderRadius": radius.lg, "padding": 4, "boxShadow": shadow.md})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <DropdownMenuItem
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
                  onSelect={() => void refreshList()}
                >
                  {t("sessionManager.refreshList", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Refresh list" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </DropdownMenuItem>
                {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): Select multiple menu item. </FILEBOX_SPECIFIC_CODE> */}
                {/* <FILEBOX_SPECIFIC_CODE> */}{/* Deleted preferred-terminal menu block */}{/* </FILEBOX_SPECIFIC_CODE> */}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  role="menuitemcheckbox"
                  aria-checked={contentSearchEnabled}
                  disabled={isTogglingContentSearch || !settings}
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
                  onSelect={() => toggleContentSearch(!contentSearchEnabled)}
                >
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%', "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {t("sessionManager.contentSearchToggle", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Search message text" /* </FILEBOX_SPECIFIC_CODE> */,
                    })}
                  </span>
                  <Check
                    aria-hidden="true"
                    strokeWidth={1.5}
                    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 14, "width": 14, "flexShrink": 0}), ...((!contentSearchEnabled ? {"visibility": 'hidden'} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
                  />
                </DropdownMenuItem>
                <DropdownMenuItem
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
                  onSelect={() => setWhereOpen(true)}
                >
                  {t("sessionManager.whereMenu", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Where sessions are stored" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
      )}

      <div id="main-content" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minHeight": 0, "flex": '1 1 0%', "flexDirection": 'column'})}/* </FILEBOX_SPECIFIC_CODE> */>
        {/* <FILEBOX_SPECIFIC_CODE> */}
        {supportsScanTasks && (
          <ScanProgress compact={compact} readerOpen={Boolean(readerSession)} />
        )}
        {/* </FILEBOX_SPECIFIC_CODE> */}
        {readerSession && (
          <SessionReader
            key={readerKey}
            session={readerSession}
            appName={appName(readerSession.providerId)}
            transcript={transcript}
            listQuery={trimmedQuery}
            initialFind={readerInitialFind}
            /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop launchTerminal= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
            hasPrev={readerIndex > 0}
            hasNext={
              readerIndex >= 0 && readerIndex < orderedSessions.length - 1
            }
            onPrev={() =>
              readerIndex > 0 &&
              setReaderKey(getSessionKey(orderedSessions[readerIndex - 1]))
            }
            onNext={() =>
              readerIndex >= 0 &&
              readerIndex < orderedSessions.length - 1 &&
              setReaderKey(getSessionKey(orderedSessions[readerIndex + 1]))
            }
            onBack={backToList}
            /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop onLaunch= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
            onCopy={handleCopy}
            /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop onOpenTerminalSettings= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
            onReload={() => void reloadMessages()}
            /* <FILEBOX_SPECIFIC_CODE> Deleted onDelete (read-only filebox). </FILEBOX_SPECIFIC_CODE> */
          />
        )}

        {/* 列表在阅读页打开时只是藏起来，返回后滚动位置还在 */}
        <div
          hidden={Boolean(readerSession)}
          /* <FILEBOX_SPECIFIC_CODE> */style={hiddenStyle(mergeStyles({...({"display": 'flex', "minHeight": 0, "flex": '1 1 0%', "flexDirection": 'column'}), ...((readerSession ? {"display": 'none'} : {}))}), Boolean(readerSession))}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "flexWrap": 'wrap', "alignItems": 'center', "gap": 8, "paddingLeft": gutter, "paddingRight": gutter, "paddingTop": 14})}/* </FILEBOX_SPECIFIC_CODE> */>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="neutral"
                  size="regular"
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0, "gap": 8, "paddingInlineEnd": 8, "paddingInlineStart": 10})}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {t("sessionManager.appPrefix", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "App: " /* </FILEBOX_SPECIFIC_CODE> */ })}
                  </span>
                  {appFilter === "all" ? (
                    <LayoutGrid
                      aria-hidden="true"
                      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
                      strokeWidth={2}
                    />
                  ) : (
                    <AppGlyph
                      app={appFilter}
                      size={16}
                      badgeClassName="bg-surface"
                    />
                  )}
                  <span>
                    {appFilter === "all"
                      ? t("sessionManager.allApps", {
                          defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "All apps" /* </FILEBOX_SPECIFIC_CODE> */,
                        })
                      : appName(appFilter)}
                  </span>
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 12, "fontWeight": 400, "fontVariantNumeric": 'tabular-nums', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {isLoading
                      ? countSpinner
                      : currentCount || appFilter === "all"
                        ? currentCount
                        : noSessionsLabel}
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
                    strokeWidth={2}
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                aria-label={t("sessionManager.chooseApp", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Choose app" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": "240px", "borderRadius": radius.lg, "padding": 4, "boxShadow": shadow.md})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <AppMenuItem
                  pressed={appFilter === "all"}
                  icon={
                    <LayoutGrid
                      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
                      strokeWidth={1.5}
                    />
                  }
                  label={t("sessionManager.allApps", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "All apps" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                  count={isLoading ? countSpinner : String(totalCount)}
                  onSelect={() => setAppFilter("all")}
                />
                <DropdownMenuSeparator />
                {menuApps.map((app) => {
                  const count = counts.get(app) ?? 0;
                  const empty = !isLoading && count === 0;
                  return (
                    <AppMenuItem
                      key={app}
                      pressed={appFilter === app}
                      dimmed={empty}
                      icon={
                        <AppGlyph
                          app={app}
                          size={16}
                          badgeClassName="bg-popover"
                          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((empty ? {} : {}))}/* </FILEBOX_SPECIFIC_CODE> */
                        />
                      }
                      label={APP_DISPLAY_NAME[app]}
                      count={
                        isLoading
                          ? countSpinner
                          : count
                            ? String(count)
                            : noSessionsLabel
                      }
                      onSelect={() => setAppFilter(app)}
                    />
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>

            <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "minWidth": 128, "flex": '1 1 0%'})}/* </FILEBOX_SPECIFIC_CODE> */>
              <SearchField
                id="session-search"
                ref={searchRef}
                busy={isSearchingContent}
                value={query}
                onValueChange={setQuery}
                clearLabel={t("sessionManager.clearSearch", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Clear search" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                aria-label={t("sessionManager.searchSessions", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Search sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                placeholder={
                  contentSearchEnabled
                    ? t("sessionManager.searchPlaceholderContent", {
                        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Search titles, folders, message text or session IDs" /* </FILEBOX_SPECIFIC_CODE> */,
                      })
                    : t("sessionManager.searchPlaceholder", {
                        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Search titles, folders, first/last messages or session IDs" /* </FILEBOX_SPECIFIC_CODE> */,
                      })
                }
                autoComplete="off"
              />
              <span role="status" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
                {trimmedQuery
                  ? t("sessionManager.foundCount", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{count}} sessions found" /* </FILEBOX_SPECIFIC_CODE> */,
                      count: matches.length,
                    })
                  : ""}
              </span>
            </div>

            {appFilter === "codex" && (
              <Select
                value={archiveFilter}
                onValueChange={(value: ArchiveFilter) =>
                  setArchiveFilter(value)
                }
              >
                <SelectTrigger
                  aria-label={t("sessionManager.archiveStatus", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Archive status" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 32, "width": 'auto', "maxWidth": 192, "gap": 8})}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["all", "archived", "unarchived"] as const).map(
                    (status) => (
                      <SelectItem key={status} value={status}>
                        {archiveLabels[status]}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            )}

            <SegmentedControl<GroupMode>
              aria-label={t("sessionManager.groupBy", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Group by" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
              value={groupMode}
              onValueChange={setGroupMode}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 32, "flexShrink": 0, "borderRadius": "8px"})}/* </FILEBOX_SPECIFIC_CODE> */
              items={[
                {
                  value: "time",
                  label: t("sessionManager.groupByTime", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "By time" /* </FILEBOX_SPECIFIC_CODE> */,
                  }),
                },
                {
                  value: "project",
                  label: t("sessionManager.groupByProject", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "By project" /* </FILEBOX_SPECIFIC_CODE> */,
                  }),
                },
              ]}
            />
          </div>

          {/* 还有标题/目录命中时列表照常显示，只在上面说明正文部分不可用；
              一条都没命中时由空状态承载同样的说明（见 renderEmpty） */}
          {trimmedQuery &&
            contentSearchEnabled &&
            contentSearchError &&
            matches.length > 0 && (
              <div role="status" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": gutter, "marginRight": gutter, "marginTop": 8, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
                <Notice
                  tone="warning"
                  title={t("sessionManager.contentSearchFailed", {
                    defaultValue:
                      /* <FILEBOX_SPECIFIC_CODE> */ "Text search failed, so only titles, folders and first/last messages can be searched right now" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                  actions={
                    <Button
                      variant="neutral"
                      size="compact"
                      onClick={retryContentSearch}
                    >
                      {t("common.retry", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Retry" /* </FILEBOX_SPECIFIC_CODE> */ })}
                    </Button>
                  }
                >
                  {contentSearchError}
                </Notice>
              </div>
            )}

          {/* <FILEBOX_SPECIFIC_CODE> */}
          {trimmedQuery && contentSearchEnabled && indexStatus && (() => {
            const indexedSources = indexStatus.indexedSources;
            const coverageTotal = Math.max(indexStatus.total || 0, sessions.length);
            const incompleteCoverage = coverageTotal > 0 && (
              (indexedSources != null && indexedSources < coverageTotal) ||
              (indexStatus.state != null && indexStatus.state !== "completed" && indexStatus.state !== "idle") ||
              (indexStatus.state == null && indexStatus.running)
            );
            const st = indexStatus.state;
            const cancelled = st === "cancelled";
            const failed = st === "failed" || (!st && Boolean(indexStatus.error) && !indexStatus.running);
            const ftsBusy = indexStatus.running || st === "throttled" || st === "paused";
            if (!indexStatus.running && !incompleteCoverage && st !== "paused" && !cancelled && !failed) return null;
            const runControl = (action: "pause" | "resume" | "cancel") => {
              void controlContentIndex(action)
                .then(() => queryClient.invalidateQueries({ queryKey: ["sessionContentSearch"] }))
                .catch((error) => toast.error(extractErrorMessage(error)));
            };
            return (
              <div
                role="status"
                style={{ marginLeft: gutter, marginRight: gutter, marginTop: 8, flexShrink: 0, display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: c.textSecondary }}
              >
                {cancelled ? (
                  <span>Message text indexing was stopped; results cover already-indexed sessions only.</span>
                ) : failed ? (
                  <span>Message text indexing failed{indexStatus.error ? `: ${indexStatus.error}` : "."}</span>
                ) : incompleteCoverage ? (
                  <span>
                    Search results currently cover {indexedSources ?? Math.min(indexStatus.processed, coverageTotal)} of {coverageTotal} sessions.
                    {indexStatus.running ? ` Indexing message text (${indexStatus.processed}/${indexStatus.total || coverageTotal}).` : ""}
                  </span>
                ) : null}
                {indexStatus.throttleReason && st !== "paused" && <span>{indexStatus.throttleReason}</span>}
                {(ftsBusy || cancelled || failed) && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {st === "paused" || cancelled || failed ? (
                      <Button size="compact" variant="quiet" onClick={() => runControl("resume")}>{failed ? "Retry text indexing" : "Resume text indexing"}</Button>
                    ) : st != null ? (
                      <Button size="compact" variant="quiet" onClick={() => runControl("pause")}>Pause text indexing</Button>
                    ) : null}
                    {ftsBusy && st !== "paused" && st != null && (
                      <Button size="compact" variant="quiet" onClick={() => runControl("cancel")}>Cancel</Button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
          {trimmedQuery && !supportsScanTasks && indexStatus?.running && (
            <p
              role="status"
              style={{ margin: 0, marginLeft: gutter, marginRight: gutter, marginTop: 8, flexShrink: 0, fontSize: 12, color: c.textSecondary }}
            >
              {t("sessionManager.contentIndexing", {
                defaultValue: "Indexing message text ({{processed}}/{{total}}). Text matches may be incomplete",
                processed: indexStatus.processed,
                total: indexStatus.total,
              })}
            </p>
          )}
          {/* </FILEBOX_SPECIFIC_CODE> */}

          {fromApp === "claude-desktop" && appFilter === "claude" && (
            <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginLeft": gutter, "marginRight": gutter, "marginTop": 8, "flexShrink": 0, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.desktopNote", {
                defaultValue:
                  /* <FILEBOX_SPECIFIC_CODE> */ "Claude Desktop has no session records of its own. Showing Claude Code sessions." /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </p>
          )}

          {appFilter === "dsh" && (
            <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginLeft": gutter, "marginRight": gutter, "marginTop": 8, "flexShrink": 0, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.dshMergedNote", {
                defaultValue:
                  /* <FILEBOX_SPECIFIC_CODE> */ "DeepSeek Harness Web and Desktop share one set of session records, shown together here." /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </p>
          )}

          {appFilter === "pi" && piStatus === "requires_project_context" && (
            <div role="status" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": gutter, "marginRight": gutter, "marginTop": 12, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
              <Notice
                tone="warning"
                title={
                  <>
                    {t("sessionManager.piRelativeSessionDir")}{" "}
                    <code /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontFamily": font.mono, "fontSize": 12})}/* </FILEBOX_SPECIFIC_CODE> */>
                      {piSessionDiscovery.data?.status ===
                      "requires_project_context"
                        ? piSessionDiscovery.data.configuredPath
                        : ""}
                    </code>
                  </>
                }
              />
            </div>
          )}
          {appFilter === "pi" &&
            (piStatus === "unavailable" || piSessionDiscovery.isError) && (
              <div role="alert" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": gutter, "marginRight": gutter, "marginTop": 12, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
                <Notice
                  tone="danger"
                  title={t("sessionManager.piDiscoveryUnavailable", {
                    error:
                      piSessionDiscovery.data?.status === "unavailable"
                        ? piSessionDiscovery.data.reason
                        : extractErrorMessage(piSessionDiscovery.error),
                  })}
                />
              </div>
            )}

          {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): select all, clear and exit selection controls. </FILEBOX_SPECIFIC_CODE> */}

          {isLoading ? (
            <div
              role="status"
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flex": '1 1 0%', "alignItems": 'center', "justifyContent": 'center', "gap": 8, "fontSize": 13, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
            >
              <Loader2
                aria-hidden="true"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16, "flexShrink": 0, "animation": "spin 0.9s linear infinite"})}/* </FILEBOX_SPECIFIC_CODE> */
                strokeWidth={2}
              />
              {loadingSessionsLabel}
            </div>
          ) : matches.length === 0 ? (
            renderEmpty()
          ) : (
            <>
              <div
                role="region"
                aria-label={t("sessionManager.sessionList", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                ref={listScrollRef}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": gutter, "marginRight": gutter, "marginTop": 12, "minHeight": 0, "flexShrink": 1, "overflowY": 'auto', "borderRadius": radius.lg, "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.surface}, { scrollPaddingTop: groupMode === "project" ? 44 : 8 })}/* </FILEBOX_SPECIFIC_CODE> */
              >
                {renderList()}
              </div>
              {appFilter === "hermes" && (
                <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginLeft": gutter, "marginRight": gutter, "marginTop": 8, "flexShrink": 0, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                  {t("sessionManager.hermesLimit", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Hermes shows only the latest 500 sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </p>
              )}
              <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flex": '1 1 0%'})}/* </FILEBOX_SPECIFIC_CODE> */ />
            </>
          )}
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */ />

          {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): selected count and batch delete bar. </FILEBOX_SPECIFIC_CODE> */}
        </div>
      </div>

      {/* <FILEBOX_SPECIFIC_CODE> Deleted session deletion UI (read-only filebox): SessionDeleteDialog. </FILEBOX_SPECIFIC_CODE> */}
      <SessionSourcesDialog
        open={whereOpen}
        onClose={() => setWhereOpen(false)}
      />
      {/* <FILEBOX_SPECIFIC_CODE> */}</CompactSessions.Provider>{/* </FILEBOX_SPECIFIC_CODE> */}
    </div>
  );
}

function AppMenuItem({
  pressed,
  dimmed = false,
  icon,
  label,
  count,
  onSelect,
}: {
  pressed: boolean;
  dimmed?: boolean;
  icon: React.ReactNode;
  label: string;
  count: React.ReactNode;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem
      role="menuitemradio"
      aria-checked={pressed}
      onSelect={onSelect}
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({}), ...({"gap": 8, "paddingInlineEnd": 8}), ...((pressed ? {"fontWeight": 500} : {})), ...((dimmed ? {"color": c.textMuted} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {icon}
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%', "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{label}</span>
      <span
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"fontSize": 12, "fontWeight": 400, "fontVariantNumeric": 'tabular-nums'}), ...((dimmed ? {"color": c.textMuted} : {"color": c.textSecondary}))})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {count}
      </span>
      <Check
        aria-hidden="true"
        strokeWidth={1.5}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 14, "width": 14, "flexShrink": 0}), ...((!pressed ? {"visibility": 'hidden'} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
      />
    </DropdownMenuItem>
  );
}

function EmptyState({
  title,
  hint,
  primaryAction,
  action,
  onAction,
}: {
  title: string;
  hint?: string;
  /** 排在 action 前面的实心按钮（如没开正文搜索时的「搜索消息正文」） */
  primaryAction?: { label: string; disabled?: boolean; onClick: () => void };
  action: string;
  onAction: () => void;
}) {
  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minHeight": 0, "flex": '1 1 0%', "flexDirection": 'column', "alignItems": 'center', "justifyContent": 'center', "gap": 6, "paddingLeft": 24, "paddingRight": 24, "paddingBottom": 40, "textAlign": 'center'})}/* </FILEBOX_SPECIFIC_CODE> */>
      <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "maxWidth": "560px", "fontSize": 12, "fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>{title}</p>
      {hint && <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>{hint}</p>}
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 10, "display": 'flex', "flexWrap": 'wrap', "alignItems": 'center', "justifyContent": 'center', "gap": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
        {primaryAction && (
          <Button
            variant="solid"
            size="regular"
            disabled={primaryAction.disabled}
            onClick={primaryAction.onClick}
          >
            {primaryAction.label}
          </Button>
        )}
        <Button variant="neutral" size="regular" onClick={onAction}>
          {action}
        </Button>
      </div>
    </div>
  );
}
