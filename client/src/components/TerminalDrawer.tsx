import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Play, RotateCw, Terminal, Trash2 } from 'lucide-react';
import { buildWsUrl } from '../lib/api';
import type { Project } from '../lib/types';

interface TerminalDrawerProps {
  project: Project | null;
  theme: 'dark' | 'light';
}

export function TerminalDrawer({ project, theme }: TerminalDrawerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [reconnectSeq, setReconnectSeq] = useState(0);

  useEffect(() => {
    if (!containerRef.current || !project) return;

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
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(containerRef.current);

    try {
      fit.fit();
    } catch {
      // Ignore initial layout timing
    }

    termRef.current = term;
    fitRef.current = fit;

    const restartParam = reconnectSeq > 0 ? '&restart=1' : '';
    const ws = new WebSocket(
      buildWsUrl(
        `/ws/pty?projectId=${encodeURIComponent(project.id)}&cols=${term.cols}&rows=${term.rows}${restartParam}`,
      ),
    );
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      try {
        fit.fit();
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      } catch {
        // Ignore
      }
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type: string; data?: string; message?: string; code?: number };
        if (msg.type === 'data' && msg.data) {
          term.write(msg.data);
        } else if (msg.type === 'error' && msg.message) {
          term.writeln(`\r\n[error] ${msg.message}`);
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n[process exited with code ${msg.code ?? 0}]`);
          setConnected(false);
        }
      } catch {
        // Ignore
      }
    };

    ws.onclose = () => {
      setConnected(false);
    };

    const dataDisp = term.onData((data) => {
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
      obs.disconnect();
      dataDisp.dispose();
      ws.close();
      term.dispose();
    };
  }, [project?.id, reconnectSeq]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.theme =
      theme === 'dark'
        ? { background: '#09090b', foreground: '#f4f4f5', cursor: '#3b82f6' }
        : { background: '#ffffff', foreground: '#0f172a', cursor: '#2563eb' };
  }, [theme]);

  function sendKey(seq: string) {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: seq }));
      termRef.current?.focus();
    }
  }

  if (!project) {
    return (
      <div className="h-full flex items-center justify-center text-xs" style={{ color: 'var(--muted)' }}>
        Select a project to open VPS terminal.
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      <div
        className="h-8 px-2.5 border-b flex items-center justify-between gap-2 shrink-0"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2 text-xs font-mono">
          <Terminal size={13} style={{ color: 'var(--accent)' }} />
          <span>PTY</span>
          <span
            className="w-2 h-2 inline-block"
            style={{ backgroundColor: connected ? 'var(--success)' : 'var(--danger)' }}
          />
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => sendKey('agy\r')}
            className="px-2 py-0.5 border text-[11px] font-mono flex items-center gap-1 cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            title="Run agy interactive CLI"
          >
            <Play size={10} />
            <span>agy</span>
          </button>
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            className="p-1 border cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
            title="Clear"
          >
            <Trash2 size={11} />
          </button>
          <button
            type="button"
            onClick={() => setReconnectSeq((s) => s + 1)}
            className="p-1 border cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
            title="Restart shell"
          >
            <RotateCw size={11} />
          </button>
        </div>
      </div>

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
          { label: 'agy', seq: 'agy\r' },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={() => sendKey(k.seq)}
            className="px-2 py-1 border shrink-0 cursor-pointer"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div ref={containerRef} className="flex-1 min-h-0 p-1" />
    </div>
  );
}
