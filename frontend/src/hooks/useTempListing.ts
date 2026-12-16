import { listDirectory } from '../api/filesystem';
import { startListingRefresh, type ListingChange } from '../state/listingRefresh';
import { useCallback, useEffect, useRef, useState } from 'react';
import { friendlyMessage, type FsEntry } from '../api/client';
import { useSse } from '../state/events';

export interface TransferDestination {
  agentId: string;
  target: string;
  targetId?: string | null;
  root: string | null;
}

interface Listing {
  destination: TransferDestination;
  files: FsEntry[];
  nextCursor: string | null;
  loading: boolean;
  listError: string | null;
}

export function useTempListing(destination: TransferDestination) {
  const [listing, setListing] = useState<Listing | null>(null);
  const active = useRef<{
    destination: TransferDestination;
    invalidate: (change?: ListingChange) => void;
  } | null>(null);

  useEffect(() => {
    if (!destination.root) return;
    const { agentId } = destination;
    const root = destination.root;
    const queue = startListingRefresh({
      read: signal => listDirectory(agentId, root, '/', 1000, undefined, false, signal, destination.targetId ?? undefined),
      onStart: () => setListing(previous => previous && { ...previous, loading: true }),
      onInvalidate: () => setListing(null),
      onSnapshot(data, refreshing) {
        const files = data.items.filter(item => item.entry_type === 'file');
        setListing({ destination, files, nextCursor: data.next_cursor, loading: refreshing, listError: null });
      },
      onError(error) {
        const stale = (error as { status?: number })?.status === 412;
        setListing(previous => ({
          destination,
          files: !stale && previous?.destination === destination ? previous.files : [],
          nextCursor: !stale && previous?.destination === destination ? previous.nextCursor : null,
          loading: false,
          listError: friendlyMessage(error),
        }));
      },
    });
    active.current = { destination, invalidate: queue.invalidate };
    return () => {
      active.current = null;
      queue.stop();
    };
  }, [destination]);

  // The upload queue can outlive the view or finish work for a previous agent.
  const refresh = useCallback((target: TransferDestination, change?: ListingChange) => {
    if (active.current?.destination === target) active.current.invalidate(change);
  }, []);

  useSse(({ event, data }) => {
    if (event === 'sync_required' || (event === 'agent_connected' && data.agent_id === destination.agentId)) {
      // A gap may hide a cleanup. Revoke stale actions until a fresh read.
      refresh(destination, { cleanup: true });
    }
    if (event === 'temp_updated' && data.agent_id === destination.agentId) {
      refresh(destination, {
        id: typeof data.req_id === 'string' ? data.req_id : undefined,
        // Legacy Hubs do not distinguish uploads from deletions.
        cleanup: data.operation !== 'upload',
        watermark: data.watermark,
      });
    }
  });

  const current = listing?.destination === destination ? listing : null;
  return {
    files: current?.files ?? [],
    nextCursor: current?.nextCursor ?? null,
    loading: current?.loading ?? true,
    listError: current?.listError ?? null,
    refresh,
  };
}
