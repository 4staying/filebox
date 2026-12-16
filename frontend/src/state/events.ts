import { useEffect, useEffectEvent } from 'react';
import { eventsAccessUrl } from '../api/client';
import { markAgentConnected, markAgentDisconnected } from './agentReconnect';

export interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

// Every named EventSource event must be registered explicitly. Use the same
// set for registration and for deciding when the app needs a fresh snapshot.
export const HEALTH_EVENTS: ReadonlySet<string> = new Set([
  'agent_connected', 'agent_disconnected', 'resources_updated',
  'collections_updated', 'forwards_updated', 'sync_required',
]);

type Listener = (event: SseEvent) => void;

/** Remint a bit before the Hub's 30m events token TTL so SSE never 403s mid-tab. */
const EVENTS_TOKEN_REFRESH_MARGIN_MS = 60_000;
const EVENTS_TOKEN_REUSE_FAILURES = 2;
/** After sleeping this long in mobile background, TCP sockets are often half-open. */
const BACKGROUND_SUSPEND_RECONNECT_MS = 45_000;

class SseManager {
  private source: EventSource | null = null;
  private connectPromise: Promise<void> | null = null;
  private access: { url: string; expiresAt: number } | null = null;
  private listeners = new Set<Listener>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private connectGeneration = 0;
  private reconnectAttempt = 0;
  private mint: AbortController | null = null;
  private hiddenAt: number | null = null;

  private resumeBound = false;

