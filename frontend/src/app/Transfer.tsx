import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadTarget, type UploadQueue } from '../state/uploadQueue';
import type { AgentInfo } from '../api/client';
import { TempTransferView } from '../components/TempTransferView';
import { c, radius, shadow, font } from '../theme';
import { supportsTransfer } from './views';

interface Props {
  agent: AgentInfo;
  active: boolean;
  uploads: UploadQueue;
  onOpen: () => void;
}

// The workspace owns uploads. Only the active view subscribes to its listing.
export function Transfer({ agent, active, onOpen, uploads }: Props) {
  if (!supportsTransfer(agent)) {
    return active ? (
      <div style={styles.transferUnsupported}>
        <p style={styles.transferUnsupportedText}>
          This agent does not support temp uploads.
        </p>
      </div>
    ) : null;
  }
  return (
    <TransferDestination
      key={uploadTarget(agent)}
      uploads={uploads}
      agent={agent}
      active={active}
      onOpen={onOpen}
    />
  );
}

function TransferDestination({ agent, active, onOpen, uploads }: Props) {
  const handleDrop = useCallback((files: File[]) => {
    uploads.enqueue(agent, files);
    onOpen();
  }, [agent, uploads, onOpen]);

  return (
    <>
      <DropZone onFiles={handleDrop} />
      {active && (
        <div style={styles.secondaryView}>
          <TempTransferView agent={agent} queue={uploads} />
        </div>
      )}
    </>
  );
}

function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const [dragOverWindow, setDragOverWindow] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragOverWindow(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragOverWindow(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragOverWindow(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      onFiles(files);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [onFiles]);

  return dragOverWindow ? (
    <div style={styles.dropOverlay} aria-hidden>
      <div style={styles.dropCard}>
        <span style={styles.dropTitle}>Drop files to upload</span>
        <span style={styles.dropSub}>
          Files are copied to the agent&rsquo;s temp folder (Transfer view)
        </span>
      </div>
    </div>
  ) : null;
}

const styles = {
  dropOverlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 200,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: c.accentBg,
    pointerEvents: 'none',
  },
  dropCard: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 6,
    padding: '28px 44px',
    borderRadius: radius.lg,
    border: `2px dashed ${c.accent}`,
    background: c.bg,
    boxShadow: shadow.lg,
  },
  dropTitle: { color: c.accent, fontSize: 17, fontWeight: 600, fontFamily: font.sans },
  dropSub: { color: c.textSecondary, fontSize: 13, fontFamily: font.sans },
  secondaryView: {
    flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden',
    display: 'flex', flexDirection: 'column',
  },
  transferUnsupported: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  transferUnsupportedText: {
    margin: 0,
    fontSize: 13,
    color: c.textMuted,
    fontFamily: font.sans,
  },
} satisfies Record<string, React.CSSProperties>;
