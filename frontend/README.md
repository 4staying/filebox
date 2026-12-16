# filebox Frontend

Read-only remote file browser UI built with React 19, TypeScript, and Vite 8. Served by the Hub from `frontend/dist` in production; Vite proxies `/api` and `/ws` to `http://localhost:3000` in development.

For hard rules and cross-stack invariants, see root [`CLAUDE.md`](../CLAUDE.md).

## Core Focus & Features

- **Fluid file browsing** — virtualized list (`react-window`), `ExplorerView` tree, address bar, glob/regex + date filters, pinned folders, and persisted browse position with ancestor fallback. `FileBrowser` and `ExplorerView` stay mounted across view switches (`filesViewHidden`) to avoid virtual-list reflow.
- **Fast multi-tab previews** — `PreviewWorkspace` + `usePreviewTabs` (desktop multi-tab / mobile single-tab), memoized `PreviewPane` (prevents splitter-drag stutter), `PreviewErrorBoundary`, and pin keep-alive (`previewKeepAlive`: offscreen `opacity: 0` + `inert` park for HTML/PDF/Office; unmount + `ViewerStateRegistry` restore for Monaco/Markdown/Image/CSV).
- **Rich lazy viewers** — `TextPreview` (read-only Monaco, Quarto/RMarkdown highlighting), `MarkdownPreview` (sanitized HTML + local KaTeX), `PdfPreview` (`react-pdf` + bundled worker), `HtmlPreview` (sandboxed preview sessions + `.ipynb` notebooks), `CsvPreview`, `ImagePreview` (downscale cap, zoom/pan/rotate), `OfficePreview` (LibreOffice PDF/CSV).
- **Workspace Search** — floating draggable/resizable window (desktop) or bottom sheet (mobile) staying mounted when closed so long scans survive navigation.
- **Virtual Collections, Transfer, Ports, System & Audit** — `CollectionsView` (shares `FileEntryList` / `WorkspaceSplit`), `TempTransferView` (drag-drop & clipboard paste), `PortsView`, `SystemStats`, `AgentSettings`, `LoginAudit`.

## Extending the app

[`App.tsx`](src/App.tsx) composes the session, navigation, layout and dialogs. Keep feature-specific state in the smallest component that stays mounted for its required lifetime.

| Change | Where to start | Behavior to preserve |
| --- | --- | --- |
| Add an agent view | [`app/views.ts`](src/app/views.ts) and [`WorkspaceContent.tsx`](src/app/WorkspaceContent.tsx) | The sidebar entries define the view union. The exhaustive switch catches missing cases. Add a preview-capable view to `supportsPreview` and provide its desktop preview host. |
| Add a navigation action | [`useWorkspaceNavigation.ts`](src/app/useWorkspaceNavigation.ts) | Coordinate actions across views here. [`useWorkspaceSelection`](src/app/useWorkspaceSelection.ts) owns the agent and view. Revealing a folder respects Explorer mode. Pins always target Files. |
| Change directory restore | [`useBrowsePosition.ts`](src/app/useBrowsePosition.ts) and [`navPersistence.ts`](src/state/navPersistence.ts) | Keep storage keys compatible. Automatic root fallback is temporary. Only user navigation changes the preferred root. Abort outdated restore probes. |
| Add a preview source | [`useWorkspacePreview.ts`](src/app/useWorkspacePreview.ts) | Route file selection through `openFile` so all sources share desktop tab reuse, mobile replacement and root pruning. |
| Add a dialog or shortcut | [`App.tsx`](src/App.tsx) and [`usePreviewKeys.ts`](src/app/usePreviewKeys.ts) | The mobile Back list is ordered topmost first. Its length controls the history guard. Keep Escape handling consistent with the dialog's own capture handlers. |
| Handle a Hub event | [`state/events.ts`](src/state/events.ts) | Register named events explicitly. Add snapshot invalidations to `HEALTH_EVENTS`. Subscribe to feature events with `useSse` in the feature that consumes them. All subscribers share one connection. |

Components consume the explicit interfaces in [`navigation.ts`](src/app/navigation.ts) and [`previewTabs.ts`](src/state/previewTabs.ts). Keep hook return types and internal setters private to the implementation. Run `npm run lint:boundaries` to check workspace dependencies and filesystem access. CI runs this check for frontend pull requests.

Files and Explorer keep the same React parents on desktop and mobile. Persist the desktop tree preference separately from the mobile drawer. Hide inactive lists off-flow so they retain measurements. Only the visible panel may host a desktop preview. [`PreviewWorkspace`](src/components/PreviewWorkspace.tsx) owns pinned iframe parking separately.

### Requests and recovery

