// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionReader.tsx
// <FILEBOX_SPECIFIC_CODE>
// Duplicate CSSProperties type import removed; merged in react import below.
// </FILEBOX_SPECIFIC_CODE>
/* <FILEBOX_SPECIFIC_CODE> */import { c, font, radius, shadow } from "../../../theme";/* </FILEBOX_SPECIFIC_CODE> */
// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
import { useCompactSessions } from "../compat/sessionLayout";
// </FILEBOX_SPECIFIC_CODE>
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
// <FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "../i18n";
import { useVirtualizer } from "../virtualizer";
import { ArrowDown } from "../icons";
// </FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
import { Button } from "../ui/button";
import {
  clearSessionImageCache,
  type SessionTranscriptResult,
} from "../query/sessions";
import { toast } from "../compat/toast";
// </FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
import { useSessionsApi } from "../compat/api";
import { useMoneyFormat } from "../compat/useMoneyFormat";
// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../compat/utils (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
import type { SessionMessage, SessionMeta, TurnIndex } from "../types";
import { extractErrorMessage } from "../compat/errors";
// </FILEBOX_SPECIFIC_CODE>
import { getBaseName } from "../utils";
import { getAgentReaderStyle } from "./agentStyles";
import { ReaderContext, type ReaderContextValue } from "./context";
import { transcriptToMarkdown, turnToMarkdown } from "./exportMarkdown";
import { useReaderT } from "./i18n";
import { SessionEventRow, SessionInjectedRow } from "./SessionEventRow";
import {
  SessionAgentAvatar,
  SessionAgentHeader,
  agentTurnTs,
} from "./SessionAgentAvatar";
import { SessionFinalReply } from "./SessionFinalReply";
import { SessionChapterRow } from "./SessionChapterRow";
import { SessionOutline } from "./SessionOutline";
import { SessionQuestion } from "./SessionQuestion";
import {
  SessionReaderHeader,
  SessionReaderToolbar,
} from "./SessionReaderHeader";
import { SessionStep } from "./SessionStep";
import { SessionTimeline } from "./SessionTimeline";
import { isFailureStep } from "./toolSummary";
import {
  buildTurnIndex,
  buildTurns,
  chapterRowKey,
  estimateRowHeight,
  findMatchPositionForMessage,
  findMatchRowIndex,
  findSearchHits,
  findTurnRowIndex,
  flattenRows,
  type ReaderFilter,
  type ReaderRow,
  type SearchMatch,
  type SessionTurn,
  type TurnChapter,
} from "./turns";

/** 「展开全部过程」偏好（与会话列表的分组方式一样存在 localStorage） */
/* <FILEBOX_SPECIFIC_CODE> */ const EXPAND_ALL_STORAGE_KEY = "filebox.sessionReader.expandTimelines"; /* </FILEBOX_SPECIFIC_CODE> */

const readExpandAll = () => {
  try {
    return window.localStorage.getItem(EXPAND_ALL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
};

const EMPTY_OVERRIDES: ReadonlyMap<string, boolean> = new Map();

/** 会话标题：会话自带标题 → 第一条提问 → 项目目录名 → 会话 ID 前 8 位 */
export const readerTitle = (session: SessionMeta, turns: TurnIndex[]) =>
  session.title?.trim() ||
  turns[0]?.questionPreview ||
  getBaseName(session.projectDir) ||
  session.sessionId.slice(0, 8);

/** 最近一条带模型名的消息 */
const latestModel = (messages: SessionMessage[]) => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const model = messages[i].meta?.model;
    if (model) return model;
  }
  return undefined;
};

/** 该轮的执行过程有没有摘要行（规则 5：只有 1 步且没失败时没有） */
/* <FILEBOX_SPECIFIC_CODE> */ const OUTLINE_STORAGE_KEY = "filebox.sessionReader.outline"; /* </FILEBOX_SPECIFIC_CODE> */

/** 会话标题转成文件名：去掉各系统不允许的字符，压掉空白，限制长度 */
const toFileName = (title: string) =>
  title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);

/** 属于 Agent 一侧（靠左、带头像列）的行；提问靠右，事件和分隔线居中 */
const AGENT_ROW_KINDS: ReadonlySet<ReaderRow["kind"]> = new Set([
  "timeline",
  "step",
  "final",
  "injected",
]);

