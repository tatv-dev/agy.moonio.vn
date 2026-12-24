import { useEffect, useRef, useState } from 'react';
import { Code2, Download, Eye, FileText, Image as ImageIcon, X } from 'lucide-react';
import { MarkdownPreview } from './MarkdownPreview';
import './MarkdownPreview.css';
import { api } from '../lib/api';

interface PreviewPayload {
  name: string;
  path: string;
  kind: 'image' | 'markdown' | 'text' | 'unsupported';
  mimeType: string;
  size: number;
  content?: string;
  rawUrl: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilePreviewModal({
  projectId,
  filePath,
  title,
  scope,
  onClose,
}: {
  projectId: string;
  filePath: string;
  title?: string;
  scope?: 'project';
  onClose: () => void;
}) {
  const [data, setData] = useState<PreviewPayload | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [rawMarkdown, setRawMarkdown] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError('');
    setData(null);
    setRawMarkdown(false);
    setImageFailed(false);
    const params = new URLSearchParams({ path: filePath });
    if (scope) params.set('scope', scope);
    api<PreviewPayload>(`/api/projects/${encodeURIComponent(projectId)}/preview?${params}`, {
      cache: 'no-store', signal: request.signal,
    })
      .then((res) => {
        if (!request.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Could not preview this file.');
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [projectId, filePath, scope]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const displayName = data?.name || title || filePath.split(/[\\/]/).pop() || 'Preview';

  return (
    <div
      className="file-preview-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${displayName}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="file-preview-modal">
        <header className="file-preview-header">
          <div className="file-preview-title">
            {data?.kind === 'image' ? <ImageIcon size={15} /> : <FileText size={15} />}
            <div>
              <strong>{displayName}</strong>
              <small title={data?.path ?? filePath}>{data?.path ?? filePath}</small>
            </div>
          </div>
          <div className="file-preview-actions">
            {data?.kind === 'markdown' && (
              <button
                type="button"
                className="ui-button settings-icon-btn"
                aria-pressed={rawMarkdown}
                title={rawMarkdown ? 'Rendered view' : 'Raw markdown'}
                aria-label={rawMarkdown ? 'Rendered view' : 'Raw markdown'}
                onClick={() => setRawMarkdown((v) => !v)}
              >
                {rawMarkdown ? <Eye size={15} aria-hidden="true" /> : <Code2 size={15} aria-hidden="true" />}
              </button>
            )}
            {data?.rawUrl && (
              <a
                href={data.rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ui-button settings-icon-btn"
                title="Open / Download"
                aria-label="Open / Download"
              >
                <Download size={15} aria-hidden="true" />
              </a>
            )}
            <button type="button" ref={closeButton} className="ui-button settings-icon-btn" title="Close preview" aria-label="Close preview" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="file-preview-body">
          {loading && <p className="work-loading" role="status">Loading preview…</p>}
          {error && <p className="chat-error" role="alert">{error}</p>}
          {data?.kind === 'image' && (imageFailed ? (
            <p className="chat-error" role="alert">Could not display this image.</p>
          ) : (
            <div className="file-preview-image-wrap">
              <img src={data.rawUrl} alt={displayName} className="file-preview-image" onError={() => setImageFailed(true)} />
            </div>
          ))}
          {data && data.kind === 'markdown' && (
            rawMarkdown ? (
              <pre className="file-preview-code">{data.content ?? ''}</pre>
            ) : (
              <MarkdownPreview>{data.content ?? ''}</MarkdownPreview>
            )
          )}
          {data && data.kind === 'text' && (
            <pre className="file-preview-code">{data.content ?? ''}</pre>
          )}
          {data && data.kind === 'unsupported' && (
            <div className="file-preview-empty">
              <p>Cannot render preview for this file ({data.mimeType}, {formatSize(data.size)}).</p>
              <a href={data.rawUrl} target="_blank" rel="noopener noreferrer" className="ui-button settings-secondary settings-icon-btn" title="Open / Download file" aria-label="Open / Download file">
                <Download size={15} aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
