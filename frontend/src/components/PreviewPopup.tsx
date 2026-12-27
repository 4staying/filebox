import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { PreviewControls, PreviewGroup, PreviewTab } from '../state/previewTabs';
import { c, font, menuList, menuListItemStyle, menuListSubStyle, radius } from '../theme';
import { IconCheck, IconChevronLeft, IconChevronRight, IconSearch } from './icons';
import PinIcon from './PinIcon';
import { DISMISS_PREVIEW_POPUP } from './previewPopups';

export interface PopupAnchor {
  kind: 'menu' | 'picker';
  trigger: HTMLElement;
  x: number;
  y: number;
  alignRight?: boolean;
  id: string;
  index: number;
}

interface PopupProps {
  preview: PreviewControls;
  pane: PreviewGroup;
  anchor: PopupAnchor;
  dismiss: (restoreFocus?: boolean) => void;
  expand?: () => void;
  expanded?: boolean;
  split: boolean;
  showSplit?: (id: string) => void;
}

export function PreviewPopup(props: PopupProps) {
  const { anchor, dismiss } = props;
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = popup.current!;
    const viewport = window.visualViewport;
    // A touch keyboard can resize just the visual viewport. Keep the filter
    // and the matching rows visible without losing the current query.
    const position = () => {
      const gutter = 8;
      const top = viewport?.offsetTop ?? 0;
      const left = viewport?.offsetLeft ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const trigger = anchor.trigger.getBoundingClientRect();
      const x = anchor.alignRight ? trigger.right - el.offsetWidth : anchor.x;
      const y = anchor.alignRight ? trigger.bottom + 4 : anchor.y;
      el.style.maxHeight = Math.min(anchor.kind === 'picker' ? 360 : height, height - gutter * 2) + 'px';
      el.style.left = Math.max(left + gutter, Math.min(x, left + width - el.offsetWidth - gutter)) + 'px';
      el.style.top = Math.max(top + gutter, Math.min(y, top + height - el.offsetHeight - gutter)) + 'px';
    };
    position();
    el.querySelector<HTMLElement>('input, button:enabled')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
    };
  }, [anchor]);

  useEffect(() => {
    const exit = () => dismiss();
    function outside(event: Event) {
      // The app's Back callback dismisses exactly one layer on click.
      // Closing here on pointerdown would also collapse the workspace.
      if (event.target instanceof Element && event.target.closest('[data-preview-back]')) return;
      if (event.target instanceof Node && (popup.current?.contains(event.target) || anchor.trigger.contains(event.target))) return;
      exit();
    }
    function close(event: Event) {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    }
    function key(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) close(event);
    }
    window.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    window.addEventListener(DISMISS_PREVIEW_POPUP, close);
    window.addEventListener('blur', exit);
    return () => {
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      window.removeEventListener(DISMISS_PREVIEW_POPUP, close);
      window.removeEventListener('blur', exit);
    };
  }, [anchor, dismiss]);

  const picker = anchor.kind === 'picker';
  return (
    <div
      ref={popup}
      style={{
        ...menuList.panel, position: 'fixed', zIndex: 1000, top: 0, left: 0,
        width: picker ? 310 : 226, maxWidth: 'calc(100vw - 16px)',
        overflowY: picker ? 'hidden' : 'auto', overscrollBehavior: 'contain',
      }}
    >
      {picker ? <TabPicker {...props} /> : <TabMenu {...props} />}
    </div>
  );
}

