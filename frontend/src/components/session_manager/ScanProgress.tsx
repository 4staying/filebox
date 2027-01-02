// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox custom scan progress UI (not upstream code).
// <FILEBOX_SPECIFIC_CODE>
import { memo, useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { c, font, radius, shadow } from "../../theme";
import { Button } from "./ui/button";
import { Notice } from "./ui/notice";
import { Check, ChevronDown, Loader2, Pause, Play, RefreshCw, X } from "./icons";
import { APP_DISPLAY_NAME } from "./compat/AppGlyph";
import { SETTINGS_KEY } from "./compat/useSettings";
import { useQueryClient } from "./queryRuntime";
import type { SessionProviderStatus, SessionScanSnapshot } from "./api/protocol";
import {
  formatBytes,
  formatEta,
  isActiveScanState,
  scanPercent,
  useScanProgressController,
  useScanProgressState,
} from "./scanProgressStore";

function providerStatusLabel(status: SessionProviderStatus): string {
  switch (status) {
    case "waiting": return "Waiting";
    case "discovering": return "Discovering";
    case "scanning": return "Scanning";
    case "completed": return "Completed";
    case "waiting_storage": return "Waiting for storage";
    case "throttled": return "Slowed down";
    case "paused": return "Paused";
    case "quarantined": return "Isolated (unresponsive storage)";
    case "unavailable": return "Unavailable";
    case "failed": return "Failed";
    case "skipped": return "Skipped";
    case "cancelled": return "Stopped";
  }
}

function stateLabel(snap: SessionScanSnapshot): string {
  switch (snap.state) {
    case "preparing":
    case "discovering":
      return "Discovering session files";
    case "scanning":
      return snap.phase === "updating_catalog" ? "Saving session catalog" : "Indexing session metadata";
    case "indexing":
      return "Updating full-text index";
    case "throttled":
      return "Slowed down to keep Filebox responsive";
    case "waiting_storage":
      return "Waiting for slow storage";
    case "paused":
      return "Scan paused";
    case "cancelling":
      return "Stopping scan";
    case "cancelled":
      return "Scan stopped";
    case "completed":
      return snap.cacheState === "empty" ? "Session catalog is empty" : "Session catalog is up to date";
    case "partial":
      return "Completed with warnings";
    case "failed":
      return "Session scan needs attention";
    default:
      return "Session catalog ready";
  }
}

function ProgressBar({ pct, tone = "accent" }: { pct: number | null; tone?: "accent" | "warning" | "success" }) {
  const color = tone === "warning" ? c.warning : tone === "success" ? c.success : c.accent;
  return (
    <div
      aria-hidden="true"
      style={{
        height: 4, width: "100%", background: c.bgMuted, borderRadius: radius.pill,
        overflow: "hidden", position: "relative",
      }}
    >
      {pct != null ? (
        <div style={{ height: "100%", width: `${pct}%`, background: color, transition: "width 300ms ease" }} />
      ) : (
        <div
          style={{
            position: "absolute", top: 0, bottom: 0, left: 0, width: "35%",
            background: color, borderRadius: radius.pill,
            animation: "sessionScanSlide 1.6s ease-in-out infinite",
          }}
        />
      )}
    </div>
  );
}

const PROVIDER_GRID_COLUMNS = "minmax(60px, 1.2fr) minmax(0, 0.7fr) minmax(0, 0.7fr) minmax(0, 1.4fr)";

function tabularNum(minWidth = 36): CSSProperties {
  return {
    fontVariantNumeric: "tabular-nums",
    display: "inline-block",
    minWidth,
    textAlign: "right",
  };
}

function storageTime(ts: number | null | undefined): string {
  if (!ts) return "Not recorded";
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return String(ts);
  }
}

export interface ScanProgressProps {
  compact: boolean;
  readerOpen: boolean;
}

/**
 * Memoized scan/FTS progress surface. Poll ticks update only this component's
 * state (via ScanProgressController), never SessionManagerPage's list or
 * SessionReader / Markdown / virtual list state or scroll anchors.
 */