- Use [`listDirectory` and `statPath`](src/api/filesystem.ts) for workspace reads. The Hub can return an Agent error inside HTTP 200. Failed reads reject. Only a missing stat or a recognized missing-path error permits ancestor fallback. Keep the original location on overload or access failure.
- For a replaceable intent such as a preview click, call [`useLatestRequest`](src/hooks/useLatestRequest.ts). Check the returned signal after each await. An agent ID alone cannot distinguish successive visits to the same agent.
- [`WorkspaceSearch`](src/components/WorkspaceSearch.tsx) owns the form and [`useSearchTask`](src/hooks/useSearchTask.ts) owns cancellation, progress and results. Key the workspace by agent. Keep it above the desktop and mobile shells so resizing and closing the panel preserve the scan.
- Sign-in, sign-out and explicit session renewal share a serial queue. Web Locks extend it to same-origin tabs when supported. The Hub hints that renewal is due on the Agent poll. Only the session endpoints can write authentication cookies. An ordinary ID renewal preserves the CSRF token. A different CSRF cookie ends the old workspace. Storage events carry a wake-up signal only. Never replay mutations under a new login.
- [Session lifetimes](src/state/sessionScope.ts) change at sign-in, logout and expiry. An old response cannot invalidate a newer login. [Root identity](src/state/rootIdentity.ts) includes the physical mapping for outstanding reads, previews and metadata. Keep navigation preferences keyed by logical name.
- The first SSE connection, a reconnect or a gap in event IDs can all hide changes. Each triggers a local sync. Use `poll()` for ordinary reads and `invalidate()` after successful changes. Invalidations coalesce into one trailing read. During continuous churn intermediate snapshots can update the UI, while only confirmed snapshots reconcile queued jobs. Preserve the preferred Agent across partial fleet restarts. Directory recovery observes both SSE connection events and the Hub registration UUID. The Hub retains only 256 events.
- [Upload jobs](src/state/uploadQueue.ts) belong to the logged-in workspace. Uploads share a bounded queue in arrival order, skipping targets currently being cleaned, with a cap of 256 pending and running jobs and 512 total feedback rows. View changes preserve uploads and cleanup. Clean is disabled for a target with pending uploads. Files submitted during cleanup wait for its completion. Session or protocol failure stops all uploads. A stale target stops only its own jobs. Cancelling a destination aborts its active upload and removes waiting jobs for it. Changing the destination mapping or ending the session cancels outdated work. If the final write has begun, the Agent owns completion and reports its result. An interrupted client must check the original folder before retrying.
- [Temp listings](src/hooks/useTempListing.ts) use a [serial refresh queue](src/state/listingRefresh.ts) with a 40 ms batch window and one trailing read. Only published snapshots acknowledge change IDs. During sustained writes the next successful read after one second may publish an intermediate snapshot. Cleanup can partially succeed even on an error. Revoke the old row actions immediately and read again.
- Each Agent registration gets a fresh opaque `temp_target_id`. Capture it when queuing a job. Both upload and cleanup paths require this ID. Transfer sends the ID when listing and downloading, checks the returned listing identity, and the Hub validates every download chunk. The Hub rejects stale writes with HTTP 412 and unversioned clients with 428. Never retry those writes automatically. Reload old clients after upgrading the Hub. The new UI permits read-only Transfer on old Hubs and treats untyped events as possible deletions.
- Deploy the frontend, Hub and Agent together for full recovery behavior. The Agent scans temp listings afresh. The Hub reports completion even after an HTTP waiter disappears. Its listing watermark captures the stream UUID and last event sequence **before** dispatch. Only events covered by a published snapshot from the same Hub process can be skipped. Older Hubs without these fields fall back to batching and re-reading.

### Regression tests

`npm test` runs the component and API tests. They cover delayed responses, repeated agent visits, interrupted streams, sustained updates and cancellation. `npm run test:browser` starts an isolated Vite server on loopback and uses installed Chrome. The [browser tests](e2e/workspace.e2e.ts) mock Hub endpoints and exercise the real responsive panels. To use Playwright's Chromium instead, run `npx playwright install chromium` and `PLAYWRIGHT_CHANNEL=chromium npm run test:browser`. The pull request workflow runs the boundary checks, production build, unit tests and both browser suites.

The [live test](e2e/transfer.live.ts) starts an isolated dev Hub and Agent on loopback with disposable storage. Two browser contexts check upload notifications, an Agent restart, stale reads and writes, and recovery from a missed cleanup. A second tab with shared cookies checks logout propagation. Run these commands from this directory with Chrome installed.

```bash
npm run build
cargo build --locked -p filebox-hub -p filebox-agent
npm run test:live
```

Use the same Playwright channel setting for either browser suite. Run the suites in sequence because they share the Playwright output directory.

## Styling & Bundling Rules

- All design tokens live in `src/theme.ts` (no hardcoded colors). Inline styles only (no CSS modules, no Tailwind).
- Custom 16×16 SVG icons in `src/components/icons.tsx` — **no emojis**.
- **Aesthetics & compactness first**: keep buttons, inputs, and panels compact and refined on both desktop and mobile (do not inflate hit areas).
- Vite `manualChunks` splits only `react`, `markdown`, and `tiff`. **Never** add Monaco to `manualChunks` — keep it behind `TextPreview`'s `React.lazy()` import.

## Development & Build

```bash
npm install
npm run dev      # proxies /api and /ws to localhost:3000 (needs live Hub + Agent)
npm run build    # outputs to dist/ — Hub serves from disk, no Hub restart needed
npm test         # Vitest unit suite
```

For local bring-up and debugging traps, see [`docs/local-debugging.md`](../docs/local-debugging.md).
