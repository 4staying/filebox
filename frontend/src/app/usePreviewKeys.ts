import { useCallback, useEffect, useRef } from 'react';
import type { FsEntry } from '../api/client';
import { parentDir } from '../components/parentDir';
import { selectedTab, type PreviewControls } from '../state/previewTabs';
import { supportsPreview, type View } from './views';

interface Listing {
  root: string;
  path: string;
  entries: FsEntry[];
}

export function usePreviewKeys(
  view: View,
  previewTabs: PreviewControls,
  pickerOpen: boolean,
  searchOpen: boolean,
  closeSearch: () => void,
) {
  const collection = useRef<((step: number) => boolean) | null>(null);
  const onCollectionBrowse = useCallback((browse: ((step: number) => boolean) | null) => {
    collection.current = browse;
  }, []);
  const fileListRef = useRef<Listing | null>(null);
  const onEntriesChange = useCallback((info: Listing) => {
    fileListRef.current = info;
  }, []);

  useEffect(() => {
    const activeTab = supportsPreview(view) && previewTabs.visible ? selectedTab(previewTabs) : null;
    if (!activeTab && !searchOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest('[role="menu"],[role="listbox"],[role="dialog"],.monaco-editor') ||
          document.querySelector('[role="menu"]:not([aria-hidden="true"])')) return;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'Escape') {
        // The collection picker handles Escape during capture.
        if (pickerOpen) return;
        if (searchOpen) closeSearch();
        else if (activeTab && !activeTab.pinned) previewTabs.close(activeTab.id);
        return;
      }
      if (!activeTab || searchOpen || pickerOpen || target?.closest(
        'select,[role="tablist"],[role="separator"],[role="tree"],[data-preview-body]',
      )) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (view === 'collections' && collection.current?.(e.key === 'ArrowRight' ? 1 : -1)) e.preventDefault();
      if (view !== 'files') return;
      const info = fileListRef.current;
      if (!info || info.root !== activeTab.root) return;
      const previewDir = parentDir(activeTab.path);
      if (info.path !== previewDir) return;
      const files = info.entries.filter((entry) => entry.entry_type === 'file' && !entry.denied);
      const currentName = activeTab.path.split('/').pop() || '';
      const idx = files.findIndex((entry) => entry.name === currentName);
      if (idx === -1) return;
      const nextIdx = e.key === 'ArrowRight'
        ? idx + 1
        : idx - 1;
      if (nextIdx < 0 || nextIdx >= files.length) return;
      e.preventDefault();
      const next = files[nextIdx];
      const nextPath = (previewDir === '/' ? '' : previewDir) + '/' + next.name;
      previewTabs.browse(activeTab.id, {
        agentId: activeTab.agentId,
        root: activeTab.root,
        path: nextPath,
        entry: next,
      });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [view, previewTabs, pickerOpen, searchOpen, closeSearch]);

  return { onEntriesChange, onCollectionBrowse };
}