const hasTimelineRow = (turn: SessionTurn) =>
  turn.steps.length > 1 ||
  (turn.steps.length === 1 && isFailureStep(turn.steps[0]));

/** 第 n 处命中（从 1 计）落在哪个 SearchMatch 上 */
const matchAt = (matches: SearchMatch[], position: number) => {
  let remaining = position;
  for (const match of matches) {
    if (remaining <= match.count) return match;
    remaining -= match.count;
  }
  return undefined;
};

const isEditableTarget = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  if (!element || typeof element.closest !== "function") return false;
  return Boolean(
    element.closest(
      'input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], [role="alertdialog"]',
    ),
  );
};

export interface SessionReaderProps {
  session: SessionMeta;
  appName: string;
  transcript: SessionTranscriptResult;
  /** 列表的搜索词：阅读页里照样高亮 */
  listQuery: string;
  /**
   * 从正文搜索结果进入：打开时展开查找栏并填入查询词；会话读完后跳到
   * `messageIndex` 那条消息上的命中（列表摘录所在处），而不是第一个匹配
   */
  initialFind?: { query: string; messageIndex?: number };
  /** 一键恢复用的终端名；不是 macOS 时为 null（只能复制命令） */
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // </FILEBOX_SPECIFIC_CODE>
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onBack: () => void;
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // </FILEBOX_SPECIFIC_CODE>
  onCopy: (text: string, message: string) => void;
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // </FILEBOX_SPECIFIC_CODE>
  onReload: () => void;
  // <FILEBOX_SPECIFIC_CODE> Deleted onDelete. // </FILEBOX_SPECIFIC_CODE>
}

/**
 * 会话阅读页：只做编排——页头、信息栏、阅读工具、
 * 流式加载状态、虚拟列表、查找与跳转。turn 结构与折叠规则在 turns.ts，各行由独立组件渲染。
 */
