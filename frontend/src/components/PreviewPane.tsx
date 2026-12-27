import { memo, lazy, Suspense } from 'react';
import { fileRawUrl } from '../api/client';
import { FileDownloadLink } from './FileDownloadLink';
import { c } from '../theme';

import { styles } from './previewPresentation';
import { previewExtOf, previewFormat } from './previewFormats';
import { readOfficePdfPreviewPref } from './officePreviewSupport';

// Heavy preview components are lazy-loaded so their deps only download when
// the user actually opens that file type. The biggest is TextPreview
// (monaco-editor ~2MB+), followed by MarkdownPreview (react-markdown +
// remark-gfm ~80KB). PdfPreview pulls pdfjs-dist (~500KB + 1.2MB worker)
// only when a PDF is opened. ImagePreview pulls UTIF (~50KB) only when a
// TIFF is opened.
const ImagePreview = lazy(() => import('./ImagePreview').then(m => ({ default: m.ImagePreview })));
const PdfPreview = lazy(() => import('./PdfPreview').then(m => ({ default: m.PdfPreview })));
const TextPreview = lazy(() => import('./TextPreview').then(m => ({ default: m.TextPreview })));
const MarkdownPreview = lazy(() => import('./MarkdownPreview').then(m => ({ default: m.MarkdownPreview })));
const HtmlPreview = lazy(() => import('./HtmlPreview').then(m => ({ default: m.HtmlPreview })));
const CsvPreview = lazy(() => import('./CsvPreview').then(m => ({ default: m.CsvPreview })));
const OfficePreview = lazy(() => import('./OfficePreview').then(m => ({ default: m.OfficePreview })));

interface Props {
  agentId: string;
  root: string;
  path: string;
  entryType: string;
  denied: boolean;
  /** Agent advertised office_pdf_preview capability. */
  officeCapable?: boolean;
  navigation?: { seq: number; line: number };
  onNavigate?: (seq: number) => void;
}

function SuspenseFallback({ label }: { label: string }) {
  return (
    <div style={styles.container}>
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        height: '100%', color: c.textMuted, fontSize: 13,
      }}>
        {label}
      </div>
    </div>
  );
}

function DownloadFallback({
  agentId, root, path, ext, title, hint,
}: {
  agentId: string;
  root: string;
  path: string;
  ext: string;
  title?: string;
  hint?: string;
}) {
  return (
    <div style={styles.container}>
      <div style={styles.download}>
        {title ? (
          <p style={{ ...styles.downloadText, color: c.text, fontWeight: 600, margin: 0 }}>
            {title}
          </p>
        ) : null}
        <p style={{
          ...styles.downloadText,
          margin: 0,
          maxWidth: 360,
          textAlign: 'center',
          lineHeight: 1.45,
        }}>
          {hint || `No preview available for .${ext} files`}
        </p>
        <FileDownloadLink agentId={agentId} root={root} path={path} style={styles.downloadLink} />
      </div>
    </div>
  );
}

// Memoized so dragging the file/preview splitter (which re-renders App and
// would otherwise cascade into a Monaco layout pass on every animation
// frame) does not re-render the preview subtree. Navigation targets are instance-local and immutable.
export const PreviewPane = memo(function PreviewPane({
  agentId, root, path, entryType, denied, officeCapable = false, navigation, onNavigate,
}: Props) {
  if (denied) {
    return (
      <div style={styles.container}>
        <div style={styles.denied}>
          <p style={styles.deniedTitle}>Access Denied</p>
          <p style={styles.deniedText}>This is a sensitive file and cannot be previewed.</p>
        </div>
      </div>
    );
  }

  if (entryType === 'directory') {
    return (
      <div style={styles.container}>
        <div style={styles.download}>
          <p style={styles.downloadText}>Select a file to preview</p>
        </div>
      </div>
    );
  }

  const url = fileRawUrl(agentId, root, path);
  const ext = previewExtOf(path);
  const format = previewFormat(ext);

  if (format === 'image') {
    return (
      <Suspense fallback={<SuspenseFallback label="Loading image viewer..." />}>
        <ImagePreview key={`${root}:${path}`} agentId={agentId} root={root} path={path} url={url} ext={ext} />
      </Suspense>
    );
  }

  if (format === 'pdf') {
    return (
      <Suspense fallback={<SuspenseFallback label="Loading PDF viewer..." />}>
        <PdfPreview key={`${root}:${path}`} agentId={agentId} root={root} path={path} url={url} />
      </Suspense>
    );
  }

  if (format === 'markdown') {
    return (
      <Suspense fallback={<SuspenseFallback label="Loading markdown viewer..." />}>
        <MarkdownPreview url={url} agentId={agentId} root={root} path={path} />
      </Suspense>
    );
  }

  if (format === 'html') {
    const label = ext === 'ipynb' ? 'Loading notebook preview...' : 'Loading HTML viewer...';
    return (
      <Suspense fallback={<SuspenseFallback label={label} />}>
        <HtmlPreview agentId={agentId} root={root} path={path} />
      </Suspense>
    );
  }

  if (format === 'csv') {
    return (
      <Suspense fallback={<SuspenseFallback label="Loading CSV viewer..." />}>
        <CsvPreview url={url} ext={ext} path={path} agentId={agentId} root={root} />
      </Suspense>
    );
  }

  if (format === 'office') {
    const prefOn = readOfficePdfPreviewPref();
    if (officeCapable && prefOn) {
      return (
        <Suspense fallback={<SuspenseFallback label="Loading Office preview..." />}>
          <OfficePreview
            key={`${agentId}:${root}:${path}`}
            agentId={agentId}
            root={root}
            path={path}
          />
        </Suspense>
      );
    }
    if (!prefOn) {
      return (
        <DownloadFallback
          agentId={agentId}
          root={root}
          path={path}
          ext={ext}
          title="Office preview is off"
          hint="This browser downloads Office files instead of converting them. Turn preview on in Settings anytime — or keep it off and download."
        />
      );
    }
    return (
      <DownloadFallback
        agentId={agentId}
        root={root}
        path={path}
        ext={ext}
        title="Preview not available on this agent"
        hint="In-browser Office preview is optional and needs LibreOffice on the agent. Browsing and download still work as usual."
      />
    );
  }

  if (format === 'text') {
    return (
      <Suspense fallback={<SuspenseFallback label="Loading code viewer..." />}>
        <TextPreview
          url={url} ext={ext} agentId={agentId} root={root} path={path}
          navigation={navigation} onNavigate={onNavigate}
        />
      </Suspense>
    );
  }

  return (
    <DownloadFallback agentId={agentId} root={root} path={path} ext={ext} />
  );
});
