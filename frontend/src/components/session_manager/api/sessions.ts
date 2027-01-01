// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), adapted from src/lib/api/sessions.ts.
// Tauri invoke/Channel and desktop-only commands replaced with SessionManagerTransport (filebox custom protocol).
// <FILEBOX_SPECIFIC_CODE>
// Deleted from upstream src/lib/api/sessions.ts:
//   - import { Channel, invoke } from '@tauri-apps/api/core' and all invoke(...) calls and Tauri Channel usage
//   - launchTerminal (one-click session launch in Terminal/iTerm/cmd); resume buttons dropped per requirement
//   - delete and deleteMany methods (filebox session browsing is read-only and never deletes transcripts)
//   - desktop save-dialog invocation of export_session_markdown: replaced by browser Blob download of returned content
import { useMemo } from "react";
import type {
  ContentRef,
  ImageRef,
  SessionContentSearchResult,
  SessionIndexStatus,
  SessionMessage,
  SessionMeta,
  TranscriptChunk,
} from "../types";
import { generateUUID } from "../compat/uuid";
import { decodeBase64ToArrayBuffer, getSessionTransport, useSessionTransport, type SessionManagerTransport } from "./transport";
import type {
  BlockContent,
  PiSessionDiscovery,
  SessionCacheInfo,
  SessionIndexControl,
  SessionManagerSettings,
  SessionManagerSettingsUpdate,
  SessionPage,
  SessionScanSnapshot,
} from "./protocol";

export interface BlockContentPage {
  offset?: number;
  limit?: number;
}

