// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionMarkdown.tsx
// Ported into filebox with react-markdown and theme.ts tokens; filebox changes are marked below.
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Removed @codemirror/lang-markdown Lezer parser tree walker and Tauri invoke('open_external') bridges.
// Preserved public exports used by reader components: SessionMarkdown, SessionPlainText,
// createCollapsedMarkdownPreview, hasHighlightableMarkdownMatch, openSessionLink, MARKDOWN_PARSE_LIMIT, splitFencedCode.
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
/* <FILEBOX_SPECIFIC_CODE> */ import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */

/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { c, font, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
// </FILEBOX_SPECIFIC_CODE>
/* <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../styleUtils (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Children, isValidElement, memo, useMemo, type ReactNode } from "react";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../styleUtils (no remaining references).
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PathChip } from './PathChip';
import { toast } from '../compat/toast';

export const MARKDOWN_PARSE_LIMIT = 65536;

export interface SessionMarkdownProps {
  content: string;
  searchQuery?: string;
  projectDir?: string;
  variant?: 'body' | 'note';
  onOpenLink?: (url: string) => void;
  autoLoadRemoteImages?: boolean;
  renderLocalImage?: (path: string, alt: string) => ReactNode;
  style?: CSSProperties;
}

export interface SessionPlainTextProps {
  content: string;
  searchQuery?: string;
  style?: CSSProperties;
}

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Replaces Tauri invoke('open_external') bridge; opens http/https/mailto links in a new browser tab.
export const openSessionLink = async (url: string): Promise<void> => {
  const normalized = /^www\./i.test(url) ? 'https://' + url : url;
  if (!/^(https?:|mailto:)/i.test(normalized)) {
    throw new Error('Only http, https and mailto links can be opened in a browser');
  }
  if (typeof window === 'undefined' || !window.open(normalized, '_blank', 'noopener,noreferrer')) {
    throw new Error('Browser could not open the link');
  }
};

export type PlainTextBlock =
  | { type: 'text'; text: string }
  | { type: 'code'; language: string; code: string };

export const splitFencedCode = (input: string): PlainTextBlock[] => {
  const blocks: PlainTextBlock[] = [];
  const lines = input.split('\n');
  const fenceRe = new RegExp('^\\s*(' + String.fromCharCode(96).repeat(3) + '+|~~~+)');
  let text: string[] = [];
  let code: string[] | null = null;
  let language = '';
  const flushText = () => {
    const value = text.join('\n').trim();
    if (value) blocks.push({ type: 'text', text: value });
    text = [];
  };
  for (const line of lines) {
    const fence = fenceRe.exec(line);
    if (code === null && fence) {
      flushText();
      language = line.slice(fence[0].length).trim();
      code = [];
    } else if (code !== null && fence) {
      blocks.push({ type: 'code', language, code: code.join('\n') });
      code = null;
      language = '';
    } else if (code !== null) {
      code.push(line);
    } else {
      text.push(line);
    }
  }
  if (code !== null) blocks.push({ type: 'code', language, code: code.join('\n') });
  else flushText();
  return blocks;
};

export const createCollapsedMarkdownPreview = (input: string, maxLength: number): string => {
  const preview = input.slice(0, maxLength);
  const fenceRe = new RegExp('^\\s*' + String.fromCharCode(96).repeat(3) + '|^\\s*~~~', 'gm');
  const fenceCount = (preview.match(fenceRe) ?? []).length;
  return fenceCount % 2 === 1
    ? preview + '\n\n' + String.fromCharCode(96, 96, 96) + '\n\n…'
    : preview + '…';
};

export const hasHighlightableMarkdownMatch = (
  input: string,
  query: string,
  _projectDir?: string,
): boolean => {
  if (!query) return false;
  return input.toLowerCase().includes(query.toLowerCase());
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

function highlightChildren(children: ReactNode, query?: string): ReactNode {
  const q = query?.trim();
  if (!q) return children;
  return Children.map(children, (child) => {
    if (typeof child === 'string') {
      const lower = child.toLowerCase();
      const needle = q.toLowerCase();
      const out: ReactNode[] = [];
      let cursor = 0;
      while (cursor < child.length) {
        const hit = lower.indexOf(needle, cursor);
        if (hit < 0) {
          out.push(child.slice(cursor));
          break;
        }
        if (hit > cursor) out.push(child.slice(cursor, hit));
        out.push(<mark key={hit} style={{ background: c.accentBg, color: c.text }}>{child.slice(hit, hit + q.length)}</mark>);
        cursor = hit + q.length;
      }
      return <>{out}</>;
    }
    if (isValidElement<{ children?: ReactNode }>(child) && child.props.children !== undefined) {
      return { ...child, props: { ...child.props, children: highlightChildren(child.props.children, q) } } as typeof child;
    }
    return child;
  });
}

const bodyBase: CSSProperties = {
  minWidth: 0,
  overflowWrap: 'anywhere',
  lineHeight: 1.6,
  fontSize: 13,
  color: c.text,
  fontFamily: font.sans,
};

export const SessionPlainText = memo(function SessionPlainText({
  content,
  searchQuery,
  style,
}: SessionPlainTextProps) {
  const blocks = useMemo(() => splitFencedCode(content), [content]);
  return (
    <div style={{ ...bodyBase, ...style }}>
      {blocks.map((block, index) =>
        block.type === 'code' ? (
          <pre
            key={index}
            style={{
              margin: '6px 0',
              padding: 8,
              background: c.bgMuted,
              borderRadius: radius.sm,
              fontFamily: font.mono,
              fontSize: 12,
              overflowX: 'auto',
            }}
          >
            {block.code}
          </pre>
        ) : (
          <div key={index} style={{ whiteSpace: 'pre-wrap', margin: '4px 0' }}>
            {highlightChildren(block.text, searchQuery)}
          </div>
        ),
      )}
    </div>
  );
});

export const SessionMarkdown = memo(function SessionMarkdown({
  content,
  searchQuery,
  projectDir,
  variant = 'body',
  onOpenLink,
  autoLoadRemoteImages = false,
  renderLocalImage,
  style,
}: SessionMarkdownProps) {
  if (content.length > MARKDOWN_PARSE_LIMIT) {
    return <SessionPlainText content={content} searchQuery={searchQuery} style={style} />;
  }

  const openUrl = (url: string) => {
    if (onOpenLink) {
      onOpenLink(url);
    } else {
      void openSessionLink(url).catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error));
      });
    }
  };

  return (
    <div style={{ ...bodyBase, fontSize: variant === 'note' ? 12 : 13, color: variant === 'note' ? c.textSecondary : c.text, ...style }}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p style={{ margin: '6px 0' }}>{highlightChildren(children, searchQuery)}</p>,
          a: ({ href, children }) => {
            const url = href ?? '';
            if (/^(https?:|mailto:|www\.)/i.test(url)) {
              return (
                <a
                  href={url}
                  onClick={(e) => { e.preventDefault(); openUrl(url); }}
                  style={{ color: c.accent, textDecoration: 'underline', cursor: 'pointer' }}
                >
                  {highlightChildren(children, searchQuery)}
                </a>
              );
            }
            return <PathChip path={url} projectDir={projectDir} label={children} searchQuery={searchQuery} />;
          },
          code: ({ children }) => <code style={{ fontFamily: font.mono, fontSize: '0.92em' }}>{children}</code>,
          pre: ({ children }) => (
            <pre style={{ margin: '8px 0', padding: 10, background: c.bgMuted, borderRadius: radius.sm, overflowX: 'auto', fontFamily: font.mono, fontSize: 12, lineHeight: 1.5 }}>
              {children}
            </pre>
          ),
          ul: ({ children }) => <ul style={{ margin: '6px 0', paddingLeft: 20 }}>{children}</ul>,
          ol: ({ children }) => <ol style={{ margin: '6px 0', paddingLeft: 20 }}>{children}</ol>,
          blockquote: ({ children }) => (
            <blockquote style={{ margin: '8px 0', padding: '2px 10px', borderLeft: '3px solid ' + c.border, color: c.textSecondary }}>
              {children}
            </blockquote>
          ),
          h1: ({ children }) => <h3 style={{ fontSize: 16, margin: '12px 0 6px' }}>{children}</h3>,
          h2: ({ children }) => <h4 style={{ fontSize: 15, margin: '10px 0 5px' }}>{children}</h4>,
          h3: ({ children }) => <h5 style={{ fontSize: 14, margin: '8px 0 4px' }}>{children}</h5>,
          h4: ({ children }) => <h6 style={{ fontSize: 13, margin: '8px 0 4px' }}>{children}</h6>,
          table: ({ children }) => (
            <div style={{ overflowX: 'auto', margin: '8px 0' }}>
              <table style={{ borderCollapse: 'collapse', fontSize: 12 }}>{children}</table>
            </div>
          ),
          th: ({ children }) => <th style={{ border: '1px solid ' + c.border, padding: '4px 8px', textAlign: 'left', background: c.bgSubtle }}>{children}</th>,
          td: ({ children }) => <td style={{ border: '1px solid ' + c.border, padding: '4px 8px' }}>{children}</td>,
          img: ({ src, alt }) => {
            const source = typeof src === 'string' ? src : '';
            const label = alt ?? '';
            if (renderLocalImage && !/^https?:/i.test(source)) return <>{renderLocalImage(source, label)}</>;
            if (/^https?:/i.test(source) && !autoLoadRemoteImages) {
              return <button type='button' onClick={() => openUrl(source)} style={{ color: c.accent, background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>{label || source}</button>;
            }
            return <img src={source} alt={label} style={{ maxWidth: '100%', borderRadius: radius.sm }} />;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