function TabPicker({ preview, pane, dismiss }: PopupProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string | null>(null);
  const filter = query.trim().toLowerCase();
  const matches = preview.panes.flatMap((group, i) => group.tabs
    .filter(t => (t.root + t.path).toLowerCase().includes(filter))
    .map(tab => ({ tab, paneNumber: i + 1 })));
  const current = Math.max(0, matches.findIndex(m => m.tab.id === (highlight ?? pane.selectedTabId)));
  const select = (tab: PreviewTab) => {
    dismiss(true);
    preview.activate(tab.id);
  };
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.children[current] as HTMLElement | undefined;
    if (!row || !box) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
    }
  }, [current, filter]);

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || !matches.length) return;
    const last = matches.length - 1;
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Home', 'End'].includes(event.key)) return;
    if (query && (event.key === 'Home' || event.key === 'End')) return;
    event.preventDefault();
    event.stopPropagation();
    switch (event.key) {
      case 'Enter': select(matches[current].tab); break;
      case 'Home': setHighlight(matches[0].tab.id); break;
      case 'End': setHighlight(matches[last].tab.id); break;
      case 'ArrowUp': setHighlight(matches[Math.max(0, current - 1)].tab.id); break;
      case 'ArrowDown': setHighlight(matches[Math.min(last, current + 1)].tab.id); break;
    }
  }

  return (
    <>
      <div style={styles.filter}>
        <IconSearch style={{ flexShrink: 0, width: 14, height: 14 }} />
        <input
          type="search"
          value={query}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-label="Filter open previews"
          aria-activedescendant={matches.length ? listId + current : undefined}
          placeholder="Filter by filename or path"
          style={styles.input}
          onChange={e => { setQuery(e.target.value); setHighlight(null); }}
          onKeyDown={onKey}
        />
      </div>
      <div ref={list} id={listId} role="listbox" aria-label="Open previews" style={styles.list}>
        {matches.map(({ tab, paneNumber }, i) => {
          const selected = tab.id === pane.selectedTabId;
          return (
            <button
              type="button"
              role="option"
              key={tab.id}
              id={listId + i}
              aria-selected={selected}
              tabIndex={-1}
              title={tab.root + tab.path}
              onClick={() => select(tab)}
              onMouseMove={() => setHighlight(tab.id)}
              style={menuListItemStyle({ selected, hovered: i === current })}
            >
              <span style={styles.row}>
                {tab.pinned && <PinIcon size={10} filled />}
                <span style={menuList.itemTitle}>{tab.title}</span>
                {preview.panes.length > 1 && <span style={{ flexShrink: 0, fontSize: 11 }}>Pane {paneNumber}</span>}
              </span>
              <span style={menuListSubStyle(selected, { fontFamily: font.mono })}>{tab.root}{tab.path}</span>
            </button>
          );
        })}
      </div>
      {!matches.length && <div role="status" style={styles.empty}>No matching previews</div>}
    </>
  );
}

interface Action {
  label: string;
  run: () => void;
  disabled?: boolean;
  checked?: boolean;
  hint?: string;
  divider?: boolean;
  next?: boolean;
}

