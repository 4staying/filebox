// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); settings hook backed by filebox session_manager settings storage.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useCallback } from "react";
import { useQuery, useQueryClient } from "../queryRuntime";
import { sessionsApi } from "../api/sessions";

export interface SessionSettingsShape {
  sessionContentSearchEnabled: boolean;
}

const SETTINGS_KEY = ["sessionManagerSettings"] as const;

export function useSettingsQuery() {
  return useQuery<SessionSettingsShape>({
    queryKey: SETTINGS_KEY,
    queryFn: () => sessionsApi.getSettings(),
    staleTime: 30_000,
  });
}

export function useSettings(_options?: { loadDirectories?: boolean; loadMetadata?: boolean }) {
  const queryClient = useQueryClient();
  const updateSettings = useCallback((updates: Partial<SessionSettingsShape>) => {
    queryClient.setQueryData<SessionSettingsShape>(SETTINGS_KEY, (prev) => ({
      sessionContentSearchEnabled: updates.sessionContentSearchEnabled ?? prev?.sessionContentSearchEnabled ?? false,
    }));
  }, [queryClient]);

  const autoSaveSettings = useCallback(async (updates: Partial<SessionSettingsShape>): Promise<boolean> => {
    await sessionsApi.updateSettings({
      sessionContentSearchEnabled: updates.sessionContentSearchEnabled,
    });
    void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
    return true;
  }, [queryClient]);

  return { updateSettings, autoSaveSettings };
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
