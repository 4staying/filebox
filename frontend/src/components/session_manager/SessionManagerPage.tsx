// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/SessionManagerPage.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */import { c, font, radius, shadow } from "../../theme";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */import { mergeStyles, hiddenStyle } from "./styleUtils";/* </FILEBOX_SPECIFIC_CODE> */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "./i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Range,
} from "./virtualizer";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { toast } from "./compat/toast";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "./queryRuntime";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  Check,
  ChevronDown,
  History,
  LayoutGrid,
  Loader2,
  MoreHorizontal,
} from "./icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useSessionSearch } from "./hooks/useSessionSearch";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  getContentHitKey,
  useSessionContentSearch,
} from "./hooks/useSessionContentSearch";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useSettings } from "./compat/useSettings";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  piKeys,
  useDeleteSessionMutation,
  useSessionsQuery,
  useSettingsQuery,
} from "./compat/query";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { sessionsApi, type AppId } from "./compat/api";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { SessionMeta } from "./types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { isAppManaged, resolveVisibleApps } from "./compat/appConfig";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Button } from "./ui/button";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { HelpTip } from "./ui/help-tip";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Notice } from "./ui/notice";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { SegmentedControl } from "./ui/segmented-control";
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
import { AppPageHeader } from "./compat/AppPageHeader";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { AppGlyph, APP_DISPLAY_NAME } from "./compat/AppGlyph";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { extractErrorMessage } from "./compat/errors";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { copyText as copyToClipboard } from "./compat/clipboard";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ./compat/platform (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { SearchField } from "./ui/search-field";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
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
import { getSessionRowHeight, SessionItem } from "./SessionItem";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { SessionReader } from "./reader/SessionReader";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { sessionKeys, useSessionTranscript } from "./query/sessions";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { SessionDeleteDialog, SessionSourcesDialog } from "./SessionDialogs";
import {
  canDeleteSession,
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
type DeleteSource = "row" | "reader" | "bar";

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

const linkButton =
  /* <FILEBOX_SPECIFIC_CODE> */({"height": "22px", "borderRadius": "4px", "paddingLeft": 2, "paddingRight": 2, "fontSize": 12, "color": c.text, "textDecoration": 'underline'}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

interface SessionManagerPageProps {
  /** 初始的应用筛选：侧栏进来是 "all"，应用页 ⋯ 进来是那个应用 */
  appId: string;
  /** 侧栏上当前的应用（从 Claude Desktop 进来时要提示一句） */
  fromApp?: AppId;
  /** 打开设置里的「首选终端」 */
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
}

export function SessionManagerPage({
  appId,
  fromApp,
  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
}: SessionManagerPageProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data, dataUpdatedAt, isSuccess, isLoading, refetch } =
    useSessionsQuery();
  const sessions = useMemo(() => data ?? [], [data]);
  const { data: settings } = useSettingsQuery();
  const { updateSettings, autoSaveSettings } = useSettings({
    loadDirectories: false,
    loadMetadata: false,
  });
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
  const [readerKey, setReaderKey] = useState<string | null>(null);
  // 点了行下方某条摘录打开的：跳到那条消息，而不是最相关的那条
  const [readerJump, setReaderJump] = useState<{
    key: string;
    messageIndex: number;
  } | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [deleteTargets, setDeleteTargets] = useState<SessionMeta[] | null>(
    null,
  );
  const deleteSourceRef = useRef<DeleteSource>("row");
  const [isBatchDeleting, setIsBatchDeleting] = useState(false);
  const [whereOpen, setWhereOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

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
    queryFn: /* <FILEBOX_SPECIFIC_CODE> */ () => sessionsApi.getPiSessionDiscovery() /* </FILEBOX_SPECIFIC_CODE> */,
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
      updateSettings(updates);
      const saved = await autoSaveSettings(updates);
      if (saved && !enabled) await sessionsApi.clearContentIndex();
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

  const readerSession = useMemo(
    () =>
      readerKey
        ? (sessions.find((session) => getSessionKey(session) === readerKey) ??
          null)
        : null,
    [sessions, readerKey],
  );
  const readerIndex = readerSession
    ? orderedSessions.findIndex(
        (session) => getSessionKey(session) === readerKey,
      )
    : -1;

  // 阅读中的会话被删掉（或刷新后消失）就回到列表
  useEffect(() => {
    if (readerKey && !isLoading && !readerSession) {
      setReaderKey(null);
    }
  }, [readerKey, readerSession, isLoading]);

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

  const deleteSessionMutation = useDeleteSessionMutation();
  const isDeleting = deleteSessionMutation.isPending || isBatchDeleting;

  // 清掉消失或不再符合归档条件的选择，避免批量删除包含筛选范围外的会话。
  useEffect(() => {
    const valid = new Set(archiveScopedSessions.map(getSessionKey));
    setSelectedKeys((current) => {
      const next = new Set([...current].filter((key) => valid.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [archiveScopedSessions]);

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted terminalName memo (preferredTerminal label lookup for one-click resume buttons).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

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
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted handleLaunch (sessionsApi.launchTerminal, launch toasts, openTerminalSettings fallback).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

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

  const enterSelection = (session?: SessionMeta) => {
    setSelectionMode(true);
    setSelectedKeys(
      session && canDeleteSession(session)
        ? new Set([getSessionKey(session)])
        : new Set(),
    );
    setReaderKey(null);
  };

  const exitSelection = () => {
    setSelectionMode(false);
    setSelectedKeys(new Set());
  };

  const toggleSelected = (session: SessionMeta, checked: boolean) => {
    if (!canDeleteSession(session)) return;
    const key = getSessionKey(session);
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const selectedSessions = useMemo(
    () =>
      archiveScopedSessions.filter(
        (session) =>
          selectedKeys.has(getSessionKey(session)) && canDeleteSession(session),
      ),
    [archiveScopedSessions, selectedKeys],
  );
  const matchKeys = useMemo(
    () => new Set(matches.map(getSessionKey)),
    [matches],
  );
  const hiddenSelected = selectedSessions.filter(
    (session) => !matchKeys.has(getSessionKey(session)),
  ).length;

  const openDelete = (targets: SessionMeta[], source: DeleteSource) => {
    const deletable = targets.filter(canDeleteSession);
    if (deletable.length === 0) return;
    deleteSourceRef.current = source;
    setDeleteTargets(deletable);
  };

  const cancelDelete = () => {
    if (isDeleting) return;
    setDeleteTargets(null);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTargets || deleteTargets.length === 0 || isDeleting) return;
    const targets = deleteTargets.filter(canDeleteSession);
    const source = deleteSourceRef.current;
    setDeleteTargets(null);
    if (targets.length === 0) return;

    if (targets.length === 1) {
      const [target] = targets;
      try {
        await deleteSessionMutation.mutateAsync({
          providerId: target.providerId,
          sessionId: target.sessionId,
          sourcePath: target.sourcePath!,
        });
      } catch {
        // 失败的 toast 由 mutation 统一给
        return;
      }
      setSelectedKeys((current) => {
        const next = new Set(current);
        next.delete(getSessionKey(target));
        return next;
      });
      if (source === "bar") exitSelection();
      if (readerKey === getSessionKey(target)) {
        setReaderKey(null);
        focusSoon(["session-search"]);
      }
      return;
    }

    setIsBatchDeleting(true);
    try {
      const results = await sessionsApi.deleteMany(
        targets.map((session) => ({
          providerId: session.providerId,
          sessionId: session.sessionId,
          sourcePath: session.sourcePath!,
        })),
      );

      const deletedKeys = results
        .filter((result) => result.success)
        .map(
          (result) =>
            `${result.providerId}:${result.sessionId}:${result.sourcePath ?? ""}`,
        );
      const failedErrors = results
        .filter((result) => !result.success)
        .map((result) => result.error || t("common.unknown"));

      if (deletedKeys.length > 0) {
        const deletedKeySet = new Set(deletedKeys);
        queryClient.setQueryData<SessionMeta[]>(["sessions"], (current) =>
          (current ?? []).filter(
            (session) => !deletedKeySet.has(getSessionKey(session)),
          ),
        );
      }
      results
        .filter((result) => result.success)
        .forEach((result) => {
          queryClient.removeQueries({
            queryKey: sessionKeys.messages(
              result.providerId,
              result.sourcePath,
            ),
          });
          queryClient.removeQueries({
            queryKey: sessionKeys.transcript(
              result.providerId,
              result.sourcePath,
            ),
          });
        });

      setSelectedKeys((current) => {
        const next = new Set(current);
        deletedKeys.forEach((key) => next.delete(key));
        return next;
      });

      await queryClient.invalidateQueries({ queryKey: ["sessions"] });

      if (deletedKeys.length > 0) {
        toast.success(
          t("sessionManager.batchDeleteSuccess", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Deleted {{count}} sessions" /* </FILEBOX_SPECIFIC_CODE> */,
            count: deletedKeys.length,
          }),
        );
      }
      if (failedErrors.length > 0) {
        toast.error(
          t("sessionManager.batchDeleteFailed", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{failed}} sessions could not be deleted" /* </FILEBOX_SPECIFIC_CODE> */,
            failed: failedErrors.length,
          }),
          { description: failedErrors[0] },
        );
      } else if (source === "bar") {
        exitSelection();
        focusSoon(["session-search"]);
      }
    } catch (error) {
      toast.error(
        extractErrorMessage(error) ||
          t("sessionManager.batchDeleteRequestFailed", {
            defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Batch delete failed. Please try again later." /* </FILEBOX_SPECIFIC_CODE> */,
          }),
      );
    } finally {
      setIsBatchDeleting(false);
    }
  };

  const toggleGroup = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const refreshList = async () => {
    await refetch();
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
    } else if (selectionMode) {
      exitSelection();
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
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 12, "width": 12})}/* </FILEBOX_SPECIFIC_CODE> */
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
        selectionMode={selectionMode}
        isChecked={selectedKeys.has(key)}
        searchQuery={trimmedQuery}
        contentHit={trimmedQuery ? contentHitOf(session) : undefined}
        /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop launchTerminal= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
        bordered={bordered}
        openButtonId={openButtonId(key)}
        onOpen={() => openReader(session)}
        onOpenAt={(messageIndex) => openReader(session, messageIndex)}
        onToggleChecked={(checked) => toggleSelected(session, checked)}
        onStartSelect={() => enterSelection(session)}
        /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop onLaunch= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
        /* <FILEBOX_SPECIFIC_CODE> */ /* Modified onCopyResume below */ /* </FILEBOX_SPECIFIC_CODE> */
        onCopyResume={() =>
          session.resumeCommand &&
          handleCopy(
            session.resumeCommand,
            t("sessionManager.resumeCommandCopied", { defaultValue: "Resume command copied" }),
          )
        }
        /* <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE> */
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
        onDelete={() => openDelete([session], "row")}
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
      const active = [...stickyIndexes]
        .reverse()
        .find((index) => range.startIndex >= index);
      activeStickyRef.current = active ?? null;
      const next = new Set(defaultRangeExtractor(range));
      if (active !== undefined) next.add(active);
      return [...next].sort((x, y) => x - y);
    },
    [stickyIndexes],
  );
  const listScrollRef = useRef<HTMLDivElement>(null);
  const listVirtualizer = useVirtualizer({
    count: listRows.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: (index) => {
      const row = listRows[index];
      if (row?.kind === "session" && trimmedQuery) {
        return getSessionRowHeight(contentHitOf(row.session), selectionMode);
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
  }, [listVirtualizer, contentHits, selectionMode, trimmedQuery]);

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
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 16, "width": 16, "flexShrink": 0, "color": c.textSecondary}), ...((!open ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
            />
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0, "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{group.label}</span>
            {fullPath && (
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "whiteSpace": 'nowrap', "fontSize": 12, "fontWeight": 400, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{pathHead}</span>
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>{pathTail}</span>
              </span>
            )}
          </button>
        </h3>
        <span
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "maxWidth": "55%", "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 12, "fontVariantNumeric": 'tabular-nums', "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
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
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "CC Switch reads session data from {{path}}" /* </FILEBOX_SPECIFIC_CODE> */,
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
      onKeyDown={handleRootKeyDown}
      onWheel={(event) => event.stopPropagation()}
    >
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
                  /* <FILEBOX_SPECIFIC_CODE> */ "CC Switch reads the session records each app keeps on this computer. See “Where sessions are stored” in the ⋯ menu. Claude Desktop has no session records of its own." /* </FILEBOX_SPECIFIC_CODE> */,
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
                <DropdownMenuItem
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({})}/* </FILEBOX_SPECIFIC_CODE> */
                  onSelect={() => {
                    enterSelection();
                    focusSoon(["session-search"]);
                  }}
                >
                  {t("sessionManager.selectMany", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Select multiple" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </DropdownMenuItem>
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
            onDelete={() => openDelete([readerSession], "reader")}
          />
        )}

        {/* 列表在阅读页打开时只是藏起来，返回后滚动位置还在 */}
        <div
          hidden={Boolean(readerSession)}
          /* <FILEBOX_SPECIFIC_CODE> */style={hiddenStyle(mergeStyles({...({"display": 'flex', "minHeight": 0, "flex": '1 1 0%', "flexDirection": 'column'}), ...((readerSession ? {"display": 'none'} : {}))}), Boolean(readerSession))}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "flexWrap": 'wrap', "alignItems": 'center', "gap": 8, "paddingLeft": 24, "paddingRight": 24, "paddingTop": 14})}/* </FILEBOX_SPECIFIC_CODE> */>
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
              <div role="status" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": 24, "marginRight": 24, "marginTop": 8, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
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

          {trimmedQuery && indexStatus?.running && (
            <p
              role="status"
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginLeft": 24, "marginRight": 24, "marginTop": 8, "flexShrink": 0, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {t("sessionManager.contentIndexing", {
                defaultValue:
                  /* <FILEBOX_SPECIFIC_CODE> */ "Indexing message text ({{processed}}/{{total}}). Text matches may be incomplete" /* </FILEBOX_SPECIFIC_CODE> */,
                processed: indexStatus.processed,
                total: indexStatus.total,
              })}
            </p>
          )}

          {fromApp === "claude-desktop" && appFilter === "claude" && (
            <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginLeft": 24, "marginRight": 24, "marginTop": 8, "flexShrink": 0, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.desktopNote", {
                defaultValue:
                  /* <FILEBOX_SPECIFIC_CODE> */ "Claude Desktop has no session records of its own. Showing Claude Code sessions." /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </p>
          )}

          {appFilter === "dsh" && (
            <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginLeft": 24, "marginRight": 24, "marginTop": 8, "flexShrink": 0, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              {t("sessionManager.dshMergedNote", {
                defaultValue:
                  /* <FILEBOX_SPECIFIC_CODE> */ "DeepSeek Harness Web and Desktop share one set of session records, shown together here." /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </p>
          )}

          {appFilter === "pi" && piStatus === "requires_project_context" && (
            <div role="status" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": 24, "marginRight": 24, "marginTop": 12, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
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
              <div role="alert" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": 24, "marginRight": 24, "marginTop": 12, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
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

          {selectionMode && (
            <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flexShrink": 0, "alignItems": 'center', "gap": 6, "whiteSpace": 'nowrap', "paddingLeft": 24, "paddingRight": 24, "paddingTop": 8, "fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
              <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontVariantNumeric": 'tabular-nums'})}/* </FILEBOX_SPECIFIC_CODE> */>
                {trimmedQuery
                  ? t("sessionManager.matchCount", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{count}} matching sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                      count: matches.length,
                    })
                  : t("sessionManager.totalCount", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{count}} sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                      count: matches.length,
                    })}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((linkButton))}/* </FILEBOX_SPECIFIC_CODE> */
                onClick={() =>
                  setSelectedKeys((current) => {
                    const next =
                      activeArchiveFilter === "all"
                        ? new Set(current)
                        : new Set<string>();
                    matches
                      .filter(canDeleteSession)
                      .forEach((session) => next.add(getSessionKey(session)));
                    return next;
                  })
                }
              >
                {t("sessionManager.selectAllMatches", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Select all matches" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((linkButton))}/* </FILEBOX_SPECIFIC_CODE> */
                onClick={() => setSelectedKeys(new Set())}
              >
                {t("sessionManager.clearSelectionShort", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Clear" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((linkButton))}/* </FILEBOX_SPECIFIC_CODE> */
                onClick={exitSelection}
              >
                {t("sessionManager.exitSelection", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Done selecting" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
              </button>
            </div>
          )}

          {isLoading ? (
            <div
              role="status"
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flex": '1 1 0%', "alignItems": 'center', "justifyContent": 'center', "gap": 8, "fontSize": 13, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
            >
              <Loader2
                aria-hidden="true"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */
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
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": 24, "marginRight": 24, "marginTop": 12, "minHeight": 0, "flexShrink": 1, "overflowY": 'auto', "borderRadius": radius.lg, "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.surface}, { scrollPaddingTop: groupMode === "project" ? 44 : 8 })}/* </FILEBOX_SPECIFIC_CODE> */
              >
                {renderList()}
              </div>
              {appFilter === "hermes" && (
                <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "marginLeft": 24, "marginRight": 24, "marginTop": 8, "flexShrink": 0, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>
                  {t("sessionManager.hermesLimit", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Hermes shows only the latest 500 sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                  })}
                </p>
              )}
              <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flex": '1 1 0%'})}/* </FILEBOX_SPECIFIC_CODE> */ />
            </>
          )}
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "flexShrink": 0})}/* </FILEBOX_SPECIFIC_CODE> */ />

          {selectionMode && (
            <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 56, "flexShrink": 0, "alignItems": 'center', "gap": 8, "borderTopWidth": 1, "borderTopStyle": 'solid', "borderColor": c.border, "background": c.surface, "paddingInlineEnd": 16, "paddingInlineStart": 24})}/* </FILEBOX_SPECIFIC_CODE> */>
              <span
                role="status"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%', "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 13, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontWeight": 500})}/* </FILEBOX_SPECIFIC_CODE> */>
                  {selectedSessions.length
                    ? t("sessionManager.selectedSessions", {
                        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "{{count}} sessions selected" /* </FILEBOX_SPECIFIC_CODE> */,
                        count: selectedSessions.length,
                      })
                    : t("sessionManager.noneSelected", {
                        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "No sessions selected" /* </FILEBOX_SPECIFIC_CODE> */,
                      })}
                </span>
                {hiddenSelected > 0 && (
                  <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
                    {t("sessionManager.hiddenSelected", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ ", {{count}} not in the current results" /* </FILEBOX_SPECIFIC_CODE> */,
                      count: hiddenSelected,
                    })}
                  </span>
                )}
              </span>
              <Button variant="neutral" size="regular" onClick={exitSelection}>
                {t("common.cancel", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Cancel" /* </FILEBOX_SPECIFIC_CODE> */ })}
              </Button>
              <Button
                variant="solid"
                size="regular"
                disabled={isDeleting || selectedSessions.length === 0}
                onClick={() => openDelete(selectedSessions, "bar")}
              >
                {isBatchDeleting
                  ? t("sessionManager.batchDeleting", {
                      defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Deleting..." /* </FILEBOX_SPECIFIC_CODE> */,
                    })
                  : selectedSessions.length
                    ? t("sessionManager.deleteCountEllipsis", {
                        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete {{count}} sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                        count: selectedSessions.length,
                      })
                    : t("sessionManager.deleteSessionEllipsis", {
                        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Delete sessions" /* </FILEBOX_SPECIFIC_CODE> */,
                      })}
              </Button>
            </div>
          )}
        </div>
      </div>

      <SessionDeleteDialog
        targets={deleteTargets}
        archiveSelection={
          appFilter === "codex" && deleteSourceRef.current === "bar"
            ? {
                status: archiveLabels[activeArchiveFilter],
                query: trimmedQuery,
                hiddenCount: hiddenSelected,
              }
            : undefined
        }
        pending={isDeleting}
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={cancelDelete}
      />
      <SessionSourcesDialog
        open={whereOpen}
        onClose={() => setWhereOpen(false)}
      />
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
