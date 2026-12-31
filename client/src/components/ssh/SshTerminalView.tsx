import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Clipboard, Copy, Eraser, History, RotateCw, Search, ZoomIn, ZoomOut } from 'lucide-react';
import { api, buildWsUrl } from '../../lib/api';
import {
  attachTerminalClipboardShortcuts,
  attachTerminalContextMenu,
  copyTerminalText,
  createCommandLineTracker,
} from '../../lib/xterm-clipboard';
import { TerminalSearchBar } from '../TerminalSearchBar';
import { TerminalHistoryPopover, type TerminalHistoryItem } from '../TerminalHistoryPopover';

interface SshTerminalViewProps {
  serverId: string;
  serverName: string;
  theme: 'dark' | 'light';
  active: boolean;
}

export function SshTerminalView({ serverId, serverName, theme, active }: SshTerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [statusText, setStatusText] = useState(`Connecting to ${serverName}…`);
  const [fontSize, setFontSize] = useState(13);
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchAddon, setSearchAddon] = useState<SearchAddon | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<TerminalHistoryItem[]>([]);
  const historyScope = `ssh:${serverId}`;

  const sendKey = useCallback((seq: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: seq }));
      termRef.current?.focus();
    }
  }, []);

  const recordCommand = useCallback(
    (command: string) => {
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
    void api(`/api/terminal/history?scope=${encodeURIComponent(historyScope)}`, {
      method: 'DELETE',
    })
      .then(() => setHistoryItems([]))
      .catch(() => {});
  }, [historyScope]);

  useEffect(() => {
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

  useEffect(() => {
    if (!containerRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize,
      fontFamily: 'JetBrains Mono, Consolas, ui-monospace, monospace',
      scrollback: 5000,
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
      onFind: () => {
        setHistoryOpen(false);
        setSearchOpen(true);
      },
    });
    const detachContextMenu = attachTerminalContextMenu(containerRef.current, term, (text) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'input', data: text }));
      }
    });
    const cmdTracker = createCommandLineTracker((cmd) => recordCommand(cmd));

    try {
      fit.fit();
    } catch {
      // Ignore
    }

    termRef.current = term;
    fitRef.current = fit;
    setSearchAddon(search);
    setStatus('connecting');
    setStatusText(`Connecting to ${serverName}…`);

    const ws = new WebSocket(
      buildWsUrl(
        `/ws/ssh?serverId=${encodeURIComponent(serverId)}&cols=${term.cols}&rows=${term.rows}`,
      ),
    );
    wsRef.current = ws;

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type: string;
          state?: string;
          message?: string;
          data?: string;
          code?: number;
        };
        if (msg.type === 'status') {
          if (msg.state === 'connected') {
            setStatus('connected');
            setStatusText('Connected');
            try {
              fit.fit();
              ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
            } catch {
              // Ignore
            }
            term.focus();
          } else if (msg.message) {
            setStatus('connecting');
            setStatusText(msg.message);
          }
        } else if (msg.type === 'data' && msg.data) {
          term.write(msg.data);
        } else if (msg.type === 'error' && msg.message) {
          term.writeln(`\r\n\x1b[31m[error] ${msg.message}\x1b[0m`);
          setStatus('disconnected');
          setStatusText(msg.message);
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n\x1b[33m[session closed (code ${msg.code ?? 0})]\x1b[0m`);
          setStatus('disconnected');
          setStatusText('Disconnected');
        }
      } catch {
        // Ignore
      }
    };

    ws.onclose = () => {
      setStatus((prev) => (prev === 'disconnected' ? prev : 'disconnected'));
      setStatusText((prev) => (prev === 'Connected' || prev.startsWith('Connecting') ? 'Disconnected' : prev));
    };

    const disp = term.onData((data) => {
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

    return () => {
      detachContextMenu();
      obs.disconnect();
      disp.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      setSearchAddon(null);
      wsRef.current = null;
    };
  }, [serverId, serverName, reconnectSeq, recordCommand]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.theme =
      theme === 'dark'
        ? { background: '#09090b', foreground: '#f4f4f5', cursor: '#3b82f6' }
        : { background: '#ffffff', foreground: '#0f172a', cursor: '#2563eb' };
  }, [theme]);

  useEffect(() => {
    if (!termRef.current || !fitRef.current) return;
    termRef.current.options.fontSize = fontSize;
    try {
      fitRef.current.fit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({ type: 'resize', cols: termRef.current.cols, rows: termRef.current.rows }),
        );
      }
    } catch {
      // Ignore
    }
  }, [fontSize]);

  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      if (!fitRef.current || !termRef.current) return;
      try {
        fitRef.current.fit();
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({ type: 'resize', cols: termRef.current.cols, rows: termRef.current.rows }),
          );
        }
        termRef.current.focus();
      } catch {
        // Ignore
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);

  async function handleCopy() {
    const sel = termRef.current?.getSelection();
    if (sel) await copyTerminalText(sel);
  }

  async function handlePaste() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) sendKey(text.replace(/\r\n/g, '\r').replace(/\n/g, '\r'));
    } catch {
      // Ignore clipboard permission errors
    }
  }

  return (
    <div className="ssh-terminal" hidden={!active}>
      <div className="ssh-terminal-toolbar">
        <span
          className="settings-status"
          data-tone={status === 'connected' ? 'positive' : status === 'disconnected' ? 'danger' : 'warning'}
        >
          {statusText}
        </span>

        <div className="ssh-terminal-actions">
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => {
              setHistoryOpen(false);
              setSearchOpen((v) => !v);
            }}
            aria-pressed={searchOpen}
            title="Find in terminal (Ctrl+F)"
            aria-label="Find in terminal"
          >
            <Search size={14} />
          </button>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => {
              setSearchOpen(false);
              setHistoryOpen((v) => !v);
            }}
            aria-pressed={historyOpen}
            title="Recent commands (last 30)"
            aria-label="Recent commands"
          >
            <History size={14} />
          </button>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => setFontSize((s) => Math.max(10, s - 1))}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => setFontSize((s) => Math.min(22, s + 1))}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => void handleCopy()}
            title="Copy selection"
            aria-label="Copy selection"
          >
            <Copy size={14} />
          </button>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => void handlePaste()}
            title="Paste"
            aria-label="Paste"
          >
            <Clipboard size={14} />
          </button>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => { termRef.current?.clear(); termRef.current?.focus(); }}
            title="Clear"
            aria-label="Clear terminal"
          >
            <Eraser size={14} />
          </button>
          <button
            type="button"
            className="ui-button ssh-icon-btn"
            onClick={() => setReconnectSeq((s) => s + 1)}
            title="Reconnect"
            aria-label="Reconnect SSH"
          >
            <RotateCw size={14} />
          </button>
        </div>
      </div>

      <div className="ssh-terminal-keys"
        style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
      >
        {[
          { label: 'Esc', seq: '\x1b' },
          { label: 'Tab', seq: '\t' },
          { label: 'Ctrl+C', seq: '\x03' },
          { label: 'Ctrl+D', seq: '\x04' },
          { label: 'Up', seq: '\x1b[A' },
          { label: 'Down', seq: '\x1b[B' },
          { label: 'Left', seq: '\x1b[D' },
          { label: 'Right', seq: '\x1b[C' },
          { label: 'Enter', seq: '\r' },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={() => sendKey(k.seq)}
            onMouseDown={(event) => event.preventDefault()}
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <TerminalSearchBar
          open={searchOpen}
          searchAddon={searchAddon}
          onClose={() => {
            setSearchOpen(false);
            termRef.current?.focus();
          }}
        />
        <TerminalHistoryPopover
          open={historyOpen}
          items={historyItems}
          onInsert={(cmd, execute) => {
            sendKey(execute ? `${cmd}\r` : cmd);
            if (execute) recordCommand(cmd);
          }}
          onClear={clearHistory}
          onClose={() => {
            setHistoryOpen(false);
            termRef.current?.focus();
          }}
        />
        <div ref={containerRef} className="ssh-terminal-canvas" />
      </div>
    </div>
  );
}
