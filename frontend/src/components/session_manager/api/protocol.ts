// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Protocol TypeScript mirror of crates/protocol/src/session_manager.rs.
// Filebox custom module (no Tauri, no third-party client).
// <FILEBOX_SPECIFIC_CODE>
import type {
  ContentRef,
  ImageRef,
  SessionContentSearchResult,
  SessionIndexStatus,
  SessionMessage,
  SessionMeta,
  TranscriptChunk,
} from "../types";

export interface BlockContent {
  text: string;
  totalLen: number;
  truncated: boolean;
  nextOffset?: number;
}

// <FILEBOX_SPECIFIC_CODE>
export interface SessionTranscriptPage {
  snapshot?: string;
  chunks: TranscriptChunk[];
  nextCursor: number;
  total: number;
  done: boolean;
}
// </FILEBOX_SPECIFIC_CODE>

export interface SessionManagerSettings {
  sessionContentSearchEnabled: boolean;
  indexCleared?: boolean;
}

export interface SessionManagerSettingsUpdate {
  sessionContentSearchEnabled?: boolean;
}

export interface SessionMarkdownExportResult {
  fileName: string;
  content: string;
}

export type PiSessionDiscovery =
  | { status: "available" }
  | { status: "requires_project_context"; configuredPath: string }
  | { status: "unavailable"; reason: string };

// <FILEBOX_SPECIFIC_CODE>
export type SessionIndexControl = "pause" | "resume" | "cancel";

export type SessionScanState =
  | "idle" | "preparing" | "discovering" | "scanning" | "indexing"
  | "throttled" | "waiting_storage" | "paused" | "cancelling" | "cancelled"
  | "partial" | "completed" | "failed";

export type SessionScanPhase =
  | "idle" | "preparing" | "discovering" | "metadata" | "updating_catalog"
  | "indexing" | "verifying" | "completed";

export type SessionProviderStatus =
  | "waiting" | "discovering" | "scanning" | "completed" | "waiting_storage"
  | "throttled" | "paused" | "quarantined" | "unavailable" | "failed"
  | "skipped" | "cancelled";

export interface ProviderScanProgress {
  providerId: string;
  status: SessionProviderStatus;
  discovered: number;
  processed: number;
  total?: number | null;
  lastProgressAt?: number | null;
  error?: string | null;
}

export interface SessionScanSnapshot {
  taskId: string;
  generation: number;
  revision: number;
  phase: SessionScanPhase;
  state: SessionScanState;
  discovered: number;
  total?: number | null;
  processed: number;
  indexed: number;
  unchanged: number;
  skipped: number;
  failed: number;
  indexedMessages: number;
  currentProvider?: string | null;
  providers: ProviderScanProgress[];
  startedAt?: number | null;
  lastProgressAt?: number | null;
  completedAt?: number | null;
  estimatedRemainingSecs?: number | null;
  ratePerSec?: number | null;
  throttleReason?: string | null;
  indexBytes: number;
  error?: string | null;
  cacheState: string;
  cacheUpdatedAt?: number | null;
  parseVersion: number;
  noProgressMs: number;
  lingeringWorkers: number;
}

export interface SessionPage {
  sessions: SessionMeta[];
  nextOffset: number;
  total: number;
  hasMore: boolean;
  generation: number;
  revision: number;
  cacheState: string;
  cacheUpdatedAt?: number | null;
}

export interface SessionCacheInfo {
  catalogBytes: number;
  indexBytes: number;
  catalogSessions: number;
  indexedSources: number;
  lastUpdatedAt?: number | null;
  catalogStorage: string;
  cacheDir: string;
  networkFilesystem: boolean;
  storageWarning?: string | null;
  scanEnabled: boolean;
  ftsEnabled: boolean;
}
// </FILEBOX_SPECIFIC_CODE>

export type SessionManagerRequest =
  | { type: "list_sessions"; providerIds?: string[] }
  | { type: "get_session_messages"; providerId: string; sourcePath: string }
  | { type: "stream_session_messages"; providerId: string; sourcePath: string }
  // <FILEBOX_SPECIFIC_CODE>
  | { type: "read_session_transcript_page"; providerId: string; sourcePath: string; cursor?: number; maxBytes?: number }
  // </FILEBOX_SPECIFIC_CODE>
  | { type: "get_session_block_content"; providerId: string; sourcePath: string; contentRef: ContentRef; offset?: number; limit?: number }
  | { type: "get_session_image"; providerId: string; sourcePath: string; image: ImageRef }
  | { type: "search_session_content"; query: string; providerIds?: string[]; limit?: number; requestId?: string }
  | { type: "cancel_session_content_search"; requestId: string }
  | { type: "sync_session_index"; enable?: boolean }
  | { type: "get_session_index_status" }
  | { type: "clear_session_index" }
  | { type: "export_session_markdown"; defaultName: string; content: string }
  | { type: "get_settings" }
  | { type: "update_settings"; settings: SessionManagerSettingsUpdate }
  | { type: "get_pi_session_discovery" }
  // <FILEBOX_SPECIFIC_CODE>
  | { type: "start_session_scan"; providerIds?: string[]; force?: boolean }
  | { type: "get_session_scan_status" }
  | { type: "list_session_page"; offset?: number; limit?: number; providerIds?: string[] }
  | { type: "pause_session_scan" }
  | { type: "resume_session_scan" }
  | { type: "cancel_session_scan" }
  | { type: "retry_session_provider"; providerId: string }
  | { type: "skip_session_provider"; providerId: string }
  | { type: "get_session_cache_info" }
  | { type: "clear_session_cache" }
  | { type: "control_session_index"; action: SessionIndexControl }
  // </FILEBOX_SPECIFIC_CODE>
  ;

export type SessionManagerResponse =
  | { type: "sessions"; sessions: SessionMeta[] }
  | { type: "messages"; messages: SessionMessage[] }
  | { type: "transcript_chunk"; chunk: TranscriptChunk }
  | { type: "transcript"; chunks: TranscriptChunk[] }
  // <FILEBOX_SPECIFIC_CODE>
  | { type: "transcript_page"; page: SessionTranscriptPage }
  // </FILEBOX_SPECIFIC_CODE>
  | { type: "block_content"; content: BlockContent }
  | { type: "image"; data: string }
  | { type: "search_result"; result: SessionContentSearchResult }
  | { type: "index_status"; status: SessionIndexStatus }
  | { type: "markdown_export"; result: SessionMarkdownExportResult }
  | { type: "settings"; settings: SessionManagerSettings }
  | { type: "pi_session_discovery"; discovery: PiSessionDiscovery }
  | { type: "ack" }
  | { type: "error"; message: string }
  // <FILEBOX_SPECIFIC_CODE>
  | { type: "session_scan"; status: SessionScanSnapshot }
  | { type: "session_page"; page: SessionPage }
  | { type: "cache_info"; info: SessionCacheInfo }
  // </FILEBOX_SPECIFIC_CODE>
  ;
// </FILEBOX_SPECIFIC_CODE>
