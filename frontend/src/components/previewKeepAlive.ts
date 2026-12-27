import type React from 'react';
import { previewDescriptor, previewExtOf } from './previewFormats';

export { previewExtOf } from './previewFormats';

/** Maximum inactive desktop viewers across both panes. */
export const MAX_DOM_PARKED = 3;

export type KeepAliveStrategy = 'dom-park' | 'state';

export function keepAliveStrategyForExt(ext: string): KeepAliveStrategy {
  return previewDescriptor(ext)?.park ? 'dom-park' : 'state';
}

export function keepAliveStrategyForPath(path: string): KeepAliveStrategy {
  return keepAliveStrategyForExt(previewExtOf(path));
}

export function needsDomPark(path: string): boolean {
  return keepAliveStrategyForPath(path) === 'dom-park';
}

/**
 * Single park style for ALL dom-park panes (including PDF).
 * Offscreen + opacity 0 + pointer-events none — no visibility:hidden, so
 * children cannot re-paint via visibility:visible. Never display:none
 * (Chrome iframe unload; RO/IO zero size for virtualized PDF).
 * Callers must also set inert + aria-hidden.
 */
export const keepAliveParkStyle: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  left: -10000,
  width: '100%',
  height: '100%',
  opacity: 0,
  pointerEvents: 'none',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

// Back-compat aliases used by older tests / comments. Both now mean the
// unified offscreen park (visibility punch-through is designed out).
export const pinnedPaneHiddenStyle = keepAliveParkStyle;
export const pinnedPaneHiddenHtmlStyle = keepAliveParkStyle;

// A sandbox cannot export its scroll position. Prefer existing frames,
// then pinned viewers, breaking ties by last use. Never mount a new viewer
// for a lazy background tab or an evicted tab just to fill a spare slot.
export function selectDomParkTabIds(
  tabs: ReadonlyArray<{ id: string; path: string; pinned: boolean }>,
  activeIds: readonly string[] | string | null,
  activationOrder: readonly string[],
  limit = MAX_DOM_PARKED,
): string[] {
  const active = new Set(typeof activeIds === 'string' ? [activeIds] : activeIds ?? []);
  const rank = new Map(activationOrder.map((id, i) => [id, i]));
  const candidates = tabs.flatMap(tab => {
    if (active.has(tab.id) || !rank.has(tab.id)) return [];
    const format = previewDescriptor(previewExtOf(tab.path));
    if (!format?.park || (!tab.pinned && format.name !== 'html')) return [];
    const priority = (format.name === 'html' ? 2 : 0) + Number(tab.pinned);
    return [{ id: tab.id, priority, recency: rank.get(tab.id)! }];
  });
  if (candidates.length > limit) {
    candidates.sort((a, b) => b.priority - a.priority || b.recency - a.recency);
  }
  return candidates.slice(0, Math.max(0, limit)).map(tab => tab.id);
}
