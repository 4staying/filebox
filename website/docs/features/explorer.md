# Explorer tree

**Explorer** is tree-first: expand folders on the left, preview on the right. It shares the current Agent, root, and preview tabs with **Files** — handy for jumping around deep trees.

![Explorer](/screenshots/10-explorer.png)

![Explorer with expanded children](/screenshots/10b-explorer-expanded.png)

## How to use

1. Click **Explorer** in the sidebar.
2. Expand a root node (e.g. `demo`), then child folders.
3. Click a file: preview opens on the right (same tabs as Files).
4. Switch back to **Files** for list view; current location is preserved.

## Finding your place in long lists

The path bar shows the selected folder or the parent of the selected file. When the selection scrolls out of view, the bar follows the first fully visible row. Click a path segment to jump back to that folder. Scrolling alone leaves the Files location unchanged. The count beside a folder shows loaded entries. A `200+` count means another page is available.

- **Collapse** folds the last folder in the path bar without scrolling back to its row.
- **Collapse others** keeps only the folders on that path expanded.
- **Collapse all** folds the entire tree.

When you navigate in Files, Explorer follows the path one folder at a time and loads additional pages as needed. Switching views alone preserves manual folds. Visiting a different folder in Files and coming back reveals the path again.

Refresh keeps each listing visible until its replacement is ready. Click **Cancel** to stop locating a folder or refreshing a listing. Pages already loaded remain available.

Explorer keeps up to 64 folders open and caches up to 20,000 entries. It frees cached listings of closed folders first. When more space is needed, it favors folding the least recently used offscreen leaf folders and keeps the incoming path open. If that path alone exceeds the limit, continue in Files.

## vs Files

| | Files | Explorer |
|--|-------|----------|
| Primary interaction | Table list + breadcrumbs | Tree expand |
| Preview | Yes | Yes (shared tabs) |
| Best for | Scanning one wide level, sort/filter | Locating deep structure |

Next: [Preview](./preview) · [Search](./search)
