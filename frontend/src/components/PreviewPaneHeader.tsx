import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import type { RootInfo } from '../api/client';
import type { PreviewControls, PreviewGroup, PreviewTab } from '../state/previewTabs';
import { c, font, radius, shadow } from '../theme';
import { IconChevronRight, IconClose, IconCollapse, IconExpand, IconMoreVertical, IconSplitView } from './icons';
import { parentDir } from './parentDir';
import PinIcon from './PinIcon';
import { PreviewHeaderActions } from './PreviewHeaderActions';
import { PreviewPopup, type PopupAnchor } from './PreviewPopup';

export interface HeaderActions {
  onRevealInBrowser?: (root: string, dirPath: string) => void;
  onAddToCollection?: (root: string, path: string, anchor?: HTMLElement | null) => void;
  collectionPickerOpen?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
}

interface Props extends HeaderActions {
  preview: PreviewControls;
  pane: PreviewGroup;
  roots: RootInfo[];
  width: number;
  total: number;
  split: boolean;
  showSplit?: (id: string) => void;
  suffixes: Map<string, string>;
  startDrag: (e: PointerEvent<HTMLElement>, source: string) => void;
}

// Status subscriptions are read-only. Byte progress does not re-render the
// tab list, start a read or keep a cancelled request alive.
function BusyStatus({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 200);
    return () => clearTimeout(timer);
  }, []);
  return shown ? children : null;
}

function Status({ preview, tab }: Pick<Props, 'preview'> & { tab: PreviewTab }) {
  const store = preview.resources;
  const { resourceKey: key, id } = tab;
  const status = useSyncExternalStore(
    useCallback(listener => store.subscribe(key, listener), [store, key]),
    () => store.get(key, id).status,
  );
  const state = preview.offline ? 'offline' : status;
  if (state === 'idle' || state === 'ready') return null;
  const labels = {
    offline: 'Offline', checking: 'Checking file', loading: 'Loading',
    confirm: 'Confirmation required', changed: 'New version available', error: 'Preview failed',
    cancelled: 'Cancelled',
  };
  const icon = state === 'offline' ? 'M2 2l12 12M2 10c-1.1-2 0-4 2-4M6 3c3-2 6 0 6 3 2 0 3 3 2 5M3 12h6'
    : state === 'changed' ? 'M8 14V2M3 7l5-5 5 5'
    : state === 'cancelled' ? 'M5 5l6 6M5 11l6-6'
    : state === 'error' || state === 'confirm' ? 'M8 4v5M8 11.8v.2M8 1a7 7 0 1 0 0 14a7 7 0 1 0 0-14Z'
    : 'M8 2v6l3 2M8 1a7 7 0 1 0 0 14a7 7 0 1 0 0-14Z';
  const indicator = (
    <span role="img" aria-label={labels[state]} title={labels[state]} style={{
      display: 'flex', color: state === 'error' ? c.danger : state === 'offline' ? c.textSecondary : c.accent,
    }}>
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <path d={icon} />
      </svg>
    </span>
  );
  return state === 'checking' || state === 'loading'
    ? <BusyStatus key={id}>{indicator}</BusyStatus> : indicator;
}

/** Keep scrolling local to this strip. scrollIntoView also scrolls ancestors. */
function reveal(el: HTMLElement) {
  const strip = el.parentElement!;
  const item = el.getBoundingClientRect();
  const box = strip.getBoundingClientRect();
  if (item.width >= box.width || item.left < box.left - .5) strip.scrollLeft += item.left - box.left;
  else if (item.right > box.right + .5) strip.scrollLeft += item.right - box.right;
}

