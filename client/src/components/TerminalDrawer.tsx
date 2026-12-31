import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Eraser, History, Plus, RotateCw, Search, Terminal, Trash2, X } from 'lucide-react';
import { api, buildWsUrl } from '../lib/api';
import {
  attachTerminalClipboardShortcuts,
  attachTerminalContextMenu,
  createCommandLineTracker,
} from '../lib/xterm-clipboard';
import { TerminalSearchBar } from './TerminalSearchBar';
import { TerminalHistoryPopover, type TerminalHistoryItem } from './TerminalHistoryPopover';
import type { Project } from '../lib/types';

interface TerminalDrawerProps {
  project: Project | null;
  theme: 'dark' | 'light';
  onClose?: () => void;
}

type TerminalItem = {
  id: string;
  shellName: string;
  connected: boolean;
  exited: boolean;
};

type TerminalActions = {
  sendKey: (seq: string) => void;
  clear: () => void;
  restart: () => void;
  openSearch: () => void;
  focus: () => void;
};

const MAX_TERMINALS = 12;

function createTerminalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

interface TerminalPaneProps {
  projectId: string;
  terminalId: string;
  theme: 'dark' | 'light';
  active: boolean;
  onMeta: (shellName: string) => void;
  onStatus: (connected: boolean, exited: boolean) => void;
  onCommand: (command: string) => void;
  onOpenSearch: () => void;
  searchOpen: boolean;
  onCloseSearch: () => void;
  registerActions: (id: string, actions: TerminalActions | null) => void;
}

