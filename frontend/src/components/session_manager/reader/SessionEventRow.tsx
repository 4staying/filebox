// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionEventRow.tsx
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from react (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useState, type ReactNode } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { ChevronRight, ExternalLink } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { toast } from "../compat/toast";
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
import type { EventBlock, SessionMessage } from "../types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { highlightText } from "../utils";
import { useReaderContext } from "./context";
import { READER_DEFAULTS, useReaderT } from "./i18n";
import { GlyphCell } from "./rowStyles";
import { openSessionLink, SessionPlainText } from "./SessionMarkdown";
import { BlockText } from "./SessionStepDetails";
import type { Translate } from "./toolSummary";
import { messageText } from "./turns";

/** PR 编号：文案里的 `#128` 或链接里的 `/pull/128` */
const prNumber = (block: EventBlock) =>
  /#(\d+)/.exec(block.text ?? "")?.[1] ??
  /\/pull\/(\d+)/.exec(block.url ?? "")?.[1];

/** Codex 子代理事件 `agt_7Kq2: Found …` → 名称 + 正文 */
const splitSubAgent = (text: string) => {
  const match = /^([^:\s]{1,40}):\s*([\s\S]*)$/.exec(text);
  return match ? { name: match[1], rest: match[2] } : { name: text, rest: "" };
};

interface EventDisplay {
  label: string;
  /** 可展开的补充正文（压缩摘要、Hook 报错、子代理消息…） */
  detail?: string;
  tone: "muted" | "danger";
}

export const describeEvent = (
  block: EventBlock,
  rt: Translate,
  body?: string,
): EventDisplay => {
  const text = block.text?.trim() ?? "";
  const extra = [body?.trim()].filter(Boolean).join("\n\n");
  switch (block.kind) {
    case "aborted":
      return { label: rt("turnAborted"), tone: "muted" };
    case "compaction":
      return {
        label: rt("event.compaction"),
        detail: [text, extra].filter(Boolean).join("\n\n") || undefined,
        tone: "muted",
      };
    case "model_change":
      return { label: rt("event.modelChange", { model: text }), tone: "muted" };
    case "thinking_level":
      return {
        label: rt("event.thinkingLevel", { level: text }),
        tone: "muted",
      };
    case "hook":
      return {
        label: rt("event.hookError"),
        detail: text || undefined,
        tone: "danger",
      };
    case "pr_link": {
      const number = prNumber(block);
      return {
        label: number
          ? rt("event.prLink", { number })
          : rt("event.prLinkPlain"),
        tone: "muted",
      };
    }
    case "slash_command":
      return {
        label: rt("event.slashCommand", { command: text }),
        detail: extra || undefined,
        tone: "muted",
      };
    case "sub_agent": {
      const { name, rest } = splitSubAgent(text);
      return {
        label: rt("event.subAgent", { name }),
        detail: [rest, extra].filter(Boolean).join("\n\n") || undefined,
        tone: "muted",
      };
    }
    case "goal": {
      // text 是 Codex 的目标状态（active / complete…），正文是完整目标
      const statusKey = `event.goalStatus.${text}`;
      return {
        label: text
          ? rt("event.goal", {
              // 不认识的新状态原样显示
              status: rt(
                statusKey,
                statusKey in READER_DEFAULTS
                  ? undefined
                  : { defaultValue: text },
              ),
            })
          : rt("event.goalPlain"),
        detail: extra || undefined,
        tone: "muted",
      };
    }
    case "cold_storage":
      return { label: rt("event.coldStorage"), tone: "muted" };
    case "error":
      return { label: text, detail: extra || undefined, tone: "danger" };
    default:
      return { label: text, detail: extra || undefined, tone: "muted" };
  }
};

const LinkButton = ({
  url,
  children,
}: {
  url: string;
  children: ReactNode;
}) => {
  const rt = useReaderT();
  return (
    <button
      type="button"
      title={url}
      aria-label={rt("link.openExternal", { url })}
      onClick={() => {
        openSessionLink(url).catch((error: unknown) =>
          toast.error(error instanceof Error ? error.message : String(error)),
        );
      }}
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "alignItems": 'center', "gap": 4, "borderRadius": "2px", "color": c.accent})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {children}
      <ExternalLink aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 12, "width": 12})}/* </FILEBOX_SPECIFIC_CODE> */ />
    </button>
  );
};

export interface SessionEventRowProps {
  block: EventBlock;
  body?: string;
  /** divider：轮间居中细字；inline：执行过程里的一行 */
  variant?: "divider" | "inline";
}

/**
 * 事件行：中断 / 压缩 / 模型切换 / PR 链接 / Hook 错误 / 斜杠命令 / 子代理（§6.4 Event）。
 * Hook 错误与 Gemini error 用 danger 色；有补充正文的可点开。
 */