function downloadMarkdown(fileName: string, content: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useSessionsApi() {
  const transport = useSessionTransport();
  return useMemo(() => createSessionsApi(() => transport), [transport]);
}

function createSessionsApi(getSessionTransport: () => SessionManagerTransport) {
  const sessionsApi = {
    get pagedOnly() { return getSessionTransport().pagedOnly; },
    get supportsScanTasks() { return getSessionTransport().supportsScanTasks === true; },

    async startScan(options: { providerIds?: string[]; force?: boolean } = {}, signal?: AbortSignal): Promise<SessionScanSnapshot> {
      const res = await getSessionTransport().send({
        type: "start_session_scan",
        providerIds: options.providerIds,
        force: options.force,
      }, signal);
      if (res.type !== "session_scan") throw new Error("Unexpected start_session_scan response");
      return res.status;
    },

    async getScanStatus(signal?: AbortSignal): Promise<SessionScanSnapshot> {
      const res = await getSessionTransport().send({ type: "get_session_scan_status" }, signal);
      if (res.type !== "session_scan") throw new Error("Unexpected get_session_scan_status response");
      return res.status;
    },

    async listPage(
      options: { offset?: number; limit?: number; providerIds?: string[] } = {},
      signal?: AbortSignal,
    ): Promise<SessionPage> {
      const res = await getSessionTransport().send({
        type: "list_session_page",
        offset: options.offset,
        limit: options.limit,
        providerIds: options.providerIds,
      }, signal);
      if (res.type !== "session_page") throw new Error("Unexpected list_session_page response");
      return res.page;
    },

    async pauseScan(): Promise<SessionScanSnapshot> {
      const res = await getSessionTransport().send({ type: "pause_session_scan" });
      if (res.type !== "session_scan") throw new Error("Unexpected pause_session_scan response");
      return res.status;
    },

    async resumeScan(): Promise<SessionScanSnapshot> {
      const res = await getSessionTransport().send({ type: "resume_session_scan" });
      if (res.type !== "session_scan") throw new Error("Unexpected resume_session_scan response");
      return res.status;
    },

    async cancelScan(): Promise<SessionScanSnapshot> {
      const res = await getSessionTransport().send({ type: "cancel_session_scan" });
      if (res.type !== "session_scan") throw new Error("Unexpected cancel_session_scan response");
      return res.status;
    },

    async retryProvider(providerId: string): Promise<SessionScanSnapshot> {
      const res = await getSessionTransport().send({ type: "retry_session_provider", providerId });
      if (res.type !== "session_scan") throw new Error("Unexpected retry_session_provider response");
      return res.status;
    },

    async skipProvider(providerId: string): Promise<SessionScanSnapshot> {
      const res = await getSessionTransport().send({ type: "skip_session_provider", providerId });
      if (res.type !== "session_scan") throw new Error("Unexpected skip_session_provider response");
      return res.status;
    },

    async getCacheInfo(): Promise<SessionCacheInfo> {
      const res = await getSessionTransport().send({ type: "get_session_cache_info" });
      if (res.type !== "cache_info") throw new Error("Unexpected get_session_cache_info response");
      return res.info;
    },

    async clearCache(): Promise<boolean> {
      const res = await getSessionTransport().send({ type: "clear_session_cache" });
      if (res.type === "error") throw new Error(res.message);
      return res.type === "ack";
    },

    async controlIndex(action: SessionIndexControl): Promise<SessionIndexStatus> {
      const res = await getSessionTransport().send({ type: "control_session_index", action });
      if (res.type !== "index_status") throw new Error("Unexpected control_session_index response");
      return res.status;
    },
    async list(signal?: AbortSignal): Promise<SessionMeta[]> {
      const res = await getSessionTransport().send({ type: "list_sessions" }, signal);
      if (res.type !== "sessions") throw new Error("Unexpected list_sessions response");
      return res.sessions;
    },

    async syncContentIndex(signal?: AbortSignal): Promise<SessionIndexStatus> {
      // Explicit sync only (user retry / toggle-on); passive background sync is disabled.
      const res = await getSessionTransport().send({ type: "sync_session_index", enable: true }, signal);
      if (res.type !== "index_status") throw new Error("Unexpected sync_session_index response");
      return res.status;
    },

    async searchContent(
      query: string,
      providerIds?: string[],
      signal?: AbortSignal,
    ): Promise<SessionContentSearchResult> {
      if (signal?.aborted) throw new DOMException("Search cancelled", "AbortError");
      const requestId = generateUUID();
      const transport = getSessionTransport();
      const cancel = () => {
        // Proxy buffering can delay disconnect propagation. Also cancel
        // explicitly by ID on the same Agent that received the search.
        void transport.send({ type: "cancel_session_content_search", requestId }).catch(() => undefined);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const res = await transport.send({
          type: "search_session_content",
          query,
          providerIds,
          requestId,
        }, signal);
        if (signal?.aborted) throw new DOMException("Search cancelled", "AbortError");
        if (res.type !== "search_result") throw new Error("Unexpected search_session_content response");
        return res.result;
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },

    async clearContentIndex(): Promise<boolean> {
      const res = await getSessionTransport().send({ type: "clear_session_index" });
      return res.type === "ack";
    },

    async getIndexStatus(): Promise<SessionIndexStatus> {
      const res = await getSessionTransport().send({ type: "get_session_index_status" });
      if (res.type !== "index_status") throw new Error("Unexpected get_session_index_status response");
      return res.status;
    },

    subscribeIndexStatus(listener: (status: SessionIndexStatus) => void): () => void {
      const transport = getSessionTransport();
      if (transport.subscribeIndexStatus) return transport.subscribeIndexStatus(listener);
      let disposed = false;
      let lastKey = "";
      const poll = async () => {
        try {
          const status = await sessionsApi.getIndexStatus();
          const key = String(status.running) + ":" + status.processed + ":" + status.total;
          if (!disposed && key !== lastKey) {
            lastKey = key;
            listener(status);
          }
        } catch {
          // Ignore transient poll failures while content search is enabled.
        } finally {
          if (!disposed) timer = window.setTimeout(poll, 1000);
        }
      };
      let timer: number;
      void poll();
      return () => {
        disposed = true;
        window.clearTimeout(timer);
      };
    },

    async getMessages(providerId: string, sourcePath: string, signal?: AbortSignal): Promise<SessionMessage[]> {
      const res = await getSessionTransport().send({ type: "get_session_messages", providerId, sourcePath }, signal);
      if (res.type !== "messages") throw new Error("Unexpected get_session_messages response");
      return res.messages;
    },

    async streamMessages(
      providerId: string,
      sourcePath: string,
      onChunk: (chunk: TranscriptChunk) => void,
      signal?: AbortSignal,
    ): Promise<void> {
      const transport = getSessionTransport();
      if (transport.streamMessages) {
        await transport.streamMessages({ providerId, sourcePath }, onChunk, signal);
        return;
      }
      const res = await transport.send({ type: "stream_session_messages", providerId, sourcePath }, signal);
      if (res.type === "transcript") {
        for (const chunk of res.chunks) onChunk(chunk);
      } else if (res.type === "transcript_chunk") {
        onChunk(res.chunk);
      }
    },

    async getBlockContent(
      providerId: string,
      sourcePath: string,
      contentRef: ContentRef,
      page: BlockContentPage = {},
      signal?: AbortSignal,
    ): Promise<BlockContent> {
      const res = await getSessionTransport().send({
        type: "get_session_block_content",
        providerId,
        sourcePath,
        contentRef,
        offset: page.offset,
        limit: page.limit,
      }, signal);
      if (res.type !== "block_content") throw new Error("Unexpected get_session_block_content response");
      return res.content;
    },

    async getImage(providerId: string, sourcePath: string, image: ImageRef, signal?: AbortSignal): Promise<ArrayBuffer> {
      const res = await getSessionTransport().send({ type: "get_session_image", providerId, sourcePath, image }, signal);
      if (res.type !== "image") throw new Error("Unexpected get_session_image response");
      return decodeBase64ToArrayBuffer(res.data);
    },

    async exportMarkdown(defaultName: string, content: string): Promise<string | null> {
      const res = await getSessionTransport().send({ type: "export_session_markdown", defaultName, content });
      if (res.type !== "markdown_export") throw new Error("Unexpected export_session_markdown response");
      if (!getSessionTransport().handlesDownload) downloadMarkdown(res.result.fileName, res.result.content);
      return res.result.fileName;
    },

    async getSettings(signal?: AbortSignal): Promise<SessionManagerSettings> {
      const res = await getSessionTransport().send({ type: "get_settings" }, signal);
      if (res.type !== "settings") throw new Error("Unexpected get_settings response");
      return res.settings;
    },

    async updateSettings(settings: SessionManagerSettingsUpdate): Promise<SessionManagerSettings> {
      const res = await getSessionTransport().send({ type: "update_settings", settings });
      if (res.type !== "settings") throw new Error("Unexpected update_settings response");
      return res.settings;
    },

    async getPiSessionDiscovery(signal?: AbortSignal): Promise<PiSessionDiscovery> {
      const res = await getSessionTransport().send({ type: "get_pi_session_discovery" }, signal);
      if (res.type !== "pi_session_discovery") throw new Error("Unexpected get_pi_session_discovery response");
      return res.discovery;
    },
  };
  return sessionsApi;
}

export const sessionsApi = createSessionsApi(getSessionTransport);
// </FILEBOX_SPECIFIC_CODE>
