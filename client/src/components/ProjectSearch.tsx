import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  File,
  FileText,
  Folder,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import {
  groupTextResultsByFile,
  searchHighlightParts,
  splitResultPath,
  type SearchMatchOptions,
  type SearchResult,
} from '../lib/project-search-tree';
import type { SearchLocation } from '../lib/types';
import './ProjectSearch.css';

type SearchMode = 'files' | 'text';
type SearchResponse = { results: SearchResult[]; limited: boolean; incomplete: boolean };

interface ProjectSearchProps {
  projectId: string;
  showHidden: boolean;
  activeFilePath: string | null;
  onOpenFile: (filePath: string, location?: SearchLocation) => void;
  onRevealFolder: (folderPath: string) => void;
  onClose: () => void;
}

function Highlight({ text, query, options }: { text: string; query: string; options: SearchMatchOptions }) {
  return (
    <>
      {searchHighlightParts(text, query, 0, options).map((part, index) =>
        part.match ? (
          <mark key={index} className="ps-mark">{part.text}</mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function ProjectSearch({
  projectId,
  showHidden,
  activeFilePath,
  onOpenFile,
  onRevealFolder,
  onClose,
}: ProjectSearchProps) {
  const [mode, setMode] = useState<SearchMode>('text');
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [executedQuery, setExecutedQuery] = useState('');
  const [executedMode, setExecutedMode] = useState<SearchMode>('text');
  const [executedOptions, setExecutedOptions] = useState<SearchMatchOptions>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [selectedMatchKey, setSelectedMatchKey] = useState<string | null>(null);

  const requestRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const runSearch = useCallback(async (
    q: string,
    nextMode: SearchMode,
    opts: SearchMatchOptions,
  ) => {
    const trimmed = q.trim();
    if (!trimmed) {
      requestRef.current?.abort();
      requestRef.current = null;
      setResponse(null);
      setExecutedQuery('');
      setError('');
      setBusy(false);
      return;
    }

    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setBusy(true);
    setError('');

    try {
      const data = await api<SearchResponse>(`/api/projects/${encodeURIComponent(projectId)}/search`, {
        method: 'POST',
        body: JSON.stringify({
          query: q,
          mode: nextMode,
          showHidden,
          caseSensitive: Boolean(opts.caseSensitive),
          wholeWord: Boolean(opts.wholeWord),
          useRegex: Boolean(opts.useRegex),
        }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setResponse(data);
        setExecutedQuery(q);
        setExecutedMode(nextMode);
        setExecutedOptions(opts);
        setCollapsed(new Set());
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof ApiError ? err.message : 'Search failed');
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setBusy(false);
      }
    }
  }, [projectId, showHidden]);

  // Debounced live search whenever query, mode, or match options change.
  useEffect(() => {
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (!query.trim()) {
      requestRef.current?.abort();
      requestRef.current = null;
      setResponse(null);
      setExecutedQuery('');
      setError('');
      setBusy(false);
      return;
    }
    debounceRef.current = window.setTimeout(() => {
      void runSearch(query, mode, { caseSensitive, wholeWord, useRegex });
    }, 240);
    return () => {
      if (debounceRef.current) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [query, mode, caseSensitive, wholeWord, useRegex, runSearch]);

  useEffect(() => () => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    requestRef.current?.abort();
  }, []);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void runSearch(query, mode, { caseSensitive, wholeWord, useRegex });
  }

  function handleClear() {
    setQuery('');
    setSelectedMatchKey(null);
    inputRef.current?.focus();
  }

  const fileResults = useMemo(() => {
    if (!response || executedMode !== 'files') return [];
    return response.results.map((item) => ({
      path: item.path,
      isDir: 'isDir' in item && Boolean(item.isDir),
      ...splitResultPath(item.path),
    }));
  }, [response, executedMode]);

  const textGroups = useMemo(() => {
    if (!response || executedMode !== 'text') return [];
    return groupTextResultsByFile(response.results);
  }, [response, executedMode]);

  const allCollapsed = textGroups.length > 0 && collapsed.size >= textGroups.length;

  function toggleGroup(filePath: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(filePath)) next.add(filePath);
      return next;
    });
  }

  function toggleAllGroups() {
    if (allCollapsed) {
      setCollapsed(new Set());
    } else {
      setCollapsed(new Set(textGroups.map((g) => g.path)));
    }
  }

  const hasQuery = Boolean(query.trim());
  const totalResults = response?.results.length ?? 0;

  return (
    <div
      className="project-search"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <form className="ps-header" aria-label="Search project" onSubmit={handleSubmit}>
        <div className="ps-tabs" role="group" aria-label="Search mode">
          <button
            type="button"
            aria-pressed={mode === 'text'}
            onClick={() => { setMode('text'); inputRef.current?.focus(); }}
          >
            <FileText size={12} aria-hidden="true" />
            <span>Content</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === 'files'}
            onClick={() => { setMode('files'); inputRef.current?.focus(); }}
          >
            <File size={12} aria-hidden="true" />
            <span>Files</span>
          </button>
        </div>

        <div className="ps-input-box">
          {busy ? (
            <Loader2 size={14} className="ps-input-icon ps-spin" aria-hidden="true" />
          ) : (
            <Search size={14} className="ps-input-icon" aria-hidden="true" />
          )}
          <input
            ref={inputRef}
            autoFocus
            type="search"
            aria-label={mode === 'files' ? 'Search file names and paths' : 'Search text in project files'}
            placeholder={mode === 'files' ? 'Search file names & paths…' : 'Search in files…'}
            value={query}
            maxLength={256}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ps-clear-btn"
              aria-label="Clear search"
              title="Clear"
              onClick={handleClear}
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="ps-options-row">
          <div className="ps-toggles" role="group" aria-label="Search options">
            <button
              type="button"
              className="ps-toggle-btn"
              aria-pressed={caseSensitive}
              title="Match Case"
              aria-label="Match Case"
              onClick={() => { setCaseSensitive((v) => !v); inputRef.current?.focus(); }}
            >
              Aa
            </button>
            <button
              type="button"
              className="ps-toggle-btn"
              aria-pressed={wholeWord}
              title="Match Whole Word"
              aria-label="Match Whole Word"
              onClick={() => { setWholeWord((v) => !v); inputRef.current?.focus(); }}
            >
              ab
            </button>
            <button
              type="button"
              className="ps-toggle-btn"
              aria-pressed={useRegex}
              title="Use Regular Expression"
              aria-label="Use Regular Expression"
              onClick={() => { setUseRegex((v) => !v); inputRef.current?.focus(); }}
            >
              .*
            </button>
          </div>
          {executedMode === 'text' && textGroups.length > 1 && (
            <button
              type="button"
              className="ps-meta-btn"
              onClick={toggleAllGroups}
              title={allCollapsed ? 'Expand all files' : 'Collapse all files'}
              aria-label={allCollapsed ? 'Expand all files' : 'Collapse all files'}
            >
              {allCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
            </button>
          )}
        </div>
      </form>

      {error && <p className="ps-error" role="alert">{error}</p>}

      {hasQuery && (response || busy) && !error && (
        <div className="ps-meta" role="status">
          <span className="ps-meta-text">
            {busy && !response ? (
              'Searching…'
            ) : executedMode === 'text' ? (
              totalResults ? (
                `${totalResults} ${totalResults === 1 ? 'match' : 'matches'} in ${textGroups.length} ${textGroups.length === 1 ? 'file' : 'files'}`
              ) : (
                'No matches found'
              )
            ) : totalResults ? (
              `${totalResults} ${totalResults === 1 ? 'result' : 'results'}`
            ) : (
              'No matching files'
            )}
            {response?.limited && <span className="ps-meta-badge" title="Search limit reached; try a narrower query">Limit</span>}
            {response?.incomplete && <span className="ps-meta-badge" title="Some paths could not be read">Partial</span>}
          </span>
        </div>
      )}

      {!hasQuery && (
        <div className="ps-empty">
          <Search size={20} aria-hidden="true" />
          <p>
            {mode === 'text'
              ? 'Type to search text across files in this project.'
              : 'Type to find files and folders by name or path.'}
          </p>
          <p>
            Press <kbd className="ps-kbd">Esc</kbd> to return to Explorer
          </p>
        </div>
      )}

      {hasQuery && response && (
        <div className="ps-results" data-loading={busy || undefined}>
          {executedMode === 'files' && (
            <ul className="ps-file-list" aria-label="Matching files">
              {fileResults.map((item) => (
                <li key={item.path}>
                  <button
                    type="button"
                    className="ps-file-item"
                    data-dir={item.isDir || undefined}
                    data-hidden={item.isHidden || undefined}
                    data-active={!item.isDir && activeFilePath === item.path ? 'true' : undefined}
                    title={item.path}
                    onClick={() => {
                      if (item.isDir) onRevealFolder(item.path);
                      else onOpenFile(item.path);
                    }}
                  >
                    {item.isDir ? <Folder size={13} aria-hidden="true" /> : <File size={13} aria-hidden="true" />}
                    <span className="ps-file-body">
                      <span className="ps-file-name">
                        <Highlight text={item.name} query={executedQuery} options={executedOptions} />
                      </span>
                      {item.dir && (
                        <span className="ps-file-dir">
                          <Highlight text={item.dir} query={executedQuery} options={executedOptions} />
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {executedMode === 'text' && (
            <div className="ps-groups" role="region" aria-label="Matching content by file">
              {textGroups.map((group) => {
                const isCollapsed = collapsed.has(group.path);
                return (
                  <section key={group.path} className="ps-group">
                    <button
                      type="button"
                      className="ps-group-header"
                      aria-expanded={!isCollapsed}
                      data-hidden={group.isHidden || undefined}
                      title={group.path}
                      onClick={() => toggleGroup(group.path)}
                    >
                      {isCollapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                      <File size={13} aria-hidden="true" />
                      <span className="ps-group-title">
                        <strong>{group.name}</strong>
                        {group.dir && <small>{group.dir}</small>}
                      </span>
                      <span className="ps-count">{group.matches.length}</span>
                    </button>

                    {!isCollapsed && (
                      <ul className="ps-matches" aria-label={`Matches in ${group.name}`}>
                        {group.matches.map((match) => {
                          const key = `${group.path}:${match.line}:${match.column}`;
                          return (
                            <li key={key}>
                              <button
                                type="button"
                                className="ps-match"
                                data-active={selectedMatchKey === key ? 'true' : undefined}
                                title={`${group.path}:${match.line}:${match.column}`}
                                onClick={() => {
                                  setSelectedMatchKey(key);
                                  onOpenFile(group.path, {
                                    line: match.line,
                                    column: match.column,
                                    length: match.length,
                                  });
                                }}
                              >
                                <span className="ps-line-num">{match.line}</span>
                                <code className="ps-line-code">
                                  <Highlight text={match.preview} query={executedQuery} options={executedOptions} />
                                </code>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
