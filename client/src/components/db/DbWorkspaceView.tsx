import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Copy,
  Download,
  Eraser,
  Eye,
  FileCode2,
  Play,
  PlugZap,
  Plus,
  RefreshCw,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import type {
  DbColumnInfo,
  DbConnection,
  DbDataResult,
  DbIndexInfo,
  DbQueryResult,
  DbTableInfo,
} from './types';

interface DbWorkspaceViewProps {
  connection: DbConnection;
  active: boolean;
}

type QueryTab = {
  id: string;
  name: string;
  sql: string;
  running: boolean;
  result: DbQueryResult | null;
  error: string;
};

type MainTab = 'data' | 'structure' | string;

function exportRowsAsCsv(columns: string[], rows: Record<string, unknown>[], filename: string) {
  const escape = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map(escape).join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function DbWorkspaceView({ connection, active }: DbWorkspaceViewProps) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const [connecting, setConnecting] = useState(true);
  const [version, setVersion] = useState('');
  const [error, setError] = useState('');

  const [databases, setDatabases] = useState<string[]>([]);
  const [activeDb, setActiveDb] = useState('');
  const [tables, setTables] = useState<DbTableInfo[]>([]);
  const [tableFilter, setTableFilter] = useState('');
  const [activeTable, setActiveTable] = useState('');
  const [loadingTables, setLoadingTables] = useState(false);

  const [mainTab, setMainTab] = useState<MainTab>('data');
  const [queryTabs, setQueryTabs] = useState<QueryTab[]>([
    {
      id: 'q-1',
      name: 'Query 1',
      sql: connection.engine === 'mongodb' ? '{\n  "ping": 1\n}' : 'SELECT 1;',
      running: false,
      result: null,
      error: '',
    },
  ]);

  // Data tab state
  const [dataResult, setDataResult] = useState<DbDataResult | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [whereText, setWhereText] = useState('');
  const [orderBy, setOrderBy] = useState('');
  const [orderDir, setOrderDir] = useState<'asc' | 'desc'>('asc');
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; col: string; value: string } | null>(null);
  const [insertOpen, setInsertOpen] = useState(false);
  const [insertValues, setInsertValues] = useState<Record<string, string>>({});

  // Structure tab state
  const [structure, setStructure] = useState<{
    columns: DbColumnInfo[];
    indexes: DbIndexInfo[];
    ddl: string;
    primaryKeys: string[];
  } | null>(null);
  const [structureLoading, setStructureLoading] = useState(false);

  const loadTables = useCallback(async (sid: string, db: string) => {
    if (!db) {
      setTables([]);
      return;
    }
    setLoadingTables(true);
    try {
      const res = await api<{ tables: DbTableInfo[] }>(
        `/api/db/sessions/${encodeURIComponent(sid)}/tables?database=${encodeURIComponent(db)}`,
        { cache: 'no-store' },
      );
      setTables(res.tables);
      setActiveTable((prev) => (res.tables.some((t) => t.name === prev) ? prev : res.tables[0]?.name ?? ''));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tables.');
    } finally {
      setLoadingTables(false);
    }
  }, []);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError('');
    if (sessionIdRef.current) {
      void api(`/api/db/sessions/${encodeURIComponent(sessionIdRef.current)}/close`, { method: 'POST' }).catch(() => {});
      sessionIdRef.current = null;
    }
    try {
      const res = await api<{
        sessionId: string;
        version: string;
        databases: string[];
        activeDatabase: string;
      }>(`/api/db/connections/${encodeURIComponent(connection.id)}/open`, { method: 'POST' });
      sessionIdRef.current = res.sessionId;
      setSessionId(res.sessionId);
      setVersion(res.version);
      setDatabases(res.databases);
      setActiveDb(res.activeDatabase);
      if (res.activeDatabase) {
        await loadTables(res.sessionId, res.activeDatabase);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect to database.');
    } finally {
      setConnecting(false);
    }
  }, [connection.id, loadTables]);

  useEffect(() => {
    void connect();
    return () => {
      if (sessionIdRef.current) {
        void api(`/api/db/sessions/${encodeURIComponent(sessionIdRef.current)}/close`, { method: 'POST' }).catch(() => {});
        sessionIdRef.current = null;
      }
    };
  }, [connect]);

  const loadData = useCallback(
    async (sid: string, db: string, table: string, targetPage = page) => {
      if (!db || !table) return;
      setDataLoading(true);
      setError('');
      setEditingCell(null);
      setSelectedRowIdx(null);
      try {
        const params = new URLSearchParams({
          database: db,
          table,
          page: String(targetPage),
          pageSize: '100',
        });
        if (orderBy) {
          params.set('orderBy', orderBy);
          params.set('orderDir', orderDir);
        }
        if (whereText.trim()) params.set('where', whereText.trim());
        const res = await api<DbDataResult>(`/api/db/sessions/${encodeURIComponent(sid)}/data?${params}`, {
          cache: 'no-store',
        });
        setDataResult(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load table data.');
      } finally {
        setDataLoading(false);
      }
    },
    [page, orderBy, orderDir, whereText],
  );

  const loadStructure = useCallback(async (sid: string, db: string, table: string) => {
    if (!db || !table) return;
    setStructureLoading(true);
    try {
      const params = new URLSearchParams({ database: db, table });
      const res = await api<{
        columns: DbColumnInfo[];
        indexes: DbIndexInfo[];
        ddl: string;
        primaryKeys: string[];
      }>(`/api/db/sessions/${encodeURIComponent(sid)}/structure?${params}`, { cache: 'no-store' });
      setStructure(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load structure.');
    } finally {
      setStructureLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!sessionId || !activeDb || !activeTable) return;
    if (mainTab === 'data') {
      void loadData(sessionId, activeDb, activeTable, page);
    } else if (mainTab === 'structure') {
      void loadStructure(sessionId, activeDb, activeTable);
    }
  }, [sessionId, activeDb, activeTable, mainTab, page, loadData, loadStructure]);

  async function saveCellEdit() {
    if (!sessionId || !activeDb || !activeTable || !editingCell || !dataResult) return;
    const row = dataResult.rows[editingCell.rowIdx];
    if (!row || dataResult.primaryKeys.length === 0) {
      setError('Table has no primary key; inline editing requires a primary key.');
      setEditingCell(null);
      return;
    }
    const pkValues: Record<string, unknown> = {};
    for (const pk of dataResult.primaryKeys) pkValues[pk] = row[pk];
    try {
      await api(`/api/db/sessions/${encodeURIComponent(sessionId)}/rows/update`, {
        method: 'POST',
        body: JSON.stringify({
          database: activeDb,
          table: activeTable,
          primaryKeyValues: pkValues,
          changes: { [editingCell.col]: editingCell.value === 'NULL' ? null : editingCell.value },
        }),
      });
      setEditingCell(null);
      await loadData(sessionId, activeDb, activeTable, page);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    }
  }

  async function handleDeleteRow() {
    if (!sessionId || !activeDb || !activeTable || selectedRowIdx === null || !dataResult) return;
    const row = dataResult.rows[selectedRowIdx];
    if (!row || dataResult.primaryKeys.length === 0) {
      setError('Table has no primary key; row deletion requires a primary key.');
      return;
    }
    if (!window.confirm('Delete the selected row?')) return;
    const pkValues: Record<string, unknown> = {};
    for (const pk of dataResult.primaryKeys) pkValues[pk] = row[pk];
    try {
      await api(`/api/db/sessions/${encodeURIComponent(sessionId)}/rows/delete`, {
        method: 'POST',
        body: JSON.stringify({ database: activeDb, table: activeTable, primaryKeyValues: pkValues }),
      });
      await loadData(sessionId, activeDb, activeTable, page);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  async function handleInsertRow() {
    if (!sessionId || !activeDb || !activeTable) return;
    const values: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(insertValues)) {
      if (v !== '') values[k] = v === 'NULL' ? null : v;
    }
    try {
      await api(`/api/db/sessions/${encodeURIComponent(sessionId)}/rows/insert`, {
        method: 'POST',
        body: JSON.stringify({ database: activeDb, table: activeTable, values }),
      });
      setInsertOpen(false);
      setInsertValues({});
      await loadData(sessionId, activeDb, activeTable, page);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Insert failed.');
    }
  }

  async function runQueryTab(tabId: string) {
    if (!sessionId) return;
    const tab = queryTabs.find((q) => q.id === tabId);
    if (!tab || !tab.sql.trim() || tab.running) return;
    setQueryTabs((prev) => prev.map((q) => (q.id === tabId ? { ...q, running: true, error: '' } : q)));
    try {
      const res = await api<DbQueryResult>(`/api/db/sessions/${encodeURIComponent(sessionId)}/query`, {
        method: 'POST',
        body: JSON.stringify({ database: activeDb, sql: tab.sql }),
      });
      setQueryTabs((prev) => prev.map((q) => (q.id === tabId ? { ...q, running: false, result: res } : q)));
    } catch (err) {
      setQueryTabs((prev) =>
        prev.map((q) =>
          q.id === tabId ? { ...q, running: false, error: err instanceof Error ? err.message : 'Query failed' } : q,
        ),
      );
    }
  }

  function addQueryTab() {
    const id = `q-${Date.now().toString(36)}`;
    const name = `Query ${queryTabs.length + 1}`;
    setQueryTabs((prev) => [...prev, { id, name, sql: '', running: false, result: null, error: '' }]);
    setMainTab(id);
  }

  function closeQueryTab(id: string) {
    setQueryTabs((prev) => prev.filter((q) => q.id !== id));
    if (mainTab === id) setMainTab('data');
  }

  const [tablesOpen, setTablesOpen] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active && !tablesOpen) {
      tabsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [mainTab, active, tablesOpen]);

  const visibleTables = tables.filter((t) => t.name.toLowerCase().includes(tableFilter.trim().toLowerCase()));
  const activeQuery = queryTabs.find((q) => q.id === mainTab) ?? null;
  const totalPages = dataResult ? Math.max(1, Math.ceil(dataResult.total / dataResult.pageSize)) : 1;

  return (
    <div className="db-workspace" hidden={!active} data-tables-open={tablesOpen}>
      <button type="button" className="db-mobile-tables" aria-expanded={tablesOpen} onClick={() => setTablesOpen(!tablesOpen)}>
        <Table2 size={16} /> Tables
        <span>{[activeDb, activeTable].filter(Boolean).join(' / ')}</span>
        <ChevronDown size={16} />
      </button>
      <aside className="db-sidebar">
        <div className="db-sidebar-top">
          <span className="settings-select-wrap">
            <select
              className="settings-select"
              value={activeDb}
              disabled={!sessionId || connecting}
              aria-label="Select database"
              onChange={(e) => {
                const nextDb = e.target.value;
                setActiveDb(nextDb);
                setActiveTable('');
                setPage(1);
                if (sessionId) void loadTables(sessionId, nextDb);
              }}
            >
              {databases.map((db) => (
                <option key={db} value={db}>{db}</option>
              ))}
            </select>
            <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
          </span>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            disabled={!sessionId || loadingTables}
            onClick={() => sessionId && void loadTables(sessionId, activeDb)}
            title="Refresh tables"
            aria-label="Refresh tables"
          >
            <RefreshCw size={14} className={loadingTables ? 'ssh-spin' : ''} />
          </button>
        </div>

        <div className="db-sidebar-filter">
          <input
            type="search"
            placeholder="Filter tables…"
            value={tableFilter}
            onChange={(e) => setTableFilter(e.target.value)}
          />
        </div>

        <div className="db-table-list">
          {connecting ? (
            <p className="db-sidebar-empty">Connecting…</p>
          ) : visibleTables.length === 0 ? (
            <p className="db-sidebar-empty">No tables found.</p>
          ) : (
            visibleTables.map((t) => (
              <button
                key={t.name}
                type="button"
                className="db-table-item"
                data-active={t.name === activeTable}
                onClick={() => {
                  setTablesOpen(false);
                  setActiveTable(t.name);
                  setPage(1);
                  setOrderBy('');
                  setWhereText('');
                  if (mainTab !== 'data' && mainTab !== 'structure') setMainTab('data');
                }}
                title={`${t.name}${t.rows != null ? ` (~${t.rows} rows)` : ''}`}
              >
                {t.type === 'view' ? <Eye size={13} /> : <Table2 size={13} />}
                <span className="db-table-item-name">{t.name}</span>
                {t.rows != null && <small>{t.rows}</small>}
              </button>
            ))
          )}
        </div>
      </aside>

      <section className="db-main-pane">
        <div className="ssh-subtabs">
          <div ref={tabsRef} className="ssh-subtabs-list" role="tablist">
            <div className="ssh-subtab" data-active={mainTab === 'data'}>
              <button type="button" role="tab" aria-selected={mainTab === 'data'} className="ssh-subtab-btn" onClick={() => setMainTab('data')}>
                <Table2 size={13} /> <span>Data</span>
              </button>
            </div>
            <div className="ssh-subtab" data-active={mainTab === 'structure'}>
              <button type="button" role="tab" aria-selected={mainTab === 'structure'} className="ssh-subtab-btn" onClick={() => setMainTab('structure')}>
                <Columns3 size={13} /> <span>Structure</span>
              </button>
            </div>
            {queryTabs.map((q) => (
              <div key={q.id} className="ssh-subtab" data-active={mainTab === q.id}>
                <button type="button" role="tab" aria-selected={mainTab === q.id} className="ssh-subtab-btn" onClick={() => setMainTab(q.id)}>
                  <FileCode2 size={13} /> <span>{q.name}</span>
                </button>
                {queryTabs.length > 1 && (
                  <button type="button" className="ssh-subtab-close" aria-label={`Close ${q.name}`} onClick={() => closeQueryTab(q.id)}>
                    <X size={12} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="ssh-subtabs-add">
            {version && <span className="settings-status db-version-badge" title={version}>{version}</span>}
            <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={addQueryTab} title="New SQL Query tab" aria-label="New SQL Query tab">
              <Plus size={12} /><FileCode2 size={13} />
            </button>
            <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => void connect()} disabled={connecting} title="Reconnect" aria-label="Reconnect database">
              <PlugZap size={14} />
            </button>
          </div>
        </div>

        {error && <p className="chat-error ssh-sftp-error" role="alert">{error}</p>}

        {mainTab === 'data' && (
          <div className="db-tab-content">
            <div className="ssh-sftp-toolbar">
              <form
                className="ssh-path-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  setPage(1);
                  if (sessionId && activeDb && activeTable) void loadData(sessionId, activeDb, activeTable, 1);
                }}
              >
                <input
                  type="text"
                  value={whereText}
                  onChange={(e) => setWhereText(e.target.value)}
                  placeholder={connection.engine === 'mongodb' ? 'JSON filter (e.g. {"status": "active"})' : "WHERE filter (e.g. id > 10 AND status = 'active')"}
                  enterKeyHint="search"
                  aria-label="WHERE filter"
                />
                <button type="submit" className="ui-button ssh-icon-btn db-apply-filter" disabled={!sessionId || !activeTable || dataLoading} aria-label="Apply filter">
                  <Check size={16} />
                </button>
              </form>

              <div className="ssh-sftp-actions">
                <button type="button" className="ui-button ssh-icon-btn" disabled={!sessionId || !activeTable || dataLoading} onClick={() => sessionId && void loadData(sessionId, activeDb, activeTable, page)} title="Refresh data" aria-label="Refresh data">
                  <RefreshCw size={14} className={dataLoading ? 'ssh-spin' : ''} />
                </button>
                <button type="button" className="ui-button ssh-icon-btn" disabled={!dataResult} onClick={() => { setInsertValues({}); setInsertOpen(true); }} title="Insert row" aria-label="Insert row">
                  <Plus size={14} />
                </button>
                <button type="button" className="ui-button settings-danger ssh-icon-btn" disabled={selectedRowIdx === null} onClick={() => void handleDeleteRow()} title="Delete selected row" aria-label="Delete selected row">
                  <Trash2 size={14} />
                </button>
                <button type="button" className="ui-button ssh-icon-btn" disabled={!dataResult || dataResult.rows.length === 0} onClick={() => dataResult && exportRowsAsCsv(dataResult.columns, dataResult.rows, `${activeTable || 'data'}.csv`)} title="Export CSV" aria-label="Export CSV">
                  <Download size={14} />
                </button>
                <button type="button" className="ui-button ssh-icon-btn" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} title="Previous page" aria-label="Previous page">
                  <ChevronLeft size={14} />
                </button>
                <span className="db-page-info">{dataResult ? `${page}/${totalPages} (${dataResult.total})` : '—'}</span>
                <button type="button" className="ui-button ssh-icon-btn" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} title="Next page" aria-label="Next page">
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            <div className="db-grid-wrap">
              {!activeTable ? (
                <div className="ssh-empty">Choose a table to continue.</div>
              ) : dataLoading && !dataResult ? (
                <div className="ssh-empty">Loading rows…</div>
              ) : dataResult ? (
                <table className="settings-table db-grid">
                  <thead>
                    <tr>
                      {dataResult.columns.map((col) => (
                        <th
                          key={col}
                          className="ssh-sortable"
                          onClick={() => {
                            if (orderBy === col) setOrderDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                            else {
                              setOrderBy(col);
                              setOrderDir('asc');
                            }
                          }}
                        >
                          {col}{orderBy === col ? (orderDir === 'asc' ? ' ▲' : ' ▼') : ''}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {dataResult.rows.length === 0 ? (
                      <tr><td colSpan={Math.max(1, dataResult.columns.length)}><div className="ssh-empty">No rows found.</div></td></tr>
                    ) : (
                      dataResult.rows.map((row, idx) => (
                        <tr
                          key={idx}
                          data-selected={selectedRowIdx === idx}
                          onClick={() => setSelectedRowIdx(idx)}
                        >
                          {dataResult.columns.map((col) => {
                            const isEditing = editingCell?.rowIdx === idx && editingCell.col === col;
                            const val = row[col];
                            return (
                              <td
                                key={col}
                                onDoubleClick={() =>
                                  setEditingCell({
                                    rowIdx: idx,
                                    col,
                                    value: val === null || val === undefined ? 'NULL' : String(val),
                                  })
                                }
                              >
                                {isEditing ? (
                                  <input
                                    autoFocus
                                    className="db-cell-input"
                                    value={editingCell.value}
                                    onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') void saveCellEdit();
                                      else if (e.key === 'Escape') setEditingCell(null);
                                    }}
                                    onBlur={() => setEditingCell(null)}
                                  />
                                ) : val === null || val === undefined ? (
                                  <span className="db-null">NULL</span>
                                ) : (
                                  <span title={String(val)}>{String(val)}</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              ) : null}
            </div>
          </div>
        )}

        {mainTab === 'structure' && (
          <div className="db-tab-content db-structure-scroll">
            {!activeTable ? (
              <div className="ssh-empty">Choose a table to continue.</div>
            ) : structureLoading && !structure ? (
              <div className="ssh-empty">Loading structure…</div>
            ) : structure ? (
              <div className="db-structure-body">
                <h4>Columns</h4>
                <div className="settings-table-wrap">
                  <table className="settings-table">
                    <thead>
                      <tr><th>Name</th><th>Type</th><th>Null</th><th>Key</th><th>Default</th><th>Extra</th></tr>
                    </thead>
                    <tbody>
                      {structure.columns.map((c) => (
                        <tr key={c.name}>
                          <td><strong>{c.name}</strong></td>
                          <td><code>{c.type}</code></td>
                          <td>{c.nullable ? 'YES' : 'NO'}</td>
                          <td><code>{c.key || '—'}</code></td>
                          <td><code>{c.defaultValue ?? 'NULL'}</code></td>
                          <td><code>{c.extra || '—'}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {structure.indexes.length > 0 && (
                  <>
                    <h4>Indexes</h4>
                    <div className="settings-table-wrap">
                      <table className="settings-table">
                        <thead><tr><th>Name</th><th>Columns</th><th>Unique</th><th>Type</th></tr></thead>
                        <tbody>
                          {structure.indexes.map((ix) => (
                            <tr key={ix.name}>
                              <td><strong>{ix.name}</strong></td>
                              <td><code>{ix.columns.join(', ')}</code></td>
                              <td>{ix.unique ? 'YES' : 'NO'}</td>
                              <td><code>{ix.type}</code></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}

                {structure.ddl && (
                  <>
                    <div className="db-ddl-header">
                      <h4>DDL</h4>
                      <button type="button" className="ui-button ssh-icon-btn" title="Copy DDL" aria-label="Copy DDL" onClick={() => void navigator.clipboard.writeText(structure.ddl)}>
                        <Copy size={13} />
                      </button>
                    </div>
                    <pre className="db-ddl-pre">{structure.ddl}</pre>
                  </>
                )}
              </div>
            ) : null}
          </div>
        )}

        {activeQuery && (
          <div className="db-tab-content">
            <div className="ssh-sftp-toolbar">
              <div className="ssh-sftp-actions">
                <button type="button" className="ui-button settings-secondary ssh-icon-btn" disabled={!sessionId || activeQuery.running} onClick={() => void runQueryTab(activeQuery.id)} title="Run SQL (Ctrl+Enter)" aria-label="Run SQL">
                  <Play size={14} />
                </button>
                <button type="button" className="ui-button ssh-icon-btn" onClick={() => setQueryTabs((prev) => prev.map((q) => (q.id === activeQuery.id ? { ...q, sql: '' } : q)))} title="Clear SQL" aria-label="Clear SQL">
                  <Eraser size={14} />
                </button>
                <button type="button" className="ui-button ssh-icon-btn" disabled={!activeQuery.result || activeQuery.result.rows.length === 0} onClick={() => activeQuery.result && exportRowsAsCsv(activeQuery.result.columns, activeQuery.result.rows, 'query-result.csv')} title="Export CSV" aria-label="Export CSV">
                  <Download size={14} />
                </button>
              </div>
              {activeQuery.result && (
                <span className="settings-status" data-tone="positive">
                  {activeQuery.result.message || `${activeQuery.result.rowCount} rows`} · {activeQuery.result.durationMs} ms
                </span>
              )}
            </div>

            <textarea
              className="db-sql-editor"
              value={activeQuery.sql}
              onChange={(e) => setQueryTabs((prev) => prev.map((q) => (q.id === activeQuery.id ? { ...q, sql: e.target.value } : q)))}
              onKeyDown={(e) => {
                if (((e.ctrlKey || e.metaKey) && e.key === 'Enter') || e.key === 'F9') {
                  e.preventDefault();
                  void runQueryTab(activeQuery.id);
                }
              }}
              placeholder={
                connection.engine === 'mongodb'
                  ? 'JSON query, e.g. {"collection": "users", "filter": {}, "limit": 50} or {"ping": 1} (Ctrl+Enter to run)'
                  : 'Write SQL query here… (Ctrl+Enter or F9 to run)'
              }
              spellCheck={false}
            />

            {activeQuery.error && <p className="chat-error ssh-sftp-error" role="alert">{activeQuery.error}</p>}

            <div className="db-grid-wrap">
              {activeQuery.result && activeQuery.result.columns.length > 0 && (
                <table className="settings-table db-grid">
                  <thead>
                    <tr>{activeQuery.result.columns.map((c) => <th key={c}>{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {activeQuery.result.rows.map((row, idx) => (
                      <tr key={idx}>
                        {activeQuery.result!.columns.map((c) => (
                          <td key={c}>
                            {row[c] === null || row[c] === undefined ? <span className="db-null">NULL</span> : String(row[c])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </section>

      {insertOpen && dataResult && (
        <div className="ssh-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setInsertOpen(false); }}>
          <div className="ssh-modal" role="dialog" aria-modal="true" aria-label="Insert row">
            <header className="ssh-modal-header">
              <strong>Insert into {activeTable}</strong>
              <button type="button" className="ui-button popup-btn popup-btn-cancel" aria-label="Close" onClick={() => setInsertOpen(false)}>
                <X size={15} />
              </button>
            </header>
            <div className="ssh-modal-body">
              <div className="ssh-form-grid">
                {dataResult.columns.map((col) => (
                  <label key={col} className="ssh-field">
                    <span>{col}</span>
                    <input
                      type="text"
                      value={insertValues[col] ?? ''}
                      onChange={(e) => setInsertValues((prev) => ({ ...prev, [col]: e.target.value }))}
                      placeholder="Default / NULL"
                    />
                  </label>
                ))}
              </div>
              <footer className="ssh-modal-footer">
                <button type="button" className="ui-button popup-btn popup-btn-cancel" onClick={() => setInsertOpen(false)} title="Cancel" aria-label="Cancel">
                  <X size={15} />
                </button>
                <button type="button" className="ui-button popup-btn popup-btn-confirm" onClick={() => void handleInsertRow()} title="Insert row" aria-label="Insert row">
                  <Check size={16} />
                </button>
              </footer>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
