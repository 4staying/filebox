// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); session list and settings queries.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
import { useQuery } from "../queryRuntime";
import { useSessionsApi } from "../api/sessions";
export { useSettingsQuery } from "./useSettings";
export const piKeys = { sessionDiscovery: ["sessionManager", "piSessionDiscovery"] as const };

export function useSessionsQuery() {
  const sessionsApi = useSessionsApi();
  return useQuery({
    queryKey: ["sessions"],
    queryFn: ({ signal }) => sessionsApi.list(signal),
    staleTime: 15_000,
  });
}

// Deleted useDeleteSessionMutation and its local refusal stub (read-only filebox).
// </FILEBOX_SPECIFIC_CODE>
