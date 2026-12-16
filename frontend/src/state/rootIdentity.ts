import type { RootInfo } from '../api/client';

// Persistent preferences follow the logical name. In-flight work and caches
// must also match the physical mapping, independent of RTT and pin updates.
export function rootIdentity(agentId: string, roots: RootInfo[], name: string | null) {
  const root = roots.find(r => r.enabled && r.name === name);
  return JSON.stringify([agentId, name, root?.path_display ?? null]);
}

export function rootMappings(roots: RootInfo[]) {
  return JSON.stringify(roots.filter(r => r.enabled).map(r => [r.name, r.path_display])
    .sort(([a], [b]) => a.localeCompare(b)));
}
