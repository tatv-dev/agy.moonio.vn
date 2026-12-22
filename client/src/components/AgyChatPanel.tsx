import { memo, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import {
  ArrowUp, Bot, Check, ChevronDown, ChevronRight, CircleHelp, Copy, FileText, History,
  Paperclip, Pencil, Plus, RefreshCw, ShieldAlert, ShieldCheck, Sparkles, Square, Trash2, Wrench, X, Zap,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import Markdown from 'react-markdown';
import { api, buildWsUrl } from '../lib/api';
import { type AgyQuotaUsage } from './AgyQuota';
import { ComposerPopover } from './ComposerPopover';
import { FilePreviewModal } from './FilePreviewModal';
import { type WorkspaceSkill } from './SkillsSettings';
import { UnifiedModelMenu, type AgyModelsState, type CodexCatalogModel } from './UnifiedModelMenu';
import type { RequestConfirm } from './WorkspaceConfirm';
import type { AgentMessage, AgentSession, DefaultModelPref, PermissionRequest, Project } from '../lib/types';

type LinkState = 'connecting' | 'ready' | 'offline';
type Provider = 'acp' | 'codex';
type ExecutionMode = 'review' | 'turbo';
type QueueItem = {
  id: string;
  text: string;
  attachmentNames: string[];
  status: 'running' | 'pending';
  createdAt: number;
};
type ClientAttachment = {
  id: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'audio' | 'text' | 'file';
  data: string;
  size: number;
  previewUrl?: string;
};

const MAX_FILES = 5;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonc', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'cpp', 'h', 'hpp', 'cs',
  'css', 'scss', 'less', 'html', 'htm', 'xml', 'svg', 'yaml', 'yml', 'toml', 'ini',
  'conf', 'env', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'csv', 'tsv', 'log',
]);

const suggestions = ['Explain this codebase', 'Review the current changes', 'Help me plan a feature'];

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result ?? '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function isTextFile(file: File): boolean {
  if (file.type.startsWith('text/') || file.type === 'application/json' || file.type === 'application/xml') return true;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return TEXT_EXTENSIONS.has(ext);
}

