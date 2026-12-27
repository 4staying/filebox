# Preview

Click a file to read it in Filebox. The preview is read-only. To compare files or open the same PDF at two different pages, use [multi-tab preview](/features/tabs). For supported formats, Filebox automatically remembers where you stopped in each tab.

## Loading and refreshing

Filebox can reuse recently read data when you switch tabs. It manages the cache within a memory limit, giving priority to files you read frequently or recently. Two views of the same PDF, image or text file can share a request. Closing one view leaves the other running. To limit reuse, turn off **Tab actions → Preview options → Cache inactive files**. Reading positions still work.

| What you see | What to do |
| --- | --- |
| A large-file warning | Choose **Load anyway** or download the file. Confirmation starts at 2 MiB for text, Markdown, CSV, TSV and HTML, or 15 MiB for images, PDF and notebooks. Some formats have additional limits below. |
| A slow load or a failed request | Check the progress, choose **Cancel** to stop waiting, or use **Retry** after a failure. A slow connection alone does not cancel a transfer. |
| The remote file has changed | Choose **Reload** when you're ready. To request a fresh copy at any time, click **Refresh preview** in the file header. |
| The Agent is offline | An already displayed copy may still be readable. Filebox checks visible files again when the Agent reconnects. A missing file or a loss of access removes the old content. |

Filebox checks for changes when you return to a file or bring the page back into focus. A quick switch within two seconds can reuse a recent check. If a change preserves the file size and modification time, use **Refresh preview** to fetch it explicitly.

## Images

Use the wheel, pinch gesture or toolbar to zoom. Drag a zoomed image to pan. Rotate it with the toolbar arrows, or select **Reset** to return to the initial view. Filebox remembers the zoom, rotation and pan when you switch tabs. TIFF is supported.

![Image preview of plot.png](/screenshots/08-preview-image.png)

## Markdown and text

Markdown files open as formatted documents. Filebox remembers the visible section and scroll position. When the width changes, it tries to keep the same block of text in view.

![Formatted Markdown preview](/screenshots/08b-preview-markdown.png)

Text, code and supported log files open in the read-only Monaco editor. Use **Find** (`Ctrl+F` or `Cmd+F`), **Wrap** and **Copy**. Returning to a tab restores the editor view when the same version is available. After a file changes, the viewer uses the saved line as a starting point.

In [workspace search](/features/search), choose **Open in preview pane** on a content match to jump to the matching line. If the file has become shorter, the editor shows a notice and takes you to the last available line.

![Python source with syntax highlighting](/screenshots/08c-preview-code.png)

## Markdown math

Markdown renders math locally with KaTeX. Supported forms include `$...$`, `$$...$$` (inline or multiline), `\\(...\\)`, `\\[...\\]`, GitHub’s `` $`...`$ ``, and fenced `math`, `latex`, `tex` or `katex` blocks. Standalone `math`, `displaymath`, `equation`, `align`, `alignat`, `gather`, `aligned` and `gathered` environments also work, including supported starred variants.

Ordinary code stays literal. Single-dollar inline math must start and end without whitespace, and a digit cannot immediately follow the closing dollar. Write a literal dollar as `\\$`. Use double dollars or LaTeX delimiters for display math. Wide formulas scroll horizontally. Unsupported TeX remains readable as text.

![KaTeX formulas in Markdown](/screenshots/08j-preview-math.png)

## Quarto and R Markdown

`.qmd`, `.rmd` and `.rmarkdown` open as source in Monaco. Highlighting covers YAML front matter, fenced code chunks such as `{r}` and `{python}`, fenced divs and inline expressions. You can search the source and return to a line just as you would in other code files. Filebox does not execute chunks.

![Quarto source preview of qc-methods.qmd](/screenshots/08g-preview-quarto.png)

## PDF

Scroll continuously through pages. Choose **Adaptive** to fit the pane width or a fixed zoom from 50% to 200%. Each tab remembers its page, position within the page and zoom. If a refreshed PDF has fewer pages than before, the viewer falls back to the last available page.

![PDF report in the built-in viewer](/screenshots/08d-preview-pdf.png)

## CSV and TSV

The toolbar shows the record count and detected delimiter. Select **Raw** or **Table** to switch views. Each view keeps its own scroll position, including horizontal scrolling across columns.

Both views show up to the first 100 records, including the header. **Copy** copies the full loaded text. Files larger than 15 MiB offer **Download original file** instead of a table preview.

![CSV data in table view](/screenshots/08e-preview-csv.png)

## Office

When [Office preview](/ops/office) is available, the Agent uses LibreOffice to convert Word and PowerPoint files to PDF and Excel or ODS workbooks to one CSV per sheet. Select a **Worksheet** to switch sheets. Two panes can use the same conversion while displaying different sheets, each with its own position. **Download** retrieves the original document.

![PowerPoint presentation converted to PDF](/screenshots/08f-preview-office.png)

The Agent needs `FILEBOX_AGENT_SOFFICE`. **Office preview** in **Settings** is a browser preference enabled by default. If conversion is unavailable or disabled, you can still download the original file.

## HTML

`.html` and `.htm` open in a sandbox. Each view has its own time-limited session scoped to the document directory. Copying an HTML tab opens a fresh session, so changes inside the report stay in the original view. Relative links within that directory and in-page anchors work. Paths containing `../` are blocked. The Hub applies a content security policy and supports embedded scripts and styles in self-contained Quarto or Pandoc reports. Documents larger than 64 MiB cannot be previewed.

Use **Open in new window** to view the sandbox separately. If the session expires, choose **Reload preview**. When you switch tabs, hide previews or use Back on mobile, Filebox tries to keep the sandbox running. Background capacity is limited across both panes. Reopening a discarded session can reset its internal scroll position and controls. To inspect the original source, download the file.

![HTML report in its sandbox](/screenshots/08i-preview-html.png)

## Jupyter notebooks

A `.ipynb` file uses the same sandbox as HTML. The Hub creates a read-only document containing Markdown, code, execution counts and saved output, including text, errors and supported PNG, JPEG or SVG images. Filebox does not run a kernel or render raw HTML, JavaScript or widget outputs.

The viewer shows up to 5,000 cells. The Hub may compress large PNG and JPEG images and omit oversized outputs with a notice. Download the original notebook to inspect all cells and outputs.

![Saved notebook cells and outputs](/screenshots/08h-preview-ipynb.png)