function TerminalPane({
  projectId,
  terminalId,
  theme,
  active,
  onMeta,
  onStatus,
  onCommand,
  onOpenSearch,
  searchOpen,
  onCloseSearch,
  registerActions,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const onMetaRef = useRef(onMeta);
  const onStatusRef = useRef(onStatus);
  const onCommandRef = useRef(onCommand);
  const onOpenSearchRef = useRef(onOpenSearch);
  onMetaRef.current = onMeta;
  onStatusRef.current = onStatus;
  onCommandRef.current = onCommand;
  onOpenSearchRef.current = onOpenSearch;

  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [searchAddon, setSearchAddon] = useState<SearchAddon | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: 'JetBrains Mono, ui-monospace, monospace',
      theme:
        theme === 'dark'
          ? { background: '#09090b', foreground: '#f4f4f5', cursor: '#3b82f6' }
          : { background: '#ffffff', foreground: '#0f172a', cursor: '#2563eb' },
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new WebLinksAddon());
    term.open(containerRef.current);
    attachTerminalClipboardShortcuts(term, {
      onFind: () => onOpenSearchRef.current(),
    });
    const detachContextMenu = attachTerminalContextMenu(containerRef.current, term, (text) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'input', data: text }));
      }
    });
    const cmdTracker = createCommandLineTracker((cmd) => onCommandRef.current(cmd));

    try {
      fit.fit();
    } catch {
      // Ignore initial layout timing
    }

    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;
    setSearchAddon(search);

    const restartParam = reconnectSeq > 0 ? '&restart=1' : '';
    const ws = new WebSocket(
      buildWsUrl(
        `/ws/pty?projectId=${encodeURIComponent(projectId)}&terminalId=${encodeURIComponent(terminalId)}&cols=${term.cols}&rows=${term.rows}${restartParam}`,
      ),
    );
    wsRef.current = ws;

    ws.onopen = () => {
      onStatusRef.current(true, false);
      try {
        fit.fit();
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      } catch {
        // Ignore
      }
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type: string;
          data?: string;
          message?: string;
          code?: number;
          shellName?: string;
        };
        if (msg.type === 'meta' && msg.shellName) {
          onMetaRef.current(msg.shellName);
        } else if (msg.type === 'data' && msg.data) {
          term.write(msg.data);
        } else if (msg.type === 'error' && msg.message) {
          term.writeln(`\r\n[error] ${msg.message}`);
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n[process exited with code ${msg.code ?? 0}]`);
          onStatusRef.current(false, true);
        }
      } catch {
        // Ignore
      }
    };

    ws.onclose = () => {
      onStatusRef.current(false, false);
    };

    const dataDisp = term.onData((data) => {
      cmdTracker.feed(data);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const obs = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width || !entry.contentRect.height) return;
      try {
        fit.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {
        // Ignore
      }
    });
    obs.observe(containerRef.current);

    registerActions(terminalId, {
      sendKey: (seq: string) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: seq }));
          term.focus();
        }
      },
      clear: () => {
        term.clear();
        term.focus();
      },
      restart: () => {
        setReconnectSeq((s) => s + 1);
      },
      openSearch: () => {
        onOpenSearchRef.current();
      },
      focus: () => {
        term.focus();
      },
    });

    return () => {
      registerActions(terminalId, null);
      detachContextMenu();
      obs.disconnect();
      dataDisp.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      setSearchAddon(null);
      wsRef.current = null;
    };
  }, [projectId, terminalId, reconnectSeq, registerActions]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.theme =
      theme === 'dark'
        ? { background: '#09090b', foreground: '#f4f4f5', cursor: '#3b82f6' }
        : { background: '#ffffff', foreground: '#0f172a', cursor: '#2563eb' };
  }, [theme]);

  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      const fit = fitRef.current;
      const term = termRef.current;
      const ws = wsRef.current;
      if (!fit || !term) return;
      try {
        fit.fit();
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
        term.focus();
      } catch {
        // Ignore
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);

  return (
    <>
      <div ref={containerRef} className="terminal-pane" hidden={!active} />
      {active && (
        <TerminalSearchBar
          open={searchOpen}
          searchAddon={searchAddon}
          onClose={() => {
            onCloseSearch();
            termRef.current?.focus();
          }}
        />
      )}
    </>
  );
}

export function TerminalDrawer({ project, theme, onClose }: TerminalDrawerProps) {
  const [terminals, setTerminals] = useState<TerminalItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<TerminalHistoryItem[]>([]);
  const actionsRef = useRef<Map<string, TerminalActions>>(new Map());
  const historyScope = project ? `project:${project.id}` : '';

  const recordCommand = useCallback(
    (command: string) => {
      if (!historyScope) return;
      void api<{ commands: TerminalHistoryItem[] }>('/api/terminal/history', {
        method: 'POST',
        body: JSON.stringify({ scope: historyScope, command }),
      })
        .then((res) => setHistoryItems(res.commands))
        .catch(() => {});
    },
    [historyScope],
  );

  const clearHistory = useCallback(() => {
    if (!historyScope) return;
    void api(`/api/terminal/history?scope=${encodeURIComponent(historyScope)}`, {
      method: 'DELETE',
    })
      .then(() => setHistoryItems([]))
      .catch(() => {});
  }, [historyScope]);

  useEffect(() => {
    if (!historyScope) {
      setHistoryItems([]);
      return;
    }
    const controller = new AbortController();
    void api<{ commands: TerminalHistoryItem[] }>(
      `/api/terminal/history?scope=${encodeURIComponent(historyScope)}`,
      { cache: 'no-store', signal: controller.signal },
    )
      .then((res) => {
        if (!controller.signal.aborted) setHistoryItems(res.commands);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [historyScope]);

  const registerActions = useCallback((id: string, actions: TerminalActions | null) => {
    if (actions) actionsRef.current.set(id, actions);
    else actionsRef.current.delete(id);
  }, []);

  useEffect(() => {
    if (!project) {
      setTerminals([]);
      setActiveId(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    api<{ terminals: Array<{ id: string; shellName: string; alive: boolean }> }>(
      `/api/projects/${encodeURIComponent(project.id)}/terminals`,
      { cache: 'no-store', signal: controller.signal },
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.terminals.length > 0) {
          setTerminals(
            res.terminals.map((t) => ({
              id: t.id,
              shellName: t.shellName,
              connected: false,
              exited: false,
            })),
          );
          setActiveId(res.terminals[0].id);
        } else {
          const initial: TerminalItem = {
            id: createTerminalId(),
            shellName: 'shell',
            connected: false,
            exited: false,
          };
          setTerminals([initial]);
          setActiveId(initial.id);
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        const initial: TerminalItem = {
          id: createTerminalId(),
          shellName: 'shell',
          connected: false,
          exited: false,
        };
        setTerminals([initial]);
        setActiveId(initial.id);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [project?.id]);

  function addTerminal() {
    if (!project || terminals.length >= MAX_TERMINALS) return;
    const next: TerminalItem = {
      id: createTerminalId(),
      shellName: 'shell',
      connected: false,
      exited: false,
    };
    setTerminals((prev) => [...prev, next]);
    setActiveId(next.id);
  }

  function removeTerminal(id: string) {
    if (!project) return;
    setTerminals((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      if (idx === -1) return prev;
      const next = prev.filter((t) => t.id !== id);
      if (activeId === id) {
        const fallback = next[idx] ?? next[idx - 1] ?? null;
        setActiveId(fallback?.id ?? null);
      }
      return next;
    });
    void api(`/api/projects/${encodeURIComponent(project.id)}/terminals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }).catch(() => {});
  }

  const activeActions = activeId ? actionsRef.current.get(activeId) : undefined;

  if (!project) {
    return (
      <div className="h-full flex items-center justify-center text-xs" style={{ color: 'var(--muted)' }}>
        Select a project to open VPS terminal.
      </div>
    );
  }

  return (
    <div className="terminal-shell">
      <header className="terminal-header">
        <div className="terminal-header-title">
          <Terminal size={14} aria-hidden="true" style={{ color: 'var(--accent)' }} />
          <strong>Terminal</strong>
          {terminals.length > 1 && <span className="terminal-count">{terminals.length}</span>}
        </div>

        <div className="terminal-header-actions">
          <button
            type="button"
            onClick={addTerminal}
            disabled={terminals.length >= MAX_TERMINALS}
            className="ui-button terminal-icon-btn"
            aria-label="New terminal"
            title={terminals.length >= MAX_TERMINALS ? `Maximum ${MAX_TERMINALS} terminals` : 'New terminal'}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setHistoryOpen(false);
              setSearchOpen((v) => !v);
            }}
            disabled={!activeId}
            className="ui-button terminal-icon-btn"
            aria-label="Find in terminal"
            aria-pressed={searchOpen}
            title="Find in terminal (Ctrl+F)"
          >
            <Search size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setHistoryOpen((v) => !v);
            }}
            disabled={!activeId}
            className="ui-button terminal-icon-btn"
            aria-label="Recent commands"
            aria-pressed={historyOpen}
            title="Recent commands (last 30)"
          >
            <History size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => activeActions?.clear()}
            disabled={!activeId}
            className="ui-button terminal-icon-btn"
            aria-label="Clear active terminal"
            title="Clear active terminal"
          >
            <Eraser size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => activeActions?.restart()}
            disabled={!activeId}
            className="ui-button terminal-icon-btn"
            aria-label="Restart active terminal"
            title="Restart active terminal"
          >
            <RotateCw size={13} aria-hidden="true" />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="ui-button terminal-icon-btn"
              aria-label="Hide terminal dock"
              title="Hide terminal dock (keeps sessions running)"
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {/* Mobile Touch Key Toolbar */}
      <div
        className="flex lg:hidden items-center gap-1 px-2 py-1 border-b overflow-x-auto shrink-0 font-mono text-[11px]"
        style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
      >
        {[
          { label: 'Esc', seq: '\x1b' },
          { label: 'Tab', seq: '\t' },
          { label: 'Ctrl+C', seq: '\x03' },
          { label: 'Ctrl+D', seq: '\x04' },
          { label: 'Up', seq: '\x1b[A' },
          { label: 'Down', seq: '\x1b[B' },
          { label: 'Enter', seq: '\r' },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            disabled={!activeId}
            onClick={() => activeActions?.sendKey(k.seq)}
            className="px-2 py-1 border shrink-0 cursor-pointer"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div className="terminal-body">
        <div className="terminal-stage" style={{ position: 'relative' }}>
          <TerminalHistoryPopover
            open={historyOpen}
            items={historyItems}
            onInsert={(cmd, execute) => {
              activeActions?.sendKey(execute ? `${cmd}\r` : cmd);
              if (execute) recordCommand(cmd);
            }}
            onClear={clearHistory}
            onClose={() => {
              setHistoryOpen(false);
              activeActions?.focus();
            }}
          />
          {loading ? (
            <p className="terminal-empty">Loading terminals…</p>
          ) : terminals.length === 0 ? (
            <div className="terminal-empty">
              <p>No open terminals.</p>
              <button type="button" className="ui-button settings-secondary" onClick={addTerminal}>
                <Plus size={14} aria-hidden="true" /> New terminal
              </button>
            </div>
          ) : (
            terminals.map((t) => (
              <TerminalPane
                key={t.id}
                projectId={project.id}
                terminalId={t.id}
                theme={theme}
                active={t.id === activeId}
                onMeta={(shellName) =>
                  setTerminals((prev) =>
                    prev.map((item) => (item.id === t.id ? { ...item, shellName } : item)),
                  )
                }
                onStatus={(connected, exited) =>
                  setTerminals((prev) =>
                    prev.map((item) =>
                      item.id === t.id
                        ? { ...item, connected, exited: exited ? true : connected ? false : item.exited }
                        : item,
                    ),
                  )
                }
                onCommand={recordCommand}
                onOpenSearch={() => {
                  setHistoryOpen(false);
                  setSearchOpen(true);
                }}
                searchOpen={searchOpen}
                onCloseSearch={() => setSearchOpen(false)}
                registerActions={registerActions}
              />
            ))
          )}
        </div>

        {terminals.length > 0 && (
          <aside className="terminal-sidebar" role="tablist" aria-label="Open terminals">
            {terminals.map((t) => {
              const isActive = t.id === activeId;
              return (
                <div key={t.id} className="terminal-tab" data-active={isActive}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className="terminal-tab-btn"
                    onClick={() => setActiveId(t.id)}
                    title={`${t.shellName} (${t.id})`}
                  >
                    <Terminal size={13} aria-hidden="true" />
                    <span
                      className="terminal-tab-dot"
                      data-state={t.connected ? 'connected' : t.exited ? 'exited' : 'idle'}
                      aria-hidden="true"
                    />
                    <span className="terminal-tab-name">{t.shellName}</span>
                  </button>
                  <button
                    type="button"
                    className="terminal-tab-kill"
                    aria-label={`Close ${t.shellName}`}
                    title="Kill terminal"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeTerminal(t.id);
                    }}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </aside>
        )}
      </div>
    </div>
  );
}
