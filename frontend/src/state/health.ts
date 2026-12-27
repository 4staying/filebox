import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { currentSession, workspaceScopes } from './sessionScope';
import * as api from '../api/client';
import { syncAgentOnlineStatus } from './agentReconnect';

export function useHealth(enabled: boolean, intervalMs = 5000) {
  const [health, setHealth] = useState<api.HealthResponse | null>(null);
  const [agents, setAgents] = useState<api.AgentInfo[]>([]);
  const [confirmedAgents, setConfirmedAgents] = useState<api.AgentInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const refreshControllerRef = useRef<AbortController | null>(null);
  const dirty = useRef(false);
  const suppressedSince = useRef<number | null>(null);
  // Each enabled period has its own owner. Callers can retain refresh
  // across awaits, unmounts, logout and even another login.
  const owner = useMemo(() => enabled ? { session: currentSession() } : null, [enabled]);
  const active = useRef<typeof owner>(null);
  useLayoutEffect(() => {
    active.current = owner;
    return () => {
      active.current = null;
      suppressedSince.current = null;
      dirty.current = false;
      refreshControllerRef.current?.abort();
      refreshControllerRef.current = null;
    };
  }, [owner]);
  const prevAgentIdsRef = useRef<string>('');
  const prevHealthRef = useRef<string>('');

  const readSnapshot = useCallback(async function read(invalidate: boolean): Promise<void> {
    if (!owner || owner !== active.current || owner.session.aborted) return;
    if (refreshControllerRef.current) {
      // Ordinary polls share this read. SSE changes require a newer snapshot.
      if (invalidate) dirty.current = true;
      return;
    }
    dirty.current = false;
    const controller = new AbortController();
    // Discard the first superseded snapshot. If every read overlaps an
    // invalidation, publish serial intermediate results at bounded intervals.
    // The trailing read always runs and only clean snapshots reconcile jobs.
    const canPublish = () => {
      if (active.current !== owner || owner.session.aborted || controller.signal.aborted) return false;
      if (dirty.current) {
        suppressedSince.current ??= Date.now();
        if (Date.now() - suppressedSince.current < 1000) return false;
      }
      suppressedSince.current = null;
      return true;
    };
    refreshControllerRef.current = controller;
    try {
      const [healthData, agentData] = await Promise.all([
        api.getHealth(controller.signal),
        api.getAgents(controller.signal),
      ]);
      if (!canPublish()) return;
      // Only update state if data actually changed to prevent unnecessary re-renders
      const agentKey = JSON.stringify(agentData);
      if (agentKey !== prevAgentIdsRef.current) {
        prevAgentIdsRef.current = agentKey;
        syncAgentOnlineStatus(agentData);
        setAgents(agentData);
      }
      if (!dirty.current) {
        setConfirmedAgents(previous => JSON.stringify(previous) === agentKey &&
          workspaceScopes.get(previous) === workspaceScopes.get(agentData) ? previous : agentData);
      }
      const healthKey = JSON.stringify(healthData);
      if (healthKey !== prevHealthRef.current) {
        prevHealthRef.current = healthKey;
        setHealth(healthData);
      }
      setError(null);
    } catch (error) {
      if (canPublish()) setError((error as api.ApiError)?.message || 'Failed to fetch health');
      controller.abort(); // Stop the unfinished half of Promise.all on failure.
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null;
        if (dirty.current) void read(false);
      }
    }
  }, [owner]);

  const poll = useCallback(() => readSnapshot(false), [readSnapshot]);
  const invalidate = useCallback(() => readSnapshot(true), [readSnapshot]);

  useEffect(() => {
    if (!enabled) {
      // Clear any existing interval when disabled
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      syncAgentOnlineStatus([]);
      prevAgentIdsRef.current = '';
      prevHealthRef.current = '';
      setAgents([]);
      setConfirmedAgents([]);
      setHealth(null);
      setError(null);
      return;
    }

    // Immediate fetch when enabled
    poll();

    // Start polling
    intervalRef.current = setInterval(() => void poll(), intervalMs);

    // Refresh promptly when returning from mobile background / bfcache / offline.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void poll();
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void poll();
      }
    };
    const onOnline = () => {
      void poll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [enabled, poll, intervalMs]);

  return { health, agents, confirmedAgents, error, poll, invalidate };
}
