// Shared 16×16 SVG icons for the sidebar / nav. Stroke-based with
// `stroke="currentColor"` so the parent's `color` token (e.g. c.accent on
// active nav, c.textSecondary on idle) flows through. Keeps App.tsx lean
// and gives the collapsed rail a single coherent visual language.
//
// File-type icons (IconFolder / IconFile / IconSymlink / IconUpDir) live
// in FileBrowser.tsx — they use fills and belong to the file-row visual
// language, not the nav.

import type { CSSProperties, ReactNode } from 'react';

type SvgProps = { style?: CSSProperties };

function Svg({ style, children }: { style?: CSSProperties; children: ReactNode }) {
  return (
    <svg
      style={{ display: 'block', width: 16, height: 16, ...style }}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
    >
      {children}
    </svg>
  );
}

export function IconChevronLeft({ style }: SvgProps) {
  return <Svg style={style}><polyline points="10 3 5 8 10 13" /></Svg>;
}

export function IconChevronRight({ style }: SvgProps) {
  return <Svg style={style}><polyline points="6 3 11 8 6 13" /></Svg>;
}

export function IconPlus({ style }: SvgProps) {
  return <Svg style={style}><path d="M8 3v10M3 8h10" /></Svg>;
}

export function IconPorts({ style }: SvgProps) {
  return <Svg style={style}><rect x="1.5" y="3" width="5" height="10" rx="1.5" /><path d="M9 8h5M11.5 5.5 14 8l-2.5 2.5M3.5 6h1M3.5 10h1" /></Svg>;
}

export function IconKeyboard({ style }: SvgProps) {
  return <Svg style={style}><rect x="1.5" y="3.5" width="13" height="9" rx="1.5" /><path d="M4 6h.01M6.7 6h.01M9.3 6h.01M12 6h.01M4 8.5h.01M6.7 8.5h.01M9.3 8.5h.01M12 8.5h.01M5 10.5h6" /></Svg>;
}

export function IconTextInput({ style }: SvgProps) {
  return <Svg style={style}><path d="M2.5 4.5v-1h7v1M6 3.5v9M4 12.5h4M12 3v10M10.5 3h3M10.5 13h3" /></Svg>;
}

export function IconScrollBottom({ style }: SvgProps) {
  return <Svg style={style}><path d="M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10" /></Svg>;
}

export function IconSplitView({ style }: SvgProps) {
  return <Svg style={style}><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d="M8 3v10" /></Svg>;
}

export function IconExpand({ style }: SvgProps) {
  return <Svg style={style}><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></Svg>;
}

export function IconCollapse({ style }: SvgProps) {
  return <Svg style={style}><path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" /></Svg>;
}

export function IconFolder({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M2 5.5C2 4.7 2.7 4 3.5 4h2.5c.4 0 .78.16 1.06.44L8 5.5h4.5c.8 0 1.5.7 1.5 1.5v5c0 .8-.7 1.5-1.5 1.5h-9C2.7 13.5 2 12.8 2 12V5.5z" />
    </Svg>
  );
}

/** Nested folders and a file — independent Explorer workspace view. */
export function IconExplorer({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M2 3.5h4l1 1H14v3H2z" />
      <path d="M4 9h3l.8.8H12v3H4z" />
      <path d="M2 7.5v4h2" />
    </Svg>
  );
}

/** Stacked layers — virtual collections workspace nav icon. */
export function IconCollection({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M2.5 4.5h11v2H2.5z" />
      <path d="M3 7h10l-1 5.5H4L3 7z" />
      <path d="M4.5 2.5h7v2h-7z" opacity={0.55} />
    </Svg>
  );
}

