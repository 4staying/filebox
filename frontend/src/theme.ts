/** shadcn/Linear-inspired design tokens */

import type { CSSProperties } from 'react';

export const c = {
  // Backgrounds
  bg: '#ffffff',
  bgSubtle: '#f8fafc',
  bgMuted: '#f1f5f9',
  bgOverlay: 'rgba(15,23,42,0.4)',
  surface: '#ffffff',

  // Borders
  border: '#e2e8f0',
  borderSubtle: '#f1f5f9',

  // Text
  text: '#0f172a',
  textSecondary: '#475569',
  textMuted: '#94a3b8',
  textFaint: '#cbd5e1',

  // Accent (sapphire blue — matched to the whale brand mark)
  accent: '#2563eb',
  accentHover: '#1d4ed8',
  accentBg: '#eaf2ff',
  /** Text/icons on solid accent / danger / warning fills. */
  onAccent: '#ffffff',

  // Semantic
  danger: '#ef4444',
  dangerBg: '#fef2f2',
  warning: '#f59e0b',
  warningBg: '#fffbeb',
  success: '#10b981',
  successBg: '#ecfdf5',
} as const;

export const ansiColors = [
  '#1e293b', '#b91c1c', '#15803d', '#a16207', '#1d4ed8', '#a21caf', '#0e7490', '#475569',
  '#64748b', '#ef4444', '#22c55e', '#eab308', '#3b82f6', '#d946ef', '#06b6d4', '#334155',
] as const;

export function ansiIndexedColor(index: number, background = false): string {
  if (background && index === 7) return c.textFaint;
  if (background && index === 15) return c.bgSubtle;
  if (index < 16) return ansiColors[index];
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10;
    return `rgb(${gray}, ${gray}, ${gray})`;
  }
  const n = index - 16;
  const level = (v: number) => v === 0 ? 0 : 55 + v * 40;
  return `rgb(${level(Math.floor(n / 36))}, ${level(Math.floor(n / 6) % 6)}, ${level(n % 6)})`;
}

// File-type badge colors — part of the file-row visual language (see
// FileBrowser's FileTypeIcon), NOT nav/surface tokens. White label text sits
// on each chip, so every color here must stay dark/saturated enough to keep
// that text legible on top. Category-level (not per-extension): the chip
// LABEL carries the exact extension, the color carries the category.
export const fileType = {
  pdf: '#e5484d',      // documents / PDF — red
  doc: '#2563eb',      // word-processor docs — blue
  sheet: '#16a34a',    // spreadsheets / csv — green
  slide: '#ea580c',    // presentations — orange
  image: '#7c3aed',    // raster/vector images — violet
  video: '#db2777',    // video — pink
  audio: '#0d9488',    // audio — teal
  archive: '#b45309',  // zip/tar/… — amber-brown
  r: '#276dc3',        // R / Rmd — official R blue
  python: '#2b6cb0',   // python — blue
  js: '#a16207',       // js/ts family — dark yellow (readable under white)
  data: '#0e7490',     // json/yaml/toml/xml — cyan
  markdown: '#475569', // md — slate
  text: '#64748b',     // txt/log — gray
  code: '#475569',     // other source code — slate
  neutral: '#64748b',  // known extension, uncategorized — gray
} as const;

export const radius = {
  sm: 6,
  md: 8,
  lg: 12,
  pill: 9999,
} as const;

export const shadow = {
  xs: '0 1px 2px rgba(0,0,0,0.05)',
  sm: '0 1px 3px rgba(0,0,0,0.1), 0 1px 2px rgba(0,0,0,0.06)',
  md: '0 4px 6px -1px rgba(0,0,0,0.1), 0 2px 4px -2px rgba(0,0,0,0.1)',
  lg: '0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -4px rgba(0,0,0,0.1)',
  /** Soft lift for switch thumbs / small floating controls. */
  control: '0 1px 2px rgba(15,23,42,0.15)',
  /** Delicate sapphire-tinted lift for the brand mark artwork. */
  brand: 'drop-shadow(0 2px 5px rgba(37,99,235,0.12))',
  brandHero: 'drop-shadow(0 6px 14px rgba(37,99,235,0.16))',
} as const;

export const font = {
  sans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: '"JetBrains Mono", "SF Mono", "Fira Code", monospace',
  // Screen-optimized serif stack: Georgia ships everywhere (Win/macOS/Linux);
  // Iowan Old Style (macOS), Palatino Linotype / Book Antiqua (Win) as
  // fallbacks. Used only as an optional toggle for filenames.
  serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", serif',
} as const;

