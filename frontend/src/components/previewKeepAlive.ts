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

// A sandbox cannot export its scroll position. Keep existing frames first,
// then recent PDF and Office viewers. Never mount a lazy or evicted viewer
// just to fill a spare slot.
export function selectDomParkTabIds(
  tabs: ReadonlyArray<{ id: string; path: string }>,
  activeIds: readonly string[],
  activationOrder: readonly string[],
  limit = MAX_DOM_PARKED,
): string[] {
  const active = new Set(activeIds);
  const rank = new Map(activationOrder.map((id, i) => [id, i]));
  const candidates = tabs.flatMap(tab => {
    if (active.has(tab.id) || !rank.has(tab.id)) return [];
    const format = previewDescriptor(previewExtOf(tab.path));
    if (!format?.park) return [];
    const priority = Number(format.name === 'html');
    return [{ id: tab.id, priority, recency: rank.get(tab.id)! }];
  });
  if (candidates.length > limit) {
    candidates.sort((a, b) => b.priority - a.priority || b.recency - a.recency);
  }
  return candidates.slice(0, Math.max(0, limit)).map(tab => tab.id);
}