export function PreviewPaneHeader({
  pane, preview, width, roots, total, suffixes, onRevealInBrowser, onAddToCollection,
  expanded, onToggleExpand, collectionPickerOpen, startDrag, split, showSplit,
}: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopupAnchor | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [roving, setRoving] = useState<string | null>(null);
  const [pointerFocus, setPointerFocus] = useState(false);
  const { tabs, selectedTabId } = pane;
  const selectedIndex = tabs.findIndex(tab => tab.id === selectedTabId);
  const selected = tabs[selectedIndex];
  const focused = preview.focusedPaneId === pane.id;
  const showTabs = total > 1;
  const compact = width > 0 && width < (onAddToCollection ? 340 : 312);
  const splitLabel = split ? 'Single pane' : 'Side by side';
  const splitTip = split ? 'Show this pane only' : preview.panes.length > 1 ? 'Show both panes'
    : tabs.length === 1 ? 'Compare two views of this file' : 'Move this tab to the right pane';
  const focusId = roving && tabs.some(tab => tab.id === roving) ? roving : selectedTabId;
  if (anchor && (!preview.visible || !focused || tabs[anchor.index]?.id !== anchor.id || (!showTabs && anchor.kind === 'picker'))) {
    setAnchor(null);
  }
  const dismiss = useCallback((restoreFocus = false) => {
    if (restoreFocus) anchor?.trigger.focus({ preventScroll: true });
    setAnchor(null);
  }, [anchor]);
  function toggle(kind: PopupAnchor['kind'], button: HTMLElement) {
    if (anchor?.trigger === button) return dismiss();
    focusPane();
    const rect = button.getBoundingClientRect();
    setAnchor({
      kind, id: selectedTabId, index: selectedIndex,
      x: rect.right, y: rect.bottom + 4, alignRight: true, trigger: button,
    });
  }
  function focusPane() {
    if (!focused) preview.focus(pane.id);
  }
  function moveFocus(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const key = e.key;
    if (key === 'ContextMenu' || (key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      setAnchor({ kind: 'menu', trigger: e.currentTarget, x: rect.left, y: rect.bottom + 4, id: tabs[index].id, index });
      return;
    }
    if (e.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
    e.preventDefault();
    e.stopPropagation();
    const next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1 :
      (index + (key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    const el = strip.current!.children[next] as HTMLElement;
    el.querySelector('button')!.focus({ preventScroll: true });
    reveal(el);
  }
  // A reorder can shift the selected index without changing selection. Keep
  // the drop location visible instead of snapping back to a different tab.
  const clicked = useRef<string | null>(null);
  useLayoutEffect(() => {
    // Pointer clicks already landed on a visible title. Revealing the
    // clipped buttons as well shifts the next title out from under the mouse.
    const byPointer = selectedTabId === clicked.current;
    clicked.current = null;
    if (byPointer) return;
    const chip = strip.current?.querySelector('[aria-selected="true"]')?.parentElement;
    if (chip) reveal(chip);
  }, [selectedTabId, width, showTabs]);
  // Preserve keyboard position when a close command removes the focus owner.
  const localFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = localFocus.current;
    if (!id || tabs.some(t => t.id === id)) return;
    localFocus.current = null;
    // A moved tab still exists. Focusing its former neighbour would move
    // keyboard focus and the active pane back across the just-finished drop.
    if (!focused || document.activeElement !== document.body ||
        preview.panes.some(group => group.tabs.some(t => t.id === id))) return;
    const chip = strip.current?.children[selectedIndex];
    (chip?.querySelector('button') ?? trigger.current)?.focus({ preventScroll: true });
  }, [tabs, selectedIndex, focused, preview.panes]);

  const expandLabel = expanded ? 'Restore split view' : 'Expand preview';
  const button = (name: string, active = false) => ({
    style: {
      ...styles.action, ...(hover === name ? styles.hover : null), ...(active ? styles.pressed : null),
    },
    onMouseEnter: () => setHover(name),
    onMouseLeave: () => setHover(null),
  });
  const pathStyle = { ...styles.path, ...(selected.temporary ? { fontStyle: 'italic' } : null) };
  return (
    <div
      data-preview-header={pane.id}
      role="group"
      aria-label={preview.panes.length > 1
        ? `Preview pane ${preview.panes.indexOf(pane) + 1}${focused ? ', focused' : ''}`
        : 'Preview'}
      onPointerDownCapture={focusPane}
      onFocusCapture={focusPane}
      style={styles.header}
    >
      {showTabs && (
        <div style={styles.row}>
          <div
            ref={strip}
            className="filebox-tab-bar"
            role="tablist"
            aria-label="Open previews"
            style={styles.strip}
            onPointerDownCapture={() => setPointerFocus(true)}
            onKeyDownCapture={() => setPointerFocus(false)}
            onBlur={event => {
              if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
                setRoving(null);
                setPointerFocus(false);
                if (event.relatedTarget) localFocus.current = null;
              }
            }}
            onWheel={e => {
              if (!e.ctrlKey && !e.deltaX && e.deltaY) e.currentTarget.scrollLeft += e.deltaY;
            }}
          >
            {tabs.map((tab, i) => {
              const active = selectedTabId === tab.id;
              const suffix = suffixes.get(tab.resourceKey);
              const middle = (e: React.MouseEvent) => {
                if (e.button === 1) e.preventDefault();
              };
              const pin = tab.pinned ? 'Unpin' : 'Pin';
              return (
                <div
                  key={tab.id}
                  role="presentation"
                  data-preview-tab={tab.id}
                  title={tab.root + tab.path}
                  style={{
                    ...styles.chip, ...(active ? {
                      color: c.text, background: c.bg, boxShadow: focused ? `inset 0 2px 0 ${c.accent}` : `inset 0 1px 0 ${c.textMuted}`,
                    } : null),
                  }}
                  onMouseDown={middle}
                  onPointerDown={e => {
                    if (e.button !== 0 || e.pointerType === 'touch') return;
                    e.preventDefault();
                    const button = (e.target as Element).closest('button');
                    if (button?.getAttribute('role') === 'tab') button.focus({ preventScroll: true });
                    startDrag(e, tab.id);
                  }}
                  onClick={e => {
                    if (e.target === e.currentTarget) preview.activate(tab.id);
                  }}
                  onAuxClick={e => { if (e.button === 1) { e.preventDefault(); preview.close(tab.id); } }}
                  onContextMenu={e => {
                    e.preventDefault();
                    focusPane();
                    const target = e.currentTarget.querySelector('button')!;
                    setAnchor({ kind: 'menu', id: tab.id, index: i, x: e.clientX, y: e.clientY, trigger: target });
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-description={tab.pinned ? 'Pinned' : tab.temporary ? 'Temporary preview' : undefined}
                    tabIndex={focusId === tab.id ? 0 : -1}
                    style={{
                      ...styles.title, fontStyle: tab.temporary ? 'italic' : 'normal',
                      // Programmatic focus after a mouse press can inherit
                      // keyboard focus-visible in WebKit. Keep only the
                      // original top selection mark during pointer input.
                      outline: pointerFocus ? 'none' : undefined,
                    }}
                    onFocus={() => { localFocus.current = tab.id; setRoving(tab.id); }}
                    onKeyDown={e => moveFocus(e, i)}
                    onClick={event => {
                      clicked.current = !active && event.detail > 0 ? tab.id : null;
                      preview.activate(tab.id);
                    }}
                    onDoubleClick={() => preview.keep(tab.id)}
                  >
                    <span style={styles.signal}><Status preview={preview} tab={tab} /></span>
                    <span style={styles.name}>{tab.title}</span>
                    {suffix && <span style={styles.suffix}>{suffix}</span>}
                  </button>
                  <button
                    type="button"
                    aria-label={pin + ' ' + tab.title}
                    title={tab.pinned ? 'Unpin tab' : 'Pin tab to prevent replacement and bulk close'}
                    onClick={() => preview.togglePin(tab.id)}
                    style={{ ...styles.small, color: tab.pinned ? c.accent : c.textMuted }}
                    tabIndex={-1}
                  >
                    <PinIcon filled={tab.pinned} />
                  </button>
                  <button
                    type="button"
                    aria-label={'Close ' + tab.title}
                    title="Close tab"
                    onClick={() => preview.close(tab.id)}
                    style={styles.small}
                    tabIndex={-1}
                  >
                    <IconClose style={styles.icon} />
                  </button>
                </div>
              );
            })}
          </div>
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={anchor?.kind === 'picker'}
            title="Jump to open preview"
            aria-label={`Jump to open preview (${total})`}
            onClick={e => toggle('picker', e.currentTarget)}
            style={{ ...styles.jump, ...(anchor?.kind === 'picker' ? { background: c.accentBg, color: c.accent } : null) }}
          >
            {total}
            <IconChevronRight style={{ width: 12, height: 12, transform: 'rotate(90deg)' }} />
          </button>
        </div>
      )}
      <div style={{ ...styles.tools, paddingInline: compact ? 6 : 10 }}>
        {!showTabs && selected.pinned && <span style={{ color: c.accent }} role="img" aria-label="Pinned"><PinIcon filled /></span>}
        {!showTabs && <span style={styles.singleSignal}><Status preview={preview} tab={selected} /></span>}
        {onRevealInBrowser ? (
          <button
            type="button"
            title="Show containing folder in file browser"
            aria-label={`Show containing folder for ${selected.path}`}
            onPointerDown={e => startDrag(e, selected.id)}
            onClick={() => onRevealInBrowser(selected.root, parentDir(selected.path))}
            onMouseEnter={() => setHover('path')}
            onMouseLeave={() => setHover(null)}
            style={{ ...pathStyle, cursor: 'pointer', ...(hover === 'path' ? { color: c.accent } : null) }}
          >
            {selected.path}
          </button>
        ) : <span style={pathStyle}>{selected.path}</span>}
        <div style={styles.actions}>
          {showSplit && (
            <button
              type="button"
              title={splitTip}
              aria-label={splitLabel}
              {...button('split', split)}
              onClick={() => split ? preview.setSplitEnabled(false) : showSplit(selected.id)}
            >
              <IconSplitView style={styles.icon} />
            </button>
          )}
          <PreviewHeaderActions
            agentId={selected.agentId}
            tab={selected}
            roots={roots}
            onRefresh={preview.refresh}
            onAddToCollection={onAddToCollection}
            collectionPickerOpen={focused && collectionPickerOpen}
          />
          <button
            ref={trigger}
            type="button"
            aria-haspopup="menu"
            aria-expanded={anchor?.kind === 'menu'}
            title="Tab actions"
            aria-label={'Tab actions for ' + selected.title}
            onClick={e => toggle('menu', e.currentTarget)}
            {...button('menu', anchor?.kind === 'menu')}
          >
            <IconMoreVertical style={styles.icon} />
          </button>
          {!compact && <span aria-hidden style={styles.divider} />}
          {!compact && onToggleExpand && (
            <button
              type="button"
              title={expandLabel}
              aria-label={expandLabel}
              aria-pressed={expanded}
              onClick={onToggleExpand}
              {...button('expand', expanded)}
            >
              {expanded ? <IconCollapse style={styles.icon} /> : <IconExpand style={styles.icon} />}
            </button>
          )}
          <button
            type="button"
            title={selected.pinned ? 'Close tab' : 'Close (Esc)'}
            aria-label="Close preview"
            onClick={() => preview.close(selected.id)}
            {...button('close')}
          >
            <IconClose />
          </button>
        </div>
      </div>
      {anchor && (
        <PreviewPopup
          pane={pane} preview={preview} anchor={anchor} dismiss={dismiss} split={split} showSplit={showSplit}
          expanded={expanded} expand={compact ? onToggleExpand : undefined}
        />
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  header: { display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden', background: c.bgSubtle },
  row: { display: 'flex', borderBottom: `1px solid ${c.border}`, minWidth: 0 },
  strip: {
    display: 'flex', flex: 1, minWidth: 0, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none',
    overscrollBehavior: 'contain', overflowAnchor: 'none',
  },
  chip: {
    display: 'flex', alignItems: 'center', paddingRight: 5, height: 31, flexShrink: 1,
    minWidth: 'min(116px, 100%)', maxWidth: 'min(238px, 100%)',
    borderRight: `1px solid ${c.border}`, background: c.bgSubtle, color: c.textSecondary, userSelect: 'none',
  },
  title: {
    display: 'flex', alignItems: 'center', gap: 5, minWidth: 58, maxWidth: 192, height: '100%', position: 'relative', flex: '1 1 auto',
    color: 'inherit', padding: '0 7px 0 19px', cursor: 'grab', border: 'none', background: 'transparent',
    fontSize: 12, fontFamily: font.sans, textAlign: 'left', userSelect: 'none',
  },
  signal: { position: 'absolute', left: 3, pointerEvents: 'none' },
  singleSignal: { display: 'flex', alignItems: 'center', flex: '0 0 13px' },
  name: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  suffix: {
    color: c.textSecondary, fontSize: 10.5, maxWidth: '44%', textOverflow: 'ellipsis', overflow: 'hidden',
    whiteSpace: 'nowrap', opacity: .85,
  },
  small: {
    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, width: 20, height: 20,
    border: 'none', background: 'none', color: c.textMuted, cursor: 'pointer', flexShrink: 0,
  },
  jump: {
    display: 'flex', alignItems: 'center', gap: 5, padding: '0 9px', border: 'none',
    borderLeft: `1px solid ${c.border}`, cursor: 'pointer', color: c.textSecondary, background: 'none',
    fontFamily: font.sans, fontSize: 12, fontVariantNumeric: 'tabular-nums',
  },
  tools: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0, gap: 6,
    paddingBlock: 6, borderBottom: `1px solid ${c.border}`,
  },
  path: {
    flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left',
    background: 'none', padding: 0, border: 'none', color: c.textSecondary, fontFamily: font.mono, fontSize: 12,
  },
  actions: { display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 },
  action: {
    display: 'flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, padding: 0,
    borderWidth: 1, borderStyle: 'solid', borderColor: 'transparent', borderRadius: radius.sm, background: 'transparent', cursor: 'pointer',
    color: c.textSecondary,
  },
  hover: { background: c.surface, borderColor: c.border, boxShadow: shadow.xs, color: c.text },
  pressed: { background: c.accentBg, color: c.accent, borderColor: c.accent },
  divider: { width: 1, height: 14, margin: '0 4px', background: c.border },
  icon: { width: 14, height: 14 },
};
