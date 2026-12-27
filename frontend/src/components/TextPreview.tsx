import { useState, useRef, useEffect, useId, useLayoutEffect, useMemo } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { editor as MonacoEditor } from 'monaco-editor';

import { ensureMonacoConfigured, MONACO_THEME, monacoFontFamily } from '../monacoSetup';
import { PREVIEW_SIZE_THRESHOLDS } from '../state/preview/resources';
import { useFetchText, useFileGate } from './useViewerResource';
import { extToLang } from './previewFormats';
import { gateLoadingMessage, previewLoadingMessage, wrapPref, setWrapPref, styles } from './previewPresentation';
import { FileGateError, LargeFileWarning, CopyButton, LoadingOverlay, PreviewHint } from './previewShared';
import { useReading } from '../state/preview/reading';
import { FileDownloadLink } from './FileDownloadLink';

ensureMonacoConfigured();

interface Props {
  url: string;
  ext: string;
  agentId: string;
  root: string;
  path: string;
  navigation?: { seq: number; line: number };
  onNavigate?: (seq: number) => void;
}

export function TextPreview({ url, ext, agentId, root, path, navigation, onNavigate }: Props) {
  const gate = useFileGate({ agentId, root, path, threshold: PREVIEW_SIZE_THRESHOLDS.text });
  const canLoad = !gate.sizeUnknown && !gate.error && (!gate.isLarge || gate.bypassed);
  const { text, error, loading, retrying, cancel, retry, received, total, slow, version, refreshing } = useFetchText(url, canLoad, agentId);
  if (gate.sizeUnknown) {
    return (
      <div style={styles.container}>
        <LoadingOverlay
          message={gateLoadingMessage(gate.retrying, gate.slow)}
          onCancel={gate.cancel}
        />
      </div>
    );
  }
  if (gate.error) return <FileGateError message={gate.error} onRetry={gate.retry} />;
  if (gate.isLarge && !gate.bypassed) {
    return (
      <LargeFileWarning
        size={gate.size!}
        flavor="file"
        onForceLoad={gate.forceLoad}
        agentId={agentId}
        root={root}
        path={path}
      />
    );
  }

  if (loading) {
    return (
      <div style={styles.container}>
        <LoadingOverlay message={previewLoadingMessage(retrying, 'Loading file...', { received, total }, slow)} onCancel={cancel} />
      </div>
    );
  }
  if (error) {
    return (
      <div style={styles.container}>
        <div style={styles.largeImageWarning}>
          <p style={styles.errorText}>{error}</p>
          <div style={{ display: 'flex', gap: 12 }}>
            <button onClick={retry} style={styles.retryBtn}>Retry</button>
            <FileDownloadLink agentId={agentId} root={root} path={path} style={styles.downloadLink} />
          </div>
        </div>
      </div>
    );
  }

  return <CodeDocument key={version} raw={text!} ext={ext} version={version}
    refreshing={refreshing} navigation={navigation} onNavigate={onNavigate} />;
}

