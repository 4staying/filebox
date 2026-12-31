// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), adapted from src/lib/api/sessions.ts.
// Tauri invoke/Channel and desktop-only commands replaced with SessionManagerTransport (filebox custom protocol).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted from upstream src/lib/api/sessions.ts:
//   - import { Channel, invoke } from '@tauri-apps/api/core' and all invoke(...) calls and Tauri Channel usage
//   - launchTerminal (one-click session launch in Terminal/iTerm/cmd); resume buttons dropped per requirement
//   - delete and deleteMany methods (filebox session browsing is read-only and never deletes transcripts)
//   - desktop save-dialog invocation of export_session_markdown: replaced by browser Blob download of returned content
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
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
import { decodeBase64ToArrayBuffer, getSessionTransport } from "./transport";
import type {
  BlockContent,
  PiSessionDiscovery,
  SessionManagerSettings,
  SessionManagerSettingsUpdate,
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

export const sessionsApi = {
  async list(): Promise<SessionMeta[]> {
    const res = await getSessionTransport().send({ type: "list_sessions" });
    if (res.type !== "sessions") throw new Error("Unexpected list_sessions response");
    return res.sessions;
  },

  async syncContentIndex(): Promise<SessionIndexStatus> {
    const res = await getSessionTransport().send({ type: "sync_session_index", enable: true });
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
    const cancel = () => {
      void getSessionTransport().send({ type: "cancel_session_content_search", requestId }).catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const res = await getSessionTransport().send({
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
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  },

  async getMessages(providerId: string, sourcePath: string): Promise<SessionMessage[]> {
    const res = await getSessionTransport().send({ type: "get_session_messages", providerId, sourcePath });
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
  ): Promise<BlockContent> {
    const res = await getSessionTransport().send({
      type: "get_session_block_content",
      providerId,
      sourcePath,
      contentRef,
      offset: page.offset,
      limit: page.limit,
    });
    if (res.type !== "block_content") throw new Error("Unexpected get_session_block_content response");
    return res.content;
  },

  async getImage(providerId: string, sourcePath: string, image: ImageRef): Promise<ArrayBuffer> {
    const res = await getSessionTransport().send({ type: "get_session_image", providerId, sourcePath, image });
    if (res.type !== "image") throw new Error("Unexpected get_session_image response");
    return decodeBase64ToArrayBuffer(res.data);
  },

  // <FILEBOX_SPECIFIC_CODE>
  // 
  // </FILEBOX_SPECIFIC_CODE>
  // Read-only refusal stub for existing batch-delete handler (returns per-item failure, never touches disk).
  async deleteMany(items: Array<{ providerId: string; sessionId: string; sourcePath: string }>) {
    return items.map((item) => ({
      providerId: item.providerId,
      sessionId: item.sessionId,
      sourcePath: item.sourcePath,
      success: false,
      error: "Session deletion is disabled in filebox (read-only mode).",
    }));
  },
  // <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

  async exportMarkdown(defaultName: string, content: string): Promise<string | null> {
    const res = await getSessionTransport().send({ type: "export_session_markdown", defaultName, content });
    if (res.type !== "markdown_export") throw new Error("Unexpected export_session_markdown response");
    downloadMarkdown(res.result.fileName, res.result.content);
    return res.result.fileName;
  },

  async getSettings(): Promise<SessionManagerSettings> {
    const res = await getSessionTransport().send({ type: "get_settings" });
    if (res.type !== "settings") throw new Error("Unexpected get_settings response");
    return res.settings;
  },

  async updateSettings(settings: SessionManagerSettingsUpdate): Promise<SessionManagerSettings> {
    const res = await getSessionTransport().send({ type: "update_settings", settings });
    if (res.type !== "settings") throw new Error("Unexpected update_settings response");
    return res.settings;
  },

  async getPiSessionDiscovery(): Promise<PiSessionDiscovery> {
    const res = await getSessionTransport().send({ type: "get_pi_session_discovery" });
    if (res.type !== "pi_session_discovery") throw new Error("Unexpected get_pi_session_discovery response");
    return res.discovery;
  },
};