export function IconSettings({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <line x1="2" y1="4" x2="14" y2="4" />
      <circle cx="10.5" cy="4" r="1.7" fill="currentColor" stroke="none" />
      <line x1="2" y1="8" x2="14" y2="8" />
      <circle cx="5.5" cy="8" r="1.7" fill="currentColor" stroke="none" />
      <line x1="2" y1="12" x2="14" y2="12" />
      <circle cx="11" cy="12" r="1.7" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconHealth({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M8 13.5s-5-3.1-5-6.9a2.8 2.8 0 0 1 5-1.74A2.8 2.8 0 0 1 13 6.6c0 3.8-5 6.9-5 6.9z" />
    </Svg>
  );
}

export function IconStats({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <line x1="4" y1="9" x2="4" y2="12" />
      <line x1="8" y1="5" x2="8" y2="12" />
      <line x1="12" y1="7" x2="12" y2="12" />
      <line x1="2.5" y1="13.5" x2="13.5" y2="13.5" />
    </Svg>
  );
}

export function IconSearch({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <circle cx="7" cy="7" r="4.5" />
      <line x1="10.2" y1="10.2" x2="13.5" y2="13.5" />
    </Svg>
  );
}

export function IconLogout({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M9 3H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h5" />
      <line x1="6" y1="8" x2="13" y2="8" />
      <polyline points="10 5 13 8 10 11" />
    </Svg>
  );
}

/// A pushpin tilted 45° (📌), drawn to match the toolbar's visual language:
/// native 16×16 viewBox, strokeWidth 1.3, pure outline, NO fill — exactly
/// like the refresh / align / font / clipboard icons it sits next to.
/// Rotated so the head is upper-left and the needle points lower-right,
/// the same orientation as the 📌 emoji.
///
/// The pinned/unpinned distinction is carried by the *button container*
/// (accent border + accentBg in the toolbar; muted color when missing in the
/// sidebar), NOT by the glyph itself — a fill made the pin visually heavier
/// than its outlined neighbors.
export function IconPin({ style }: SvgProps) {
  return (
    <svg
      style={{ display: 'block', width: 16, height: 16, ...style }}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Tilt 45° about the icon center: head → upper-left, needle → lower-right. */}
      <g transform="rotate(45 8 8)">
        {/* Pin head — a small rounded cap at the top. */}
        <path d="M5.5 2.5h5" />
        <path d="M6.5 2.6c-.4 1.2-1.3 1.8-2.4 2.2-.7.3-1.1.9-1.1 1.6v.3h10v-.3c0-.7-.4-1.3-1.1-1.6-1.1-.4-2-1-2.4-2.2" />
        {/* The needle pointing down to a sharp tip. */}
        <path d="M8 7.2v6.3" />
      </g>
    </svg>
  );
}

/// A thin outlined × (close / remove). Used by the sidebar Pinned-Folders
/// unpin affordance. Stroke-based with currentColor so it inherits the row's
/// muted color and matches the outlined visual language of the other nav
/// icons — intentionally NOT a heavy filled glyph.
export function IconClose({ style }: SvgProps) {
  return (
    <svg
      style={{ display: 'block', width: 16, height: 16, ...style }}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M4 4l8 8" />
      <path d="M12 4l-8 8" />
    </svg>
  );
}

/// Hamburger for the mobile top bar / drawer open control. Three equal bars
/// (not a unicode glyph) so it matches the rest of the stroke icon set at
/// the same optical weight.
export function IconMenu({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <line x1="2.5" y1="4" x2="13.5" y2="4" />
      <line x1="2.5" y1="8" x2="13.5" y2="8" />
      <line x1="2.5" y1="12" x2="13.5" y2="12" />
    </Svg>
  );
}

/// Product mark: whale mascot holding the filebox tray. Rendered as a crisp
/// transparent PNG so the full artwork scales cleanly across sidebar, login,
/// and about surfaces (callers size the canvas to fit each context).
export function IconBrandMark({ style, alt = '' }: SvgProps & { alt?: string }) {
  return (
    <img
      src="/filebox-whale-logo.png"
      alt={alt}
      aria-hidden={alt ? undefined : true}
      draggable={false}
      style={{
        display: 'block',
        width: 36,
        height: 36,
        objectFit: 'contain',
        userSelect: 'none',
        ...style,
      }}
    />
  );
}

/// Clipboard glyph — transient "Copied!" feedback uses IconCheck instead.
export function IconClipboard({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <rect x="3" y="4" width="9" height="10" rx="1.5" />
      <path d="M5.5 4V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1" />
      <path d="M6 8h4M6 10.5h2.5" />
    </Svg>
  );
}

/// Eye — "open in the preview pane" affordance for search hit cards.
export function IconPreview({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M1.5 8C1.5 8 3.8 3.8 8 3.8S14.5 8 14.5 8 12.2 12.2 8 12.2 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2.1" />
    </Svg>
  );
}

/// Checkmark — transient success state (e.g. after a copy action).
export function IconCheck({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M3.5 8.5l3 3 6-7" />
    </Svg>
  );
}

/// Circular-arrow refresh — toolbar / preview-header "reload" affordance.
/// Drawn as SVG (not the ↻ text char) so it renders identically across
/// fonts/platforms, matching the stroke weight of the neighboring icons.
export function IconRefresh({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M12 8a4 4 0 1 1-1.2-2.8" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M12 3.5v3h-3" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function IconActivity({ style }: SvgProps) {
  return <Svg style={style}><path d="M1 8h3l2.5-6 3 12L12 8h3" /></Svg>;
}

/// Document with record lines — login audit log nav icon. Same stroke
/// language as the other nav glyphs (outline only, currentColor).
export function IconAudit({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M3 2.5h6.5L13 6v7.5H3z" />
      <path d="M9.5 2.5V6H13" />
      <line x1="5.5" y1="8.5" x2="10.5" y2="8.5" />
      <line x1="5.5" y1="11" x2="10.5" y2="11" />
    </Svg>
  );
}

/// Upward arrow into a tray — "upload to the temp folder" affordance.
export function IconUpload({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M8 11V3.5" />
      <path d="M4.5 7L8 3.5 11.5 7" />
      <path d="M2.5 13.5h11" />
    </Svg>
  );
}

/// Trash can — one-click temp folder cleanup.
export function IconTrash({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M3 4.5h10" />
      <path d="M6.5 4.5V3a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v1.5" />
      <path d="M4 4.5l.6 8.5h6.8L12 4.5" />
      <line x1="6.8" y1="7" x2="6.8" y2="11" />
      <line x1="9.2" y1="7" x2="9.2" y2="11" />
    </Svg>
  );
}

/** Downward arrow into a tray — "Install app" PWA affordance. */
export function IconDownload({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M8 2.5V10" />
      <path d="M4.5 6.5L8 10l3.5-3.5" />
      <path d="M2.5 13.5h11" />
    </Svg>
  );
}

/** iOS Share glyph (box with upward arrow) — used in the iOS install guide. */
export function IconShareIos({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M8 10V2.5" />
      <path d="M5 5.5L8 2.5l3 3" />
      <path d="M4.5 6.5H3.5a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1h-1" />
    </Svg>
  );
}

/** Three vertical dots — Android browser menu glyph used in the install guide. */
export function IconMoreVertical({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <circle cx="8" cy="3.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="12.5" r="1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** Open in external browser — used in the in-app WebView install guide. */
export function IconOpenExternal({ style }: SvgProps) {
  return (
    <Svg style={style}>
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5L7.5 8.5" />
      <path d="M11.5 8.5v4a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h4" />
    </Svg>
  );
}

/** Session history (clock with rewind arrow) — 16×16 stroke icon. */
export function IconHistory({ style }: { style?: React.CSSProperties }) {
  return (
    <Svg style={style}>
      <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.6" />
      <path d="M2.5 2.5v3.1h3.1" />
      <path d="M8 5.2V8l2.2 1.3" />
    </Svg>
  );
}