async function toAttachment(file: File): Promise<ClientAttachment> {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const mimeType = file.type || 'application/octet-stream';
  if (mimeType.startsWith('image/')) {
    const data = await readAsBase64(file);
    return { id, name: file.name, mimeType, kind: 'image', data, size: file.size, previewUrl: `data:${mimeType};base64,${data}` };
  }
  if (mimeType.startsWith('audio/')) {
    const data = await readAsBase64(file);
    return { id, name: file.name, mimeType, kind: 'audio', data, size: file.size };
  }
  if (isTextFile(file) && file.size <= 256 * 1024) {
    const data = await file.text();
    return { id, name: file.name, mimeType: mimeType || 'text/plain', kind: 'text', data, size: file.size };
  }
  const data = await readAsBase64(file);
  return { id, name: file.name, mimeType, kind: 'file', data, size: file.size };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const AgyChatPanel = memo(function AgyChatPanel({ project, onOpenProjects, canViewQuota, quotaUsage, onQuotaUsage, onOpenAccounts, codexConnected, requestConfirm, initialSessionId, onSessionChange, historyOpen, historyTarget, onToggleHistory, onCloseHistory, onFilesChanged, skillsRevision = 0, onOpenSkills, defaultModel = null, sharedAgyCatalog, onAgyCatalogChange }: {
  project: Project;
  onOpenProjects: () => void;
  canViewQuota: boolean;
  quotaUsage: AgyQuotaUsage | undefined;
  onQuotaUsage: (usage: AgyQuotaUsage) => void;
  onOpenAccounts?: () => void;
  codexConnected: boolean;
  requestConfirm: RequestConfirm;
  initialSessionId?: string;
  onSessionChange?: (sessionId: string | null) => void;
  historyOpen: boolean;
  historyTarget: HTMLElement | null;
  onToggleHistory: () => void;
  onCloseHistory: () => void;
  onFilesChanged?: () => void;
  skillsRevision?: number;
  onOpenSkills?: () => void;
  defaultModel?: DefaultModelPref | null;
  sharedAgyCatalog?: AgyModelsState;
  onAgyCatalogChange?: (models: AgyModelsState) => void;
}) {
  const preferredProvider: Provider = defaultModel?.provider === 'codex' && codexConnected ? 'codex' : 'acp';
  const [quotaRevision, setQuotaRevision] = useState(0);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [session, setSession] = useState<AgentSession>();
  const [mode, setMode] = useState<Provider>(preferredProvider);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(() => localStorage.getItem('agy-exec-mode') === 'turbo' ? 'turbo' : 'review');
  const [providerNotice, setProviderNotice] = useState('');
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [tools, setTools] = useState<Record<string, Record<string, unknown>>>({});
  const [stream, setStream] = useState('');
  const [activity, setActivity] = useState('');
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState('');
  const [previewFile, setPreviewFile] = useState<{ path: string; title?: string } | null>(null);
  const [skills, setSkills] = useState<WorkspaceSkill[]>([]);
  const [skillTrigger, setSkillTrigger] = useState<{ char: '/' | '@'; query: string; start: number; end: number } | null>(null);
  const [skillIndex, setSkillIndex] = useState(0);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<ClientAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [link, setLink] = useState<LinkState>('offline');
  const [models, setModels] = useState<AgyModelsState>();
  const [agyCatalog, setAgyCatalog] = useState<AgyModelsState | undefined>(sharedAgyCatalog);
  useEffect(() => {
    if (sharedAgyCatalog?.options.length) setAgyCatalog(sharedAgyCatalog);
  }, [sharedAgyCatalog]);
  useEffect(() => {
    if (!session) setMode(preferredProvider);
  }, [preferredProvider, session]);
  const [codexCatalog, setCodexCatalog] = useState<CodexCatalogModel[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [changing, setChanging] = useState(false);
  const [nextModelLabel, setNextModelLabel] = useState('');
  const [modelError, setModelError] = useState('');
  const [error, setError] = useState('');
  const [reconnect, setReconnect] = useState(0);

  const socket = useRef<WebSocket | null>(null);
  const reconnectAttempts = useRef(0);
  const lastActivity = useRef(Date.now());
  const linkRef = useRef<LinkState>('offline');
  linkRef.current = link;
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;
  const restoringSession = useRef(Boolean(initialSessionId));
  const initialSessionRef = useRef(initialSessionId ?? '');
  const queued = useRef<{ id: string; text: string; attachments: ClientAttachment[] } | null>(null);
  const pendingSelection = useRef<{ provider: Provider; modelId: string; reasoningId?: string } | null>(null);
  const pendingReasoning = useRef<string | null>(null);
  const onFilesChangedRef = useRef(onFilesChanged);
  onFilesChangedRef.current = onFilesChanged;
  const filesNotifyTimer = useRef<number | null>(null);
  const notifyFilesChanged = useCallback((immediate = false) => {
    if (filesNotifyTimer.current !== null) {
      window.clearTimeout(filesNotifyTimer.current);
      filesNotifyTimer.current = null;
    }
    if (immediate) {
      onFilesChangedRef.current?.();
      return;
    }
    filesNotifyTimer.current = window.setTimeout(() => {
      filesNotifyTimer.current = null;
      onFilesChangedRef.current?.();
    }, 2000);
  }, []);
  useEffect(() => () => {
    if (filesNotifyTimer.current !== null) window.clearTimeout(filesNotifyTimer.current);
  }, []);
  const handlePreviewFile = useCallback((path: string, title?: string) => {
    setPreviewFile({ path, title });
  }, []);
  const streamBuf = useRef('');
  const activityBuf = useRef('');
  const flushTimer = useRef<number | null>(null);
  const flushStream = useCallback(() => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    if (streamBuf.current) {
      const chunk = streamBuf.current;
      streamBuf.current = '';
      setStream(prev => prev + chunk);
    }
    if (activityBuf.current) {
      const chunk = activityBuf.current;
      activityBuf.current = '';
      setActivity(prev => (prev + chunk).slice(-16000));
    }
  }, []);
  const scheduleFlush = useCallback(() => {
    if (flushTimer.current !== null) return;
    flushTimer.current = window.setTimeout(flushStream, 50);
  }, [flushStream]);
  useEffect(() => () => {
    if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
  }, []);
  const sending = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const keepBottom = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingConversation = useRef({ id: session?.id, running });
  pendingConversation.current = { id: session?.id, running };
  const execModeRef = useRef(executionMode);
  execModeRef.current = executionMode;

  useEffect(() => {
    const touch = () => {
      const now = Date.now();
      const wasIdle = now - lastActivity.current >= 30 * 60 * 1000;
      lastActivity.current = now;
      if (document.visibilityState === 'visible' && linkRef.current === 'offline' && !wasIdle) {
        reconnectAttempts.current = 0;
        setReconnect(v => v + 1);
      }
    };
    window.addEventListener('pointerdown', touch, { passive: true });
    window.addEventListener('keydown', touch, { passive: true });
    window.addEventListener('focus', touch);
    document.addEventListener('visibilitychange', touch);
    return () => {
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('focus', touch);
      document.removeEventListener('visibilitychange', touch);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('agy-exec-mode', executionMode);
  }, [executionMode]);

  useEffect(() => {
    setPreviewFile(null);
  }, [project.id]);

  useEffect(() => {
    let active = true;
    api<{ skills: WorkspaceSkill[] }>(`/api/skills?projectId=${encodeURIComponent(project.id)}`, { cache: 'no-store' })
      .then((data) => {
        if (active) setSkills(data.skills);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [project.id, skillsRevision]);

  useEffect(() => {
    let active = true;
    const requestedId = initialSessionRef.current;
    void (async () => {
      try {
        const data = await api<{ sessions: AgentSession[] }>(`/api/projects/${project.id}/sessions`);
        if (!active) return;
        setSessions(previous => [...previous, ...data.sessions.filter(s => !previous.some(item => item.id === s.id))]);
        if (requestedId) {
          let match = data.sessions.find(item => item.id === requestedId);
          if (!match) {
            try {
              const single = await api<{ session: AgentSession }>(`/api/sessions/${encodeURIComponent(requestedId)}`);
              if (active && single.session.project_id === project.id) match = single.session;
            } catch { /* Ignore missing or unauthorized session id from URL. */ }
          }
          if (!active) return;
          restoringSession.current = false;
          if (match) {
            setMode(match.mode === 'codex' ? 'codex' : 'acp');
            setSession(current => current ?? match);
          } else {
            onSessionChangeRef.current?.(null);
          }
        } else {
          restoringSession.current = false;
        }
      } catch (err) {
        if (active) {
          restoringSession.current = false;
          setError(String((err as Error).message));
        }
      }
    })();
    return () => { active = false; };
  }, [project.id]);

  useEffect(() => {
    if (!historyOpen) return;
    let active = true;
    void api<{ sessions: AgentSession[] }>(`/api/projects/${project.id}/sessions`, { cache: 'no-store' })
      .then(data => { if (active) setSessions(data.sessions); })
      .catch(() => { /* Keep existing list on transient error. */ });
    return () => { active = false; };
  }, [historyOpen, project.id]);

  useEffect(() => {
    if (restoringSession.current) return;
    onSessionChangeRef.current?.(session?.id ?? null);
  }, [session?.id]);

  const fetchCodexCatalog = useCallback(async () => {
    if (!codexConnected) { setCodexCatalog([]); return; }
    setCatalogLoading(true);
    try {
      const data = await api<{ connected: boolean; models: CodexCatalogModel[] }>('/api/codex/models', { cache: 'no-store' });
      setCodexCatalog(data.connected ? data.models : []);
    } catch { /* Non-fatal if Codex catalog cannot be preloaded. */ }
    finally { setCatalogLoading(false); }
  }, [codexConnected]);

  useEffect(() => { void fetchCodexCatalog(); }, [fetchCodexCatalog]);

  useEffect(() => {
    if (!keepBottom.current || !scroll.current) return;
    const frame = requestAnimationFrame(() => {
      if (keepBottom.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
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

  function publish(text: string, files: ClientAttachment[], ws: WebSocket) {
    keepBottom.current = true;
    const wireAttachments = files.map(({ name, mimeType, kind, data, size }) => ({ name, mimeType, kind, data, size }));
    ws.send(JSON.stringify({ type: 'prompt', text, attachments: wireAttachments }));
    setMessages(previous => [...previous, {
      id: `local-${Date.now()}`,
      role: 'user',
      content: {
        text,
        ...(files.length ? { attachments: files.map(({ name, mimeType, kind, size, previewUrl }) => ({ name, mimeType, kind, size, previewUrl })) } : {}),
      },
      createdAt: Date.now(),
    }]);
    setPrompt(previous => previous.trim() === text ? '' : previous);
    setAttachments([]);
    setRunning(true);
  }

  const prevSessionId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const isSameSession = prevSessionId.current === session?.id;
    prevSessionId.current = session?.id;
    streamBuf.current = '';
    activityBuf.current = '';
    if (flushTimer.current !== null) { window.clearTimeout(flushTimer.current); flushTimer.current = null; }
    if (!isSameSession) setMessages([]);
    setStream('');
    setActivity('');
    setTools({});
    setPermissions([]);
    setQueue([]);
    setEditingQueueId(null);
    setEditingQueueText('');
    setModels(undefined);
    setChanging(false);
    setNextModelLabel('');
    setModelError('');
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
    let reconnectTimer: number | null = null;
    ws.onopen = () => {
      if (!active) return;
      reconnectAttempts.current = 0;
      setLink('ready');
      if (session.mode !== 'codex') {
        ws.send(JSON.stringify({ type: 'set_execution_mode', mode: execModeRef.current }));
      }
      const first = queued.current;
      if (first?.id === session.id) {
        queued.current = null;
        sending.current = true;
        publish(first.text, first.attachments, ws);
      } else if (session.mode !== 'headless') {
        ws.send(JSON.stringify({ type: 'prepare' }));
      }
    };
    ws.onclose = () => {
      if (!active) return;
      setRunning(false); setChanging(false); sending.current = false;
      if (queued.current?.id === session.id) queued.current = null;
      const idleMs = Date.now() - lastActivity.current;
      const canAutoReconnect = document.visibilityState === 'visible' && idleMs < 30 * 60 * 1000;
      if (canAutoReconnect) {
        setLink('connecting');
        const delay = Math.min(15_000, 1000 * (2 ** Math.min(reconnectAttempts.current, 4)));
        reconnectAttempts.current += 1;
        reconnectTimer = window.setTimeout(() => {
          if (active) setReconnect(v => v + 1);
        }, delay);
      } else {
        setLink('offline');
      }
    };
    ws.onmessage = event => {
      if (!active) return;
      try {
        const { type, payload: p = {} } = JSON.parse(event.data);
        switch (type) {
          case 'status': {
            const isRunning = p.status === 'running';
            setRunning(isRunning);
            setSessions(previous => {
              const exists = previous.some(item => item.id === session.id);
              const nextStatus = isRunning ? 'running' : 'idle';
              if (exists) return previous.map(item => item.id === session.id ? { ...item, status: nextStatus } : item);
              if (isRunning) return [{ ...session, status: nextStatus, updated_at: Date.now() }, ...previous];
              return previous;
            });
            if (p.fromQueue) void refresh(true);
            break;
          }
          case 'models': {
            const nextModels: AgyModelsState = {
              options: Array.isArray(p.options) ? p.options : [],
              currentId: p.currentId ?? null,
              reasoning: Array.isArray(p.reasoning?.options) ? { options: p.reasoning.options, currentId: p.reasoning.currentId ?? null } : undefined,
            };
            setModels(nextModels);
            if (session.mode !== 'codex' && nextModels.options.length) {
              setAgyCatalog(nextModels);
              onAgyCatalogChange?.(nextModels);
            }
            setChanging(false); setModelError('');

            const pending = pendingSelection.current;
            const sessionProvider: Provider = session.mode === 'codex' ? 'codex' : 'acp';
            if (pending && pending.provider === sessionProvider) {
              pendingSelection.current = null;
              if (pending.modelId && pending.modelId !== nextModels.currentId && nextModels.options.some(o => o.id === pending.modelId)) {
                pendingReasoning.current = pending.reasoningId ?? null;
                setChanging(true);
                ws.send(JSON.stringify({ type: 'set_model', modelId: pending.modelId }));
              } else if (pending.reasoningId && pending.reasoningId !== nextModels.reasoning?.currentId && nextModels.reasoning?.options.some(r => r.id === pending.reasoningId)) {
                setChanging(true);
                ws.send(JSON.stringify({ type: 'set_reasoning', reasoningId: pending.reasoningId }));
              }
            } else if (pendingReasoning.current) {
              const targetR = pendingReasoning.current;
              pendingReasoning.current = null;
              if (targetR !== nextModels.reasoning?.currentId && nextModels.reasoning?.options.some(r => r.id === targetR)) {
                setChanging(true);
                ws.send(JSON.stringify({ type: 'set_reasoning', reasoningId: targetR }));
              }
            }
            break;
          }
          case 'model_error':
            pendingSelection.current = null;
            pendingReasoning.current = null;
            setModelError(String(p.message ?? 'Model is unavailable.'));
            setChanging(false);
            break;
          case 'execution_mode':
            if (p.mode === 'review' || p.mode === 'turbo') setExecutionMode(p.mode);
            break;
          case 'session_title':
            if (typeof p.title === 'string' && p.title.trim()) {
              const nextTitle = p.title.trim();
              setSession(current => current?.id === session.id ? { ...current, title: nextTitle } : current);
              setSessions(previous => previous.map(item => item.id === session.id ? { ...item, title: nextTitle } : item));
            }
            break;
          case 'turn_snapshot':
            streamBuf.current = '';
            activityBuf.current = '';
            if (flushTimer.current !== null) { window.clearTimeout(flushTimer.current); flushTimer.current = null; }
            setStream(String(p.stream ?? ''));
            setActivity(String(p.thought ?? '').slice(-16000));
            if (p.tools && typeof p.tools === 'object') setTools(p.tools as Record<string, Record<string, unknown>>);
            if (Array.isArray(p.permissions)) setPermissions(p.permissions as PermissionRequest[]);
            if (Array.isArray(p.queue)) setQueue(p.queue as QueueItem[]);
            if (p.executionMode === 'review' || p.executionMode === 'turbo') setExecutionMode(p.executionMode);
            break;
          case 'queue_update':
            if (Array.isArray(p.items)) setQueue(p.items as QueueItem[]);
            break;
          case 'message_chunk':
            streamBuf.current += String(p.text ?? '');
            scheduleFlush();
            break;
          case 'thought_chunk':
            activityBuf.current = (activityBuf.current + String(p.text ?? '')).slice(-16000);
            scheduleFlush();
            break;
          case 'tool_call': case 'tool_call_update': {
            const id = String(p.toolCallId ?? p.id ?? `tool-${Date.now()}-${Math.random()}`);
            setTools(prev => ({ ...prev, [id]: { ...prev[id], ...p } }));
            if (type === 'tool_call_update') notifyFilesChanged();
            break;
          }
          case 'permission_request': setPermissions(prev => [...prev.filter(item => item.rpcId !== p.rpcId), p]); break;
          case 'turn_complete':
            flushStream();
            setRunning(false); setPermissions([]); setNextModelLabel(''); sending.current = false; void refresh(true);
            setSessions(previous => previous.map(item => item.id === session.id ? { ...item, status: 'idle', updated_at: Date.now() } : item));
            notifyFilesChanged(true);
            if (canViewQuota && session.mode !== 'codex') setQuotaRevision(value => value + 1);
            break;
          case 'error':
            flushStream();
            setError(String(p.message ?? 'Agent request failed.')); setRunning(false); setChanging(false); setPermissions([]); sending.current = false; void refresh(); break;
        }
      } catch { /* Ignore invalid events. */ }
    };
    return () => { active = false; if (reconnectTimer !== null) window.clearTimeout(reconnectTimer); if (socket.current === ws) socket.current = null; ws.close(); };
  }, [session?.id, session?.mode, reconnect, canViewQuota]);

  const selectedProvider: Provider = (session?.mode ?? mode) === 'codex' ? 'codex' : 'acp';
  // Never block switching or starting a new conversation while the current one runs in the background.
  const canStartNew = !busy;
  const runningBgCount = sessions.filter(item => item.status === 'running' && item.id !== session?.id).length;

  function startDraft(next: Provider = preferredProvider, keepPrompt = false) {
    if (busy) return;
    queued.current = null;
    sending.current = false;
    setMode(next);
    setSession(undefined);
    setError('');
    setModelError('');
    if (!keepPrompt) { setPrompt(''); setAttachments([]); }
  }

  async function create(text?: string, files: ClientAttachment[] = [], targetProvider: Provider = mode) {
    if (busy || (targetProvider === 'codex' && !codexConnected)) return;
    setBusy(true); setError('');
    try {
      if (!pendingSelection.current && defaultModel && defaultModel.provider === targetProvider) {
        pendingSelection.current = {
          provider: targetProvider,
          modelId: defaultModel.modelId,
          reasoningId: defaultModel.reasoningId ?? undefined,
        };
      }
      const titleSource = text || (files.length ? `Attached ${files.map(f => f.name).join(', ')}` : undefined);
      const data = await api<{ session: AgentSession }>(`/api/projects/${project.id}/sessions`, {
        method: 'POST',
        body: JSON.stringify({ mode: targetProvider, ...(titleSource ? { title: titleSource.replace(/\s+/g, ' ').slice(0, 70) } : {}) }),
      });
      if (text || files.length) queued.current = { id: data.session.id, text: text ?? '', attachments: files };
      setMode(targetProvider);
      setSession(data.session);
      setProviderNotice('');
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create conversation.'); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = prompt.trim();
    if ((!text && attachments.length === 0) || busy || changing || (selectedProvider === 'codex' && (!codexConnected || (session && !models?.options.length)))) return;
    setError('');
    if (!session) {
      if (running || sending.current) return;
      void create(text, attachments, selectedProvider);
      return;
    }
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN) {
      if (running || sending.current) {
        const wireAttachments = attachments.map(({ name, mimeType, kind, data, size }) => ({ name, mimeType, kind, data, size }));
        ws.send(JSON.stringify({ type: 'prompt', text, attachments: wireAttachments }));
        setPrompt(previous => previous.trim() === text ? '' : previous);
        setAttachments([]);
      } else {
        sending.current = true;
        publish(text, attachments, ws);
      }
    }
  }

  function saveQueueEdit(id: string) {
    const trimmed = editingQueueText.trim();
    const target = queue.find(item => item.id === id);
    if (!target || (!trimmed && target.attachmentNames.length === 0)) return;
    if (send({ type: 'queue_edit', id, text: trimmed })) {
      setEditingQueueId(null);
      setEditingQueueText('');
    }
  }

  function deleteQueueItem(id: string) {
    if (send({ type: 'queue_delete', id }) && editingQueueId === id) {
      setEditingQueueId(null);
      setEditingQueueText('');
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

  async function addFiles(fileList: FileList | File[]) {
    const incoming = Array.from(fileList);
    if (!incoming.length) return;
    setError('');
    if (attachments.length + incoming.length > MAX_FILES) {
      setError(`You can attach up to ${MAX_FILES} files per message.`);
      return;
    }
    let total = attachments.reduce((sum, item) => sum + item.size, 0);
    const added: ClientAttachment[] = [];
    for (const file of incoming) {
      if (file.size > MAX_FILE_BYTES) {
        setError(`${file.name} exceeds the 4 MB limit.`);
        return;
      }
      total += file.size;
      if (total > MAX_TOTAL_BYTES) {
        setError('Total attachment size exceeds 10 MB.');
        return;
      }
      try { added.push(await toAttachment(file)); }
      catch (err) { setError(err instanceof Error ? err.message : 'Could not attach file.'); return; }
    }
    setAttachments(prev => [...prev, ...added]);
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files: File[] = [];
    for (const item of Array.from(event.clipboardData?.items ?? [])) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length) {
      event.preventDefault();
      void addFiles(files);
    }
  }

  function handleDrop(event: DragEvent<HTMLFormElement>) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer?.files?.length) void addFiles(event.dataTransfer.files);
  }

  async function switchSessionProvider(targetProvider: Provider, modelId: string, reasoningId?: string) {
    if (!session || busy) return;
    setBusy(true); setError(''); setModelError('');
    try {
      pendingSelection.current = modelId ? { provider: targetProvider, modelId, reasoningId } : null;
      const data = await api<{ session: AgentSession }>(`/api/sessions/${encodeURIComponent(session.id)}/provider`, {
        method: 'POST',
        body: JSON.stringify({ mode: targetProvider }),
      });
      setMode(targetProvider);
      setSession(data.session);
      setSessions(previous => previous.map(item => item.id === data.session.id ? { ...item, mode: data.session.mode, updated_at: data.session.updated_at } : item));
      setProviderNotice(`Switched to ${targetProvider === 'codex' ? 'Codex' : 'Antigravity'} in this conversation. Context carries over on your next message.`);
    } catch (err) {
      pendingSelection.current = null;
      setModelError(err instanceof Error ? err.message : 'Could not switch provider.');
    } finally {
      setBusy(false);
    }
  }

  function handleSelectUnifiedModel(targetProvider: Provider, modelId: string, reasoningId?: string) {
    if (targetProvider === 'codex' && !codexConnected) { onOpenAccounts?.(); return; }
    setModelError('');
    if (running || sending.current) {
      if (targetProvider !== selectedProvider) {
        setModelError('Wait for the current turn to finish before switching providers.');
        return;
      }
      if (session) {
        send({
          type: 'queue_model',
          ...(modelId ? { modelId } : {}),
          ...(reasoningId ? { reasoningId } : {}),
        });
        const labelBase = targetProvider === 'codex'
          ? (codexCatalog.find(m => m.id === modelId)?.name ?? activeModelName)
          : (effectiveAgyModels?.options.find(m => m.id === modelId)?.name ?? activeModelName);
        const labelReason = targetProvider === 'codex'
          ? codexCatalog.find(m => m.id === modelId)?.efforts?.find(e => e.id === reasoningId)?.name
          : effectiveAgyModels?.reasoning?.options.find(r => r.id === reasoningId)?.name;
        setNextModelLabel(labelReason ? `${labelBase} (${labelReason})` : labelBase);
      }
      return;
    }
    if (targetProvider === selectedProvider && session) {
      if (modelId && modelId !== models?.currentId) {
        pendingReasoning.current = reasoningId ?? null;
        if (send({ type: 'set_model', modelId })) setChanging(true);
      } else if (reasoningId && reasoningId !== models?.reasoning?.currentId) {
        if (send({ type: 'set_reasoning', reasoningId })) setChanging(true);
      }
      return;
    }
    if (session && targetProvider !== selectedProvider) {
      void switchSessionProvider(targetProvider, modelId, reasoningId);
      return;
    }
    pendingSelection.current = modelId ? { provider: targetProvider, modelId, reasoningId } : null;
    void create(undefined, [], targetProvider);
  }

  function handleRefreshCatalog() {
    void fetchCodexCatalog();
    if (session && selectedProvider === 'acp' && link === 'ready') {
      send({ type: 'prepare' });
    } else if (!session && !agyCatalog?.options.length) {
      void create(undefined, [], 'acp');
    }
  }

  function switchExecutionMode(next: ExecutionMode) {
    setExecutionMode(next);
    if (session && selectedProvider === 'acp' && link === 'ready') {
      send({ type: 'set_execution_mode', mode: next });
    }
  }

  const isEmpty = !messages.length && !stream && !activity && !Object.keys(tools).length;
  const provider = session?.mode ?? mode;
  const isHeadless = provider === 'headless';
  const isCodex = selectedProvider === 'codex';
  const settingsDisabled = changing || Boolean(session && link !== 'ready') || (isCodex && !codexConnected);

  const effectiveAgyModels = !isCodex && models ? models : agyCatalog;
  const draftDefaultMatches = !session && defaultModel && defaultModel.provider === selectedProvider;
  const activeModelId = draftDefaultMatches
    ? defaultModel.modelId
    : isCodex
      ? (models?.currentId ?? null)
      : (effectiveAgyModels?.currentId ?? null);
  const activeModelName = draftDefaultMatches && defaultModel.label
    ? defaultModel.label
    : isCodex
      ? (models?.options.find(m => m.id === activeModelId)?.name ?? codexCatalog.find(m => m.id === activeModelId)?.name ?? 'Codex')
      : (effectiveAgyModels?.options.find(m => m.id === activeModelId)?.name ?? 'Antigravity');
  const activeReasoningName = draftDefaultMatches && defaultModel.label
    ? undefined
    : models?.reasoning?.options.find(r => r.id === models.reasoning?.currentId)?.name;

  const matchingSkills = skillTrigger
    ? skills.filter((s) => {
        const q = skillTrigger.query.toLowerCase();
        return !q || s.slug.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
      })
    : [];

  function detectSkillTrigger(text: string, caret: number | null) {
    const pos = caret ?? text.length;
    const before = text.slice(0, pos);
    const match = before.match(/(^|\s)([/@])([a-zA-Z0-9_-]*)$/);
    if (!match) {
      setSkillTrigger(null);
      return;
    }
    const triggerChar = match[2] as '/' | '@';
    const query = match[3] ?? '';
    const start = pos - query.length - 1;
    setSkillTrigger({ char: triggerChar, query, start, end: pos });
    setSkillIndex(0);
  }

  function insertSkill(skill: WorkspaceSkill) {
    if (!skillTrigger) return;
    const token = `${skillTrigger.char}${skill.slug} `;
    const next = `${prompt.slice(0, skillTrigger.start)}${token}${prompt.slice(skillTrigger.end)}`;
    setPrompt(next);
    setSkillTrigger(null);
    const nextCaret = skillTrigger.start + token.length;
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  const groupedMessages = useMemo(() => {
    const liveToolIds = new Set(Object.keys(tools));
    const visibleMessages = liveToolIds.size
      ? messages.filter(item => {
          if (item.role !== 'tool') return true;
          const id = String(item.content.toolCallId ?? item.content.id ?? '');
          return !id || !liveToolIds.has(id);
        })
      : messages;
    return groupChatItems(visibleMessages);
  }, [messages, tools]);
  const liveTools = useMemo(() => Object.entries(tools).map(([id, content]) => ({ id, content })), [tools]);
  const streamMessage = useMemo<AgentMessage | null>(
    () => (stream ? { id: 'stream', role: 'assistant', content: { text: stream }, createdAt: 0 } : null),
    [stream],
  );

  return <section className="chat-shell" aria-label="Agent conversation">
    <header className="chat-header">
      <div className="chat-heading"><Bot size={18} /><div><strong>{session?.title ?? 'New conversation'}</strong><small>{project.name} · {isCodex ? 'Codex' : 'Antigravity'}{running ? ' · Working' : session && link === 'connecting' ? ' · Connecting' : ''}</small></div></div>
      <div className="chat-header-actions">
        <button type="button" className="ui-button" aria-label="Conversation history" aria-expanded={historyOpen} aria-controls={historyOpen ? 'conversation-history' : undefined} onClick={onToggleHistory}><History size={16} /><span className="chat-action-label">History</span>{runningBgCount > 0 && <span className="history-bg-badge" title={`${runningBgCount} running in background`}>{runningBgCount}</span>}</button>
        <button type="button" className="ui-button" aria-label="New conversation" onClick={() => { setProviderNotice(''); startDraft(preferredProvider); input.current?.focus(); }} disabled={!canStartNew}><Plus size={17} /><span className="chat-action-label">New</span></button>
      </div>
    </header>
    {historyOpen && historyTarget && createPortal(<>
      <header className="ide-pane-bar"><strong>History</strong><div className="chat-history-actions">
        {session && <button type="button" className="ui-button" aria-label="Delete active conversation" title="Delete active conversation" disabled={running} onClick={() => requestConfirm({ message: 'Delete this conversation and its history?', label: 'Delete conversation', run: () => void remove() })}><Trash2 size={14} /></button>}
        <button type="button" className="ui-button" aria-label="Close conversation history" title="Close history" onClick={onCloseHistory}><X size={16} /></button>
      </div></header>
      <div className="chat-history">
        {!sessions.length && <p>No conversations with messages for this project yet.</p>}
        {sessions.map(item => {
          const itemRunning = item.id === session?.id ? running : item.status === 'running';
          return <button type="button" key={item.id} className="history-item" aria-current={item.id === session?.id} disabled={!canStartNew} onClick={() => { setError(''); setProviderNotice(''); setMode(item.mode === 'codex' ? 'codex' : 'acp'); setSession(item); onCloseHistory(); }}>
            <span className="history-item-title">{itemRunning && <span className="history-running-dot" aria-label="Running" title="Working in background" />}{item.title}</span>
            <small>{itemRunning ? 'Working' : new Date(item.updated_at).toLocaleDateString()}</small>
          </button>;
        })}
      </div>
    </>, historyTarget)}
    <div className="chat-scroll" ref={scroll} onScroll={e => { const el = e.currentTarget; keepBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72; }}>
      <div className={`chat-canvas${isEmpty ? ' chat-canvas-empty' : ''}`}>
        {isEmpty && <div className="chat-welcome"><div className="chat-mark"><Bot size={26} /></div><h1>What are we building?</h1><p>Ask about your code, review changes, or plan your next step in <strong>{project.name}</strong>.</p><div className="chat-suggestions">{suggestions.map(text => <button type="button" key={text} onClick={() => { setPrompt(text); input.current?.focus(); }}>{text}</button>)}</div></div>}
        {groupedMessages.map(entry => entry.kind === 'tools'
          ? <ToolCallGroup key={entry.key} items={entry.items} />
          : <Message key={entry.message.id} message={entry.message} providerName={isCodex ? 'Codex' : 'Antigravity'} projectId={project.id} onPreviewFile={handlePreviewFile} />)}
        {activity && <details className="chat-detail"><summary><ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" /><CircleHelp size={14} aria-hidden="true" /><span className="chat-detail-title">Agent activity</span></summary><pre>{activity}</pre></details>}
        {liveTools.length > 0 && <ToolCallGroup items={liveTools} live />}
        {streamMessage && <Message providerName={isCodex ? 'Codex' : 'Antigravity'} message={streamMessage} projectId={project.id} onPreviewFile={handlePreviewFile} />}
        {running && !stream && <p className="chat-working" role="status">Agent is working…</p>}
        {permissions.map(item => <div key={item.rpcId} className="chat-permission"><strong><ShieldAlert size={16} /> Permission required</strong><p>{item.toolCall?.title ?? item.toolCall?.kind ?? 'The agent requested permission to use a tool.'}</p><div className="chat-permission-actions">{(item.options ?? []).map(option => <button type="button" key={option.optionId} className="ui-button" onClick={() => respond(item, option.optionId)}>{option.name}</button>)}<button type="button" className="ui-button" onClick={() => respond(item, null)}>Deny</button></div></div>)}
      </div>
    </div>
    <footer className="chat-footer">
      {(error || modelError) && <div className="chat-error" role="alert">{error || modelError} <button type="button" onClick={() => { setError(''); setModelError(''); }}>Dismiss</button></div>}
      {session && link === 'offline' && <div className="chat-error" role="status">Disconnected. Your draft stays here. <button type="button" onClick={() => setReconnect(v => v + 1)}><RefreshCw size={13} /> Reconnect</button></div>}
      {providerNotice && <p className="composer-provider-note" role="status">{providerNotice}</p>}
      {(() => {
        const pendingQueue = queue.filter(item => item.status === 'pending');
        if (pendingQueue.length === 0) return null;
        return (
          <section className="chat-queue" aria-label="Message queue">
            <header className="chat-queue-header">
              <strong>Queue</strong>
              <span>{pendingQueue.length} waiting</span>
            </header>
            <div className="chat-queue-list">
              {pendingQueue.map((item, idx) => {
                const isEditing = editingQueueId === item.id;
                const label = item.text || (item.attachmentNames.length ? `[${item.attachmentNames.join(', ')}]` : '(empty)');
                return (
                  <div className="chat-queue-item" key={item.id} data-status="pending">
                    <span className="chat-queue-badge" data-status="pending">
                      #{idx + 1}
                    </span>
                    {isEditing ? (
                      <div className="chat-queue-edit">
                        <input
                          type="text"
                          value={editingQueueText}
                          maxLength={16000}
                          autoFocus
                          aria-label="Edit queued message"
                          onChange={e => setEditingQueueText(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') { e.preventDefault(); saveQueueEdit(item.id); }
                            else if (e.key === 'Escape') { e.preventDefault(); setEditingQueueId(null); setEditingQueueText(''); }
                          }}
                        />
                        <button type="button" className="ui-button" aria-label="Save queued message" title="Save" onClick={() => saveQueueEdit(item.id)}><Check size={13} /></button>
                        <button type="button" className="ui-button" aria-label="Cancel editing" title="Cancel" onClick={() => { setEditingQueueId(null); setEditingQueueText(''); }}><X size={13} /></button>
                      </div>
                    ) : (
                      <>
                        <span className="chat-queue-text" title={label}>{label}</span>
                        {item.attachmentNames.length > 0 && (
                          <span className="chat-queue-att" title={item.attachmentNames.join(', ')}>+{item.attachmentNames.length} file</span>
                        )}
                        <div className="chat-queue-actions">
                          <button
                            type="button"
                            className="ui-button"
                            aria-label="Edit queued message"
                            title={item.status === 'running' ? 'Edit & rerun' : 'Edit queued message'}
                            onClick={() => { setEditingQueueId(item.id); setEditingQueueText(item.text); }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="ui-button"
                            aria-label="Delete queued message"
                            title={item.status === 'running' ? 'Cancel & remove' : 'Remove from queue'}
                            onClick={() => deleteQueueItem(item.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}
      <form
        className="chat-composer"
        data-dragging={dragging}
        onSubmit={submit}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        {skillTrigger && (
          <div className="composer-skill-menu" role="listbox" aria-label="Workspace skills">
            <header className="composer-skill-header">
              <span>Skills ({skillTrigger.char})</span>
              {onOpenSkills && (
                <button type="button" className="ui-button" onClick={() => { setSkillTrigger(null); onOpenSkills(); }}>
                  Manage skills
                </button>
              )}
            </header>
            {matchingSkills.length === 0 ? (
              <p className="composer-skill-empty">No matching skills. Create one in Settings → Skills.</p>
            ) : (
              <div className="composer-skill-list">
                {matchingSkills.slice(0, 8).map((skill, idx) => (
                  <button
                    key={skill.id}
                    type="button"
                    role="option"
                    aria-selected={idx === skillIndex}
                    className="composer-skill-item"
                    onMouseDown={(e) => { e.preventDefault(); insertSkill(skill); }}
                  >
                    <code>{skillTrigger.char}{skill.slug}</code>
                    <span className="composer-skill-name">{skill.name}</span>
                    {skill.description && <small className="composer-skill-desc">{skill.description}</small>}
                    {skill.source === 'project' && <span className="composer-skill-badge">project</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="composer-attachments" aria-label="Attached files">
            {attachments.map(att => (
              <div className="composer-attachment-chip" key={att.id}>
                {att.previewUrl ? (
                  <img src={att.previewUrl} alt={att.name} className="composer-attachment-thumb" />
                ) : (
                  <FileText size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span className="truncate" title={`${att.name} (${formatBytes(att.size)})`}>{att.name}</span>
                <button
                  type="button"
                  className="composer-attachment-remove"
                  aria-label={`Remove ${att.name}`}
                  onClick={() => setAttachments(prev => prev.filter(item => item.id !== att.id))}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          aria-label={isCodex ? 'Message Codex' : 'Message Antigravity'}
          ref={input}
          placeholder={running ? 'Queue next message…' : (isCodex ? 'Message Codex…' : 'Message Antigravity… (type / or @ for skills)')}
          rows={2}
          value={prompt}
          maxLength={16000}
          onPaste={handlePaste}
          onChange={e => {
            setPrompt(e.target.value);
            detectSkillTrigger(e.target.value, e.target.selectionStart);
          }}
          onKeyUp={e => detectSkillTrigger(e.currentTarget.value, e.currentTarget.selectionStart)}
          onKeyDown={e => {
            if (skillTrigger && matchingSkills.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSkillIndex((i) => (i + 1) % matchingSkills.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSkillIndex((i) => (i - 1 + matchingSkills.length) % matchingSkills.length);
                return;
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                insertSkill(matchingSkills[Math.min(skillIndex, matchingSkills.length - 1)]);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setSkillTrigger(null);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) { e.preventDefault(); submit(e); }
          }}
        />
        <div className="composer-bar">
          <div className="composer-controls">
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              aria-hidden="true"
              onChange={(e) => {
                if (e.target.files?.length) void addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="composer-choice composer-attach"
              aria-label="Attach files or images"
              title="Attach files, images, or audio"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={15} />
            </button>

            {!isHeadless && (
              <ComposerPopover
                label={`Mode: ${executionMode === 'turbo' ? 'Turbo' : 'Request Review'}`}
                disabled={isCodex}
                trigger={
                  executionMode === 'turbo' && !isCodex
                    ? <><Zap size={14} /><span>Turbo</span><ChevronDown size={13} /></>
                    : <><ShieldCheck size={14} /><span>{isCodex ? 'Read-only' : 'Request Review'}</span>{!isCodex && <ChevronDown size={13} />}</>
                }
              >
                {close => (
                  <div className="composer-picker">
                    <div className="composer-popover-heading"><strong>Approval mode</strong></div>
                    <button
                      type="button"
                      className="composer-option"
                      aria-pressed={executionMode === 'review'}
                      onClick={() => { switchExecutionMode('review'); close(); }}
                    >
                      <ShieldCheck size={15} />
                      <span><strong>Request Review</strong><small>Ask before running commands or editing</small></span>
                      {executionMode === 'review' && <Check size={15} />}
                    </button>
                    <button
                      type="button"
                      className="composer-option"
                      aria-pressed={executionMode === 'turbo'}
                      onClick={() => { switchExecutionMode('turbo'); close(); }}
                    >
                      <Zap size={15} />
                      <span><strong>Turbo</strong><small>Auto-approve tool permissions in this session</small></span>
                      {executionMode === 'turbo' && <Check size={15} />}
                    </button>
                  </div>
                )}
              </ComposerPopover>
            )}

            {!isHeadless && (
              <ComposerPopover
                label={`Model: ${activeModelName}`}
                className="composer-unified-popover"
                disabled={settingsDisabled}
                onOpenChange={(open) => {
                  if (open && !session && !agyCatalog?.options.length && !busy) {
                    void create(undefined, [], 'acp');
                  }
                }}
                trigger={
                  <>
                    {isCodex ? <Bot size={15} /> : <Sparkles size={15} />}
                    <span title={running && nextModelLabel ? `Next: ${nextModelLabel}` : activeModelName}>
                      {changing
                        ? 'Applying…'
                        : running && nextModelLabel
                          ? `Next: ${nextModelLabel}`
                          : activeModelName}
                      {activeReasoningName && !changing && !(running && nextModelLabel) && <small className="composer-trigger-sub"> {activeReasoningName}</small>}
                    </span>
                    <ChevronDown size={13} />
                  </>
                }
              >
                {close => (
                  <UnifiedModelMenu
                    selectedProvider={selectedProvider}
                    agyModels={effectiveAgyModels}
                    codexModels={codexCatalog}
                    activeCodexModelId={isCodex ? (models?.currentId ?? null) : null}
                    activeCodexReasoningId={isCodex ? (models?.reasoning?.currentId ?? null) : null}
                    codexConnected={codexConnected}
                    loading={catalogLoading || busy || (Boolean(session) && link === 'connecting')}
                    canViewQuota={canViewQuota}
                    quotaRevision={quotaRevision}
                    quotaUsage={quotaUsage}
                    onQuotaUsage={onQuotaUsage}
                    onSelectModel={handleSelectUnifiedModel}
                    onRefresh={handleRefreshCatalog}
                    onOpenAccounts={onOpenAccounts}
                    onClose={close}
                  />
                )}
              </ComposerPopover>
            )}
            {isHeadless && <span className="composer-model-status">CLI default</span>}
          </div>
          <div className="composer-submit-actions">
            {running && (
              <button type="button" className="chat-stop" aria-label="Stop agent" title="Stop current run" onClick={() => send({ type: 'cancel' })}><Square size={12} fill="currentColor" /></button>
            )}
            <button
              type="submit"
              className="chat-send"
              aria-label={running ? 'Queue message' : 'Send message'}
              title={running ? 'Add to queue' : 'Send message'}
              disabled={(!prompt.trim() && attachments.length === 0) || busy || changing || (isCodex && (!codexConnected || Boolean(session && !models?.options.length))) || Boolean(session && link !== 'ready')}
            >
              <ArrowUp size={19} />
            </button>
          </div>
        </div>
      </form>
      <div className="composer-caption"><button type="button" onClick={onOpenProjects}>Project: {project.name}</button><span>{changing ? 'Applying settings…' : 'Shift + Enter for a new line'}</span></div>
    </footer>
    {previewFile && (
      <FilePreviewModal
        projectId={project.id}
        filePath={previewFile.path}
        title={previewFile.title}
        onClose={() => setPreviewFile(null)}
      />
    )}
  </section>;

  function respond(item: PermissionRequest, optionId: string | null) {
    if (send({ type: 'permission_response', rpcId: item.rpcId, optionId })) setPermissions(prev => prev.filter(p => p.rpcId !== item.rpcId));
  }
});

type ToolItem = { id: string; content: Record<string, unknown> };
type ChatEntry = { kind: 'message'; message: AgentMessage } | { kind: 'tools'; key: string; items: ToolItem[] };

function groupChatItems(messages: AgentMessage[]): ChatEntry[] {
  const entries: ChatEntry[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const last = entries[entries.length - 1];
      const item: ToolItem = { id: message.id, content: message.content };
      if (last?.kind === 'tools') last.items.push(item);
      else entries.push({ kind: 'tools', key: `tools-${message.id}`, items: [item] });
    } else {
      entries.push({ kind: 'message', message });
    }
  }
  return entries;
}

function toolTitle(content: Record<string, unknown>): string {
  return String(content.title ?? content.kind ?? 'Tool activity').replace(/\s+/g, ' ').trim();
}

function toolStatus(content: Record<string, unknown>): string {
  return String(content.status ?? '').trim();
}

function toolTone(status: string): 'active' | 'error' | 'done' | undefined {
  const s = status.toLowerCase();
  if (!s) return undefined;
  if (s.includes('fail') || s.includes('error') || s.includes('denied') || s.includes('cancel')) return 'error';
  if (s.includes('progress') || s.includes('run') || s.includes('pend')) return 'active';
  return 'done';
}

function ToolCallRow({ item, nested = false }: { item: ToolItem; nested?: boolean }) {
  const title = toolTitle(item.content);
  const status = toolStatus(item.content);
  return <details className={nested ? 'chat-tool-item' : 'chat-detail'}>
    <summary title={title}>
      <ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" />
      <Wrench size={13} aria-hidden="true" />
      <span className="chat-detail-title">{title}</span>
      {status && <small className="chat-tool-status" data-tone={toolTone(status)}>{status}</small>}
    </summary>
    <pre>{JSON.stringify(item.content, null, 2)}</pre>
  </details>;
}

const ToolCallGroup = memo(function ToolCallGroup({ items, live = false }: { items: ToolItem[]; live?: boolean }) {
  if (items.length === 1) return <ToolCallRow item={items[0]} />;
  const activeItem = [...items].reverse().find(item => toolTone(toolStatus(item.content)) === 'active');
  const failedCount = items.filter(item => toolTone(toolStatus(item.content)) === 'error').length;
  const doneCount = items.filter(item => toolTone(toolStatus(item.content)) === 'done').length;
  const preview = toolTitle((activeItem ?? items[items.length - 1]).content);
  const summaryStatus = activeItem
    ? `${doneCount}/${items.length} · in progress`
    : failedCount > 0
      ? `${failedCount} failed`
      : live && doneCount < items.length
        ? `${doneCount}/${items.length}`
        : 'completed';
  const summaryTone = activeItem ? 'active' : failedCount > 0 ? 'error' : 'done';
  return <details className="chat-detail chat-tool-group">
    <summary title={preview}>
      <ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" />
      <Wrench size={13} aria-hidden="true" />
      <strong className="chat-tool-count">{items.length} tool calls</strong>
      <span className="chat-tool-preview">{preview}</span>
      <small className="chat-tool-status" data-tone={summaryTone}>{summaryStatus}</small>
    </summary>
    <div className="chat-tool-list">
      {items.map(item => <ToolCallRow key={item.id} item={item} nested />)}
    </div>
  </details>;
});

function safeUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (/^(https?:|mailto:|file:|#|\/|\.\.?\/)/i.test(trimmed)) return trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return '';
  return trimmed;
}

function isLocalPreviewHref(href: string | undefined): href is string {
  if (!href) return false;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  if (/^(https?:|mailto:)/i.test(trimmed)) return false;
  return /^file:\/\//i.test(trimmed) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
}

const Message = memo(function Message({
  message,
  providerName = 'Antigravity',
  projectId,
  onPreviewFile,
}: {
  message: AgentMessage;
  providerName?: string;
  projectId?: string;
  onPreviewFile?: (path: string, title?: string) => void;
}) {
  if (message.role === 'tool') return <ToolCallRow item={{ id: message.id, content: message.content }} />;
  if (message.role === 'system') return <p className="chat-error">{String(message.content.error ?? message.content.text ?? 'Agent notice')}</p>;
  const text = String(message.content.text ?? '');
  const msgAttachments = Array.isArray(message.content.attachments)
    ? (message.content.attachments as Array<{ name: string; kind: string; size?: number; previewUrl?: string }>)
    : [];
  return <article className={`chat-message chat-${message.role}`}>
    <header>{message.role === 'user' ? 'You' : providerName}{message.role === 'assistant' && text && <button type="button" className="ui-button" aria-label="Copy response" onClick={() => void navigator.clipboard?.writeText(text).catch(() => {})}><Copy size={13} /></button>}</header>
    {message.role === 'user' ? (
      <>
        {msgAttachments.length > 0 && (
          <div className="chat-msg-attachments">
            {msgAttachments.map((att, idx) => (
              <div className="composer-attachment-chip" key={`${att.name}-${idx}`}>
                {att.previewUrl ? (
                  <img src={att.previewUrl} alt={att.name} className="composer-attachment-thumb" />
                ) : (
                  <FileText size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{att.name}</span>
              </div>
            ))}
          </div>
        )}
        {text && <div className="chat-user-text">{text}</div>}
      </>
    ) : (
      <div className="chat-markdown">
        <Markdown
          skipHtml
          urlTransform={safeUrlTransform}
          components={{
            a: ({ href, children }) => {
              if (isLocalPreviewHref(href) && onPreviewFile) {
                const title = typeof children === 'string' ? children : undefined;
                return (
                  <button
                    type="button"
                    className="chat-file-link"
                    onClick={() => onPreviewFile(href, title)}
                  >
                    {children}
                  </button>
                );
              }
              return (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              );
            },
            img: ({ src, alt }) => {
              if (!src || !projectId || !isLocalPreviewHref(src)) return null;
              const rawUrl = `/api/projects/${encodeURIComponent(projectId)}/preview?path=${encodeURIComponent(src)}&raw=1`;
              return (
                <button
                  type="button"
                  className="chat-inline-image-btn"
                  title={alt || src}
                  onClick={() => onPreviewFile?.(src, alt)}
                >
                  <img src={rawUrl} alt={alt || 'Preview'} loading="lazy" />
                </button>
              );
            },
          }}
        >
          {text}
        </Markdown>
      </div>
    )}
    {typeof message.content.thought === 'string' && message.content.thought && <details className="chat-detail"><summary><ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" /><CircleHelp size={13} aria-hidden="true" /><span className="chat-detail-title">Agent activity</span></summary><pre>{message.content.thought}</pre></details>}
  </article>;
});
