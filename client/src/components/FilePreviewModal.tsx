import { useEffect, useState } from 'react';
import { Code2, Download, Eye, FileText, Image as ImageIcon, X } from 'lucide-react';
import Markdown from 'react-markdown';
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
  onClose,
}: {
  projectId: string;
  filePath: string;
  title?: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<PreviewPayload | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [rawMarkdown, setRawMarkdown] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setData(null);
    setRawMarkdown(false);
    api<PreviewPayload>(`/api/projects/${encodeURIComponent(projectId)}/preview?path=${encodeURIComponent(filePath)}`, {
      cache: 'no-store',
    })
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Could not preview this file.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, filePath]);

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
                className="ui-button"
                aria-pressed={rawMarkdown}
                onClick={() => setRawMarkdown((v) => !v)}
              >
                {rawMarkdown ? <Eye size={14} /> : <Code2 size={14} />}
                <span>{rawMarkdown ? 'Rendered' : 'Raw'}</span>
              </button>
            )}
            {data?.rawUrl && (
              <a
                href={data.rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ui-button"
                title="Open in new tab"
              >
                <Download size={14} />
                <span>Open</span>
              </a>
            )}
            <button type="button" className="ui-button" aria-label="Close preview" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="file-preview-body">
          {loading && <p className="work-loading" role="status">Loading preview…</p>}
          {error && <p className="chat-error" role="alert">{error}</p>}
          {data && data.kind === 'image' && (
            <div className="file-preview-image-wrap">
              <img src={data.rawUrl} alt={displayName} className="file-preview-image" />
            </div>
          )}
          {data && data.kind === 'markdown' && (
            rawMarkdown ? (
              <pre className="file-preview-code">{data.content ?? ''}</pre>
            ) : (
              <div className="chat-markdown file-preview-markdown">
                <Markdown skipHtml>{data.content ?? ''}</Markdown>
              </div>
            )
          )}
          {data && data.kind === 'text' && (
            <pre className="file-preview-code">{data.content ?? ''}</pre>
          )}
          {data && data.kind === 'unsupported' && (
            <div className="file-preview-empty">
              <p>Cannot render preview for this file ({data.mimeType}, {formatSize(data.size)}).</p>
              <a href={data.rawUrl} target="_blank" rel="noopener noreferrer" className="ui-button work-primary">
                <Download size={14} /> Open / Download file
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
