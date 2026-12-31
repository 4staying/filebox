// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); session list query, settings query and read-only delete mutation.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useMutation, useQuery } from "../queryRuntime";
import { sessionsApi } from "../api/sessions";
import { toast } from "./toast";
import { extractErrorMessage } from "./errors";
export { useSettingsQuery } from "./useSettings";
export const piKeys = { sessionDiscovery: ["sessionManager", "piSessionDiscovery"] as const };

export function useSessionsQuery() {
  return useQuery({
    queryKey: ["sessions"],
    queryFn: () => sessionsApi.list(),
    staleTime: 15_000,
  });
}

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted useDeleteSessionMutation backend invocation. Filebox session browsing is read-only.
export function useDeleteSessionMutation() {
  return useMutation<unknown, { providerId: string; sessionId: string; sourcePath: string }>({
    mutationFn: async () => {
      throw new Error("Session deletion is disabled in filebox (read-only mode).");
    },
    onError: (error) => {
      toast.error(extractErrorMessage(error) || "Session deletion is disabled.");
    },
  });
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