export const SessionEventRow = memo(function SessionEventRow({
  block,
  body,
  variant = "divider",
}: SessionEventRowProps) {
  const rt = useReaderT();
  const { searchQuery } = useReaderContext();
  const [open, setOpen] = useState(false);
  const display = describeEvent(block, rt, body);
  // <FILEBOX_SPECIFIC_CODE> Deleted unused Tailwind tone class variable. // </FILEBOX_SPECIFIC_CODE>
  const label = searchQuery
    ? highlightText(display.label, searchQuery)
    : display.label;
  const content =
    block.kind === "pr_link" && block.url ? (
      <LinkButton url={block.url}>{label}</LinkButton>
    ) : display.detail ? (
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "minWidth": 0, "alignItems": 'center', "gap": 2, "borderRadius": radius.sm, "paddingLeft": 4, "paddingRight": 4})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{label}</span>
        <ChevronRight
          aria-hidden
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 12, "width": 12, "flexShrink": 0}), ...((open ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
        />
      </button>
    ) : (
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>{label}</span>
    );

  const detail = open && display.detail && (
    <div
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"marginTop": 4, "borderRadius": "8px", "background": c.bgSubtle, "paddingLeft": 12, "paddingRight": 12, "paddingTop": 8, "paddingBottom": 8, "textAlign": 'left', "fontSize": 12}), ...({})})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {block.full ? (
        // 长摘要只下发了预览，「显示全部」时按引用取全文
        <BlockText
          preview={display.detail}
          truncated
          full={block.full}
          previewLines={Number.MAX_SAFE_INTEGER}
          variant="plain"
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": 'inherit'})}/* </FILEBOX_SPECIFIC_CODE> */
        />
      ) : (
        <SessionPlainText
          content={display.detail}
          searchQuery={searchQuery}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 12, "color": 'inherit'})}/* </FILEBOX_SPECIFIC_CODE> */
        />
      )}
    </div>
  );

  if (variant === "inline") {
    return (
      <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "paddingLeft": 6, "paddingRight": 6, "paddingTop": 4, "paddingBottom": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
        <div
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex', "height": 24, "minWidth": 0, "alignItems": 'center', "gap": 8, "fontSize": 12}), ...({})})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <GlyphCell glyph="·" /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */ />
          {content}
        </div>
        {detail && <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"paddingInlineStart": 24})}/* </FILEBOX_SPECIFIC_CODE> */>{detail}</div>}
      </div>
    );
  }

  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "paddingTop": 8, "paddingBottom": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
      <div
        role="note"
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex', "minWidth": 0, "alignItems": 'center', "justifyContent": 'center', "gap": 10, "fontSize": 12}), ...({})})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <span aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 1, "width": 24, "flexShrink": 0, "background": c.border})}/* </FILEBOX_SPECIFIC_CODE> */ />
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "minWidth": 0, "maxWidth": "80%", "alignItems": 'center'})}/* </FILEBOX_SPECIFIC_CODE> */>{content}</span>
        <span aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 1, "width": 24, "flexShrink": 0, "background": c.border})}/* </FILEBOX_SPECIFIC_CODE> */ />
      </div>
      {detail && <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginLeft": 'auto', "marginRight": 'auto', "maxWidth": "640px"})}/* </FILEBOX_SPECIFIC_CODE> */>{detail}</div>}
    </div>
  );
});

// ─── 注入的上下文（决策 D10：默认隐藏，菜单开关显示） ────────────────────

/** 注入内容的标签：AGENTS.md / environment_context / system-reminder / developer… */
export const injectedLabel = (message: SessionMessage) => {
  const text = messageText(message).trim();
  const agents = /^#\s*(AGENTS\.md|CLAUDE\.md|GEMINI\.md)\b/.exec(text);
  if (agents) return agents[1];
  const tag = /^<([a-zA-Z][\w-]*)/.exec(text);
  if (tag) return tag[1];
  if (message.role !== "user") return message.role;
  const first = text.split("\n")[0] ?? "";
  return first.length > 32 ? `${first.slice(0, 32)}…` : first;
};

export const SessionInjectedRow = memo(function SessionInjectedRow({
  message,
}: {
  message: SessionMessage;
}) {
  const rt = useReaderT();
  const { searchQuery } = useReaderContext();
  const [open, setOpen] = useState(false);
  const texts = (message.blocks ?? []).flatMap((block) =>
    block.type === "text" ? [block] : [],
  );
  const text = messageText(message);
  // 超长注入文本只下发了预览：字数标「+」，展开后可按引用取全文
  const partial = texts.some((block) => block.full);
  const chars = `${text.length.toLocaleString("en-US")}${partial ? "+" : ""}`;
  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "paddingLeft": 6, "paddingRight": 6, "paddingTop": 4, "paddingBottom": 4})}/* </FILEBOX_SPECIFIC_CODE> */>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "height": 24, "maxWidth": '100%', "alignItems": 'center', "gap": 4, "borderRadius": radius.sm, "paddingInlineEnd": 6, "paddingInlineStart": 4, "fontSize": 12, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <ChevronRight
          aria-hidden
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"height": 14, "width": 14, "flexShrink": 0}), ...((open ? {} : {}))})}/* </FILEBOX_SPECIFIC_CODE> */
        />
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
          {rt("injectedRow", {
            label: injectedLabel(message),
            chars,
          })}
        </span>
      </button>
      {open && (
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"marginTop": 4, "maxHeight": "480px", "overflow": 'auto', "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "paddingLeft": 12, "paddingRight": 12, "paddingTop": 8, "paddingBottom": 8})}/* </FILEBOX_SPECIFIC_CODE> */>
          {partial ? (
            texts.map((block, index) => (
              <BlockText
                key={index}
                preview={block.text}
                truncated={Boolean(block.full)}
                full={block.full}
                previewLines={Number.MAX_SAFE_INTEGER}
                variant="plain"
                /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((index > 0 ? {"marginTop": 12} : {}))}/* </FILEBOX_SPECIFIC_CODE> */
              />
            ))
          ) : (
            <SessionPlainText
              content={text}
              searchQuery={searchQuery}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontSize": 12, "color": c.textSecondary})}/* </FILEBOX_SPECIFIC_CODE> */
            />
          )}
        </div>
      )}
    </div>
  );
});