export function SessionReader({
  session,
  appName,
  transcript,
  listQuery,
  initialFind,
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: launchTerminal
  // </FILEBOX_SPECIFIC_CODE>
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onBack,
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onLaunch
  // </FILEBOX_SPECIFIC_CODE>
  onCopy,
  // <FILEBOX_SPECIFIC_CODE>
  // Deleted external-resume prop/param: onOpenTerminalSettings
  // </FILEBOX_SPECIFIC_CODE>
  onReload,
  // <FILEBOX_SPECIFIC_CODE> Deleted onDelete. // </FILEBOX_SPECIFIC_CODE>
}: SessionReaderProps) {
  // <FILEBOX_SPECIFIC_CODE>
  const sessionsApi = useSessionsApi();
  // </FILEBOX_SPECIFIC_CODE>
  const { t } = useTranslation();
  const rt = useReaderT();
  const { moneyCompact } = useMoneyFormat();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const findButtonRef = useRef<HTMLButtonElement>(null);

  // 离开阅读页时立即释放缓存的会话图片 Blob URL，避免常驻 WebView 内存
  useEffect(() => () => clearSessionImageCache(), []);

  const [filter, setFilter] = useState<ReaderFilter>("all");
  const [expandAll, setExpandAll] = useState(readExpandAll);
  const [showInjected, setShowInjected] = useState(false);
  const [includeThinking, setIncludeThinking] = useState(false);
  const [turnOverrides, setTurnOverrides] = useState(EMPTY_OVERRIDES);
  const [stepOverrides, setStepOverrides] = useState(EMPTY_OVERRIDES);
  const [findOpen, setFindOpen] = useState(Boolean(initialFind));
  const [findQuery, setFindQuery] = useState(initialFind?.query ?? "");
  const [findIndex, setFindIndex] = useState(1);
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState<boolean | null>(null);
  // 右侧对话目录：默认打开，开关记在本地
  // <FILEBOX_SPECIFIC_CODE>
  // The modal is transient and must never change the desktop preference.
  const compact = useCompactSessions();
  const [sheetOpen, setSheetOpen] = useState(false);
  const dismissSheet = useCallback(() => setSheetOpen(false), []);
  useEffect(() => {
    if (!compact || transcript.isError) dismissSheet();
  }, [compact, transcript.isError, dismissSheet]);
  const [docked, setDocked] = useState(() => {
    // </FILEBOX_SPECIFIC_CODE>
    try {
      return window.localStorage.getItem(OUTLINE_STORAGE_KEY) !== "false";
    } catch {
      return true;
    }
  });
  // <FILEBOX_SPECIFIC_CODE>
  const outlineOpen = compact ? sheetOpen : docked;
  const toggleOutline = useCallback(() => {
    if (compact) {
      setSheetOpen((open) => !open);
      return;
    }
    setDocked((open) => {
      // </FILEBOX_SPECIFIC_CODE>
      try {
        window.localStorage.setItem(OUTLINE_STORAGE_KEY, String(!open));
      } catch {
        // 存不了就只在本次生效
      }
      return !open;
    });
  }, [/* <FILEBOX_SPECIFIC_CODE> */compact/* </FILEBOX_SPECIFIC_CODE> */]);

  const style = useMemo(
    () => getAgentReaderStyle(session.providerId),
    [session.providerId],
  );
  const failed = transcript.isError;

  // 流式数据每到一批就重建 turn；交给低优先级渲染，滚动和点击不被打断
  const messages = useDeferredValue(transcript.messages);
  const turns = useMemo(
    () => buildTurns(messages, { style }),
    [messages, style],
  );
  const localIndex = useMemo(() => buildTurnIndex(turns), [turns]);
  const headerTurns = transcript.header?.turns;
  const turnIndex =
    headerTurns && headerTurns.length > 0 ? headerTurns : localIndex;
  const model = useMemo(() => latestModel(messages), [messages]);
  const title = readerTitle(session, turnIndex);

  const deferredFind = useDeferredValue(findOpen ? findQuery.trim() : "");
  const search = useMemo(
    () => findSearchHits(turns, deferredFind),
    [deferredFind, turns],
  );
  const rows = useMemo(
    () =>
      flattenRows(turns, {
        filter,
        expandAll,
        turnOverrides,
        stepOverrides,
        search,
        showInjected,
      }),
    [
      expandAll,
      filter,
      search,
      showInjected,
      stepOverrides,
      turnOverrides,
      turns,
    ],
  );

  // 左右布局：每轮 Agent 输出的第一行（折叠摘要 / 首个步骤 / 最终回复）左侧挂一次头像
  const agentStartKeys = useMemo(() => {
    const keys = new Set<string>();
    const seen = new Set<number>();
    for (const row of rows) {
      if (seen.has(row.turn) || !AGENT_ROW_KINDS.has(row.kind)) continue;
      seen.add(row.turn);
      keys.add(row.key);
    }
    return keys;
  }, [rows]);

  const findTotal = search?.total ?? 0;
  const findCurrent = findTotal ? Math.min(findIndex, findTotal) : 0;
  const activeMatch =
    search && findCurrent ? matchAt(search.matches, findCurrent) : undefined;
  const activeRowIndex = activeMatch
    ? findMatchRowIndex(rows, activeMatch)
    : -1;
  const activeKey = activeRowIndex >= 0 ? rows[activeRowIndex].key : null;
  // 高亮词跟命中计算用同一个低优先级值：长会话里每次按键都整页重新解析 Markdown 会卡输入
  const highlightQuery = deferredFind || listQuery;

  const virtualizer = useVirtualizer({
    /* <FILEBOX_SPECIFIC_CODE> */ rows: rows, /* </FILEBOX_SPECIFIC_CODE> */
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      rows[index] ? estimateRowHeight(rows[index]) : 32,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
    paddingStart: 16,
    paddingEnd: 64,
  });

  // 从正文搜索进入：等整段读完、命中算好后，把查找位置定到摘录所在的那条消息（只做一次）
  const pendingMessageRef = useRef(initialFind?.messageIndex);
  const transcriptReady =
    !transcript.isLoading &&
    !transcript.isStreaming &&
    messages.length === transcript.messages.length;
  useEffect(() => {
    const target = pendingMessageRef.current;
    if (target === undefined || !transcriptReady || !search) return;
    pendingMessageRef.current = undefined;
    setFindIndex(findMatchPositionForMessage(turns, search, target));
  }, [search, transcriptReady, turns]);

  // 查找：跳到当前命中所在行
  useEffect(() => {
    if (activeRowIndex < 0) return;
    virtualizer.scrollToIndex(activeRowIndex, { align: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findCurrent, deferredFind, activeRowIndex]);

  const flash = useCallback((key: string) => {
    setFlashKey(key);
    window.setTimeout(
      () => setFlashKey((current) => (current === key ? null : current)),
      2000,
    );
  }, []);

  const scrollToRow = useCallback(
    (index: number) => {
      if (index < 0) return;
      virtualizer.scrollToIndex(index, { align: "start" });
      flash(rows[index].key);
    },
    [flash, rows, virtualizer],
  );

  const jumpToQuestion = useCallback(
    (turn: SessionTurn) => {
      const index = rows.findIndex(
        (row) => row.turn === turn.index && row.kind === "question",
      );
      scrollToRow(index >= 0 ? index : findTurnRowIndex(rows, turns, turn.key));
    },
    [rows, scrollToRow, turns],
  );

  /** 目录里点 Agent：优先跳到最终回复，没有回复时跳到这一轮 Agent 输出的第一行 */
  const jumpToReply = useCallback(
    (turn: SessionTurn) => {
      let index = rows.findIndex(
        (row) => row.turn === turn.index && row.kind === "final",
      );
      if (index < 0) {
        index = rows.findIndex(
          (row) => row.turn === turn.index && AGENT_ROW_KINDS.has(row.kind),
        );
      }
      scrollToRow(index >= 0 ? index : findTurnRowIndex(rows, turns, turn.key));
    },
    [rows, scrollToRow, turns],
  );

  /** 目录里点章节：跳到章节行；被「只看改动」过滤掉时退回这一轮的第一行 */
  const jumpToChapter = useCallback(
    (turn: SessionTurn, chapter: TurnChapter) => {
      const key = chapterRowKey(turn, chapter);
      const index = rows.findIndex((row) => row.key === key);
      scrollToRow(index >= 0 ? index : findTurnRowIndex(rows, turns, turn.key));
    },
    [rows, scrollToRow, turns],
  );

  // j / k 在轮之间跳（‹ › 是会话之间）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "j" && event.key !== "k") return;
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented
      )
        return;
      if (isEditableTarget(event.target) || rows.length === 0) return;
      const start = virtualizer.range?.startIndex ?? 0;
      const current = rows[Math.min(start, rows.length - 1)]?.turn ?? 0;
      let target = -1;
      if (event.key === "j") {
        target = rows.findIndex(
          (row) => row.turn > current && row.kind !== "turn_divider",
        );
      } else {
        const previous = rows
          .slice(0, start)
          .reverse()
          .find((row) => row.turn < current);
        if (previous) {
          target = rows.findIndex(
            (row) => row.turn === previous.turn && row.kind !== "turn_divider",
          );
        }
      }
      if (target < 0) return;
      event.preventDefault();
      scrollToRow(target);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rows, scrollToRow, virtualizer]);

  const toggleTurn = useCallback((key: string, expanded: boolean) => {
    setTurnOverrides((current) => new Map(current).set(key, !expanded));
  }, []);
  const toggleStep = useCallback((id: string, expanded: boolean) => {
    setStepOverrides((current) => new Map(current).set(id, !expanded));
  }, []);

  const handleExpandAll = useCallback((value: boolean) => {
    setExpandAll(value);
    // 切换「展开全部」时清掉逐轮的手动开合，免得部分轮不跟随
    setTurnOverrides(EMPTY_OVERRIDES);
    try {
      window.localStorage.setItem(EXPAND_ALL_STORAGE_KEY, value ? "1" : "0");
    } catch {
      // 隐私模式等写不了 localStorage：只在本次生效
    }
  }, []);

  const exportOptions = useMemo(
    () => ({
      style,
      appName,
      youLabel: t("sessionManager.you", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "You" /* </FILEBOX_SPECIFIC_CODE> */ }),
      projectDir: session.projectDir ?? undefined,
      t: rt,
      formatCost: moneyCompact,
      includeThinking,
      filter,
    }),
    [
      appName,
      filter,
      includeThinking,
      moneyCompact,
      rt,
      session.projectDir,
      style,
      t,
    ],
  );

  const copyTurn = useCallback(
    (turnKey: string) => {
      const turn = turns.find((item) => item.key === turnKey);
      if (!turn) return;
      onCopy(turnToMarkdown(turn, exportOptions), rt("turnCopied"));
    },
    [exportOptions, onCopy, rt, turns],
  );

  // 当前视图一行都没有（例如「改动」视图里没有文件改动）时，导出来只剩标题
  const canCopyMarkdown = !failed && rows.length > 0;
  const copyMarkdown = useCallback(() => {
    onCopy(
      transcriptToMarkdown(title, turns, exportOptions),
      t("sessionManager.markdownCopied", {
        defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Conversation copied as Markdown" /* </FILEBOX_SPECIFIC_CODE> */,
      }),
    );
  }, [exportOptions, onCopy, t, title, turns]);

  const exportMarkdownFile = useCallback(async () => {
    const name = `${toFileName(title) || session.sessionId}.md`;
    try {
      const path = await sessionsApi.exportMarkdown(
        name,
        transcriptToMarkdown(title, turns, exportOptions),
      );
      if (path) toast.success(rt("exported", { path }));
    } catch (error) {
      toast.error(rt("exportFailed", { error: extractErrorMessage(error) }));
    }
  // <FILEBOX_SPECIFIC_CODE>
  }, [exportOptions, rt, session.sessionId, title, turns, sessionsApi]);
  // </FILEBOX_SPECIFIC_CODE>

  const openFind = () => {
    setFindOpen(true);
    setFindIndex(1);
    window.setTimeout(() => findInputRef.current?.focus(), 0);
  };
  const closeFind = () => {
    setFindOpen(false);
    setFindQuery("");
    window.setTimeout(() => findButtonRef.current?.focus(), 0);
  };
  const stepFind = (delta: number) => {
    if (!findTotal) return;
    setFindIndex((current) => {
      const next = Math.min(current, findTotal) + delta;
      if (next < 1) return findTotal;
      if (next > findTotal) return 1;
      return next;
    });
  };

  const scrollToLatest = () => {
    if (rows.length === 0) return;
    virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
    setAtBottom(true);
  };

  const context = useMemo<ReaderContextValue>(
    () => ({
      providerId: session.providerId,
      sourcePath: session.sourcePath ?? undefined,
      projectDir: session.projectDir ?? undefined,
      style,
      appName,
      searchQuery: highlightQuery || undefined,
      onCopy,
    }),
    [
      appName,
      highlightQuery,
      onCopy,
      session.projectDir,
      session.providerId,
      session.sourcePath,
      style,
    ],
  );

