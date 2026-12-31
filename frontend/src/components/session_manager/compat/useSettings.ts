// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); settings hook backed by filebox session_manager settings storage.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
import { useCallback } from "react";
import { useQuery, useQueryClient } from "../queryRuntime";
import { useSessionsApi } from "../api/sessions";

export interface SessionSettingsShape {
  sessionContentSearchEnabled: boolean;
}

const SETTINGS_KEY = ["sessionManagerSettings"] as const;

export function useSettingsQuery() {
  const sessionsApi = useSessionsApi();
  return useQuery<SessionSettingsShape>({
    queryKey: SETTINGS_KEY,
    queryFn: ({ signal }) => sessionsApi.getSettings(signal),
    staleTime: 30_000,
  });
}

export function useSettings(_options?: { loadDirectories?: boolean; loadMetadata?: boolean }) {
  const queryClient = useQueryClient();
  const sessionsApi = useSessionsApi();
  const autoSaveSettings = useCallback(async (updates: Partial<SessionSettingsShape>): Promise<boolean> => {
    const saved = await sessionsApi.updateSettings(updates);
    // A slower GET issued before this save must not roll back the toggle.
    queryClient.getOrCreate(SETTINGS_KEY).controller?.abort();
    queryClient.setQueryData(SETTINGS_KEY, saved);
    return true;
  }, [queryClient, sessionsApi]);

  return { autoSaveSettings };
}
// </FILEBOX_SPECIFIC_CODE>
