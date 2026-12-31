// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionAgentAvatar.tsx
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from react (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, font, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo } from "react";

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { SessionMessage } from "../types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { AppGlyph } from "../compat/AppGlyph";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { formatMessageTime, isSessionAppId } from "../utils";
import { useReaderContext } from "./context";
import type { SessionTurn } from "./turns";

/**
 * 左侧 Agent 头像：每轮 Agent 输出的第一行左边显示一次。
 * 认识的来源用应用图标，其余退回风格里的 glyph 或 Agent 名首字。
 */
export const SessionAgentAvatar = memo(function SessionAgentAvatar() {
  const { providerId, style, appName } = useReaderContext();
  const known = providerId && isSessionAppId(providerId) ? providerId : null;
  const fallback = style.assistantGlyph || appName.trim().charAt(0) || "·";

  return (
    <span
      aria-hidden
      /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'inline-flex', "height": 28, "width": 28, "flexShrink": 0, "userSelect": 'none', "alignItems": 'center', "justifyContent": 'center', "borderRadius": radius.pill, "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.surface})}/* </FILEBOX_SPECIFIC_CODE> */
    >
      {known ? (
        <AppGlyph app={known} size={16} badgeClassName="bg-surface" />
      ) : (
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"fontFamily": font.mono, "fontSize": 12, "fontWeight": 600, "color": 'var(--reader-accent)'})}/* </FILEBOX_SPECIFIC_CODE> */>
          {fallback}
        </span>
      )}
    </span>
  );
});

/** 这一轮 Agent 输出的起始时间：第一步的消息时间，没有步骤时取最终回复时间 */
export const agentTurnTs = (
  turn: SessionTurn | undefined,
  messages: SessionMessage[],
): number | undefined => {
  if (!turn) return undefined;
  for (const step of turn.steps) {
    const index = "messageIndex" in step ? step.messageIndex : undefined;
    const ts = index !== undefined ? messages[index]?.ts : undefined;
    if (ts) return ts;
  }
  return turn.final?.ts;
};

/** 头像右侧的一行：Agent 名 · 时间 · 模型，高度和头像一致 */
export const SessionAgentHeader = memo(function SessionAgentHeader({
  ts,
  model,
}: {
  ts?: number;
  model?: string;
}) {
  const { appName } = useReaderContext();
  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 28, "minWidth": 0, "alignItems": 'center', "gap": 6, "paddingLeft": 6, "paddingRight": 6, "fontSize": 12})}/* </FILEBOX_SPECIFIC_CODE> */>
      <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0, "fontWeight": 600, "color": c.text})}/* </FILEBOX_SPECIFIC_CODE> */>{appName}</span>
      {ts ? (
        <time
          dateTime={new Date(ts).toISOString()}
          title={new Date(ts).toLocaleString("en-US")}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"flexShrink": 0, "fontVariantNumeric": 'tabular-nums', "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          {formatMessageTime(ts)}
        </time>
      ) : null}
      {model && (
        <span /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontFamily": font.mono, "color": c.textMuted})}/* </FILEBOX_SPECIFIC_CODE> */>· {model}</span>
      )}
    </div>
  );
});
