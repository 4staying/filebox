// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070).
// <FILEBOX_SPECIFIC_CODE>
// Filebox-only responsive layout. Measure the space left by the workspace
// sidebar once per page, without notifying every row on each pixel of resize.
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { observeElementRect } from "../virtualizer";

export const CompactSessions = createContext(false);
export const useCompactSessions = () => useContext(CompactSessions);

export function useSessionLayout() {
  const pageRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => observeElementRect({ scrollElement: pageRef.current }, ({ width }) => {
    // A docked 260px outline must leave room for at least 460px of reader.
    if (width > 0) setCompact(width < 720);
  }), []);
  return { pageRef, compact };
}
// </FILEBOX_SPECIFIC_CODE>
