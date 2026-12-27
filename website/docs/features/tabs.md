# Multi-tab preview

Keep a report open on the right while you check figures and tables on the left. You can also compare two pages of the same PDF. Each pane has its own selected tab, and each tab remembers its own reading position.

![Two Markdown reports in the expanded preview workspace, with separate tab strips and toolbars](/screenshots/14f-preview-split.png)

## Compare two files

1. On desktop, open a file in [Files](/features/browse), [Explorer](/features/explorer), or [Collections](/features/collections). These views share one workspace for the current Agent.
2. With the preview open, drag a second file from the list or tree onto the **right half of the document area**. Release when the area lights up. You can also choose **Open in other pane** from the file's row menu. Drop on the left to open a file there. Once both panes are visible, the divider marks the boundary between drop areas.
3. If both files are open before you split the workspace, drag a tab onto the left or right half of the document area to place it on that side. You can also select the tab and click the split icon in the preview toolbar, or right-click it and choose **Move to other pane**.

With just one tab open, click the split icon in the preview toolbar or drag the **file path** in the header onto the right half of the document area. This opens a second view of the same file. With several tabs open, use **Tab actions → Copy to other pane** to make a second view. Both views share the file read. Supported viewers start at the current reading position. For example, leave a PDF on page 5 and scroll the other view to page 37. The remote file stays untouched.

### Move tabs and swap panes

- If a pane has just one tab, drag it onto the other pane's document to swap sides. When each pane has one tab, you can also drop one tab onto the other.
- Drop a tab on empty space in the other tab strip to move it there. Moving the last tab merges the panes.
- If a pane has several tabs, you can also move one by dropping it onto the other pane's document.

### Resize or hide a pane

- Filebox narrows or temporarily hides the file list if it needs room for two panes. Choose **Restore split view** to bring back a hidden list.
- Drag the divider between previews to resize the panes. Double-click it to return to equal widths. Click inside a pane to focus it before opening another file.
- Click the split icon in the pane you want to keep visible. Filebox keeps the other pane's tabs, selection and divider position. Click it again to show both panes. You can also toggle **Side-by-side previews** under **Tab actions → Preview options**.

## Open and find tabs

- A single file has a compact header. The tab strip appears when you open a second tab. Click another file to append a tab in the focused pane. If the file is already open, Filebox selects its existing tab, preferring the focused pane.
- Choose **Open in background** from a file's row menu to queue a tab without switching to it. Filebox waits until you select it to load the preview. If the workspace was hidden, choose **Show previews** to bring it back.
- On a [workspace search](/features/search) result, **Open in preview pane** selects the file. For a content match in the code viewer, Filebox jumps to the line and briefly highlights it. Selecting another match moves the cursor in the same view.
- Same-name tabs show enough of the parent path to tell them apart. Hover over a tab for the root and full path. The strip scrolls horizontally.
- The **number and arrow** at the end of the strip opens **Open previews**. Filter by filename, folder or root. The list covers both panes, including the pane temporarily hidden on a narrow screen.

Click the path below the strip to locate the containing folder. Each pane's **Refresh preview**, **Add to collection**, **Copy file address** and **Download** controls target that pane's file. Refreshing a file shown in both panes updates both views when the new content is ready.

## Keep or close a tab

Ordinary tabs remember [reading positions](/features/preview) too. **Pin tab** protects a file from replacement, bulk close and the preview's `Esc` shortcut. It also gives the tab priority when Filebox frees memory. A pin does not guarantee a live viewer.

| Goal | Action |
| --- | --- |
| Browse quickly without accumulating tabs | Turn on **Tab actions → Preview options → Temporary previews**. Each pane can reuse one italicized temporary tab. The option starts off. |
| Keep a temporary file open | Double-click its tab, choose **Keep open**, or pin it. |
| Reorder tabs | Drag a short distance left or right to swap with a neighbor. The tab follows the pointer as other tabs slide aside. Release to keep the new order. Hold near an edge to scroll. Drag back to the starting point or press `Esc` to cancel. You can also choose **Move left** or **Move right**. |
| Close one tab, including a pinned one | Use its close button, middle-click it, or choose **Close tab**. The nearest remaining tab becomes active, preferring the right one on a tie. |
| Close several tabs | Right-click a tab and choose **Close other tabs**, **Close tabs to the left**, **Close tabs to the right** or **Close unpinned tabs**. These commands skip pins and affect only that pane. |
| Undo a close | Choose **Reopen closed tab** from the menu or the file view after closing the last tab. Filebox keeps up to 20 recently closed, non-temporary tabs per Agent in memory, including their reading positions. |

## Narrow screens and Back

On a phone the focused pane fills the screen. The three-dot menu gives you tab actions without dragging. Use the numbered list to reach the other pane. If side-by-side viewing is enabled, widening the window restores both panes with their tab order and selections intact.

![Tab actions in a narrow preview with the Back button and three open tabs](/screenshots/14g-preview-narrow.png)

**Hide previews** returns to browsing. On mobile, the toolbar **Back** button and system Back dismiss an open popup first, then hide the preview. Choose **Show previews** to return. These actions keep your tabs. Filebox can release inactive viewers and restore supported reading positions when you return. Filebox can keep up to three inactive HTML, notebook, pinned PDF or pinned Office viewers running across both panes on desktop, or one on a narrow screen. If an HTML or notebook session is released, its internal scroll position may reset.

## Keyboard controls

| Focus | Keys and action |
| --- | --- |
| Tab strip | `←` / `→`, `Home` and `End` move focus. `Enter` or `Space` selects the tab. `Shift+F10` opens its menu. |
| Open previews | Type to filter. `↑` / `↓` moves through results. `Enter` opens a tab and `Esc` closes the list. |
| Divider between previews | `←` / `→` adjusts the split. Hold `Shift` for smaller steps or press `Enter` to reset. |
| Files | With the file's folder visible, `←` / `→` steps through eligible files. An existing tab is selected first. Otherwise the new file replaces the current ordinary tab. From a pin, browsing uses a separate temporary tab. |
| Collections on desktop | `←` / `→` follows collection order and opens or selects the next eligible file. |
| Preview workspace | `Esc` dismisses a menu or search window before closing an unpinned active tab. Text fields and viewers such as the code editor handle their own keys. |

## Resume after switching Agents or reloading

Each Agent has a separate workspace on the current page. Switching back restores its layout and reading positions. Filebox discards the previous Agent's live file data on switch. Disabling, removing or remapping a root invalidates its tabs and closed-tab history. Signing out clears the workspace.

**Restore after reload** is off by default. Enable it under **Tab actions → Preview options** to resume in the same browser tab during the same login. The option requires a Hub that can verify the login across reloads. Filebox checks the roots again and initially loads only the visible files.

The saved record contains the layout, root-relative paths, pins, compact reading positions and identifiers for validating the login and root mappings. It excludes file contents, temporary tabs, closed-tab history, search terms, selections and sandbox tokens. **Clear saved previews** removes these records and turns off restoration. Your currently open files and directory preferences stay in place.
