import { useEffect, useState } from 'react';
import { Button, Dialog, EmptyState, ErrorState, Skeleton } from '../../components/kit';
import { formatStamp } from '../../lib/format';
import { Markdown } from '../shared/Markdown';

/**
 * Document viewer (UI_SPEC §6.9; BUILD_SPEC §5.10; FR-071): title + version
 * + "by · when", the preview, and *Download* (for every type, including
 * unknown ones). Previews by MIME type:
 * - Markdown: rendered and sanitised (markdown-it + DOMPurify);
 * - text, log, JSON, YAML, CSV: monospaced, JSON pretty-printed;
 * - PNG, JPEG, GIF, WebP and SVG: an `<img>` (an SVG is never inlined);
 * - MP4 and WebM: `<video controls>`;
 * - PDF: the browser's viewer in an unsandboxed blob iframe with forced PDF MIME;
 * - HTML: fetched as text and rendered in a sandboxed srcdoc iframe;
 * - anything else: download only.
 * Bytes come from `GET /api/documents/:versionId/content`.
 */

type Preview = 'markdown' | 'text' | 'json' | 'html' | 'image' | 'video' | 'pdf' | 'none';

const BY_EXT: Record<string, string> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  log: 'text/plain',
  json: 'application/json',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  pdf: 'application/pdf',
};

/** Text previews stop here; larger files are download only. */
export const TEXT_PREVIEW_MAX = 2 * 1024 * 1024;

export function mimeOf(name: string, mime?: string): string {
  const base = mime?.split(';')[0]?.trim().toLowerCase();
  if (base && base !== 'application/octet-stream') return base;
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return BY_EXT[ext] ?? 'application/octet-stream';
}

export function previewOf(mime: string): Preview {
  if (mime === 'text/markdown') return 'markdown';
  if (mime === 'text/html') return 'html';
  if (mime === 'application/json') return 'json';
  if (
    ['text/plain', 'text/csv', 'application/yaml', 'text/yaml', 'application/x-yaml'].includes(mime)
  )
    return 'text';
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'].includes(mime))
    return 'image';
  if (mime === 'video/mp4' || mime === 'video/webm') return 'video';
  if (mime === 'application/pdf') return 'pdf';
  return 'none';
}

export const contentUrl = (versionId: string) =>
  `/api/documents/${encodeURIComponent(versionId)}/content`;

/** srcdoc inherits the parent page's frame policy; this policy narrows the prototype itself. */
const HTML_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'";

function isolatedHtml(text: string): string {
  // First in the document, before any document-supplied script can run.
  return `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">${text}`;
}

function TextPreview({ url, kind, name }: { url: string; kind: Preview; name: string }) {
  const [state, setState] = useState<{ text?: string; error?: unknown }>({});
  useEffect(() => {
    let live = true;
    fetch(url, { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Couldn’t load ${name} (HTTP ${res.status}).`);
        if (Number(res.headers.get('content-length') ?? 0) > TEXT_PREVIEW_MAX)
          throw new Error(`${name} is too large to preview. Download it to open it.`);
        return res.text();
      })
      .then((text) => live && setState({ text }))
      .catch((error: unknown) => live && setState({ error }));
    return () => {
      live = false;
    };
  }, [url, name]);
  if (state.error) return <ErrorState error={state.error} />;
  if (state.text === undefined) return <Skeleton lines={4} label={`Loading ${name}`} />;
  if (kind === 'markdown') return <Markdown text={state.text} label={`${name} preview`} />;
  if (kind === 'html')
    return (
      <iframe
        srcDoc={isolatedHtml(state.text)}
        title={`${name} preview`}
        sandbox="allow-scripts"
        className="dochtml"
      />
    );
  let text = state.text;
  if (kind === 'json') {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // Not valid JSON: show it as it is.
    }
  }
  return (
    <pre className="docpre" tabIndex={0} aria-label={`${name} preview`}>
      {text}
    </pre>
  );
}

/** A blob URL lets the parent CSP disallow navigation of prototype frames to Docket's API. */
function PdfPreview({ url, name }: { url: string; name: string }) {
  const [state, setState] = useState<{ source?: string; blobUrl?: string; error?: unknown }>({});
  useEffect(() => {
    let live = true;
    let blobUrl: string | undefined;
    const controller = new AbortController();
    fetch(url, { credentials: 'same-origin', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Couldn’t load ${name} (HTTP ${response.status}).`);
        return response.arrayBuffer();
      })
      .then((bytes) => {
        if (!live) return;
        // A document named .pdf may contain active HTML/SVG. Force the browser's PDF MIME.
        blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        setState({ source: url, blobUrl });
      })
      .catch((error: unknown) => live && setState({ source: url, error }));
    return () => {
      live = false;
      controller.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [url, name]);
  if (state.source !== url) return <Skeleton lines={4} label={`Loading ${name}`} />;
  if (state.error) return <ErrorState error={state.error} />;
  return <iframe src={state.blobUrl} title={`${name} preview`} className="docpdf" />;
}

export interface DocumentViewDoc {
  versionId: string;
  name: string;
  version?: number;
  by?: string;
  at?: string;
  caption?: string | null;
  mime?: string;
  size?: number;
}

/** The same preview is used by the dialog and the planning document page. */
export function DocumentPreview({ doc }: { doc: DocumentViewDoc }) {
  const url = contentUrl(doc.versionId);
  const mime = mimeOf(doc.name, doc.mime);
  let kind = previewOf(mime);
  const tooBig =
    (kind === 'markdown' || kind === 'text' || kind === 'json' || kind === 'html') &&
    doc.size !== undefined &&
    doc.size > TEXT_PREVIEW_MAX;
  if (tooBig) kind = 'none';
  return (
    <div className="docview" data-preview={kind}>
      {kind === 'markdown' || kind === 'text' || kind === 'json' || kind === 'html' ? (
        <TextPreview url={url} kind={kind} name={doc.name} />
      ) : kind === 'image' ? (
        <img src={url} alt={doc.caption ?? doc.name} className="docimg" />
      ) : kind === 'video' ? (
        <video src={url} controls className="docvideo" aria-label={doc.name} />
      ) : kind === 'pdf' ? (
        <PdfPreview url={url} name={doc.name} />
      ) : (
        <EmptyState
          text={
            tooBig
              ? 'Too large to preview here. Download it to open it.'
              : 'No preview for this type. Download it to open it.'
          }
        />
      )}
    </div>
  );
}

export function DocumentViewer({ doc, onClose }: { doc: DocumentViewDoc; onClose: () => void }) {
  const url = contentUrl(doc.versionId);
  return (
    <Dialog
      title={doc.name}
      onClose={onClose}
      className="docdialog"
      footer={
        <>
          <a className="btn" href={url} download={doc.name}>
            Download
          </a>
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      {(doc.version !== undefined || doc.caption || doc.by || doc.at) && (
        <div className="src" style={{ marginBottom: 8 }} data-doc-meta="">
          {doc.version !== undefined && `v${doc.version} · `}
          {doc.caption && `${doc.caption} · `}
          {doc.by}
          {doc.by && doc.at && ' · '}
          {doc.at && formatStamp(doc.at)}
        </div>
      )}
      <DocumentPreview doc={doc} />
    </Dialog>
  );
}
