# filebox Frontend

Read-only remote file browser UI built with React 19, TypeScript, and Vite 8. Served by the Hub from `frontend/dist` in production; Vite proxies `/api` and `/ws` to `http://localhost:3000` in development.

For hard rules and cross-stack invariants, see root [`CLAUDE.md`](../CLAUDE.md).

## Core Focus & Features

- **Fluid file browsing** — virtualized list (`react-window`), `ExplorerView` tree, address bar, glob/regex + date filters, pinned folders, and persisted browse position with ancestor fallback. `FileBrowser` and `ExplorerView` stay mounted across view switches (`filesViewHidden`) to avoid virtual-list reflow.
- **Fast multi-tab previews** — `PreviewWorkspace` + `usePreviewTabs` (desktop multi-tab / mobile single-tab), memoized `PreviewPane` (prevents splitter-drag stutter), `PreviewErrorBoundary`, and pin keep-alive (`previewKeepAlive`: offscreen `opacity: 0` + `inert` park for HTML/PDF/Office; unmount + `ViewerStateRegistry` restore for Monaco/Markdown/Image/CSV).
- **Rich lazy viewers** — `TextPreview` (read-only Monaco, Quarto/RMarkdown highlighting), `MarkdownPreview` (sanitized HTML + local KaTeX), `PdfPreview` (`react-pdf` + bundled worker), `HtmlPreview` (sandboxed preview sessions + `.ipynb` notebooks), `CsvPreview`, `ImagePreview` (downscale cap, zoom/pan/rotate), `OfficePreview` (LibreOffice PDF/CSV).
- **Workspace Search** — floating draggable/resizable window (desktop) or bottom sheet (mobile) staying mounted when closed so long scans survive navigation.
- **Virtual Collections, Transfer, Ports, System & Audit** — `CollectionsView` (shares `FileEntryList` / `WorkspaceSplit`), `TempTransferView` (drag-drop & clipboard paste), `PortsView`, `SystemStats`, `AgentSettings`, `LoginAudit`.

## Styling & Bundling Rules

- All design tokens live in `src/theme.ts` (no hardcoded colors). Inline styles only (no CSS modules, no Tailwind).
- Custom 16×16 SVG icons in `src/components/icons.tsx` — **no emojis**.
- **Aesthetics & compactness first**: keep buttons, inputs, and panels compact and refined on both desktop and mobile (do not inflate hit areas).
- Vite `manualChunks` splits only `react`, `markdown`, and `tiff`. **Never** add Monaco to `manualChunks` — keep it behind `TextPreview`'s `React.lazy()` import.
- Dormant AI Agents files (`AiAgents*`, `useAiAgentAttention`, `aiAgent*`) are retained in-tree behind `AI_AGENTS_ENABLED = false` in `src/lib/features.ts`; do not expose them.

## Development & Build

```bash
npm install
npm run dev      # proxies /api and /ws to localhost:3000 (needs live Hub + Agent)
npm run build    # outputs to dist/ — Hub serves from disk, no Hub restart needed
npm test         # Vitest unit suite
```

For local bring-up and debugging traps, see [`docs/local-debugging.md`](../docs/local-debugging.md).
