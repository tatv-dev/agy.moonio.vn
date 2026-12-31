import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  File,
  Folder,
  Loader2,
  MoreHorizontal,
  Replace,
  ReplaceAll,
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

type SearchResponse = { results: SearchResult[]; limited: boolean; incomplete: boolean };
type ReplaceResponse = {
  replacedCount: number;
  filesChanged: number;
  updatedFiles: string[];
  skippedFiles: number;
  limited: boolean;
  incomplete: boolean;
};

interface ProjectSearchProps {
  projectId: string;
  showHidden: boolean;
  activeFilePath: string | null;
  refreshTrigger?: number;
  onFilesChanged?: () => void;
  onOpenFile: (filePath: string, location?: SearchLocation) => void;
  onRevealFolder: (folderPath: string) => void;
  onClose: () => void;
}

const MAX_COLLAPSED_FILES = 6;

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
  refreshTrigger = 0,
  onFilesChanged,
  onOpenFile,
  onRevealFolder,
  onClose,
}: ProjectSearchProps) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [include, setInclude] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);

  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [executedQuery, setExecutedQuery] = useState('');
  const [executedOptions, setExecutedOptions] = useState<SearchMatchOptions>({});
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);

  const [filesSectionOpen, setFilesSectionOpen] = useState(true);
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [selectedMatchKey, setSelectedMatchKey] = useState<string | null>(null);

  const requestRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const prevRefreshRef = useRef(refreshTrigger);

  const runSearch = useCallback(async (
    q: string,
    includeFilter: string,
    opts: SearchMatchOptions,
    preserveView = false,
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
          mode: 'all',
          showHidden,
          caseSensitive: Boolean(opts.caseSensitive),
          wholeWord: Boolean(opts.wholeWord),
          useRegex: Boolean(opts.useRegex),
          ...(includeFilter.trim() ? { include: includeFilter.trim() } : {}),
        }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setResponse(data);
        setExecutedQuery(q);
        setExecutedOptions(opts);
        if (!preserveView) {
          setCollapsed(new Set());
          setShowAllFiles(false);
        }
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
      void runSearch(query, include, { caseSensitive, wholeWord, useRegex });
    }, 240);
    return () => {
      if (debounceRef.current) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [query, include, caseSensitive, wholeWord, useRegex, runSearch]);

  useEffect(() => {
    if (prevRefreshRef.current === refreshTrigger) return;
    prevRefreshRef.current = refreshTrigger;
    if (query.trim()) {
      void runSearch(query, include, { caseSensitive, wholeWord, useRegex }, true);
    }
  }, [refreshTrigger, query, include, caseSensitive, wholeWord, useRegex, runSearch]);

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
    setStatusMessage('');
    void runSearch(query, include, { caseSensitive, wholeWord, useRegex });
  }

  function handleClear() {
    setQuery('');
    setStatusMessage('');
    setSelectedMatchKey(null);
    inputRef.current?.focus();
  }

  const fileResults = useMemo(() => {
    if (!response) return [];
    return response.results
      .filter((item): item is { path: string; isDir?: true } => !('line' in item))
      .map((item) => ({
        path: item.path,
        isDir: Boolean(item.isDir),
        ...splitResultPath(item.path),
      }));
  }, [response]);

  const textGroups = useMemo(() => {
    if (!response) return [];
    return groupTextResultsByFile(response.results);
  }, [response]);

  const totalTextMatches = useMemo(
    () => textGroups.reduce((sum, group) => sum + group.matches.length, 0),
    [textGroups],
  );

  const allCollapsed = textGroups.length > 0 && collapsed.size >= textGroups.length;

  function toggleGroup(filePath: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(filePath)) next.add(filePath);
      return next;
    });
  }

  function toggleAllGroups() {
    if (allCollapsed) setCollapsed(new Set());
    else setCollapsed(new Set(textGroups.map((g) => g.path)));
  }

  const hasQuery = Boolean(query.trim());
  const hasFiles = fileResults.length > 0;
  const hasText = textGroups.length > 0;
  const visibleFiles =
    hasText && !showAllFiles && fileResults.length > MAX_COLLAPSED_FILES
      ? fileResults.slice(0, MAX_COLLAPSED_FILES)
      : fileResults;

  const summaryParts: string[] = [];
  if (hasFiles) summaryParts.push(`${fileResults.length} ${fileResults.length === 1 ? 'file' : 'files'}`);
  if (hasText) {
    summaryParts.push(
      `${totalTextMatches} ${totalTextMatches === 1 ? 'match' : 'matches'} in ${textGroups.length} ${textGroups.length === 1 ? 'file' : 'files'}`,
    );
  }

  async function handleReplace(filePaths?: string[]) {
    if (!query.trim() || replacing) return;
    const isSingleFile = Boolean(filePaths && filePaths.length === 1);
    if (!isSingleFile && textGroups.length > 1) {
      const confirmed = window.confirm(
        `Replace all occurrences of "${query}" with "${replacement}" across ${textGroups.length} files?`,
      );
      if (!confirmed) return;
    }

    setReplacing(true);
    setError('');
    setStatusMessage('');
    try {
      const data = await api<ReplaceResponse>(`/api/projects/${encodeURIComponent(projectId)}/replace`, {
        method: 'POST',
        body: JSON.stringify({
          query,
          replacement,
          showHidden,
          caseSensitive,
          wholeWord,
          useRegex,
          ...(include.trim() ? { include: include.trim() } : {}),
          ...(filePaths?.length ? { filePaths } : {}),
        }),
      });
      if (data.replacedCount > 0) {
        const suffix = data.limited || data.incomplete ? ' (partial)' : '';
        setStatusMessage(
          `Replaced ${data.replacedCount} ${data.replacedCount === 1 ? 'match' : 'matches'} in ${data.filesChanged} ${data.filesChanged === 1 ? 'file' : 'files'}${suffix}`,
        );
        onFilesChanged?.();
      } else {
        setStatusMessage('No matches replaced');
      }
      await runSearch(query, include, { caseSensitive, wholeWord, useRegex }, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Replace failed');
    } finally {
      setReplacing(false);
    }
  }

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
        <div className="ps-search-row">
          <button
            type="button"
            className="ps-replace-toggle"
            aria-expanded={replaceOpen}
            aria-label={replaceOpen ? 'Hide replace' : 'Show replace'}
            title={replaceOpen ? 'Hide replace' : 'Toggle replace'}
            onClick={() => {
              setReplaceOpen((v) => {
                const next = !v;
                if (next) window.setTimeout(() => replaceInputRef.current?.focus(), 0);
                return next;
              });
            }}
          >
            {replaceOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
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
              aria-label="Search files and content"
              placeholder="Search files & content…"
              value={query}
              maxLength={256}
              onChange={(event) => { setQuery(event.target.value); setStatusMessage(''); }}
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
        </div>

        {replaceOpen && (
          <div className="ps-replace-row">
            <div className="ps-input-box ps-input-sm">
              <input
                ref={replaceInputRef}
                type="text"
                aria-label="Replace with"
                placeholder="Replace…"
                value={replacement}
                maxLength={1024}
                onChange={(event) => setReplacement(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleReplace();
                  }
                }}
              />
              {replacement && (
                <button
                  type="button"
                  className="ps-clear-btn"
                  aria-label="Clear replacement"
                  title="Clear"
                  onClick={() => { setReplacement(''); replaceInputRef.current?.focus(); }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              type="button"
              className="ps-replace-all-btn"
              disabled={!hasQuery || !hasText || replacing || busy}
              title="Replace all matches"
              aria-label="Replace all matches"
              onClick={() => void handleReplace()}
            >
              {replacing ? <Loader2 size={13} className="ps-spin" /> : <ReplaceAll size={13} />}
            </button>
          </div>
        )}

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
          <div className="ps-toggles">
            {textGroups.length > 1 && (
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
            <button
              type="button"
              className="ps-meta-btn"
              aria-pressed={showFilters || Boolean(include.trim())}
              data-active={showFilters || Boolean(include.trim()) || undefined}
              onClick={() => setShowFilters((v) => !v)}
              title="Toggle files to include filter"
              aria-label="Toggle files to include filter"
            >
              <MoreHorizontal size={14} />
            </button>
          </div>
        </div>

        {showFilters && (
          <div className="ps-filter-field">
            <label htmlFor="ps-include-input">Files to include</label>
            <div className="ps-input-box ps-input-sm">
              <input
                id="ps-include-input"
                type="search"
                placeholder="e.g. client/src, *.tsx"
                value={include}
                maxLength={256}
                onChange={(event) => setInclude(event.target.value)}
              />
              {include && (
                <button
                  type="button"
                  className="ps-clear-btn"
                  aria-label="Clear include filter"
                  onClick={() => setInclude('')}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
        )}
      </form>

      {error && <p className="ps-error" role="alert">{error}</p>}
      {statusMessage && !error && <p className="ps-status" role="status">{statusMessage}</p>}

      {hasQuery && (response || busy) && !error && (
        <div className="ps-meta" role="status">
          <span className="ps-meta-text">
            {busy && !response
              ? 'Searching…'
              : summaryParts.length > 0
                ? summaryParts.join(' · ')
                : 'No results found'}
            {response?.limited && <span className="ps-meta-badge" title="Search limit reached; try a narrower query">Limit</span>}
            {response?.incomplete && <span className="ps-meta-badge" title="Some paths could not be read">Partial</span>}
          </span>
        </div>
      )}

      {!hasQuery && (
        <div className="ps-empty">
          <Search size={20} aria-hidden="true" />
          <p>Search file names, paths, and text content across this project.</p>
          <p>
            Press <kbd className="ps-kbd">Esc</kbd> to return to Explorer
          </p>
        </div>
      )}

      {hasQuery && response && (
        <div className="ps-results" data-loading={busy || undefined}>
          {hasFiles && (
            <section className="ps-section" aria-label="Matching files">
              <button
                type="button"
                className="ps-section-header"
                aria-expanded={filesSectionOpen}
                onClick={() => setFilesSectionOpen((v) => !v)}
              >
                {filesSectionOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                <span>Files</span>
                <span className="ps-count">{fileResults.length}</span>
              </button>

              {filesSectionOpen && (
                <>
                  <ul className="ps-file-list">
                    {visibleFiles.map((item) => (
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
                  {hasText && !showAllFiles && fileResults.length > MAX_COLLAPSED_FILES && (
                    <button
                      type="button"
                      className="ps-more-btn"
                      onClick={() => setShowAllFiles(true)}
                    >
                      Show all {fileResults.length} files
                    </button>
                  )}
                </>
              )}
            </section>
          )}

          {hasText && (
            <section className="ps-section" aria-label="Matching content by file">
              {hasFiles && (
                <div className="ps-section-header ps-section-label">
                  <span>In files</span>
                  <span className="ps-count">{totalTextMatches}</span>
                </div>
              )}
              <div className="ps-groups">
                {textGroups.map((group) => {
                  const isCollapsed = collapsed.has(group.path);
                  return (
                    <section key={group.path} className="ps-group">
                      <div className="ps-group-row">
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
                        {replaceOpen && (
                          <button
                            type="button"
                            className="ps-group-replace-btn"
                            disabled={replacing || busy}
                            title={`Replace all in ${group.name}`}
                            aria-label={`Replace all in ${group.name}`}
                            onClick={() => void handleReplace([group.path])}
                          >
                            <Replace size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>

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
            </section>
          )}
        </div>
      )}
    </div>
  );
}
