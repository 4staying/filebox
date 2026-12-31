// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Protocol TypeScript mirror of crates/protocol/src/session_manager.rs.
// Filebox custom module (no Tauri, no third-party client).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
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
  chunks: TranscriptChunk[];
  nextCursor: number;
  total: number;
  done: boolean;
}
// </FILEBOX_SPECIFIC_CODE>

export interface SessionManagerSettings {
  sessionContentSearchEnabled: boolean;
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
  | { type: "get_pi_session_discovery" };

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
  | { type: "error"; message: string };
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
