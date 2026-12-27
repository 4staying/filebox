import type { PreviewTab } from '../state/previewTabs';
import { parentDir } from './parentDir';

// Includes the compact file actions and room for a short filename. The
// expanded toolbar collapses secondary actions before reaching this limit.
export const MIN_PREVIEW_WIDTH = 264;

export function previewRatio(ratio: number, width: number) {
  const min = Math.min(.5, Math.max(.15, MIN_PREVIEW_WIDTH / width));
  return Math.max(min, Math.min(1 - min, ratio));
}

/** Shortest distinguishing parent suffix. Identical files in different
 * panes need no extra path text and share the same suffix. */
export function previewSuffixes(tabs: PreviewTab[]): Map<string, string> {
  const names = new Map<string, Map<string, string[]>>();
  for (const tab of tabs) {
    if (!names.has(tab.title)) names.set(tab.title, new Map());
    const parent = parentDir(tab.path).split('/').filter(Boolean);
    names.get(tab.title)!.set(tab.resourceKey, [tab.root, ...parent]);
  }
  const result = new Map<string, string>();
  for (const group of names.values()) {
    if (group.size < 2) continue;
    // Count parents from the filename outwards. Avoid materializing all
    // possible path suffixes for a deeply nested or repeated filename.
    interface Branch { count: number; children: Map<string, Branch> }
    const tree = new Map<string, Branch>();
    for (const path of group.values()) {
      let branches = tree;
      for (let i = path.length - 1; i >= 0; i--) {
        const part = path[i];
        const node = branches.get(part) ?? { count: 0, children: new Map<string, Branch>() };
        node.count++;
        branches.set(part, node);
        branches = node.children;
      }
    }
    for (const [resourceKey, path] of group) {
      let branches = tree;
      let start = path.length - 1;
      while (start > 0) {
        const node = branches.get(path[start])!;
        if (node.count === 1) break;
        branches = node.children;
        start--;
      }
      result.set(resourceKey, path.slice(start).join('/'));
    }
  }
  return result;
}