// ── Shared custom-listbox chrome ──────────────────────────────────────────
// Used by the workspace (root) selector and the preview tab-jump picker so
// hover / selected / subtitle colors stay one visual language. Callers own
// panel positioning (absolute vs fixed) and trigger chrome (toolbar vs tab
// strip), but row interaction should look identical.

export const menuList = {
  /** Floating panel surface (padding + gap for option rows). */
  panel: {
    background: c.surface,
    border: `1px solid ${c.border}`,
    borderRadius: radius.md,
    boxShadow: shadow.md,
    padding: 4,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    boxSizing: 'border-box',
  } satisfies CSSProperties,

  /** Base option row (title + optional subtitle). */
  item: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 2,
    padding: '6px 8px',
    borderRadius: radius.sm,
    border: 'none',
    background: 'transparent',
    color: c.text,
    cursor: 'pointer',
    fontFamily: font.sans,
    textAlign: 'left',
    width: '100%',
    transition: 'background 0.1s, color 0.1s',
    boxSizing: 'border-box',
  } satisfies CSSProperties,

  /** Pointer / keyboard highlight on a non-selected row. */
  itemHover: {
    background: c.bgMuted,
  } satisfies CSSProperties,

  /** Currently chosen value (selected root / active tab). */
  itemSelected: {
    background: c.accentBg,
    color: c.accent,
  } satisfies CSSProperties,

  itemTitle: {
    fontSize: 13,
    fontWeight: 500,
    lineHeight: 1.25,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
  } satisfies CSSProperties,

  itemSub: {
    fontSize: 11,
    fontWeight: 400,
    lineHeight: 1.25,
    color: c.textMuted,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
  } satisfies CSSProperties,

  /** Subtitle on a selected row — tinted accent, not flat muted gray. */
  itemSubSelected: {
    color: c.accent,
    opacity: 0.78,
  } satisfies CSSProperties,
} as const;

/** Compose option-row styles: selected wins over hover. */
export function menuListItemStyle(opts: {
  selected?: boolean;
  hovered?: boolean;
}): CSSProperties {
  return {
    ...menuList.item,
    ...(opts.selected
      ? menuList.itemSelected
      : opts.hovered
        ? menuList.itemHover
        : null),
  };
}

export function menuListSubStyle(selected: boolean, extra?: CSSProperties): CSSProperties {
  return {
    ...menuList.itemSub,
    ...(selected ? menuList.itemSubSelected : null),
    ...extra,
  };
}

/** Shared settings and setup surfaces, matching Agent Settings. */
export const settingsLayout = {
  page: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minWidth: 0,
    fontFamily: font.sans,
    background: c.bgSubtle,
  },
  pageHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 16,
    padding: '20px 28px 18px',
    borderBottom: `1px solid ${c.border}`,
    background: c.bg,
    flexShrink: 0,
    minWidth: 0,
  },
  pageHeaderText: {
    minWidth: 0,
    flex: 1,
  },
  eyebrow: {
    margin: '0 0 4px',
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: '0.04em',
    textTransform: 'uppercase' as const,
    color: c.textMuted,
  },
  pageTitle: {
    margin: 0,
    color: c.text,
    fontSize: 18,
    fontWeight: 600,
    letterSpacing: '-0.02em',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  scroll: {
    flex: 1,
    overflow: 'auto',
    minWidth: 0,
    minHeight: 0,
  },
  stack: {
    maxWidth: 760,
    margin: '0 auto',
    padding: '20px 24px 40px',
    display: 'flex',
    flexDirection: 'column',
    gap: 16,
    width: '100%',
    boxSizing: 'border-box',
  },
  card: {
    background: c.surface,
    border: `1px solid ${c.border}`,
    borderRadius: radius.lg,
    boxShadow: shadow.xs,
    overflow: 'hidden',
    minWidth: 0,
  },
  cardHeader: {
    padding: '16px 20px 14px',
    borderBottom: `1px solid ${c.borderSubtle}`,
  },
  cardTitle: {
    margin: 0,
    fontSize: 14,
    fontWeight: 600,
    color: c.text,
    letterSpacing: '-0.01em',
  },
  cardBody: {
    padding: '16px 20px 20px',
  },
  prefRow: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 16,
    padding: '16px 20px 18px',
  },
  prefText: {
    minWidth: 0,
    flex: 1,
  },
  prefLabel: {
    fontSize: 13.5,
    fontWeight: 500,
    color: c.text,
  },
  prefHint: {
    margin: '6px 0 0',
    fontSize: 12.5,
    lineHeight: 1.45,
    color: c.textSecondary,
  },
} satisfies Record<string, CSSProperties>;