export const ScanProgress = memo(function ScanProgress({ compact, readerOpen }: ScanProgressProps) {
  const controller = useScanProgressController();
  const queryClient = useQueryClient();
  const state = useScanProgressState(controller);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const snap = state.snapshot;
  const snapState = snap?.state;
  const active = isActiveScanState(snapState);

  // Auto-collapse the card when a scan completes cleanly; keep partial/failed visible to inspect.
  useEffect(() => {
    if (snapState === "completed") {
      setDetailsExpanded(false);
      setSheetOpen(false);
      setConfirmClear(false);
      controller.setDetailsOpen(false);
    }
  }, [controller, snapState]);

  const closeSheet = () => {
    setSheetOpen(false);
    setConfirmClear(false);
    controller.setDetailsOpen(false);
  };
  const openSheet = () => {
    setSheetOpen(true);
    controller.setDetailsOpen(true);
  };

  if (!snap && !state.transportError) return null;

  const openDetails = () => {
    if (compact) openSheet();
    else {
      const next = !detailsExpanded;
      setDetailsExpanded(next);
      controller.setDetailsOpen(next);
    }
  };

  const renderProviderRows = () => {
    const providers = snap?.providers ?? [];
    if (providers.length === 0) {
      return <div style={{ color: c.textMuted, fontSize: 12 }}>Waiting for providers to start</div>;
    }
    return providers.map((p) => {
      const canRetry = p.status === "failed" || p.status === "quarantined" || p.status === "unavailable" || p.status === "skipped" || p.status === "cancelled";
      const canSkip = p.status === "scanning" || p.status === "waiting_storage" || p.status === "discovering" || p.status === "waiting" || p.status === "paused";
      return (
        <div
          key={p.providerId}
          style={{
            display: "grid",
            gridTemplateColumns: PROVIDER_GRID_COLUMNS,
            gap: 6, alignItems: "start", padding: "6px 0",
            borderTop: `1px solid ${c.borderSubtle}`, fontSize: 12,
          }}
        >
          <span style={{ minWidth: 0, color: c.text, fontWeight: 500, overflowWrap: "anywhere" }}>
            {APP_DISPLAY_NAME[p.providerId] ?? p.providerId}
          </span>
          <span style={{ minWidth: 0, color: c.textSecondary, fontVariantNumeric: "tabular-nums", textAlign: "left" }}>{p.discovered}</span>
          <span style={{ minWidth: 0, color: c.textSecondary, fontVariantNumeric: "tabular-nums", textAlign: "left" }}>{p.processed}</span>
          <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
            <span
              title={p.error ?? undefined}
              style={{
                overflowWrap: "anywhere",
                color: p.status === "failed" ? c.danger : p.status === "waiting_storage" || p.status === "quarantined" || p.status === "throttled" ? c.warning : c.textSecondary,
              }}
            >
              {providerStatusLabel(p.status)}
            </span>
            {(canRetry || canSkip) && (
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                {canRetry && (
                  <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.retryProvider(p.providerId)}>
                    Retry
                  </Button>
                )}
                {canSkip && (
                  <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.skipProvider(p.providerId)}>
                    Skip
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      );
    });
  };

  const renderStorageAndIndex = () => {
    const info = state.cacheInfo;
    const idx = state.indexStatus;
    const idxRunning = idx?.running || idx?.state === "indexing" || idx?.state === "throttled";
    return (
      <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: c.text }}>Session cache and full-text index</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "4px 12px", fontSize: 12, color: c.textSecondary }}>
          <span>Metadata cache: {info ? formatBytes(info.catalogBytes) : "—"}</span>
          <span>Full-text index: {info ? formatBytes(info.indexBytes) : idx?.indexBytes != null ? formatBytes(idx.indexBytes) : "—"}</span>
          <span>Indexed sessions: {info?.indexedSources ?? (idx?.indexedSources != null ? idx.indexedSources : "—")}</span>
          <span>Last updated: {storageTime(info?.lastUpdatedAt ?? snap?.cacheUpdatedAt)}</span>
        </div>
        {(info?.storageWarning || info?.networkFilesystem) && (
          <div style={{ fontSize: 12, color: c.textSecondary }}>
            {info?.storageWarning ?? "Cache storage is on a network filesystem; safe journal mode is active."}
          </div>
        )}
        {info && !info.scanEnabled && (
          <div style={{ fontSize: 12, color: c.warning }}>Background session scanning is disabled by administrator setting.</div>
        )}
        {idx && (idx.state !== "idle" || idxRunning) && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: c.textSecondary }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span>
                Full-text search index: {idx.state ?? (idx.running ? "indexing" : "idle")}
                {idx.total > 0 ? ` (${idx.processed} / ${idx.total})` : ` (${idx.processed})`}
              </span>
              {idx.state === "cancelled" || idx.state === "failed" ? (
                <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.controlIndex("resume")}>
                  {idx.state === "failed" ? "Retry" : "Resume"}
                </Button>
              ) : idxRunning && idx.state !== "paused" ? (
                <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.controlIndex("pause")}>
                  <Pause /> Pause
                </Button>
              ) : idx.state === "paused" ? (
                <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.controlIndex("resume")}>
                  <Play /> Resume
                </Button>
              ) : null}
              {idxRunning && (
                <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.controlIndex("cancel")}>
                  Stop
                </Button>
              )}
            </div>
            {idx.throttleReason && <div>{idx.throttleReason}</div>}
            {idx.error && <div style={{ color: c.danger, overflowWrap: "anywhere" }}>{idx.error}</div>}
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Button size="compact" variant="neutral" disabled={state.actionPending} onClick={() => {
            void controller.rebuildIndex().then((ok) => {
              if (ok) void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
            });
          }}>
            <RefreshCw /> Rebuild index
          </Button>
          <Button
            size="compact"
            variant={confirmClear ? "destructive" : "neutral"}
            disabled={state.actionPending}
            onClick={() => {
              if (!confirmClear) { setConfirmClear(true); return; }
              setConfirmClear(false);
              void controller.clearCache();
            }}
          >
            {confirmClear ? "Confirm clear local cache" : "Clear local cache"}
          </Button>
          {confirmClear && (
            <Button size="compact" variant="quiet" onClick={() => setConfirmClear(false)}>Cancel</Button>
          )}
        </div>
        <div style={{ fontSize: 12, color: c.textMuted }}>
          Only Filebox cache files on the Agent are rebuilt or cleared. Original AI session files are never modified or deleted.
        </div>
      </div>
    );
  };

  const renderDetailsBody = (): ReactNode => (
    <div style={{ marginTop: 10 }}>
      <div
        style={{
          display: "grid", gridTemplateColumns: PROVIDER_GRID_COLUMNS,
          gap: 6, fontSize: 12, color: c.textMuted, fontWeight: 500, paddingBottom: 4,
        }}
      >
        <span style={{ minWidth: 0 }}>App</span>
        <span style={{ minWidth: 0 }}>{compact ? "Found" : "Discovered"}</span>
        <span style={{ minWidth: 0 }}>{compact ? "Done" : "Processed"}</span>
        <span style={{ minWidth: 0 }}>Status</span>
      </div>
      {renderProviderRows()}
      {renderStorageAndIndex()}
    </div>
  );

  const renderSheet = () => sheetOpen ? (
    <div style={{ position: "fixed", inset: 0, zIndex: 90, display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
      <div onClick={closeSheet} style={{ flex: 1, background: c.bgOverlay }} />
      <div
        role="dialog"
        aria-label="Session scan details"
        style={{
          maxHeight: "76vh", overflowY: "auto", background: c.surface, color: c.text,
          borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg,
          boxShadow: shadow.lg, borderTop: `1px solid ${c.border}`, padding: "12px 14px 16px",
          fontFamily: font.sans,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{snap ? stateLabel(snap) : "Session scan"}</div>
          <Button size="icon-compact" variant="quiet" aria-label="Close details" onClick={closeSheet}><X /></Button>
        </div>
        {active || snap?.state === "paused" ? (
          <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
            {snap?.state === "paused" ? (
              <Button size="compact" variant="neutral" disabled={state.actionPending} onClick={() => void controller.resume()}>Resume scan</Button>
            ) : (
              <Button size="compact" variant="neutral" disabled={state.actionPending || snap?.state === "cancelling"} onClick={() => void controller.pause()}>Pause scan</Button>
            )}
            <Button size="compact" variant="quiet" disabled={state.actionPending || snap?.state === "cancelling"} onClick={() => void controller.cancel()}>Cancel scan</Button>
          </div>
        ) : null}
        {state.transportError && (
          <div style={{ fontSize: 12, color: c.warning, marginTop: 8 }}>Progress update delayed: {state.transportError}</div>
        )}
        {renderDetailsBody()}
      </div>
    </div>
  ) : null;

  if (state.transportError && !snap) {
    return (
      <div style={{ margin: "6px 12px 0", flexShrink: 0 }}>
        <Notice tone="info" title="Session scan status is unavailable">
          {state.transportError}
        </Notice>
      </div>
    );
  }
  if (!snap) return null;

  if (snap.state === "failed") {
    return (
      <div style={{ margin: "6px 12px 0", flexShrink: 0 }}>
        <Notice
          tone="warning"
          title={stateLabel(snap)}
          actions={
            <div style={{ display: "flex", gap: 4 }}>
              <Button size="compact" variant="neutral" disabled={state.actionPending} onClick={() => void controller.start(false)}>Retry</Button>
              <Button size="compact" variant="quiet" onClick={openDetails}>Details</Button>
            </div>
          }
        >
          {snap.error || "Some session providers did not finish."}
          {state.transportError && <div style={{ marginTop: 4 }}>Progress update delayed: {state.transportError}</div>}
          {compact && sheetOpen ? null : !compact && detailsExpanded && renderDetailsBody()}
        </Notice>
        {renderSheet()}
      </div>
    );
  }

  const pct = scanPercent(snap);
  const compactCount = snap.total != null ? (
    <span style={{ whiteSpace: "nowrap", flexShrink: 0 }}>
      <span style={tabularNum(34)}>{snap.processed}</span>
      <span style={{ color: c.textMuted, margin: "0 2px" }}>/</span>
      <span style={tabularNum(34)}>{snap.total}</span>
    </span>
  ) : (
    <span style={{ whiteSpace: "nowrap", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
      {snap.processed} processed
    </span>
  );

  const compactStrip = (
    <div
      data-testid="scan-progress-compact"
      style={{
        margin: "4px 12px 0", flexShrink: 0, background: c.surface,
        border: `1px solid ${snap.state === "partial" ? c.warning : c.border}`,
        borderRadius: radius.sm, padding: "5px 10px 6px", fontSize: 12, color: c.textSecondary,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 22 }}>
        {active && snap.state !== "paused" && <Loader2 style={{ width: 13, height: 13, flexShrink: 0, animation: "spin 0.9s linear infinite" }} />}
        {snap.state === "completed" && snap.cacheState !== "empty" && <Check style={{ width: 13, height: 13, color: c.success }} />}
        <span style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: snap.state === "partial" ? c.warning : c.text }}>
          {snap.state === "idle" && (snap.cacheState === "cached_unverified" || snap.cacheState === "verifying") && snap.cacheUpdatedAt
            ? "Showing cached session list (verifying changes in background)"
            : stateLabel(snap)}
          {active && snap.noProgressMs >= 8000 && snap.state === "scanning" ? " (slow storage)" : ""}
        </span>
        {snap.state !== "idle" && compactCount}
        {readerOpen && !compact && active && snap.state !== "paused" && (
          <Button size="compact" variant="quiet" disabled={state.actionPending || snap.state === "cancelling"} onClick={() => void controller.pause()}>
            <Pause /> Pause
          </Button>
        )}
        {readerOpen && !compact && snap.state === "paused" && (
          <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.resume()}>
            <Play /> Resume
          </Button>
        )}
        {readerOpen && !compact && (active || snap.state === "paused") && (
          <Button size="compact" variant="quiet" disabled={state.actionPending || snap.state === "cancelling"} onClick={() => void controller.cancel()}>
            Cancel
          </Button>
        )}
        {(snap.state === "partial" || snap.state === "cancelled") && (
          <Button size="compact" variant="quiet" disabled={state.actionPending} onClick={() => void controller.start(false)}>
            Retry
          </Button>
        )}
        <Button size="compact" variant="quiet" onClick={openDetails} aria-expanded={!compact && detailsExpanded}>
          Details
        </Button>
      </div>
      {(active || pct != null) && (
        <div style={{ marginTop: 4 }}>
          <ProgressBar pct={pct} tone={snap.state === "waiting_storage" ? "warning" : "accent"} />
        </div>
      )}
      {state.transportError && (
        <div style={{ fontSize: 12, color: c.warning, marginTop: 4, overflowWrap: "anywhere" }}>Progress update delayed: {state.transportError}</div>
      )}
    </div>
  );

  if (compact || readerOpen || snap.state === "completed" || snap.state === "cancelled" || snap.state === "idle") {
    return (
      <>
        {compactStrip}
        {!compact && detailsExpanded && (
          <div style={{ margin: "4px 12px 0", padding: "0 10px 10px", background: c.surface, border: `1px solid ${c.border}`, borderRadius: radius.sm, flexShrink: 0 }}>
            {renderDetailsBody()}
          </div>
        )}
        {compact && renderSheet()}
      </>
    );
  }

  const eta = pct != null ? formatEta(snap.estimatedRemainingSecs) : null;
  const barTone = snap.state === "waiting_storage" || snap.state === "throttled" ? "warning" : "accent";

  return (
    <div
      data-testid="scan-progress-card"
      style={{
        margin: "8px 24px 0", flexShrink: 0,
        background: c.surface, border: `1px solid ${snap.state === "partial" ? c.warning : c.border}`,
        borderRadius: radius.md, boxShadow: shadow.xs, padding: "10px 12px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: snap.state === "partial" ? c.warning : c.text }}>
            {stateLabel(snap)}
          </div>
          <div style={{ fontSize: 12, color: c.textSecondary, marginTop: 2 }}>
            {snap.total != null
              ? `${snap.processed} of ${snap.total} sessions processed`
              : `${snap.discovered} discovered, ${snap.processed} processed`}
            {snap.unchanged > 0 ? `, ${snap.unchanged} unchanged` : ""}
            {eta ? `, ${eta}` : ""}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {snap.state === "partial" && (
            <Button size="compact" variant="neutral" disabled={state.actionPending} onClick={() => void controller.start(false)}>
              <RefreshCw /> Retry
            </Button>
          )}
          {active && snap.state !== "paused" ? (
            <Button size="compact" variant="neutral" disabled={state.actionPending || snap.state === "cancelling"} onClick={() => void controller.pause()}>
              <Pause /> Pause
            </Button>
          ) : snap.state === "paused" ? (
            <Button size="compact" variant="solid" disabled={state.actionPending} onClick={() => void controller.resume()}>
              <Play /> Resume
            </Button>
          ) : null}
          {(active || snap.state === "paused") && (
            <Button size="compact" variant="quiet" disabled={state.actionPending || snap.state === "cancelling"} onClick={() => void controller.cancel()}>
              Cancel
            </Button>
          )}
          <Button size="compact" variant="quiet" aria-expanded={detailsExpanded} onClick={openDetails}>
            Details <ChevronDown style={{ transform: detailsExpanded ? "rotate(180deg)" : undefined }} />
          </Button>
        </div>
      </div>
      <div style={{ marginTop: 8 }}>
        <ProgressBar pct={pct} tone={barTone} />
      </div>
      {(snap.throttleReason || (snap.noProgressMs >= 8000 && active) || snap.lingeringWorkers > 0) && (
        <div style={{ fontSize: 12, color: c.textSecondary, marginTop: 6 }}>
          {snap.throttleReason && <span>{snap.throttleReason}. </span>}
          {!snap.throttleReason && snap.noProgressMs >= 8000 && active && snap.state !== "waiting_storage" && (
            <span>Storage is slow to respond; scan keeps running and yields to foreground activity. </span>
          )}
          {snap.lingeringWorkers > 0 && (
            <span>{snap.lingeringWorkers} unresponsive storage worker(s) isolated so other providers can finish.</span>
          )}
        </div>
      )}
      {state.transportError && (
        <div style={{ fontSize: 12, color: c.textMuted, marginTop: 4 }}>Progress update delayed: {state.transportError}</div>
      )}
      {detailsExpanded && renderDetailsBody()}
    </div>
  );
});

// </FILEBOX_SPECIFIC_CODE>
