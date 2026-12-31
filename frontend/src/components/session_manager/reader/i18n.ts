// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/i18n.ts
import { useCallback } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "../i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import type { Translate } from "./toolSummary";

/**
 * 阅读页文案（`sessionManager.reader.*`）。
 * 这里的简体中文是各 key 的 defaultValue：语言包缺 key（含单测）时仍有可读文案。
 * 八套语言包里的取值以 src/i18n/locales/*.json 为准。
 */
export const READER_I18N_PREFIX = "sessionManager.reader.";

export const READER_DEFAULTS: Record<string, string> = /* <FILEBOX_SPECIFIC_CODE> */ /* <FILEBOX_SPECIFIC_CODE> */ /* <FILEBOX_SPECIFIC_CODE> */ {
  "timelineSummary": "Steps, {{steps}}",
  "summaryCommands": "{{count}} commands",
  "summaryFiles": "{{count}} files changed",
  "summaryErrors": "{{count}} failed",
  "summaryDuration": "{{duration}}",
  "summaryTokens": "{{tokens}} tok",
  "expandTimeline": "Expand steps",
  "collapseTimeline": "Collapse steps",
  "expandAllTimelines": "Expand all steps",
  "moreFailures": "{{count}} more failed",
  "stepExpand": "Show details for {{title}}",
  "stepCollapse": "Hide",
  "status.success": "Succeeded",
  "status.error": "Failed",
  "status.interrupted": "Interrupted",
  "status.pending": "Running",
  "status.unknown": "Unknown",
  "exitCode": "exit {{code}}",
  "lines": "{{count}} lines",
  "moreLines": "{{count}} more lines",
  "showAll": "Show all",
  "loadMore": "Load more",
  "tooLarge": "Content exceeds 2 MB. Copy the source file path and view it locally.",
  "loading": "Loading…",
  "loadFailed": "Couldn't load the full content",
  "params": "Input",
  "output": "Output",
  "diff": "Changes",
  "thinking.claude": "Thinking…",
  "thinking.codex": "Reasoning",
  "thinking.gemini": "Thoughts",
  "thinking.opencode": "Thought",
  "thinking.pi": "Thinking…",
  "thinking.generic": "Thinking",
  "thinkingMeta": "{{chars}} chars, {{duration}}",
  "thinkingChars": "{{chars}} chars",
  "thinkingRedacted": "Thinking not visible",
  "note": "Note",
  "noteExpand": "Show full note",
  "noFinalReply": "No final reply in this turn",
  "turnAborted": "Interrupted",
  "event.compaction": "Context compacted",
  "event.modelChange": "Switched model to {{model}}",
  "event.thinkingLevel": "Thinking level: {{level}}",
  "event.hookError": "Hook failed",
  "event.prLink": "Linked PR #{{number}}",
  "event.prLinkPlain": "Linked a PR",
  "event.slashCommand": "Ran {{command}}",
  "event.subAgent": "Subagent {{name}}",
  "event.goal": "Goal, {{status}}",
  "event.coldStorage": "OpenClaw has archived this content. View it in OpenClaw",
  "event.goalPlain": "Goal",
  "event.goalStatus.active": "Active",
  "event.goalStatus.paused": "Paused",
  "event.goalStatus.blocked": "Blocked",
  "event.goalStatus.usageLimited": "Usage limit reached",
  "event.goalStatus.budgetLimited": "Budget reached",
  "event.goalStatus.complete": "Complete",
  "injectedToggle": "Show injected context",
  "injectedRow": "Context, {{label}}, {{chars}} chars",
  "image.alt": "Image {{index}}",
  "image.open": "View larger",
  "image.close": "Close image",
  "image.copy": "Copy image",
  "image.copied": "Image copied",
  "image.failed": "Couldn't load image",
  "image.loadRemote": "Load remote image",
  "image.fit": "Fit to window",
  "image.actualSize": "Actual size",
  "link.openExternal": "Open {{url}} in browser",
  "path.copy": "Copy path",
  "path.reveal": "Show in Finder",
  "merged.explored": "Read {{files}} files, searched {{searches}} times",
  "merged.mcpTimes": "Called {{server}} {{count}} times",
  "turnsCount": "{{turns}} turns, {{messages}} messages",
  "questionsCount": "{{count}} prompts",
  "toolsCount": "{{count}} tool calls",
  "usage.tokens": "{{tokens}} tokens",
  "usage.detail": "{{requests}} requests, estimated at API prices\nInput {{input}}, Output {{output}}\nCache write {{cacheWrite}}, Cache read {{cacheRead}}",
  "loadingProgress": "Loaded {{loaded}} / {{total}}",
  "verb.run": "Run",
  "verb.read": "Read",
  "verb.search": "Search",
  "verb.edit": "Edit",
  "verb.write": "Write",
  "verb.web": "Web",
  "verb.mcp": "MCP",
  "verb.agent": "Subagent",
  "verb.ask": "Ask",
  "verb.todo": "Todos",
  "verb.other": "Tool",
  "verb.output": "Tool output",
  "copyTurn": "Copy this turn",
  "turnCopied": "Copied this turn",
  "copyWithThinking": "Include thinking when copying",
  "filterAll": "All",
  "filterChat": "Chat",
  "filterChanges": "Changes",
  "filterLabel": "View",
  "exportMarkdown": "Export as Markdown file",
  "exported": "Exported to {{path}}",
  "exportFailed": "Export failed: {{error}}",
  "conversationRegion": "Conversation content",
  "outlineTitle": "Conversation",
  "outlineToggle": "Conversation outline",
  "outlineEmptyQuestion": "(images only)",
  "outlineSteps": "{{count}} steps",
  "outlineFailed": "Has failed steps",
  "outlineAborted": "Interrupted",
  "outlineNoReply": "No reply",
  "chapter": "Chapter",
  "outlineChaptersOnly": "Chapters only",
  "viewOptions": "Display options",
  "noChanges": "No file changes in this session",
  "rawMatch": "Matches in source",
  "expandContent": "Show full content",
  "collapseContent": "Collapse"
} /* </FILEBOX_SPECIFIC_CODE> */ /* </FILEBOX_SPECIFIC_CODE> */ /* </FILEBOX_SPECIFIC_CODE> */;

/** 完整 key → defaultValue（formatStepTitle 等纯函数传进来的是完整 key） */
const defaultFor = (key: string) =>
  key.startsWith(READER_I18N_PREFIX)
    ? READER_DEFAULTS[key.slice(READER_I18N_PREFIX.length)]
    : undefined;

/**
 * 阅读页的翻译函数：`rt("status.error")` 取 `sessionManager.reader.status.error`；
 * 以 `sessionManager.` 开头的完整 key 原样使用。自动带上中文 defaultValue。
 */
export const useReaderT = (): Translate => {
  const { t } = useTranslation();
  return useCallback<Translate>(
    (key, options) => {
      const full = key.startsWith("sessionManager.")
        ? key
        : `${READER_I18N_PREFIX}${key}`;
      return t(full, { defaultValue: defaultFor(full) ?? key, ...options });
    },
    [t],
  );
};
