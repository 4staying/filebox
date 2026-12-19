import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as api from '../api/client';
import { c, radius, font, settingsLayout, shadow } from '../theme';
import { IconUpload, IconDownload, IconTrash, IconCheck, IconClipboard, IconFolder } from './icons';
import { FileDownloadLink } from './FileDownloadLink';
import { formatDate, formatSize } from './fileListShared';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { uploadTarget, type UploadQueue } from '../state/uploadQueue';
import { useTempListing, type TransferDestination } from '../hooks/useTempListing';
import { useIsMobile } from '../state/useIsMobile';
import { filesFromPaste, pasteTargetIsEditable } from './tempPaste';

interface Props {
  agent: api.AgentInfo;
  queue: UploadQueue;
}

/**
 * Dedicated temp-folder transfer view: drop files onto the agent's scratch
 * folder, see what is already there, download it back, or clear it. This is
 * the ONLY write path in the product; it lives outside the file manager
 * because the temp folder is not a workspace root (no tree, no pins, no
 * search scope, no settings row).
 */
export function TempTransferView({ agent, queue }: Props) {
  const root = agent.temp_root_name ?? null;
  const target = uploadTarget(agent);
  const targetId = agent.temp_target_id;
  const destination = useMemo<TransferDestination>(() => ({ agentId: agent.id, root, target, targetId }), [agent.id, root, target, targetId]);
  const isMobile = useIsMobile();
  const { copiedPath, copyToClipboard } = useCopyToClipboard();

  const { files, nextCursor, loading, listError, refresh } = useTempListing(destination);
  const rows = useSyncExternalStore(queue.subscribe, queue.snapshot);
  // Keep failures visible across registration changes without ever
  // offering an action against the obsolete destination.
  const uploads = useMemo(() => rows.filter(row => row.target === target
    || (row.agentId === agent.id && row.state === 'error')), [rows, target, agent.id]);
  const blocked = queue.blocked(target);
  const cleanupState = queue.cleanup(target);
  const result = cleanupState?.result;
  const busy = uploads.some(row => row.state === 'uploading');
  const runUploads = useCallback((incoming: File[]) => queue.enqueue(agent, incoming), [agent, queue]);
  useEffect(() => queue.onChange((changed, id, cleanup) => {
    if (target === changed) refresh(destination, { id, cleanup });
  }), [destination, target, queue, refresh]);
  useEffect(() => {
    if (busy || !uploads.length) return;
    const timer = setTimeout(() => queue.dismiss(target, agent.id), 8000);
    return () => clearTimeout(timer);
  }, [busy, uploads.length, queue, target, agent.id]);
  const [dragOver, setDragOver] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const [cleanHover, setCleanHover] = useState(false);
  const [pathHover, setPathHover] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!cleanupState || cleanupState.busy) return;
    const timer = setTimeout(() => queue.dismissCleanup(target), 6000);
    return () => clearTimeout(timer);
  }, [cleanupState, queue, target]);

  const hasFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files');

  // Drops inside the view are owned by the view: stop propagation so the
  // app-wide window drop listener in Transfer does not also upload the same
  // files, and the global overlay does not fight the view's own highlight.
  const handleDragEnter = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setDragOver(true);
  };
  const handleDragOver = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragOver(false);
    const dropped = Array.from(e.dataTransfer?.files ?? []);
    if (dropped.length > 0) void runUploads(dropped);
  };

  // Cmd/Ctrl+V of a screenshot or copied image. Window-level so it works
  // without focusing the drop zone; skip when a text field has focus.
  useEffect(() => {
    if (!root || !targetId || blocked) return;
    const onPaste = (e: ClipboardEvent) => {
      if (pasteTargetIsEditable(e.target)) return;
      const pasted = filesFromPaste(e.clipboardData);
      if (pasted.length === 0) return;
      e.preventDefault();
      void runUploads(pasted);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [root, targetId, blocked, runUploads]);

  if (!root) return null;

  // Header and rows share one grid template so Size and Modified stay aligned.
  const gridTemplateColumns = isMobile
    ? 'minmax(0, 1fr) 72px 68px'
    : 'minmax(0, 1fr) 92px 116px 128px';

  const cleanDisabled = cleanupState?.busy || busy || blocked || !targetId;
  const uploadDisabled = !targetId || blocked;

  return (
    <div
      style={styles.page}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header style={{ ...styles.pageHeader, ...(isMobile ? styles.pageHeaderMobile : null) }}>
        <div style={styles.pageHeaderText}>
          <p style={styles.eyebrow}>{agent.name}</p>
          <h2 style={styles.pageTitle}>Transfer</h2>
          <p style={styles.subtitle}>
            Upload small files to the agent&rsquo;s dedicated temp folder
            {agent.temp_max_file_bytes != null
              ? ` (up to ${formatSize(agent.temp_max_file_bytes)} per file)`
              : ''}.
          </p>
        </div>
        <div style={styles.headerActions}>
          {busy && (
            <button type="button" style={styles.secondaryBtn} onClick={() => queue.cancel(target)}>
              Cancel uploads
            </button>
          )}
          <button
            type="button"
            onClick={() => void queue.clean(agent)}
            disabled={cleanDisabled}
            onMouseEnter={() => setCleanHover(true)}
            onMouseLeave={() => setCleanHover(false)}
            style={{
              ...styles.cleanBtn,
              ...(cleanHover && !cleanDisabled ? styles.cleanBtnHover : null),
              ...(cleanDisabled ? styles.btnDisabled : null),
            }}
            title="Delete every file in the temp folder"
            aria-label="Clean the temp folder"
          >
            <IconTrash style={{ width: 14, height: 14 }} />
            <span>{cleanupState?.busy ? 'Cleaning…' : 'Clean'}</span>
          </button>
        </div>
      </header>

      <div style={styles.scroll}>
        <div style={{ ...styles.stack, ...(isMobile ? styles.stackMobile : null) }}>
          {/* ── Upload card ── */}
          <div style={styles.card}>
            <div style={{ ...styles.cardHeaderRow, ...(isMobile ? styles.cardHeaderRowMobile : null) }}>
              <h3 style={styles.cardTitle}>Upload files</h3>
              {agent.temp_root_path && (
                <button
                  type="button"
                  onClick={() => {
                    if (!agent.temp_root_path) return;
                    void copyToClipboard(agent.temp_root_path, 'folder-path');
                  }}
                  onMouseEnter={() => setPathHover(true)}
                  onMouseLeave={() => setPathHover(false)}
                  style={{
                    ...styles.pathPill,
                    ...(isMobile ? { maxWidth: '100%' } : null),
                    ...(pathHover ? styles.pathPillHover : null),
                    ...(copiedPath === 'folder-path' ? styles.pathPillActive : null),
                  }}
                  title={`Copy temp folder path: ${agent.temp_root_path}`}
                >
                  <span style={styles.pathValue}>{agent.temp_root_path}</span>
                  <span style={styles.pathCopyIcon}>
                    {copiedPath === 'folder-path'
                      ? <IconCheck style={{ width: 12, height: 12 }} />
                      : <IconClipboard style={{ width: 12, height: 12 }} />}
                  </span>
                </button>
              )}
            </div>

            <div style={styles.cardBody}>
              {/* Drop zone — also the click-to-choose fallback (touch devices). */}
              <button
                type="button"
                disabled={uploadDisabled}
                onClick={() => fileInputRef.current?.click()}
                onMouseEnter={() => setDropHover(true)}
                onMouseLeave={() => setDropHover(false)}
                style={{
                  ...styles.dropZone,
                  ...(dragOver ? styles.dropZoneActive : dropHover && !uploadDisabled ? styles.dropZoneHover : null),
                  ...(uploadDisabled ? { cursor: 'default', opacity: 0.7 } : null),
                }}
                title="Choose files to upload"
              >
                <div style={{ ...styles.dropIconWrap, ...(dragOver ? styles.dropIconWrapActive : null) }}>
                  <IconUpload style={{ width: 18, height: 18, color: dragOver ? c.accent : c.textSecondary }} />
                </div>
                <span style={styles.dropText}>
                  {!targetId ? 'Read only. Upgrade the Hub to enable uploads and cleanup.'
                    : blocked ? 'Destination unavailable. Check the folder and reload before retrying.'
                    : dragOver ? 'Drop to upload' : 'Drop files here, paste an image, or click to choose'}
                </span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  const list = e.target.files;
                  if (list) void runUploads(Array.from(list));
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          {uploads.length > 0 && (
            <div style={styles.uploadList} role="status">
              {uploads.map((u) => (
                <div key={u.id} style={styles.uploadRow}>
                  <span style={styles.uploadName}>{u.name}</span>
                  <span
                    style={{
                      ...styles.uploadState,
                      color:
                        u.state === 'error' ? c.danger
                          : u.state === 'done' ? c.success
                            : c.textSecondary,
                    }}
                  >
                    {u.state === 'uploading'
                      ? u.pct != null ? `${u.pct}%` : '…'
                      : u.state === 'done'
                        ? 'Uploaded'
                        : u.message || 'Upload failed'}
                  </span>
                </div>
              ))}
            </div>
          )}

          {result && (
            <div style={styles.cleanupBanner} role="status">
              <IconCheck style={{ width: 14, height: 14 }} />
              <span>Cleaned the temp folder: removed {result.removed} item{result.removed === 1 ? '' : 's'} ({formatSize(result.freed_bytes)})</span>
            </div>
          )}
          {cleanupState?.error && (
            <div style={styles.cleanupBannerError} role="alert">
              {cleanupState.error}
            </div>
          )}
          {listError && (
            <div style={styles.errorBox} role="alert">
              <div style={styles.errorTextWrap}>
                <span style={styles.errorTitle}>Could not list the temp folder</span>
                <p style={styles.errorBody}>{listError}</p>
              </div>
              <button type="button" style={styles.secondaryBtn} disabled={loading} onClick={() => refresh(destination)}>
                Retry
              </button>
            </div>
          )}

          {/* ── Temp folder files card ── */}
          <div style={styles.card}>
            <div style={{ ...styles.cardHeaderRow, ...(isMobile ? styles.cardHeaderRowMobile : null) }}>
              <h3 style={styles.cardTitle}>
                Temp folder{loading && files.length > 0 ? ' (Refreshing…)' : ''}
              </h3>
              {files.length > 0 && (
                <span style={styles.countPill}>{files.length}</span>
              )}
            </div>

            {files.length > 0 && (
              <div style={{ ...styles.listHeader, gridTemplateColumns, padding: isMobile ? '7px 14px' : '7px 20px' }}>
                <span style={styles.headName}>Name</span>
                <span style={styles.headRight}>Size</span>
                {!isMobile && <span style={styles.headRight}>Modified</span>}
                <span style={styles.colAction} />
              </div>
            )}

            {loading && files.length === 0 ? (
              <div style={styles.empty}>Loading…</div>
            ) : files.length === 0 && listError ? null : files.length === 0 ? (
              <div style={styles.empty}>
                <div style={styles.emptyIconWrap}>
                  <IconFolder style={{ width: 18, height: 18, color: c.textMuted }} />
                </div>
                <p style={styles.emptyTitle}>No files yet</p>
                <p style={styles.emptyBody}>
                  Drop files or paste an image to copy them onto the agent.
                </p>
              </div>
            ) : (
              files.map((f, i) => (
                <div
                  key={f.name}
                  style={{
                    ...styles.row,
                    gridTemplateColumns,
                    padding: isMobile ? '10px 14px' : '10px 20px',
                    ...(i === files.length - 1 ? { borderBottom: 'none' } : null),
                  }}
                >
                  <span style={styles.colName} title={f.name}>{f.name}</span>
                  <span style={styles.colSize}>{formatSize(f.size ?? 0)}</span>
                  {!isMobile && (
                    <span style={styles.colDate}>{f.modified ? formatDate(f.modified) : '—'}</span>
                  )}
                  <span style={styles.colAction}>
                    <button
                      type="button"
                      onClick={() => {
                        if (!agent.temp_root_path) return;
                        void copyToClipboard(`${agent.temp_root_path}/${f.name}`, `path-${f.name}`);
                      }}
                      style={{
                        ...styles.pathBtn,
                        ...(isMobile ? styles.pathBtnIcon : null),
                        ...(copiedPath === `path-${f.name}` ? styles.pathBtnActive : null),
                      }}
                      title="Copy the file's absolute path on the agent"
                      aria-label={`Copy path of ${f.name}`}
                    >
                      {copiedPath === `path-${f.name}`
                        ? (isMobile ? <IconCheck style={{ width: 14, height: 14 }} /> : 'Copied')
                        : (isMobile ? <IconClipboard style={{ width: 14, height: 14 }} /> : 'Copy path')}
                    </button>
                    {f.denied ? (
                      <span style={styles.deniedTag}>Denied</span>
                    ) : (
                      <FileDownloadLink
                        tempTargetId={targetId ?? undefined}
                        agentId={agent.id}
                        root={root}
                        path={`/${f.name}`}
                        style={styles.downloadBtn}
                        title="Download"
                        aria-label={`Download ${f.name}`}
                      >
                        <IconDownload style={{ width: 14, height: 14 }} />
                      </FileDownloadLink>
                    )}
                  </span>
                </div>
              ))
            )}
            {nextCursor && (
              <p style={styles.truncated}>
                Showing the first {files.length} files; the folder has more.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: settingsLayout.page,
  pageHeader: settingsLayout.pageHeader,
  pageHeaderMobile: {
    padding: '14px 16px 12px',
  },
  pageHeaderText: settingsLayout.pageHeaderText,
  eyebrow: settingsLayout.eyebrow,
  pageTitle: settingsLayout.pageTitle,
  subtitle: {
    margin: '4px 0 0',
    fontSize: 12.5,
    lineHeight: 1.45,
    color: c.textMuted,
  },
  headerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
    marginTop: 2,
  },
  scroll: settingsLayout.scroll,
  stack: settingsLayout.stack,
  stackMobile: {
    padding: '16px 16px 32px',
    gap: 12,
  },
  card: settingsLayout.card,
  cardHeaderRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '8px 12px',
    padding: '13px 20px',
    borderBottom: `1px solid ${c.borderSubtle}`,
    minWidth: 0,
  },
  cardHeaderRowMobile: {
    padding: '12px 14px',
  },
  cardTitle: {
    ...settingsLayout.cardTitle,
    whiteSpace: 'nowrap',
    flexShrink: 0,
  },
  cardBody: {
    padding: '16px 20px',
  },
  countPill: {
    fontSize: 11.5,
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: c.textSecondary,
    background: c.bgMuted,
    borderRadius: radius.pill,
    padding: '1px 8px',
    flexShrink: 0,
  },
  secondaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    flexShrink: 0,
    padding: '0 10px',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    background: c.surface,
    color: c.textSecondary,
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: 500,
    fontFamily: font.sans,
    boxShadow: shadow.xs,
  },
  cleanBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    flexShrink: 0,
    padding: '0 12px',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    background: c.surface,
    color: c.textSecondary,
    cursor: 'pointer',
    fontSize: 12.5,
    fontWeight: 500,
    fontFamily: font.sans,
    boxShadow: shadow.xs,
    transition: 'color 0.12s, border-color 0.12s, background 0.12s, opacity 0.12s',
  },
  cleanBtnHover: {
    borderColor: c.danger,
    background: c.dangerBg,
    color: c.danger,
  },
  btnDisabled: {
    opacity: 0.5,
    cursor: 'default',
  },
  pathPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '3px 8px',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    background: c.bgSubtle,
    color: c.textSecondary,
    cursor: 'pointer',
    fontFamily: font.sans,
    maxWidth: '60%',
    minWidth: 0,
    transition: 'border-color 0.12s, background 0.12s, color 0.12s',
  },
  pathPillHover: {
    borderColor: c.textMuted,
    background: c.surface,
    color: c.text,
  },
  pathPillActive: {
    borderColor: c.accent,
    background: c.accentBg,
    color: c.accent,
  },
  pathValue: {
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 11.5,
    fontFamily: font.mono,
  },
  pathCopyIcon: {
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
  },
  dropZone: {
    width: '100%',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: '28px 16px',
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: c.border,
    background: c.bgSubtle,
    cursor: 'pointer',
    color: c.textSecondary,
    fontFamily: font.sans,
    transition: 'border-color 0.15s, background 0.15s',
  },
  dropZoneHover: {
    borderColor: c.accent,
    background: c.surface,
  },
  dropZoneActive: {
    borderColor: c.accent,
    background: c.accentBg,
  },
  dropIconWrap: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    background: c.surface,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: shadow.xs,
  },
  dropIconWrapActive: {
    borderColor: c.accent,
    background: c.surface,
  },
  dropText: {
    fontSize: 13,
    fontWeight: 500,
    color: c.text,
  },
  uploadList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    padding: '10px 16px',
    borderRadius: radius.lg,
    border: `1px solid ${c.border}`,
    background: c.surface,
    boxShadow: shadow.xs,
    maxHeight: 140,
    overflowY: 'auto',
    flexShrink: 0,
  },
  uploadRow: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 12,
    fontSize: 12.5,
    fontFamily: font.sans,
  },
  uploadName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: c.text,
  },
  uploadState: { flexShrink: 0, fontWeight: 500 },
  cleanupBanner: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '10px 14px',
    borderRadius: radius.md,
    border: `1px solid ${c.border}`,
    background: c.surface,
    boxShadow: shadow.xs,
    fontSize: 12.5,
    fontFamily: font.sans,
    color: c.success,
  },
  cleanupBannerError: {
    padding: '10px 14px',
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.danger,
    background: c.dangerBg,
    fontSize: 12.5,
    fontFamily: font.sans,
    color: c.danger,
  },
  errorBox: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '10px 14px',
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.danger,
    background: c.dangerBg,
  },
  errorTextWrap: {
    minWidth: 0,
    flex: 1,
  },
  errorTitle: {
    display: 'block',
    fontSize: 12.5,
    fontWeight: 600,
    color: c.danger,
    marginBottom: 2,
  },
  errorBody: {
    margin: 0,
    color: c.danger,
    fontSize: 12.5,
    lineHeight: 1.4,
    overflowWrap: 'break-word',
  },
  listHeader: {
    display: 'grid',
    alignItems: 'center',
    columnGap: 12,
    padding: '7px 20px',
    borderBottom: `1px solid ${c.borderSubtle}`,
    background: c.bgSubtle,
    fontSize: 11.5,
    fontWeight: 500,
    color: c.textMuted,
    fontFamily: font.sans,
    width: '100%',
    boxSizing: 'border-box',
  },
  headName: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  headRight: {
    minWidth: 0,
    textAlign: 'right',
    whiteSpace: 'nowrap',
  },
  row: {
    display: 'grid',
    alignItems: 'center',
    columnGap: 12,
    borderBottom: `1px solid ${c.borderSubtle}`,
    fontSize: 12.5,
    fontFamily: font.sans,
    width: '100%',
    boxSizing: 'border-box',
  },
  colName: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: c.text,
    fontWeight: 500,
  },
  colSize: {
    minWidth: 0,
    textAlign: 'right',
    color: c.textSecondary,
    fontFamily: font.mono,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  colDate: {
    minWidth: 0,
    textAlign: 'right',
    color: c.textMuted,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  colAction: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
    minWidth: 0,
    width: '100%',
  },
  pathBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: 28,
    padding: '0 10px',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    background: c.surface,
    color: c.textSecondary,
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: 500,
    fontFamily: font.sans,
    whiteSpace: 'nowrap',
    flexShrink: 0,
    boxSizing: 'border-box',
    transition: 'color 0.12s, border-color 0.12s, background 0.12s',
  },
  pathBtnIcon: {
    padding: 0,
    width: 28,
    height: 28,
  },
  pathBtnActive: {
    borderColor: c.accent,
    background: c.accentBg,
    color: c.accent,
  },
  deniedTag: {
    fontSize: 11,
    fontWeight: 500,
    color: c.textMuted,
    background: c.bgMuted,
    padding: '2px 6px',
    borderRadius: radius.sm,
  },
  downloadBtn: {
    padding: 0,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    background: c.surface,
    color: c.textSecondary,
    width: 28,
    height: 28,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
  },
  empty: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    padding: '32px 20px',
    color: c.textMuted,
    fontSize: 12.5,
    fontFamily: font.sans,
  },
  emptyIconWrap: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    border: `1px solid ${c.border}`,
    background: c.bgSubtle,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  emptyTitle: {
    margin: 0,
    fontSize: 13.5,
    fontWeight: 600,
    color: c.text,
  },
  emptyBody: {
    margin: '4px auto 0',
    maxWidth: 360,
    fontSize: 12.5,
    lineHeight: 1.45,
    color: c.textMuted,
  },
  truncated: {
    margin: 0,
    padding: '10px 20px',
    borderTop: `1px solid ${c.borderSubtle}`,
    fontSize: 12,
    color: c.textMuted,
    fontFamily: font.sans,
  },
};