  private handleResume = (event?: Event) => {
    if (document.visibilityState === 'hidden') {
      if (this.hiddenAt === null) this.hiddenAt = Date.now();
      return;
    }
    const sleptMs = this.hiddenAt !== null ? Date.now() - this.hiddenAt : 0;
    this.hiddenAt = null;
    if (this.listeners.size === 0) return;

    const tokenNearExpiry =
      !this.access || this.access.expiresAt - Date.now() <= EVENTS_TOKEN_REFRESH_MARGIN_MS;
    const isNetworkOrBfcacheWake =
      event?.type === 'online' || (event?.type === 'pageshow' && (event as PageTransitionEvent).persisted);
    const shouldForceReopen =
      isNetworkOrBfcacheWake || tokenNearExpiry || sleptMs >= BACKGROUND_SUSPEND_RECONNECT_MS;

    const closedState =
      typeof EventSource !== 'undefined' && typeof EventSource.CLOSED === 'number'
        ? EventSource.CLOSED
        : 2;
    if (this.source && (this.source.readyState === closedState || shouldForceReopen)) {
      this.source.close();
      this.source = null;
      this.clearRefreshTimer();
    }
    if (tokenNearExpiry) {
      this.access = null;
    }
    if (!this.source) {
      this.reconnectAttempt = 0;
      void this.ensureConnected();
    }
  };

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    if (!this.resumeBound && typeof document !== 'undefined' && typeof window !== 'undefined') {
      this.resumeBound = true;
      document.addEventListener('visibilitychange', this.handleResume);
      window.addEventListener('pageshow', this.handleResume);
      window.addEventListener('online', this.handleResume);
    }
    if (!this.source) {
      void this.ensureConnected();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.disconnect();
      }
    };
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearRefreshTimer() {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private scheduleReconnect(generation: number) {
    if (generation !== this.connectGeneration || this.listeners.size === 0) {
      return;
    }
    this.clearReconnectTimer();
    const base = Math.min(30_000, 1_000 * (2 ** Math.min(this.reconnectAttempt, 5)));
    const delay = base + Math.floor(Math.random() * Math.max(1, base / 2));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      void this.ensureConnected();
    }, delay);
  }

  /** Close and remint before the access token expires (Hub default 30m). */
  private scheduleProactiveRefresh(generation: number, expiresInSec: number) {
    this.clearRefreshTimer();
    const delayMs = Math.max(
      5_000,
      expiresInSec * 1000 - EVENTS_TOKEN_REFRESH_MARGIN_MS,
    );
    this.refreshTimer = setTimeout(() => {
      if (generation !== this.connectGeneration || this.listeners.size === 0) {
        return;
      }
      if (this.source) {
        this.source.close();
        this.source = null;
      }
      this.access = null;
      void this.ensureConnected();
    }, delayMs);
  }

  private async ensureConnected() {
    if (this.source || this.connectPromise) return;
    const pending = this.connect();
    this.connectPromise = pending;
    try {
      await pending;
    } finally {
      if (this.connectPromise === pending) this.connectPromise = null;
    }
  }

  private async connect() {
    if (this.source || this.listeners.size === 0) return;
    this.clearReconnectTimer();
    this.clearRefreshTimer();

    const generation = ++this.connectGeneration;
    let url: string;
    let expiresInSec: number;
    const now = Date.now();
    if (this.access && this.access.expiresAt - now > EVENTS_TOKEN_REFRESH_MARGIN_MS) {
      url = this.access.url;
      expiresInSec = Math.max(1, Math.floor((this.access.expiresAt - now) / 1000));
    } else {
      try {
        // EventSource cannot set X-CSRF-Token; mint one bearer and reuse it
        // across transient network reconnects until it nears expiry.
        this.mint = new AbortController();
        const minted = await eventsAccessUrl(this.mint.signal);
        if (generation !== this.connectGeneration || this.listeners.size === 0) return;
        url = minted.url;
        expiresInSec = minted.expiresInSec;
        this.access = {
          url,
          expiresAt: Date.now() + expiresInSec * 1000,
        };
      } catch {
        // Same generation/listener gates as the success path — otherwise a mint
        // that fails after logout / last-subscriber-gone keeps hammering forever.
        this.scheduleReconnect(generation);
        return;
      } finally {
        if (generation === this.connectGeneration) this.mint = null;
      }
    }
    if (generation !== this.connectGeneration || this.listeners.size === 0) {
      return;
    }

    let es: EventSource;
    try {
      es = new EventSource(url);
    } catch {
      this.access = null;
      this.scheduleReconnect(generation);
      return;
    }
    this.source = es;
    this.scheduleProactiveRefresh(generation, expiresInSec);
    let opened = false;
    let lastId = 0;
    es.onopen = () => {
      if (opened) return;
      opened = true;
      if (generation !== this.connectGeneration || this.source !== es) return;
      this.reconnectAttempt = 0;
      // Reads can finish before the first handshake as well as during
      // reconnects. Every stream establishes its own synchronization point.
      this.dispatch('sync_required', '{}');
    };

    es.onmessage = (e) => {
      if (this.source !== es) return;
      this.dispatch(e.type || 'message', e.data);
    };

    for (const event of [...HEALTH_EVENTS, 'temp_updated', 'progress']) {
      es.addEventListener(event, (message: MessageEvent<string>) => {
        if (this.source !== es) return;
        const id = Number(message.lastEventId);
        if (Number.isSafeInteger(id) && id > 0) {
          if (lastId && id > lastId + 1 && event !== 'sync_required') this.dispatch('sync_required', '{}');
          lastId = id;
        }
        this.dispatch(event, message.data);
      });
    }

    es.onerror = () => {
      if (this.source !== es) return;
      es.close();
      this.source = null;
      this.clearRefreshTimer();
      // A network error does not invalidate the bearer. Reuse it with bounded
      // exponential backoff first. After repeated failures, remint so a Hub
      // restart (which clears in-memory tokens) cannot strand SSE until TTL.
      if (this.reconnectAttempt >= EVENTS_TOKEN_REUSE_FAILURES) {
        this.access = null;
      }
      this.scheduleReconnect(generation);
    };
  }

  private dispatch(event: string, rawData: string) {
    try {
      const data = JSON.parse(rawData);
      if (event === 'agent_connected' && typeof data.agent_id === 'string') {
        markAgentConnected(data.agent_id);
      }
      if (event === 'agent_disconnected' && typeof data.agent_id === 'string') {
        markAgentDisconnected(data.agent_id);
      }
      const evt: SseEvent = { event, data };
      for (const listener of this.listeners) {
        try {
          listener(evt);
        } catch (error) {
          // One broken panel must not prevent the others from recovering.
          console.error('SSE listener failed', event, error);
        }
      }
    } catch {
      // ignore
    }
  }

  private disconnect() {
    this.connectGeneration += 1;
    this.clearReconnectTimer();
    this.clearRefreshTimer();
    if (this.resumeBound && typeof document !== 'undefined' && typeof window !== 'undefined') {
      this.resumeBound = false;
      document.removeEventListener('visibilitychange', this.handleResume);
      window.removeEventListener('pageshow', this.handleResume);
      window.removeEventListener('online', this.handleResume);
    }
    if (this.source) {
      this.source.close();
      this.source = null;
    }
    this.access = null;
    this.connectPromise = null;
    this.reconnectAttempt = 0;
    this.mint?.abort();
    this.mint = null;
    this.hiddenAt = null;
  }
}

const manager = new SseManager();

export function useSse(listener: Listener, enabled = true) {
  // Call the latest committed handler without reconnecting when its inputs change.
  const onEvent = useEffectEvent(listener);
  useEffect(() => {
    if (!enabled) return;
    return manager.subscribe(event => onEvent(event));
  }, [enabled]);
}