function CodeDocument({
  raw, ext, version, refreshing, navigation, onNavigate,
}: Pick<Props, 'ext' | 'navigation' | 'onNavigate'> & {
  raw: string; version: number; refreshing: boolean;
}) {
  const modelId = useId();
  const reading = useReading('monaco');
  const [wrap, setWrap] = useState(() => reading.read()?.wrap ?? wrapPref);
  const [editor, setEditor] = useState<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const consumed = useRef<number | null>(null);
  const clearHighlight = useRef<(() => void) | null>(null);
  const [missingLineSeq, setMissingLineSeq] = useState<number | null>(null);
  const totalLines = useMemo(() => raw.split('\n').length, [raw]);
  const lang = extToLang[ext] || 'plaintext';

  const handleMount: OnMount = (ed) => {
    // The wrapper creates a hidden editor before calling onMount. Measure it
    // now or restoring wrapped text will use its provisional one-column width.
    ed.layout();
    const saved = reading.read();
    if (saved?.viewState && saved.version === version) {
      ed.restoreViewState(saved.viewState as MonacoEditor.ICodeEditorViewState);
      if (saved.atEnd) ed.setScrollTop(ed.getScrollHeight(), MonacoEditor.ScrollType.Immediate);
    } else if (saved) {
      ed.revealLineNearTop(Math.min(totalLines, saved.line), MonacoEditor.ScrollType.Immediate);
    }
    setEditor(ed);
  };

  useLayoutEffect(() => {
    if (!editor) return;
    editor.updateOptions({ wordWrap: wrap ? 'on' : 'off' });
    reading.capture(() => {
      if (!editor.getModel()) return;
      return {
        kind: 'monaco', wrap, version, viewState: editor.saveViewState(),
        atEnd: editor.getScrollTop() > 0 &&
          editor.getScrollHeight() - editor.getScrollTop() - editor.getLayoutInfo().height < 1,
        line: editor.getVisibleRanges()[0]?.startLineNumber ?? 1,
      };
    });
  }, [editor, reading, version, wrap]);

  useEffect(() => () => clearHighlight.current?.(), [editor]);

  // Wait for both the lazy editor and a pending new version. Repeated hits
  // in the same source only move the cursor. User input cancels a late jump.
  useLayoutEffect(() => {
    if (!editor || !navigation || consumed.current === navigation.seq) return;
    const { seq, line } = navigation;
    const finish = () => {
      if (consumed.current === seq) return;
      consumed.current = seq;
      onNavigate?.(seq);
    };
    if (refreshing) {
      const node = editor.getDomNode();
      const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
      for (const event of events) node?.addEventListener(event, finish, true);
      return () => {
        for (const event of events) node?.removeEventListener(event, finish, true);
      };
    }

    const target = Math.max(1, Math.min(totalLines, line));
    setMissingLineSeq(target === line ? null : seq);
    clearHighlight.current?.();
    editor.setPosition({ lineNumber: target, column: 1 });
    editor.revealLineInCenter(target, MonacoEditor.ScrollType.Immediate);
    const decoration = editor.createDecorationsCollection([{
      range: { startLineNumber: target, endLineNumber: target, startColumn: 1, endColumn: 1 },
      options: { isWholeLine: true, className: 'findMatch' },
    }]);
    const timer = setTimeout(() => decoration.clear(), 1600);
    clearHighlight.current = () => {
      clearTimeout(timer);
      if (editor.getModel()) decoration.clear();
    };
    finish();
  }, [editor, navigation, onNavigate, refreshing, totalLines]);

  const toggleWrap = () => {
    const next = !wrap;
    setWrapPref(next);
    setWrap(next);
  };

  const openFind = () => {
    void editor?.getAction('actions.find')?.run();
  };

  return (
    <div style={styles.monacoContainer}>
      <div style={styles.codeToolbar}>
        <span style={styles.metaInfo}>
          {missingLineSeq !== null && <PreviewHint key={missingLineSeq} message="Line unavailable. The file may have changed. " />}
          {totalLines.toLocaleString()} lines, {raw.length.toLocaleString()} chars ({lang})
        </span>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexShrink: 0 }}>
          <button onClick={openFind} style={styles.toolBtn} title="Find (Ctrl/Cmd+F)">
            Find
          </button>
          <button onClick={toggleWrap} style={styles.toolBtn}>
            {wrap ? 'Wrap: On' : 'Wrap: Off'}
          </button>
          <CopyButton text={raw} />
        </div>
      </div>
      <div style={styles.monacoEditorHost}>
        <Editor
          height="100%"
          path={`inmemory://filebox/${modelId}`}
          saveViewState={false}
          keepCurrentModel={false}
          language={lang}
          value={raw}
          theme={MONACO_THEME}
          onMount={handleMount}
          loading={<LoadingOverlay message="Loading editor..." />}
          options={{
            readOnly: true,
            domReadOnly: true,
            wordWrap: wrap ? 'on' : 'off',
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            fontFamily: monacoFontFamily,
            fontSize: 13,
            lineHeight: 20,
            padding: { top: 12, bottom: 12 },
            automaticLayout: true,
            folding: true,
            renderLineHighlight: 'line',
            contextmenu: true,
            quickSuggestions: false,
            suggestOnTriggerCharacters: false,
            parameterHints: { enabled: false },
            // Read-only viewer: hover tooltips add little value and can sit
            // under the Find widget / toolbar, so keep them off.
            hover: { enabled: false },
            links: true,
            find: {
              addExtraSpaceOnTop: false,
              autoFindInSelection: 'never',
              seedSearchStringFromSelection: 'selection',
            },
            // Read-only: hide the cursor caret blink noise; selection still works.
            cursorStyle: 'line-thin',
            overviewRulerLanes: 0,
            hideCursorInOverviewRuler: true,
            scrollbar: {
              verticalScrollbarSize: 10,
              horizontalScrollbarSize: 10,
            },
          }}
        />
      </div>
    </div>
  );
}
