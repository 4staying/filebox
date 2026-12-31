// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); session usage summary placeholder (cc-switch usage DB not ported).
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
export interface SessionUsageSummaryData {
  totalRequests: number;
  totalCost?: number | null;
  totalInputTokens?: number | null;
  totalOutputTokens?: number | null;
  totalCacheCreationTokens?: number | null;
  totalCacheReadTokens?: number | null;
  realTotalTokens?: number | null;
}

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted useSessionUsageSummary query against cc-switch's proxy usage SQLite database.
// Per-message token/cost metadata in the transcript itself still renders normally.
export function useSessionUsageSummary(_providerId?: string, _sessionId?: string) {
  return { data: undefined as SessionUsageSummaryData | undefined, isLoading: false };
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