// <FILEBOX_SPECIFIC_CODE>
// Deleted noResumeReason external-resume hint computation.
// </FILEBOX_SPECIFIC_CODE>

  const loadingFirst =
    !failed &&
    messages.length === 0 &&
    (transcript.isLoading || transcript.isStreaming);
  // <FILEBOX_SPECIFIC_CODE>
  // A cold read on a remote mount can take a while before page one.
  // Leaving the reader releases the query and aborts its outstanding request.
  const [slowRead, setSlowRead] = useState(false);
  useEffect(() => {
    if (!loadingFirst) return;
    const timer = window.setTimeout(() => setSlowRead(true), 8000);
    return () => {
      window.clearTimeout(timer);
      setSlowRead(false);
    };
  }, [loadingFirst]);
  // </FILEBOX_SPECIFIC_CODE>
  const progress =
    transcript.isStreaming || messages !== transcript.messages
      ? transcript.progress
      : null;
  // 正文顶部停在哪一轮：目录据此高亮（虚拟列表滚动时会重渲染，这里直接算）
  const scrollOffset = virtualizer.scrollOffset ?? 0;
  const firstVisible = virtualizer
    .getVirtualItems()
    .find((item) => item.end > scrollOffset + 8);
  // 滚到底时最后几轮到不了顶部，直接算作最后一轮
  const activeTurn =
    atBottom && rows.length > 0
      ? rows[rows.length - 1].turn
      : firstVisible
        ? (rows[firstVisible.index]?.turn ?? 0)
        : 0;

  const showLatest =
    !failed &&
    rows.length > 0 &&
    (atBottom === null ? rows.length >= 8 : !atBottom);

  /** Agent 输出一侧：左边 40px 头像列，右边留白和人的气泡错开 */
  const renderAgentRow = (row: ReaderRow, content: ReactNode): ReactNode => {
    const start = agentStartKeys.has(row.key);
    const turn = turns[row.turn];
    return (
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "paddingInlineEnd": compact ? 0 : 40, "paddingInlineStart": compact ? 0 : 40})}/* </FILEBOX_SPECIFIC_CODE> */>
        {start && (
          <>
            <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "insetInlineStart": 0, "top": 0})}/* </FILEBOX_SPECIFIC_CODE> */>
              <SessionAgentAvatar />
            </span>
            {/* Agent 名 · 时间 · 模型 与头像同一行；最终回复不再重复这一行 */}
            <SessionAgentHeader
              ts={agentTurnTs(turn, messages)}
              model={turn.final?.model}
            />
          </>
        )}
        {content}
      </div>
    );
  };

  const renderRow = (row: ReaderRow): ReactNode => {
    const content = renderRowContent(row);
    return AGENT_ROW_KINDS.has(row.kind) && content
      ? renderAgentRow(row, content)
      : content;
  };

  const renderRowContent = (row: ReaderRow): ReactNode => {
    const turn = turns[row.turn];
    switch (row.kind) {
      case "question":
        // 人的输入靠右，气泡最宽 85%，左边留出 Agent 侧的空间
        return turn.question ? (
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "justifyContent": 'flex-end', "paddingBottom": 12, "paddingInlineStart": compact ? 0 : 64})}/* </FILEBOX_SPECIFIC_CODE> */>
            <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "maxWidth": compact ? "96%" : "72%"})}/* </FILEBOX_SPECIFIC_CODE> */>
              <SessionQuestion
                question={turn.question}
                forceExpanded={row.forceExpanded}
              />
            </div>
          </div>
        ) : null;
      case "timeline":
        return (
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingTop": 2, "paddingBottom": 2})}/* </FILEBOX_SPECIFIC_CODE> */>
            <SessionTimeline
              turnKey={turn.key}
              summary={row.summary}
              stepTotal={turn.steps.length}
              expanded={row.expanded}
              hiddenFailures={row.hiddenFailures}
              noFinal={!turn.final && !turn.aborted}
              onToggle={toggleTurn}
              onCopyTurn={copyTurn}
            />
          </div>
        );
      case "step": {
        const inTimeline = filter === "all" && hasTimelineRow(turn);
        return (
          <div
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...((inTimeline ? {"marginInlineStart": "13px", "borderInlineStartWidth": 1, "borderInlineStartStyle": 'solid', "borderColor": c.border, "paddingInlineStart": 8} : {})), ...((row.depth === 1 ? {"paddingInlineStart": 28} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
          >
            <SessionStep
              step={row.step}
              expanded={row.expanded}
              previewLines={row.previewLines}
              onToggle={toggleStep}
            />
          </div>
        );
      }
      case "final":
        return turn.final ? (
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingBottom": 4, "paddingTop": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
            <SessionFinalReply
              final={turn.final}
              forceExpanded={row.forceExpanded}
            />
          </div>
        ) : null;
      case "chapter":
        return <SessionChapterRow chapter={row.chapter} />;
      case "event":
        return <SessionEventRow block={row.block} body={row.body} />;
      case "injected":
        return messages[row.messageIndex] ? (
          <SessionInjectedRow message={messages[row.messageIndex]} />
        ) : null;
      case "turn_divider":
        return (
          <div aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingTop": 16, "paddingBottom": 16})}/* </FILEBOX_SPECIFIC_CODE> */>
            <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 1, "background": c.border})}/* </FILEBOX_SPECIFIC_CODE> */ />
          </div>
        );
    }
  };

  let body: ReactNode;
  if (failed) {
    body = (
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flex": '1 1 0%', "flexDirection": 'column', "alignItems": 'center', "justifyContent": 'center', "gap": 8, "paddingLeft": 24, "paddingRight": 24, "paddingBottom": 40, "textAlign": 'center'})}/* </FILEBOX_SPECIFIC_CODE> */>
        <p /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"margin": 0, "fontSize": 12, "fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>
          {t("sessionManager.readFailed", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Couldn’t read this session" /* </FILEBOX_SPECIFIC_CODE> */ })}
        </p>
        <code /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"maxWidth": "min(560px, 100%)", "whiteSpace": 'pre-wrap', "borderRadius": "8px", "background": c.bgSubtle, "paddingLeft": 10, "paddingRight": 10, "paddingTop": 6, "paddingBottom": 6, "textAlign": 'left', "fontFamily": font.mono, "fontSize": 12, "color": c.textSecondary, "overflowWrap": 'anywhere'})}/* </FILEBOX_SPECIFIC_CODE> */>
          {extractErrorMessage(transcript.error) || String(transcript.error)}
        </code>
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 8, "display": 'flex', "gap": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
          <Button variant="neutral" size="regular" onClick={onReload}>
            {t("common.retry", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Retry" /* </FILEBOX_SPECIFIC_CODE> */ })}
          </Button>
          {session.sourcePath && (
            <Button
              variant="neutral"
              size="regular"
              onClick={() =>
                onCopy(
                  session.sourcePath!,
                  t("sessionManager.sourcePathCopied", {
                    defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Source file path copied" /* </FILEBOX_SPECIFIC_CODE> */,
                  }),
                )
              }
            >
              {t("sessionManager.copySourcePath", {
                defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Copy source file path" /* </FILEBOX_SPECIFIC_CODE> */,
              })}
            </Button>
          )}
        </div>
      </div>
    );
  /* <FILEBOX_SPECIFIC_CODE> */
  } else if (loadingFirst && slowRead) {
    body = (
      <div style={{ display: "flex", flex: 1, flexDirection: "column", alignItems: "center",
        justifyContent: "center", gap: 10, paddingInline: 24, textAlign: "center", fontSize: 13, color: c.textSecondary }}>
        <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: "50%", border: `2px solid ${c.border}`, borderTopColor: c.accent, animation: "spin 0.9s linear infinite" }} />
        <span role="status">
          {transcript.progress.total !== null || transcript.progress.loaded > 0
            ? `Still loading the transcript from the Agent (receiving messages ${transcript.progress.loaded}${transcript.progress.total !== null ? ` / ${transcript.progress.total}` : ""})...`
            : "Still waiting for the first page from the Agent..."}
        </span>
        <Button variant="neutral" size="regular" onClick={onBack}>Cancel and return</Button>
      </div>
    );
  /* </FILEBOX_SPECIFIC_CODE> */
  } else if (loadingFirst) {
    body = (
      <div
        role="status"
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flex": '1 1 0%', "flexDirection": 'column', "gap": 10, "alignItems": 'center', "justifyContent": 'center', "fontSize": 13, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        {/* <FILEBOX_SPECIFIC_CODE> */}
        <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: "50%", border: `2px solid ${c.border}`, borderTopColor: c.accent, animation: "spin 0.9s linear infinite" }} />
        {/* </FILEBOX_SPECIFIC_CODE> */}
        {t("sessionManager.loadingMessages", {
          defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Loading transcript..." /* </FILEBOX_SPECIFIC_CODE> */,
        })}
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "flex": '1 1 0%', "alignItems": 'center', "justifyContent": 'center', "paddingLeft": 24, "paddingRight": 24, "fontSize": 13, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */>
        {filter === "changes" && messages.length > 0
          ? rt("noChanges")
          : t("sessionManager.emptySession", {
              defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "This session has no messages to show" /* </FILEBOX_SPECIFIC_CODE> */,
            })}
      </div>
    );
  } else {
    body = (
      <div
        ref={scrollRef}
        role="region"
        aria-label={rt("conversationRegion")}
        onScroll={(event) => {
          const el = event.currentTarget;
          const bottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
          setAtBottom((current) => (current === bottom ? current : bottom));
        }}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minHeight": 0, "flex": '1 1 0%', "minWidth": 0, "overflowY": 'auto', "paddingInline": compact ? 12 : 24})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <div
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "width": '100%'}, { height: virtualizer.getTotalSize() })}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            const active = row.key === activeKey || row.key === flashKey;
            return (
              <div
                key={item.key}
                data-index={item.index}
                data-row-kind={row.kind}
                ref={virtualizer.measureElement}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "left": 0, "top": 0, "width": '100%'}, { transform: `translateY(${item.start}px)` })}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <div
                  /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"marginLeft": 'auto', "marginRight": 'auto', "width": '100%', "maxWidth": "820px", "borderRadius": radius.lg}), ...((active ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
                >
                  {renderRow(row)}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <ReaderContext.Provider value={context}>
      <div
        data-reader-style={style.id}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minHeight": 0, "flex": '1 1 0%', "flexDirection": 'column'}, { "--reader-accent": `var(${style.accentVar}, ${c.accent})`, "--bg-subtle": c.bgSubtle, "--reader-body-size": compact ? "14px" : "13px" } as CSSProperties)}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <SessionReaderHeader
          session={session}
          title={title}
          appName={appName}
          /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop launchTerminal= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
          hasPrev={hasPrev}
          hasNext={hasNext}
          canCopyMarkdown={canCopyMarkdown}
          includeThinking={includeThinking}
          onIncludeThinkingChange={setIncludeThinking}
          onPrev={onPrev}
          onNext={onNext}
          onBack={onBack}
          /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop onLaunch= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
          onCopy={onCopy}
          onCopyMarkdown={copyMarkdown}
          onExportMarkdown={exportMarkdownFile}
          /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop onOpenTerminalSettings= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
          onReload={onReload}
          /* <FILEBOX_SPECIFIC_CODE> Deleted onDelete (read-only filebox). </FILEBOX_SPECIFIC_CODE> */
        />
        <SessionReaderToolbar
          session={session}
          failed={failed}
          turnIndex={turnIndex}
          messageCount={messages.length}
          model={model}
          progress={progress}
          /* <FILEBOX_SPECIFIC_CODE> */ /* Deleted JSX prop noResumeReason= (external resume) */ /* </FILEBOX_SPECIFIC_CODE> */
          filter={filter}
          onFilterChange={setFilter}
          expandAll={expandAll}
          onExpandAllChange={handleExpandAll}
          showInjected={showInjected}
          onShowInjectedChange={setShowInjected}
          outlineOpen={outlineOpen}
          onToggleOutline={toggleOutline}
          find={{
            open: findOpen,
            query: findQuery,
            current: findCurrent,
            total: findTotal,
          }}
          findInputRef={findInputRef}
          findButtonRef={findButtonRef}
          onOpenFind={openFind}
          onCloseFind={closeFind}
          onFindQueryChange={(value) => {
            setFindQuery(value);
            setFindIndex(1);
          }}
          onStepFind={stepFind}
          canExportMarkdown={canCopyMarkdown}
          onExportMarkdown={exportMarkdownFile}
        />
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minHeight": 0, "flex": '1 1 0%'})}/* </FILEBOX_SPECIFIC_CODE> */>
          <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'relative', "display": 'flex', "minHeight": 0, "minWidth": 0, "flex": '1 1 0%', "flexDirection": 'column'})}/* </FILEBOX_SPECIFIC_CODE> */>
            {/* <FILEBOX_SPECIFIC_CODE> */}
            {!failed && transcript.isStreaming && messages.length > 0 && (
              <div
                role="status"
                style={{
                  display: "flex", alignItems: "center", gap: 8, padding: "6px 16px",
                  borderBottom: `1px solid ${c.border}`, background: c.bgSubtle,
                  fontSize: 12, color: c.textSecondary, flexShrink: 0,
                }}
              >
                <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: "50%", border: `2px solid ${c.border}`, borderTopColor: c.accent, animation: "spin 0.9s linear infinite", flexShrink: 0 }} />
                <span>
                  Loading remaining messages ({transcript.progress.loaded}
                  {transcript.progress.total !== null ? ` / ${transcript.progress.total}` : ""})...
                </span>
              </div>
            )}
            {/* </FILEBOX_SPECIFIC_CODE> */}
            {body}
            {showLatest && (
              <Button
                variant="neutral"
                size="regular"
                aria-label={t("sessionManager.jumpLatest", {
                  defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Jump to latest message" /* </FILEBOX_SPECIFIC_CODE> */,
                })}
                onClick={scrollToLatest}
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "bottom": 16, "insetInlineEnd": 24, "gap": 6, "paddingInlineEnd": 12, "paddingInlineStart": 10, "boxShadow": shadow.md})}/* </FILEBOX_SPECIFIC_CODE> */
              >
                <ArrowDown /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ strokeWidth={2} />
                {t("sessionManager.latest", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Latest" /* </FILEBOX_SPECIFIC_CODE> */ })}
              </Button>
            )}
          </div>
          {outlineOpen && !failed && turns.length > 0 && (
            <SessionOutline
              turns={turns}
              activeTurn={activeTurn}
              /* <FILEBOX_SPECIFIC_CODE> */onDismiss={compact ? dismissSheet : undefined}/* </FILEBOX_SPECIFIC_CODE> */
              onJumpQuestion={jumpToQuestion}
              onJumpReply={jumpToReply}
              onJumpChapter={jumpToChapter}
            />
          )}
        </div>
      </div>
    </ReaderContext.Provider>
  );
}
