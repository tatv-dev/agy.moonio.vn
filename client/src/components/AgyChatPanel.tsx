import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Bot, Check, ChevronDown, CircleHelp, Copy, Cpu, Gauge, History, Plus, RefreshCw, Search, ShieldAlert, Sparkles, Square, Trash2, Wrench } from 'lucide-react';
import Markdown from 'react-markdown';
import { api, buildWsUrl } from '../lib/api';
import { AgyQuota } from './AgyQuota';
import { ComposerPopover } from './ComposerPopover';
import type { RequestConfirm } from './WorkspaceConfirm';
import type { AgentMessage, AgentSession, PermissionRequest, Project } from '../lib/types';

type Models = { options: { id: string; name: string; description?: string }[]; currentId: string | null };
type LinkState = 'connecting' | 'ready' | 'offline';
type Provider = 'acp' | 'codex';
const suggestions = ['Explain this codebase', 'Review the current changes', 'Help me plan a feature'];

export function AgyChatPanel({ project, onOpenProjects, canViewQuota, onOpenAccounts, codexConnected, requestConfirm }: { project: Project; onOpenProjects: () => void; canViewQuota: boolean; onOpenAccounts?: () => void; codexConnected: boolean; requestConfirm: RequestConfirm }) {
  const [quotaRevision, setQuotaRevision] = useState(0);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [session, setSession] = useState<AgentSession>();
  const [mode, setMode] = useState<Provider>('acp');
  const [providerNotice, setProviderNotice] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [tools, setTools] = useState<Record<string, Record<string, unknown>>>({});
  const [stream, setStream] = useState('');
  const [activity, setActivity] = useState('');
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [link, setLink] = useState<LinkState>('offline');
  const [models, setModels] = useState<Models>();
  const [changing, setChanging] = useState(false);
  const [modelError, setModelError] = useState('');
  const [modelLoadFailed, setModelLoadFailed] = useState(false);
  const [error, setError] = useState('');
  const [reconnect, setReconnect] = useState(0);
  const socket = useRef<WebSocket | null>(null);
  const queued = useRef<{ id: string; text: string } | null>(null);
  const sending = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const keepBottom = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingConversation = useRef({ id: session?.id, running });
  pendingConversation.current = { id: session?.id, running };

  useEffect(() => {
    let active = true;
    api<{ sessions: AgentSession[] }>(`/api/projects/${project.id}/sessions`).then(data => {
      if (active) setSessions(previous => [...previous, ...data.sessions.filter(s => !previous.some(item => item.id === s.id))]);
    }).catch(err => { if (active) setError(String(err.message)); });
    return () => { active = false; };
  }, [project.id]);

  useEffect(() => {
    if (keepBottom.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages, stream, activity, permissions, tools]);

  useEffect(() => {
    if (input.current) {
      input.current.style.height = 'auto';
      input.current.style.height = `${Math.min(180, input.current.scrollHeight)}px`;
    }
  }, [prompt]);

  function send(data: object) {
    if (socket.current?.readyState !== WebSocket.OPEN) return false;
    socket.current.send(JSON.stringify(data));
    return true;
  }

  function publish(text: string, ws: WebSocket) {
    keepBottom.current = true;
    ws.send(JSON.stringify({ type: 'prompt', text }));
    setMessages(previous => [...previous, { id: `local-${Date.now()}`, role: 'user', content: { text }, createdAt: Date.now() }]);
    setPrompt(previous => previous.trim() === text ? '' : previous);
    setRunning(true);
  }

  useEffect(() => {
    setMessages([]);
    setStream('');
    setActivity('');
    setTools({});
    setPermissions([]);
    setModels(undefined);
    setChanging(false);
    setModelError('');
    setModelLoadFailed(false);
    setRunning(false);
    sending.current = false;
    keepBottom.current = true;
    if (!session) { setLink('offline'); return; }
    let active = true;
    let request = 0;
    async function refresh(clearTurn = false) {
      const sequence = ++request;
      try {
        const data = await api<{ messages: AgentMessage[] }>(`/api/sessions/${session!.id}/messages`);
        if (!active || request !== sequence || (!clearTurn && (sending.current || queued.current?.id === session!.id))) return;
        setMessages(data.messages);
        if (data.messages.length && session) {
          const updated = { ...session, updated_at: data.messages[data.messages.length - 1].createdAt };
          setSessions(previous => [updated, ...previous.filter(item => item.id !== updated.id)].sort((a, b) => b.updated_at - a.updated_at));
        }
        if (clearTurn) { setStream(''); setActivity(''); setTools({}); }
      } catch (err) { if (active && request === sequence) setError(err instanceof Error ? err.message : 'Could not load conversation.'); }
    }
    void refresh();
    setLink('connecting');
    const ws = new WebSocket(buildWsUrl(`/ws/acp?sessionId=${encodeURIComponent(session.id)}`));
    socket.current = ws;
    ws.onopen = () => {
      if (!active) return;
      setLink('ready');
      const first = queued.current;
      if (first?.id === session.id) {
        queued.current = null;
        sending.current = true;
        publish(first.text, ws);
      } else if (session.mode !== 'headless') ws.send(JSON.stringify({ type: 'prepare' }));
    };
    ws.onclose = () => {
      if (!active) return;
      setLink('offline'); setRunning(false); setChanging(false); sending.current = false;
      if (queued.current?.id === session.id) queued.current = null;
    };
    ws.onmessage = event => {
      if (!active) return;
      try {
        const { type, payload: p = {} } = JSON.parse(event.data);
        switch (type) {
          case 'status': setRunning(p.status === 'running'); break;
          case 'models': setModels({ options: Array.isArray(p.options) ? p.options : [], currentId: p.currentId ?? null }); setChanging(false); setModelError(''); setModelLoadFailed(false); break;
          case 'model_error': setModelError(String(p.message ?? 'Model is unavailable.')); setModelLoadFailed(true); setChanging(false); break;
          case 'message_chunk': setStream(prev => prev + String(p.text ?? '')); break;
          case 'thought_chunk': setActivity(prev => (prev + String(p.text ?? '')).slice(-16000)); break;
          case 'tool_call': case 'tool_call_update': {
            const id = String(p.toolCallId ?? p.id ?? `tool-${Date.now()}-${Math.random()}`);
            setTools(prev => ({ ...prev, [id]: { ...prev[id], ...p } }));
            break;
          }
          case 'permission_request': setPermissions(prev => [...prev.filter(item => item.rpcId !== p.rpcId), p]); break;
          case 'turn_complete':
            setRunning(false); setPermissions([]); sending.current = false; void refresh(true);
            if (canViewQuota && session.mode !== 'codex') setQuotaRevision(value => value + 1);
            break;
          case 'error': setError(String(p.message ?? 'Agent request failed.')); setRunning(false); setChanging(false); setPermissions([]); sending.current = false; void refresh(); break;
        }
      } catch { /* Ignore invalid events. */ }
    };
    return () => { active = false; if (socket.current === ws) socket.current = null; ws.close(); };
  }, [session?.id, reconnect, canViewQuota]);

  const selectedProvider: Provider = (session?.mode ?? mode) === 'codex' ? 'codex' : 'acp';
  const canStartNew = !busy && !running && !changing && !sending.current && !(session && link === 'connecting');

  function startDraft(next: Provider, keepPrompt = false) {
    if (!canStartNew || sending.current) return;
    queued.current = null;
    setMode(next);
    setSession(undefined);
    setError('');
    setModelError('');
    setHistoryOpen(false);
    if (!keepPrompt) setPrompt('');
  }

  function switchProvider(next: Provider) {
    if (!canStartNew || next === selectedProvider) return;
    if (next === 'codex' && !codexConnected) { onOpenAccounts?.(); return; }
    setProviderNotice(session && sessions.some(item => item.id === session.id) ? `New ${next === 'codex' ? 'Codex' : 'Antigravity'} conversation. The previous conversation is in History.` : '');
    startDraft(next, true);
  }

  async function create(text?: string) {
    if (busy || (mode === 'codex' && !codexConnected)) return;
    setBusy(true); setError('');
    try {
      const data = await api<{ session: AgentSession }>(`/api/projects/${project.id}/sessions`, {
        method: 'POST', body: JSON.stringify({ mode, ...(text ? { title: text.replace(/\s+/g, ' ').slice(0, 70) } : {}) }),
      });
      if (text) queued.current = { id: data.session.id, text };
      setSession(data.session);
      setProviderNotice('');
      setHistoryOpen(false);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create conversation.'); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || running || busy || changing || sending.current || (selectedProvider === 'codex' && (!codexConnected || (session && !models?.options.length)))) return;
    setError('');
    if (!session) { void create(text); return; }
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN) {
      sending.current = true;
      publish(text, ws);
    }
  }

  async function remove() {
    if (!session || pendingConversation.current.id !== session.id || pendingConversation.current.running) return;
    try {
      await api(`/api/sessions/${session.id}`, { method: 'DELETE' });
      setSessions(prev => prev.filter(item => item.id !== session.id));
      setSession(current => current?.id === session.id ? undefined : current);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not delete conversation.'); }
  }

  const isEmpty = !messages.length && !stream && !activity && !Object.keys(tools).length;
  const provider = session?.mode ?? mode;
  const isHeadless = provider === 'headless';
  const isCodex = selectedProvider === 'codex';
  const showCodexOption = codexConnected || isCodex || Boolean(onOpenAccounts);
  const providerName = isCodex ? 'Codex' : 'Antigravity';
  const modelName = models?.options.find(model => model.id === models.currentId)?.name ?? 'Provider default';

  function changeModel(modelId: string) {
    if (modelId === models?.currentId) return;
    setModelError('');
    if (send({ type: 'set_model', modelId })) setChanging(true);
  }
  return <section className="chat-shell" aria-label="Agent conversation">
    <header className="chat-header">
      <div className="chat-heading"><Bot size={18} /><div><strong>{session?.title ?? 'New conversation'}</strong><small>{project.name} · {isCodex ? 'Codex' : 'Antigravity'}{running ? ' · Working' : session && link === 'connecting' ? ' · Connecting' : ''}</small></div></div>
      <div className="chat-header-actions">
        <button type="button" className="ui-button" aria-label="Conversation history" aria-expanded={historyOpen} onClick={() => setHistoryOpen(v => !v)}><History size={16} /><span className="chat-action-label">History</span></button>
        <button type="button" className="ui-button" aria-label="New conversation" onClick={() => { setProviderNotice(''); startDraft(selectedProvider); input.current?.focus(); }} disabled={!canStartNew}><Plus size={17} /><span className="chat-action-label">New</span></button>
      </div>
    </header>
    {historyOpen && <section className="chat-history" aria-label="Conversation history">
        <div className="chat-history-title"><strong>Conversations</strong>{session && <button type="button" className="ui-button" aria-label="Delete active conversation" disabled={running} onClick={() => requestConfirm({ message: 'Delete this conversation and its history?', label: 'Delete conversation', run: () => void remove() })}><Trash2 size={14} /></button>}</div>
        {!sessions.length && <p>No conversations with messages for this project yet.</p>}
        {sessions.map(item => <button type="button" key={item.id} className="history-item" aria-current={item.id === session?.id} disabled={!canStartNew} onClick={() => { setError(''); setProviderNotice(''); setSession(item); setHistoryOpen(false); }}><span>{item.title}</span><small>{new Date(item.updated_at).toLocaleDateString()}</small></button>)}
    </section>}
    <div className="chat-scroll" ref={scroll} onScroll={e => { const el = e.currentTarget; keepBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72; }}>
      <div className={`chat-canvas${isEmpty ? ' chat-canvas-empty' : ''}`}>
        {isEmpty && <div className="chat-welcome"><div className="chat-mark"><Bot size={26} /></div><h1>What are we building?</h1><p>Ask about your code, review changes, or plan your next step in <strong>{project.name}</strong>.</p><div className="chat-suggestions">{suggestions.map(text => <button type="button" key={text} onClick={() => { setPrompt(text); input.current?.focus(); }}>{text}</button>)}</div></div>}
        {messages.map(item => <Message key={item.id} message={item} providerName={isCodex ? 'Codex' : 'Antigravity'} />)}
        {activity && <details className="chat-detail"><summary><CircleHelp size={15} /> Agent activity</summary><pre>{activity}</pre></details>}
        {Object.entries(tools).map(([id, tool]) => <Message key={id} message={{ id, role: 'tool', content: tool, createdAt: 0 }} />)}
        {stream && <Message providerName={isCodex ? 'Codex' : 'Antigravity'} message={{ id: 'stream', role: 'assistant', content: { text: stream }, createdAt: 0 }} />}
        {running && !stream && <p className="chat-working" role="status">Agent is working…</p>}
        {permissions.map(item => <div key={item.rpcId} className="chat-permission"><strong><ShieldAlert size={16} /> Permission required</strong><p>{item.toolCall?.title ?? item.toolCall?.kind ?? 'The agent requested permission to use a tool.'}</p><div className="chat-permission-actions">{(item.options ?? []).map(option => <button type="button" key={option.optionId} className="ui-button" onClick={() => respond(item, option.optionId)}>{option.name}</button>)}<button type="button" className="ui-button" onClick={() => respond(item, null)}>Deny</button></div></div>)}
      </div>
    </div>
    <footer className="chat-footer">
      {(error || modelError) && <div className="chat-error" role="alert">{error || modelError} <button type="button" onClick={() => { setError(''); setModelError(''); }}>Dismiss</button></div>}
      {session && link === 'offline' && <div className="chat-error" role="status">Disconnected. Your draft stays here. <button type="button" onClick={() => setReconnect(v => v + 1)}><RefreshCw size={13} /> Reconnect</button></div>}
      {providerNotice && <p className="composer-provider-note" role="status">{providerNotice}</p>}
      <form className="chat-composer" onSubmit={submit}>
        <textarea aria-label={isCodex ? 'Message Codex' : 'Message Antigravity'} ref={input} placeholder={isCodex ? 'Message Codex…' : 'Message Antigravity…'} rows={2} value={prompt} maxLength={16000} onChange={e => setPrompt(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) { e.preventDefault(); submit(e); } }} />
        <div className="composer-bar">
          <div className="composer-controls">
            <ComposerPopover label={`Provider: ${providerName}`} disabled={!canStartNew}
              trigger={<>{isCodex ? <Bot size={15} /> : <Sparkles size={15} />}<span>{providerName}</span><ChevronDown size={13} /></>}>
              {close => <div className="composer-picker">
                <div className="composer-popover-heading"><strong>Provider</strong><small>Switching providers starts a new conversation.</small></div>
                <button type="button" className="composer-option" aria-pressed={!isCodex} onClick={() => { close(); switchProvider('acp'); }}>
                  <Sparkles size={16} /><span><strong>Antigravity</strong><small>Google Antigravity CLI</small></span>{!isCodex && <Check size={15} />}
                </button>
                {showCodexOption && <button type="button" className="composer-option" aria-pressed={isCodex} onClick={() => { close(); switchProvider('codex'); }}>
                  <Bot size={16} /><span><strong>Codex</strong><small>{codexConnected || isCodex ? 'OpenAI Codex CLI' : 'Connect your ChatGPT account'}</small></span>{isCodex && <Check size={15} />}
                </button>}
              </div>}
            </ComposerPopover>
            {isCodex && !codexConnected && onOpenAccounts && <button type="button" className="ui-button model-trigger" onClick={onOpenAccounts}>Connect ChatGPT</button>}
            {!isHeadless && !session && (!isCodex || codexConnected) && <button type="button" className="ui-button model-trigger" disabled={busy} onClick={() => void create()}><Cpu size={14} /> Choose model</button>}
            {!isHeadless && session && (models?.options.length ? (
              <ComposerPopover label={`Model: ${modelName}`} className="composer-model-popover" disabled={running || changing || link !== 'ready' || (isCodex && !codexConnected)}
                trigger={<><Cpu size={15} /><span title={modelName}>{changing ? 'Changing model…' : modelName}</span><ChevronDown size={13} /></>}>
                {close => <ModelPicker models={models} onSelect={id => { close(); changeModel(id); }} />}
              </ComposerPopover>
            ) : modelLoadFailed && link === 'ready' ? (
              <button type="button" className="ui-button model-trigger" disabled={running} onClick={() => { if (send({ type: 'prepare' })) { setModelError(''); setModelLoadFailed(false); } }}><RefreshCw size={14} /> Retry models</button>
            ) : (
              <span className="composer-model-status" role="status"><Cpu size={15} />{link === 'offline' ? 'Models offline' : models ? 'CLI default' : 'Loading models…'}</span>
            ))}
            {isHeadless && <span className="composer-model-status">CLI default</span>}
            {canViewQuota && !isCodex && <ComposerPopover label="Antigravity quota" className="composer-quota-popover" trigger={<><Gauge size={15} /><span>Quota</span></>}>
              {close => <AgyQuota revision={quotaRevision} onClose={close} />}
            </ComposerPopover>}
          </div>
          {running ? <button type="button" className="chat-send" aria-label="Stop agent" onClick={() => send({ type: 'cancel' })}><Square size={16} /></button> : <button type="submit" className="chat-send" aria-label="Send message" disabled={!prompt.trim() || busy || changing || (isCodex && !codexConnected) || Boolean(session && (link !== 'ready' || (isCodex && !models?.options.length)))}><ArrowUp size={19} /></button>}
        </div>
      </form>
      <div className="composer-caption"><button type="button" onClick={onOpenProjects}>Project: {project.name}</button><span>{changing ? 'Changing model…' : 'Shift + Enter for a new line'}</span></div>
    </footer>
  </section>;

  function respond(item: PermissionRequest, optionId: string | null) {
    if (send({ type: 'permission_response', rpcId: item.rpcId, optionId })) setPermissions(prev => prev.filter(p => p.rpcId !== item.rpcId));
  }
}

function ModelPicker({ models, onSelect }: { models: Models; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = models.options.filter(model => model.name.toLowerCase().includes(term) || model.description?.toLowerCase().includes(term));
  return <div className="composer-picker">
    <div className="composer-popover-heading"><strong>Choose model</strong></div>
    {models.options.length > 6 && <label className="composer-search"><Search size={15} /><input type="search" aria-label="Search models" placeholder="Search models…" value={query} onChange={event => setQuery(event.target.value)} /></label>}
    {!matches.length && <p className="composer-popover-heading" role="status">No matching models.</p>}
    {matches.map(model => <button key={model.id} type="button" className="composer-option" aria-pressed={models.currentId === model.id} onClick={() => onSelect(model.id)}>
      <Cpu size={15} /><span><strong>{model.name}</strong>{model.description && <small>{model.description}</small>}</span>{models.currentId === model.id && <Check size={15} />}
    </button>)}
  </div>;
}

function Message({ message, providerName = 'Antigravity' }: { message: AgentMessage; providerName?: string }) {
  if (message.role === 'tool') return <details className="chat-detail"><summary><Wrench size={14} /> {String(message.content.title ?? message.content.kind ?? 'Tool activity')} <small>{String(message.content.status ?? '')}</small></summary><pre>{JSON.stringify(message.content, null, 2)}</pre></details>;
  if (message.role === 'system') return <p className="chat-error">{String(message.content.error ?? message.content.text ?? 'Agent notice')}</p>;
  const text = String(message.content.text ?? '');
  return <article className={`chat-message chat-${message.role}`}><header>{message.role === 'user' ? 'You' : providerName}{message.role === 'assistant' && text && <button type="button" className="ui-button" aria-label="Copy response" onClick={() => void navigator.clipboard?.writeText(text).catch(() => {})}><Copy size={13} /></button>}</header>
    {message.role === 'user' ? <div className="chat-user-text">{text}</div> : <div className="chat-markdown"><Markdown skipHtml components={{ img: () => null }}>{text}</Markdown></div>}
    {typeof message.content.thought === 'string' && message.content.thought && <details className="chat-detail"><summary><CircleHelp size={14} /> Agent activity</summary><pre>{message.content.thought}</pre></details>}
  </article>;
}