function TabMenu({ preview: p, pane, anchor, dismiss, expand, expanded, split, showSplit }: PopupProps) {
  const [options, setOptions] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const { id, index } = anchor;
  const tab = pane.tabs[index];
  const other = p.panes.find(group => group.id !== pane.id);
  const cannotSplit = !p.canSplit;
  const hint = cannotSplit ? 'Use a desktop window to view two panes' : undefined;
  const actions: Action[] = options ? [
    { label: 'Tab actions', run: () => setOptions(false), next: true },
    { label: 'Temporary previews', checked: p.temporaryMode, run: () => p.setTemporaryMode(!p.temporaryMode), divider: true },
    { label: 'Side-by-side previews', checked: split, disabled: !showSplit, hint,
      run: () => split ? p.setSplitEnabled(false) : showSplit?.(id) },
    { label: 'Cache inactive files', checked: p.cacheEnabled, run: () => p.setCacheEnabled(!p.cacheEnabled) },
    {
      label: 'Restore after reload', checked: p.restoreEnabled, disabled: !p.restoreAvailable,
      hint: !p.restoreAvailable ? 'Session verification unavailable' : 'Save layout and reading positions for this browser tab',
      run: () => p.setRestoreEnabled(!p.restoreEnabled),
    },
    { label: 'Clear saved previews', run: () => p.clearSaved() },
  ] : [
    { label: tab.pinned ? 'Unpin tab' : 'Pin tab', run: () => p.togglePin(id) },
    ...(tab.temporary ? [{ label: 'Keep open', run: () => p.keep(id) }] : []),
    { label: 'Copy to other pane', disabled: cannotSplit, hint, run: () => p.copy(id), divider: true },
    {
      label: 'Move to other pane', disabled: cannotSplit || (!other && pane.tabs.length === 1),
      hint, run: () => p.move(id, other?.id ?? 'other'),
    },
    ...(pane.tabs.length > 1 ? [
      { label: 'Move left', disabled: index === 0, run: () => p.move(id, pane.id, index - 1) },
      { label: 'Move right', disabled: index === pane.tabs.length - 1, run: () => p.move(id, pane.id, index + 1) },
    ] : []),
    ...(expand ? [{ label: expanded ? 'Restore split view' : 'Expand preview', run: expand }] : []),
    { label: 'Hide previews', run: p.collapse },
    { label: 'Close tab', run: () => p.close(id), divider: true },
    ...(pane.tabs.length > 1 ? [
      { label: 'Close other tabs', disabled: !pane.tabs.some(t => t.id !== id && !t.pinned), run: () => p.closeOthers(id) },
      { label: 'Close tabs to the left', disabled: !pane.tabs.slice(0, index).some(t => !t.pinned), run: () => p.closeLeft(id) },
      { label: 'Close tabs to the right', disabled: !pane.tabs.slice(index + 1).some(t => !t.pinned), run: () => p.closeRight(id) },
      { label: 'Close unpinned tabs', disabled: !pane.tabs.some(t => !t.pinned), run: () => p.closeAll(pane.id) },
    ] : []),
    { label: 'Reopen closed tab', disabled: !p.canReopen, run: p.reopen },
    { label: 'Preview options', divider: true, run: () => setOptions(true), next: true },
  ];
  useLayoutEffect(() => {
    menu.current?.querySelector<HTMLElement>('button:enabled')?.focus({ preventScroll: true });
  }, [options]);

  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const items = Array.from(menu.current!.querySelectorAll<HTMLElement>('button:enabled'));
    const pos = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    switch (event.key) {
      case 'ArrowUp': next = (pos + items.length - 1) % items.length; break;
      case 'ArrowDown': next = (pos + 1) % items.length; break;
      case 'End': next = items.length - 1; break;
      case 'Home': next = 0; break;
      case 'ArrowLeft': setOptions(false); break;
      case 'ArrowRight': setOptions(true); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  }

  return (
    <div role="menu" aria-label={options ? 'Preview options' : 'Tab actions'} ref={menu} onKeyDown={navigate}>
      {actions.map(action => (
        <div key={action.label}>
          {action.divider && <div role="separator" style={styles.rule} />}
          <button
            type="button"
            role={action.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={action.checked}
            disabled={action.disabled}
            tabIndex={-1}
            title={action.hint}
            onClick={() => {
              if (!action.next) dismiss(true);
              action.run();
            }}
            style={{
              ...styles.item, ...(hovered === action.label && !action.disabled ? menuList.itemHover : null),
            }}
            onMouseEnter={() => setHovered(action.label)}
            onMouseLeave={() => setHovered(null)}
          >
            {action.next && options && <IconChevronLeft style={styles.icon} />}
            {action.label}
            {action.next && !options && <IconChevronRight style={styles.icon} />}
            {action.checked && <IconCheck style={{ ...styles.icon, color: c.accent }} />}
          </button>
        </div>
      ))}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  row: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' },
  filter: {
    display: 'flex', alignItems: 'center', gap: 6, padding: '2px 6px 6px',
    borderBottom: `1px solid ${c.borderSubtle}`, color: c.textSecondary,
  },
  input: {
    width: '100%', fontSize: 12, fontFamily: font.sans, border: 'none', borderRadius: radius.sm, padding: '5px 6px',
    color: c.text, background: c.bg,
  },
  list: { position: 'relative', overflowY: 'auto', flex: 1, minHeight: 0, overscrollBehavior: 'contain' },
  empty: { color: c.textSecondary, fontFamily: font.sans, fontSize: 12, padding: 8 },
  rule: { height: 1, margin: '3px 6px', background: c.border },
  item: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', padding: '6px 10px',
    border: 'none', borderRadius: radius.sm, background: 'transparent', color: c.text,
    fontSize: 12, fontFamily: font.sans, textAlign: 'left', cursor: 'pointer',
  },
  icon: { width: 13, height: 13 },
};
