import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { buildSearchTree, type SearchResult } from '../lib/project-search-tree';

type SearchMode = 'files' | 'text';
export type SearchTree = ReturnType<typeof buildSearchTree> & {
  query: string;
  mode: SearchMode;
  collapsed: Set<string>;
  toggleFolder: (path: string) => void;
};
type SearchResponse = { results: SearchResult[]; limited: boolean; incomplete: boolean };

interface ProjectSearchProps {
  projectId: string;
  showHidden: boolean;
  renderTree: (filter?: SearchTree) => ReactNode;
  onClose: () => void;
}

export function ProjectSearch({ projectId, showHidden, renderTree, onClose }: ProjectSearchProps) {
  const [mode, setMode] = useState<SearchMode>('files');
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const tree = useMemo(() => response ? buildSearchTree(response.results) : undefined, [response]);
  const filter = tree ? { ...tree, query, mode, collapsed, toggleFolder } : undefined;

  function toggleFolder(path: string) {
    setCollapsed(current => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  function resetResults() {
    request.current?.abort();
    request.current = null;
    setResponse(null);
    setCollapsed(new Set());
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
          }}>{next === 'files' ? 'Names / paths' : 'File contents'}</button>)}
      </div>
      <div className="project-search-query">
        <input ref={input} autoFocus type="search" aria-label={mode === 'files' ? 'File or folder name or path' : 'Text in project files'}
          placeholder={mode === 'files' ? 'File or folder name or path' : 'Text in project files'}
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
    <div role={filter ? 'group' : undefined} aria-label={filter ? 'Filtered project tree' : undefined}>{renderTree(filter)}</div>
  </div>;
}
