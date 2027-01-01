// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Transport interface, HTTP JSON implementation and React provider.
// Filebox custom module (no Tauri, no third-party client).
// <FILEBOX_SPECIFIC_CODE>
import { createContext, createElement, useContext, useMemo } from "react";
import { LocalQueryClient, QueryContext } from "../queryRuntime";
import type { SessionIndexStatus, TranscriptChunk } from "../types";
import type { SessionManagerRequest, SessionManagerResponse } from "./protocol";

export interface SessionManagerTransport {
  handlesDownload?: boolean;
  pagedOnly?: boolean;
  /** Agent advertises the async scan scheduler, catalog mirror and scan-task protocol. */
  supportsScanTasks?: boolean;
  send(request: SessionManagerRequest, signal?: AbortSignal): Promise<SessionManagerResponse>;
  streamMessages?(
    params: { providerId: string; sourcePath: string },
    onChunk: (chunk: TranscriptChunk) => void,
    signal?: AbortSignal
  ): Promise<void>;
  subscribeIndexStatus?(listener: (status: SessionIndexStatus) => void): () => void;
}

export const DEFAULT_SESSION_MANAGER_ENDPOINT = "/api/session-manager";

export function createHttpSessionTransport(baseUrl: string = DEFAULT_SESSION_MANAGER_ENDPOINT): SessionManagerTransport {
  const send = async (request: SessionManagerRequest, signal?: AbortSignal): Promise<SessionManagerResponse> => {
    const response = await fetch(baseUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    if (!response.ok) {
      throw new Error("Session manager request failed (HTTP " + response.status + ")");
    }
    const body = (await response.json()) as SessionManagerResponse;
    if (body.type === "error") throw new Error(body.message);
    return body;
  };
  return { send };
}

let activeTransport: SessionManagerTransport = createHttpSessionTransport();

export function setSessionManagerTransport(transport: SessionManagerTransport): void {
  activeTransport = transport;
}

export function getSessionTransport(): SessionManagerTransport {
  return activeTransport;
}

const TransportContext = createContext<SessionManagerTransport | null>(null);

export function SessionManagerTransportProvider({ transport, children }: {
  transport: SessionManagerTransport;
  children: React.ReactNode;
}) {
  // Scope query state and request routing to this Agent, even when a
  // previous tree still has a pending mutation or abort callback.
  const client = useMemo(() => new LocalQueryClient(), [transport]);
  return createElement(TransportContext.Provider, { value: transport },
    createElement(QueryContext.Provider, { value: client }, children));
}

export function useSessionTransport(): SessionManagerTransport {
  return useContext(TransportContext) ?? getSessionTransport();
}

export function decodeBase64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
// </FILEBOX_SPECIFIC_CODE>
