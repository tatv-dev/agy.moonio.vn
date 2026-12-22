import { useEffect, useRef, useState, type FormEvent } from 'react';
import { File, Search } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { SearchLocation } from '../lib/types';

type SearchMode = 'files' | 'text';
type SearchResult = { path: string } | ({ path: string; preview: string } & SearchLocation);
type SearchResponse = { results: SearchResult[]; limited: boolean; incomplete: boolean };

interface ProjectSearchProps {
  projectId: string;
  showHidden: boolean;
  onOpenFile: (path: string, location?: SearchLocation) => void;
  onClose: () => void;
}

export function ProjectSearch({ projectId, showHidden, onOpenFile, onClose }: ProjectSearchProps) {
  const [mode, setMode] = useState<SearchMode>('files');
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  function resetResults() {
    request.current?.abort();
    request.current = null;
    setResponse(null);
    setError('');
    setBusy(false);
  }

  useEffect(() => {
    resetResults();
    return () => request.current?.abort();
  }, [showHidden]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!query.trim()) return;
    resetResults();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const data = await api<SearchResponse>(`/api/projects/${encodeURIComponent(projectId)}/search`, {
        method: 'POST', body: JSON.stringify({ query, mode, showHidden }), signal: controller.signal,
      });
      if (!controller.signal.aborted) setResponse(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof ApiError ? err.message : 'Search failed');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <div className="project-search" onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
  }}>
    <form className="project-search-form" aria-label="Search project" onSubmit={submit}>
      <div className="project-search-modes" role="group" aria-label="Search mode">
        {(['files', 'text'] as const).map(next => <button key={next} type="button" className="ui-button"
          aria-pressed={mode === next} onClick={() => {
            if (mode !== next) { resetResults(); setMode(next); }
            input.current?.focus();
          }}>{next === 'files' ? 'File names' : 'File contents'}</button>)}
      </div>
      <div className="project-search-query">
        <input ref={input} autoFocus type="search" aria-label={mode === 'files' ? 'File name or path' : 'Text in project files'}
          placeholder={mode === 'files' ? 'File name or path' : 'Text in project files'}
          value={query} maxLength={256} onChange={event => { resetResults(); setQuery(event.target.value); }} required />
        <button className="ui-button" type="submit" aria-label="Run search" title="Run search" disabled={busy || !query.trim()}><Search size={15} /></button>
      </div>
    </form>
    {error && <p className="ide-inline-error" role="alert">{error}</p>}
    <p className="explorer-empty" role="status">
      {busy ? 'Searching project…' : response ? <>
        {response.results.length ? `${response.results.length} ${response.results.length === 1 ? 'result' : 'results'}` : response.limited || response.incomplete ? 'No results in scanned files.' : 'No results.'}
        {response.limited && ' Search limit reached; try a narrower query.'}
        {response.incomplete && ' Some paths could not be read.'}
      </> : 'Press Enter to search the current project.'}
    </p>
    {response && response.results.length > 0 && <ul className="project-search-results" aria-label="Search results">
      {response.results.map(result => {
        const location = 'line' in result ? result : undefined;
        const label = location ? `${result.path}:${location.line}:${location.column}` : result.path;
        return <li key={JSON.stringify([result.path, location?.line])}>
          <button type="button" className="project-search-result" title={label} onClick={() => onOpenFile(result.path, location)}>
            <File size={14} aria-hidden="true" />
            <span><span className="project-search-path">{label}</span>
              {location && <span className="project-search-preview">{location.preview}</span>}
            </span>
          </button>
        </li>;
      })}
    </ul>}
  </div>;
}
