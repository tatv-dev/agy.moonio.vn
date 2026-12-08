import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { api, ApiError, buildWsUrl } from '../lib/api';
import type { AgentMessage, AgentSession, PermissionRequest, Project } from '../lib/types';

interface AgyChatPanelProps {
  project: Project | null;
}

export function AgyChatPanel({ project }: AgyChatPanelProps) {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [activeSession, setActiveSession] = useState<AgentSession | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [mode, setMode] = useState<'acp' | 'headless'>('acp');
  const [status, setStatus] = useState<'idle' | 'running' | 'stopped'>('idle');
  const [streamText, setStreamText] = useState('');
  const [streamThought, setStreamThought] = useState('');
  const [showThought, setShowThought] = useState(false);
  const [permissionReq, setPermissionReq] = useState<PermissionRequest | null>(null);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamText, permissionReq]);

  async function loadSessions(projId: string) {
    try {
      const res = await api<{ sessions: AgentSession[] }>(`/api/projects/${projId}/sessions`);
      setSessions(res.sessions);
      if (res.sessions.length > 0) {
        setActiveSession(res.sessions[0]);
      } else {
        setActiveSession(null);
        setMessages([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load sessions');
    }
  }

  useEffect(() => {
    setSessions([]);
    setActiveSession(null);
    setMessages([]);
    setStreamText('');
    setStreamThought('');
    setPermissionReq(null);
    if (project) loadSessions(project.id);
  }, [project?.id]);

  async function loadMessages(sessionId: string) {
    try {
      const res = await api<{ messages: AgentMessage[] }>(`/api/sessions/${sessionId}/messages`);
      setMessages(res.messages);
    } catch {
      // Ignore
    }
  }

  useEffect(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (!activeSession) return;

    loadMessages(activeSession.id);
    const ws = new WebSocket(buildWsUrl(`/ws/acp?sessionId=${encodeURIComponent(activeSession.id)}`));
    wsRef.current = ws;

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type: string;
          payload?: Record<string, unknown>;
        };
        const p = msg.payload ?? {};
        if (msg.type === 'status') {
          const next = p.status as 'idle' | 'running' | 'stopped';
          if (next) setStatus(next);
        } else if (msg.type === 'message_chunk') {
          setStreamText((prev) => prev + String(p.text ?? ''));
        } else if (msg.type === 'thought_chunk') {
          setStreamThought((prev) => prev + String(p.text ?? ''));
        } else if (msg.type === 'tool_call') {
          setMessages((prev) => [
            ...prev,
            {
              id: `tool-${Date.now()}-${Math.random()}`,
              role: 'tool',
              content: p,
              createdAt: Date.now(),
            },
          ]);
        } else if (msg.type === 'permission_request') {
          setPermissionReq(p as unknown as PermissionRequest);
        } else if (msg.type === 'turn_complete') {
          setStreamText('');
          setStreamThought('');
          setPermissionReq(null);
          loadMessages(activeSession.id);
        } else if (msg.type === 'error') {
          setError(String(p.message ?? 'Agent error'));
          setStreamText('');
        }
      } catch {
        // Ignore parse error
      }
    };

    return () => {
      ws.close();
    };
  }, [activeSession?.id]);

  async function handleNewSession() {
    if (!project) return;
    setError('');
    try {
      const res = await api<{ session: AgentSession }>(`/api/projects/${project.id}/sessions`, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      setSessions((prev) => [res.session, ...prev]);
      setActiveSession(res.session);
      setMessages([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create session');
    }
  }

  async function handleDeleteSession() {
    if (!activeSession || !project) return;
    await api(`/api/sessions/${activeSession.id}`, { method: 'DELETE' });
    await loadSessions(project.id);
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || !project) return;
    setError('');

    let targetSession = activeSession;
    if (!targetSession) {
      const res = await api<{ session: AgentSession }>(`/api/projects/${project.id}/sessions`, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      targetSession = res.session;
      setSessions((prev) => [res.session, ...prev]);
      setActiveSession(res.session);
      // Wait briefly for WS connection
      await new Promise((r) => setTimeout(r, 250));
    }

    const text = prompt.trim();
    setPrompt('');
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', content: { text }, createdAt: Date.now() },
    ]);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'prompt', text }));
    } else {
      setError('WebSocket not connected yet. Please retry.');
    }
  }

  function handlePermission(optionId: string | null) {
    if (!permissionReq || !wsRef.current) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'permission_response',
        rpcId: permissionReq.rpcId,
        optionId,
      }),
    );
    setPermissionReq(null);
  }

  if (!project) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center" style={{ color: 'var(--muted)' }}>
        <Bot size={24} className="mb-2" />
        <p className="text-xs">Select a project to start controlling Antigravity.</p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      {/* Session Header */}
      <div
        className="px-3 py-2 border-b flex items-center justify-between gap-2 shrink-0"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Bot size={15} style={{ color: 'var(--accent)' }} className="shrink-0" />
          <select
            value={activeSession?.id ?? ''}
            onChange={(e) => {
              const found = sessions.find((s) => s.id === e.target.value);
              if (found) setActiveSession(found);
            }}
            className="text-xs font-mono px-2 py-1 border outline-none min-w-0 flex-1 max-w-[200px]"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            {sessions.length === 0 ? (
              <option value="">New session</option>
            ) : (
              sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({s.mode})
                </option>
              ))
            )}
          </select>

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'acp' | 'headless')}
            className="text-[11px] font-mono px-1.5 py-1 border outline-none"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--muted)' }}
            title="Execution mode"
          >
            <option value="acp">ACP</option>
            <option value="headless">Headless</option>
          </select>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className="px-1.5 py-0.5 border text-[10px] font-mono uppercase"
            style={{
              borderColor: status === 'running' ? 'var(--accent)' : 'var(--border)',
              color: status === 'running' ? 'var(--accent)' : 'var(--muted)',
            }}
          >
            {status}
          </span>
          <button
            type="button"
            onClick={handleNewSession}
            className="p-1.5 border cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            title="New session"
          >
            <Plus size={13} />
          </button>
          {activeSession && (
            <button
              type="button"
              onClick={handleDeleteSession}
              className="p-1.5 border cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
              title="Delete session"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Messages Stream */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.map((m) => {
          if (m.role === 'tool') {
            const title = String(m.content.title ?? m.content.name ?? m.content.kind ?? 'Tool Call');
            return (
              <div
                key={m.id}
                className="px-2.5 py-1.5 border text-xs font-mono flex items-center gap-2"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--muted)',
                }}
              >
                <Wrench size={12} style={{ color: 'var(--accent)' }} />
                <span className="truncate">{title}</span>
              </div>
            );
          }

          if (m.role === 'system') {
            return (
              <div
                key={m.id}
                className="px-2.5 py-2 border text-xs font-mono"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                {String(m.content.error ?? m.content.text ?? '')}
              </div>
            );
          }

          const isUser = m.role === 'user';
          const text = String(m.content.text ?? '');
          return (
            <div
              key={m.id}
              className={`p-3 border text-xs whitespace-pre-wrap break-words ${
                isUser ? 'ml-6' : 'mr-2'
              }`}
              style={{
                backgroundColor: isUser ? 'var(--surface-2)' : 'var(--surface)',
                borderColor: isUser ? 'var(--accent)' : 'var(--border)',
              }}
            >
              <div className="text-[10px] font-mono uppercase mb-1" style={{ color: 'var(--muted)' }}>
                {isUser ? 'You' : 'Antigravity'}
              </div>
              <div className="leading-relaxed">{text}</div>
            </div>
          );
        })}

        {streamThought && (
          <div className="border p-2 text-xs" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>
            <button
              type="button"
              onClick={() => setShowThought((v) => !v)}
              className="flex items-center gap-1 text-[11px] font-mono cursor-pointer"
              style={{ color: 'var(--muted)' }}
            >
              {showThought ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <span>Reasoning</span>
            </button>
            {showThought && (
              <div className="mt-1.5 font-mono text-[11px] whitespace-pre-wrap" style={{ color: 'var(--muted)' }}>
                {streamThought}
              </div>
            )}
          </div>
        )}

        {streamText && (
          <div
            className="p-3 border text-xs whitespace-pre-wrap break-words mr-2"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="text-[10px] font-mono uppercase mb-1" style={{ color: 'var(--accent)' }}>
              Antigravity (streaming)
            </div>
            <div className="leading-relaxed">{streamText}</div>
          </div>
        )}

        {permissionReq && (
          <div
            className="p-3 border space-y-2"
            style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--warning)' }}
          >
            <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--warning)' }}>
              <ShieldAlert size={15} />
              <span>Permission Required</span>
            </div>
            <div className="text-xs font-mono" style={{ color: 'var(--text)' }}>
              {permissionReq.toolCall?.title || permissionReq.toolCall?.kind || 'Tool execution request'}
            </div>
            <div className="flex flex-wrap gap-2">
              {(permissionReq.options && permissionReq.options.length > 0
                ? permissionReq.options
                : [{ optionId: 'allow_once', name: 'Approve' }]
              ).map((opt) => (
                <button
                  key={opt.optionId}
                  type="button"
                  onClick={() => handlePermission(opt.optionId)}
                  className="px-2.5 py-1 text-xs font-medium flex items-center gap-1 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  <Check size={12} />
                  <span>{opt.name}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => handlePermission(null)}
                className="px-2.5 py-1 border text-xs flex items-center gap-1 cursor-pointer"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                <X size={12} />
                <span>Deny</span>
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 border text-xs font-mono" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
            {error}
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Prompt Input */}
      <form
        onSubmit={handleSend}
        className="p-2.5 border-t flex items-end gap-2 shrink-0"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <textarea
          rows={2}
          placeholder="Instruct Antigravity..."
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend(e);
            }
          }}
          className="flex-1 px-2.5 py-1.5 border text-xs outline-none resize-none"
          style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
        />
        {status === 'running' ? (
          <button
            type="button"
            onClick={() => wsRef.current?.send(JSON.stringify({ type: 'cancel' }))}
            className="p-2.5 border cursor-pointer shrink-0"
            style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            title="Stop"
          >
            <Square size={15} />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!prompt.trim()}
            className="p-2.5 cursor-pointer shrink-0 disabled:opacity-40"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            title="Send prompt"
          >
            <Send size={15} />
          </button>
        )}
      </form>
    </div>
  );
}
