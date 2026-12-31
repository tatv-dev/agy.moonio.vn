import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import {
  ArrowUp, Bot, Check, ChevronDown, ChevronRight, CircleHelp, Compass, Copy, Cpu, FileText, GitFork, Globe, History, Minimize2, Network,
  Paperclip, Pencil, Plus, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Square, Trash2, X, Zap,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, buildWsUrl } from '../lib/api';
import { remarkChatBreaks } from '../lib/remark-chat-breaks';
import { ComposerUsagePill, type AgyQuotaUsage } from './AgyQuota';
import { ComposerPopover } from './ComposerPopover';
import { OrchestrationDialog, SubagentCards, type Orchestration, type Subagent } from './ChatOrchestration';
import { ChatSearchBar } from './ChatSearchBar';
import { FilePreviewModal } from './FilePreviewModal';
import { EXPLORER_DRAG_MIME } from './ProjectSidebar';
import { REST_API_DRAG_MIME, type RestApiDragPayload } from './rest/types';
import { SKILL_SOURCE_LABELS, type WorkspaceSkill } from './SkillsSettings';
import { PermissionCard, ToolCallGroup, ToolCallRow, mergeToolCallPayload, type ToolItem } from './ToolCallView';
import { UnifiedModelMenu, type AgyModelsState, type ChatCodexProfile, type CodexCatalogModel } from './UnifiedModelMenu';
import {
  BtwOverlayCard,
  ContextUsageMeter,
  InitProjectDialog,
  LearnDialog,
  RewindDialog,
  SLASH_COMMANDS,
  VerifyHookDialog,
  clampAutoCompactThreshold,
  type AutoCompactConfig,
  type ContextUsageInfo,
  type SlashCommandDef,
} from './ChatSlashFeatures';
import type { RequestConfirm } from './WorkspaceConfirm';
import type { AgentMessage, AgentSession, ChatProvider as Provider, DefaultModelPref, ExternalCatalogModel, LocalCatalogModel, OpenCodeCatalogModel, PermissionRequest, Project, SearchLocation } from '../lib/types';

const CHAT_PAGE_SIZE = 40;
type MessagePage = { messages: AgentMessage[]; olderCursor: string | null; contextUsage?: ContextUsageInfo };
function fetchMessagePage(sessionId: string, signal: AbortSignal, before?: string) {
  const params = new URLSearchParams({ limit: String(CHAT_PAGE_SIZE) });
  if (before) params.set('before', before);
  return api<MessagePage>(`/api/sessions/${encodeURIComponent(sessionId)}/messages?${params}`, { signal, cache: 'no-store' });
}

type LinkState = 'connecting' | 'ready' | 'offline';
function chatProvider(mode: AgentSession['mode']): Provider {
  return mode === 'headless' ? 'acp' : mode;
}

function providerLabel(provider: Provider) {
  return provider === 'local'
    ? 'Local'
    : provider === 'codex'
      ? 'Codex'
      : provider === 'external'
        ? 'External'
        : provider === 'opencode'
          ? 'OpenCode'
          : 'Antigravity';
}
const composerChevronSpacing = { marginInlineStart: 1, marginInlineEnd: 4 };

type ExecutionMode = 'plan' | 'review' | 'turbo';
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

const CHAT_REMARK_PLUGINS = [remarkGfm, remarkChatBreaks];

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

function formatTokenCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
}

export const AgyChatPanel = memo(function AgyChatPanel({ project, allowOrchestration = false, onOpenProjects, canViewQuota, isAdmin = false, currentUserId, quotaUsage, onQuotaUsage, onOpenAccounts, codexProfiles, initialSessionId, onSessionChange, historyOpen, historyTarget, onToggleHistory, onCloseHistory, onFilesChanged, skillsRevision = 0, onOpenSkills, defaultModel = null, sharedAgyCatalog, onAgyCatalogChange, onOpenFile, onOpenDiff, welcomeTitle, welcomeSubtitle, welcomeSuggestions }: {
  project: Project;
  allowOrchestration?: boolean;
  onOpenProjects: () => void;
  canViewQuota: boolean;
  isAdmin?: boolean;
  currentUserId?: string;
  quotaUsage: AgyQuotaUsage | undefined;
  onQuotaUsage: (usage: AgyQuotaUsage) => void;
  onOpenAccounts?: () => void;
  codexProfiles?: ChatCodexProfile[];
  requestConfirm?: RequestConfirm;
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
  onOpenFile?: (path: string, location?: SearchLocation) => void;
  onOpenDiff?: (path: string, original: string, modified: string, context?: string) => void;
  welcomeTitle?: string;
  welcomeSubtitle?: string;
  welcomeSuggestions?: string[];
}) {
  const [quotaRevision, setQuotaRevision] = useState(0);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [session, setSession] = useState<AgentSession>();
  const [draftProfileId, setDraftProfileId] = useState<string>();
  // Legacy Codex conversations belong to the original account, not the first available one.
  const boundProfileId = session?.codexProfileId ?? (session?.mode === 'codex' ? 'default' : undefined);
  const profileId = boundProfileId ?? draftProfileId;
  const codexProfile = profileId != null
    ? codexProfiles?.find(profile => profile.id === profileId)
    : codexProfiles?.find(profile => profile.isDefault && profile.connected) ?? codexProfiles?.find(profile => profile.connected);
  const codexConnected = !!codexProfile?.connected;
  const codexBlocked = session?.mode === 'codex' && !codexConnected;
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(() => {
    const saved = localStorage.getItem('agy-exec-mode');
    return saved === 'turbo' ? 'turbo' : saved === 'plan' ? 'plan' : 'review';
  });
  const [contextUsage, setContextUsage] = useState<ContextUsageInfo | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [autoCompact, setAutoCompact] = useState<AutoCompactConfig>({ enabled: true, threshold: 85 });
  const autoCompactAttemptedRef = useRef('');
  const autoCompactLoadedRef = useRef(false);
  const [rewindOpen, setRewindOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [rewindInitialCheckpointId, setRewindInitialCheckpointId] = useState<string | null>(null);
  const rewindPromptRef = useRef<string | null>(null);
  const [initOpen, setInitOpen] = useState(false);
  const [learnOpen, setLearnOpen] = useState(false);
  const [learnFocus, setLearnFocus] = useState<string | undefined>(undefined);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyAutoRun, setVerifyAutoRun] = useState(false);
  const [verifyHook, setVerifyHook] = useState<{ verifyCommand: string; autoVerify: boolean }>({
    verifyCommand: project.verify_command ?? '',
    autoVerify: Boolean(project.auto_verify),
  });
  const [btwState, setBtwState] = useState<{
    question: string;
    answer: string;
    modelUsed?: string;
    loading: boolean;
    error?: string;
  } | null>(null);
  const [providerNotice, setProviderNotice] = useState('');
  const [history, setHistory] = useState<MessagePage & { expanded?: boolean }>({ messages: [], olderCursor: null });
  const { messages, olderCursor } = history;
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState('');
  const pageRequest = useRef<AbortController | null>(null);
  const prependAnchor = useRef<{ top: number; height: number } | null>(null);
  const [tools, setTools] = useState<Record<string, Record<string, unknown>>>({});
  const [stream, setStream] = useState('');
  const [activity, setActivity] = useState('');
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<{ path: string; title?: string } | null>(null);
  const [skills, setSkills] = useState<WorkspaceSkill[]>([]);
  const [skillTrigger, setSkillTrigger] = useState<{ char: '/' | '@'; query: string; start: number; end: number } | null>(null);
  const [skillIndex, setSkillIndex] = useState(0);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<ClientAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [link, setLink] = useState<LinkState>('offline');
  const [models, setModels] = useState<AgyModelsState>();
  const [agyCatalog, setAgyCatalog] = useState<AgyModelsState | undefined>(sharedAgyCatalog);
  useEffect(() => {
    if (sharedAgyCatalog?.options.length) setAgyCatalog(sharedAgyCatalog);
  }, [sharedAgyCatalog]);
  const [catalog, setCatalog] = useState<{ profile: ChatCodexProfile; models: CodexCatalogModel[] }>();
  const codexCatalog = catalog && catalog.profile === codexProfile ? catalog.models : [];
  const catalogRequest = useRef<AbortController | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [localCatalog, setLocalCatalog] = useState<LocalCatalogModel[]>([]);
  const [localLoading, setLocalLoading] = useState(true);
  const [localCatalogError, setLocalCatalogError] = useState('');
  const localCatalogRequest = useRef<AbortController | null>(null);
  const [externalCatalog, setExternalCatalog] = useState<ExternalCatalogModel[]>([]);
  const [opencodeCatalog, setOpencodeCatalog] = useState<OpenCodeCatalogModel[]>([]);
  const preferredProvider: Provider =
    defaultModel?.provider === 'codex' && codexProfiles?.some(profile => profile.connected)
      ? 'codex'
      : defaultModel?.provider === 'external' && externalCatalog.some(model => model.id === defaultModel.modelId)
        ? 'external'
        : defaultModel?.provider === 'opencode' && opencodeCatalog.some(model => model.modelId === defaultModel.modelId)
          ? 'opencode'
          : defaultModel?.provider === 'local' && localCatalog.some(model => model.id === defaultModel.modelId)
            ? 'local'
            : 'acp';
  const [mode, setMode] = useState<Provider>(preferredProvider);
  useEffect(() => {
    if (!session) setMode(preferredProvider);
  }, [preferredProvider, session]);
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
  const queued = useRef<{ id: string; text: string; attachments: ClientAttachment[]; consentRevision: number } | null>(null);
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
  const selectedProvider = chatProvider(session?.mode ?? mode);
  const isLocal = selectedProvider === 'local';
  const isExternal = selectedProvider === 'external';
  const isOpenCode = selectedProvider === 'opencode';
  const localModelId = isLocal ? (session ? session.local_model_id ?? null : defaultModel?.provider === 'local' ? defaultModel.modelId : null) : null;
  const externalModelId = isExternal ? (session ? (session.external_model_id ?? models?.currentId ?? null) : defaultModel?.provider === 'external' ? defaultModel.modelId : null) : null;
  const opencodeModelId = isOpenCode ? (session ? (session.model_id ?? models?.currentId ?? null) : defaultModel?.provider === 'opencode' ? defaultModel.modelId : null) : null;
  const scope = JSON.stringify([project.id, session?.id, selectedProvider, localModelId]);
  const isViewingOtherUser = Boolean(session?.user_id && currentUserId && session.user_id !== currentUserId);
  const canDelegate = allowOrchestration && Boolean(currentUserId) && !isViewingOtherUser && !isLocal && session?.mode !== 'headless'
    && !/(?:^|[\\/])rest-scripts[\\/]*$/i.test(project.root_path);
  const canDelegateRef = useRef(canDelegate);
  canDelegateRef.current = canDelegate;
  const [savedOrchestration, setSavedOrchestration] = useState<Orchestration | undefined>(undefined);
  const savedOrchRef = useRef<Orchestration | undefined>(undefined);
  savedOrchRef.current = savedOrchestration;
  const [orchEnabled, setOrchEnabled] = useState<boolean>(false);
  const orchEnabledRef = useRef(orchEnabled);
  orchEnabledRef.current = orchEnabled;
  const [orchestration, setOrchestration] = useState<Orchestration | undefined>(undefined);
  const [configOpen, setConfigOpen] = useState(false);
  const [subagents, setSubagents] = useState<Subagent[]>([]);
  // Socket callbacks outlive renders. Never capture consent in a callback or queued prompt.
  const consent = useRef<{ revision: number; settings?: Orchestration }>({ revision: 0 });
  const applyOrchestration = useCallback((settings?: Orchestration, persist = true) => {
    consent.current = { revision: consent.current.revision + 1, settings };
    setOrchestration(settings);
    if (settings) {
      setSavedOrchestration(settings);
      savedOrchRef.current = settings;
      setOrchEnabled(true);
      orchEnabledRef.current = true;
      if (persist) {
        void api('/api/auth/preferences', {
          method: 'PUT',
          body: JSON.stringify({ orchestrationPref: { enabled: true, config: settings } }),
        }).then(() => {
          window.dispatchEvent(new Event('orchestration-pref-changed'));
        }).catch(() => {});
      }
    } else if (persist) {
      setOrchEnabled(false);
      orchEnabledRef.current = false;
      void api('/api/auth/preferences', {
        method: 'PUT',
        body: JSON.stringify({ orchestrationPref: { enabled: false, config: savedOrchRef.current ?? null } }),
      }).then(() => {
        window.dispatchEvent(new Event('orchestration-pref-changed'));
      }).catch(() => {});
    }
    setConfigOpen(false);
  }, []);
  const delegationScope = JSON.stringify([project.id, currentUserId, canDelegate]);
  const previousChat = useRef({ scope: delegationScope, id: session?.id });
  useLayoutEffect(() => {
    const previous = previousChat.current;
    previousChat.current = { scope: delegationScope, id: session?.id };
    if (!canDelegate) {
      applyOrchestration(undefined, false);
    } else if (previous.scope !== delegationScope || (previous.id && previous.id !== session?.id)) {
      // Automatically keep the user's saved default orchestration active across new chats and projects.
      const next = orchEnabledRef.current ? savedOrchRef.current : undefined;
      consent.current = { revision: consent.current.revision + 1, settings: next };
      setOrchestration(next);
    }
    if (queued.current && queued.current.id !== session?.id) queued.current = null;
    setSubagents([]);
  }, [delegationScope, session?.id, canDelegate, applyOrchestration]);

  const attachmentScope = useRef(0);
  useLayoutEffect(() => {
    attachmentScope.current += 1;
    if (isLocal) {
      setAttachments([]);
      dragDepth.current = 0;
      setDragging(false);
    }
    return () => { attachmentScope.current += 1; };
  }, [scope, isLocal]);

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
            setMode(chatProvider(match.mode));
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
    catalogRequest.current?.abort();
    if (!codexProfile?.connected) { setCatalog(undefined); setCatalogLoading(false); return; }
    const request = new AbortController();
    catalogRequest.current = request;
    setCatalogLoading(true);
    try {
      const data = await api<{ connected: boolean; models: CodexCatalogModel[] }>(
        '/api/codex/models?profileId=' + encodeURIComponent(codexProfile.id), { cache: 'no-store', signal: request.signal });
      if (!request.signal.aborted) setCatalog({ profile: codexProfile, models: data.connected ? data.models : [] });
    } catch { /* Non-fatal if Codex catalog cannot be preloaded. */ }
    finally { if (!request.signal.aborted) setCatalogLoading(false); }
  }, [codexProfile]);

  useEffect(() => {
    void fetchCodexCatalog();
    return () => catalogRequest.current?.abort();
  }, [fetchCodexCatalog]);

  const fetchLocalCatalog = useCallback(async () => {
    localCatalogRequest.current?.abort();
    const request = new AbortController();
    localCatalogRequest.current = request;
    setLocalLoading(true);
    setLocalCatalogError('');
    try {
      const data = await api<{ models: LocalCatalogModel[] }>('/api/local/models', { cache: 'no-store', signal: request.signal });
      if (!request.signal.aborted) setLocalCatalog(data.models);
    } catch {
      if (!request.signal.aborted) {
        setLocalCatalog([]);
        setLocalCatalogError('Local models are unavailable. Refresh models to retry.');
      }
    } finally {
      if (!request.signal.aborted) setLocalLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchLocalCatalog();
    return () => localCatalogRequest.current?.abort();
  }, [fetchLocalCatalog]);

  const fetchExternalCatalog = useCallback(async () => {
    try {
      const data = await api<{ models: ExternalCatalogModel[] }>('/api/external/models', { cache: 'no-store' });
      setExternalCatalog(data.models);
    } catch {
      setExternalCatalog([]);
    }
  }, []);

  const fetchOpenCodeCatalog = useCallback(async (refresh = false) => {
    try {
      const data = await api<{ models: OpenCodeCatalogModel[] }>(`/api/opencode/models${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
      setOpencodeCatalog(data.models);
    } catch {
      setOpencodeCatalog([]);
    }
  }, []);

  useEffect(() => {
    void fetchExternalCatalog();
    void fetchOpenCodeCatalog();
    const onChanged = () => void fetchExternalCatalog();
    window.addEventListener('external-providers-changed', onChanged);
    return () => window.removeEventListener('external-providers-changed', onChanged);
  }, [fetchExternalCatalog, fetchOpenCodeCatalog]);

  useEffect(() => {
    if (!keepBottom.current || !scroll.current) return;
    const frame = requestAnimationFrame(() => {
      if (keepBottom.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, stream, activity, permissions, tools, subagents]);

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

  const showLatestMessages = useCallback(() => {
    keepBottom.current = true;
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    keepBottom.current = true;
    prependAnchor.current = null;
    setHistory({ messages: [], olderCursor: null });
    setPageLoading(false);
    setPageError('');
    return () => {
      pageRequest.current?.abort();
      pageRequest.current = null;
    };
  }, [session?.id]);

  async function loadOlderMessages() {
    if (!session || !olderCursor || pageRequest.current) return;
    const before = olderCursor;
    const request = new AbortController();
    pageRequest.current = request;
    setPageLoading(true);
    setPageError('');
    try {
      const page = await fetchMessagePage(session.id, request.signal, before);
      if (request.signal.aborted) return;
      const el = scroll.current;
      if (el && page.messages.length && (el.scrollTop < 64 || !keepBottom.current)) {
        keepBottom.current = false;
        prependAnchor.current = { top: el.scrollTop, height: el.scrollHeight };
      }
      setHistory(previous => previous.olderCursor === before
        ? { messages: [...page.messages, ...previous.messages], olderCursor: page.olderCursor, expanded: true }
        : { ...previous });
    } catch (err) {
      if (!request.signal.aborted) setPageError(err instanceof Error ? err.message : 'Could not load older messages.');
    } finally {
      if (pageRequest.current === request) {
        pageRequest.current = null;
        setPageLoading(false);
      }
    }
  }

  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    prependAnchor.current = null;
    const el = scroll.current;
    if (anchor && el && !keepBottom.current) el.scrollTop = anchor.top + el.scrollHeight - anchor.height;
  }, [history]);

  function sendPrompt(text: string, files: ClientAttachment[], ws: WebSocket, revision = consent.current.revision) {
    const attachments = isLocal ? undefined : files.map(({ name, mimeType, kind, data, size }) => ({ name, mimeType, kind, data, size }));
    const settings = canDelegate && socket.current === ws && revision === consent.current.revision ? consent.current.settings : undefined;
    ws.send(JSON.stringify({ type: 'prompt', text, attachments, orchestration: settings }));
  }

  function publish(text: string, files: ClientAttachment[], ws: WebSocket, revision?: number) {
    showLatestMessages();
    sendPrompt(text, files, ws, revision);
    setSubagents([]);
    setHistory(previous => ({ ...previous, messages: [...previous.messages, {
      id: `local-${Date.now()}`,
      role: 'user',
      content: {
        text,
        ...(files.length ? { attachments: files.map(({ name, mimeType, kind, size, previewUrl }) => ({ name, mimeType, kind, size, previewUrl })) } : {}),
      },
      createdAt: Date.now(),
    }] }));
    setPrompt(previous => previous.trim() === text ? '' : previous);
    setAttachments([]);
    setRunning(true);
  }

  useEffect(() => {
    streamBuf.current = '';
    activityBuf.current = '';
    if (flushTimer.current !== null) { window.clearTimeout(flushTimer.current); flushTimer.current = null; }
    setStream('');
    setActivity('');
    setTools({});
    setSubagents([]);
    setPermissions([]);
    setQueue([]);
    setEditingQueueId(null);
    setModels(undefined);
    setChanging(false);
    setNextModelLabel('');
    setModelError('');
    setRunning(false);
    sending.current = false;
    if (!session) { setLink('offline'); setContextUsage(null); return; }
    let active = true;
    let latestRequest: AbortController | undefined;
    async function refresh(clearTurn = false) {
      latestRequest?.abort();
      const request = new AbortController();
      latestRequest = request;
      try {
        const data = await fetchMessagePage(session!.id, request.signal);
        if (!active || request.signal.aborted || (!clearTurn && (sending.current || queued.current?.id === session!.id))) return;
        if (data.contextUsage) setContextUsage(data.contextUsage);
        const preserveHistory = Boolean(pageRequest.current) || !keepBottom.current;
        setHistory(previous => {
          if (!previous.expanded && !preserveHistory) return data;
          // Replace the persisted tail, keeping any earlier messages already read.
          const first = data.messages[0];
          const overlap = first ? previous.messages.findIndex(item => item.id === first.id) : -1;
          if (overlap < 0) return data;
          return {
            messages: [...previous.messages.slice(0, overlap), ...data.messages],
            olderCursor: previous.olderCursor,
            expanded: previous.expanded,
          };
        });
        if (data.messages.length && session) {
          const updated = { ...session, updated_at: data.messages[data.messages.length - 1].createdAt };
          setSessions(previous => [updated, ...previous.filter(item => item.id !== updated.id)].sort((a, b) => b.updated_at - a.updated_at));
        }
        if (clearTurn) { setStream(''); setActivity(''); setTools({}); }
      } catch (err) { if (active && !request.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load conversation.'); }
    }
    void refresh();
    const viewingOther = Boolean(session.user_id && currentUserId && session.user_id !== currentUserId);
    if (viewingOther || codexBlocked) {
      setLink(viewingOther ? 'ready' : 'offline');
      return () => { active = false; latestRequest?.abort(); };
    }
    setLink('connecting');
    const ws = new WebSocket(buildWsUrl(`/ws/acp?sessionId=${encodeURIComponent(session.id)}`));
    socket.current = ws;
    let reconnectTimer: number | null = null;
    ws.onopen = () => {
      if (!active) return;
      reconnectAttempts.current = 0;
      setLink('ready');
      if (session.mode !== 'local') {
        ws.send(JSON.stringify({ type: 'set_execution_mode', mode: execModeRef.current }));
      }
      const first = queued.current;
      if (first?.id === session.id) {
        if (pendingSelection.current && pendingSelection.current.provider === chatProvider(session.mode) && session.mode !== 'headless') {
          ws.send(JSON.stringify({ type: 'prepare' }));
        } else {
          queued.current = null;
          sending.current = true;
          publish(first.text, first.attachments, ws, first.consentRevision);
        }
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
            if (p.fromQueue) { setSubagents([]); void refresh(true); }
            break;
          }
          case 'models': {
            const nextModels: AgyModelsState = {
              options: Array.isArray(p.options) ? p.options : [],
              currentId: p.currentId ?? null,
              reasoning: Array.isArray(p.reasoning?.options) ? { options: p.reasoning.options, currentId: p.reasoning.currentId ?? null } : undefined,
            };
            if (session.mode === 'local') {
              const id = nextModels.currentId;
              if (typeof id === 'string' && id && id !== session.local_model_id) {
                // HTTP model selections (including from another tab) are broadcast on this socket.
                setSession(current => current?.id === session.id && current.mode === 'local' ? { ...current, local_model_id: id } : current);
                setSessions(previous => previous.map(item => item.id === session.id && item.mode === 'local' ? { ...item, local_model_id: id } : item));
              }
              setModelError('');
              break;
            }
            if (session.mode === 'external') {
              const id = nextModels.currentId;
              if (typeof id === 'string' && id && id !== session.external_model_id) {
                setSession(current => current?.id === session.id && current.mode === 'external' ? { ...current, external_model_id: id } : current);
                setSessions(previous => previous.map(item => item.id === session.id && item.mode === 'external' ? { ...item, external_model_id: id } : item));
              }
              setChanging(false);
              setModelError('');
              if (queued.current?.id === session.id) {
                const first = queued.current;
                queued.current = null;
                sending.current = true;
                publish(first.text, first.attachments, ws, first.consentRevision);
              }
              break;
            }
            setModels(nextModels);
            if (session.mode === 'acp' && nextModels.options.length) {
              setAgyCatalog(nextModels);
              onAgyCatalogChange?.(nextModels);
            }
            setChanging(false); setModelError('');

            const pending = pendingSelection.current;
            const sessionProvider = chatProvider(session.mode);
            let waitingForSelection = false;
            if (pending && pending.provider === sessionProvider) {
              pendingSelection.current = null;
              if (pending.modelId && pending.modelId !== nextModels.currentId && nextModels.options.some(o => o.id === pending.modelId)) {
                pendingReasoning.current = pending.reasoningId ?? null;
                setChanging(true);
                waitingForSelection = true;
                ws.send(JSON.stringify({ type: 'set_model', modelId: pending.modelId }));
              } else if (pending.reasoningId && pending.reasoningId !== nextModels.reasoning?.currentId && nextModels.reasoning?.options.some(r => r.id === pending.reasoningId)) {
                setChanging(true);
                waitingForSelection = true;
                ws.send(JSON.stringify({ type: 'set_reasoning', reasoningId: pending.reasoningId }));
              }
            } else if (pendingReasoning.current) {
              const targetR = pendingReasoning.current;
              pendingReasoning.current = null;
              if (targetR !== nextModels.reasoning?.currentId && nextModels.reasoning?.options.some(r => r.id === targetR)) {
                setChanging(true);
                waitingForSelection = true;
                ws.send(JSON.stringify({ type: 'set_reasoning', reasoningId: targetR }));
              }
            }
            if (!waitingForSelection && queued.current?.id === session.id) {
              const first = queued.current;
              queued.current = null;
              sending.current = true;
              publish(first.text, first.attachments, ws, first.consentRevision);
            }
            break;
          }
          case 'model_error':
            pendingSelection.current = null;
            pendingReasoning.current = null;
            setModelError(String(p.message ?? 'Model is unavailable.'));
            setChanging(false);
            if (queued.current?.id === session.id) {
              const first = queued.current;
              queued.current = null;
              sending.current = true;
              publish(first.text, first.attachments, ws, first.consentRevision);
            }
            break;
          case 'execution_mode':
            if (session.mode !== 'local' && (p.mode === 'plan' || p.mode === 'review' || p.mode === 'turbo')) setExecutionMode(p.mode);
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
            if (Array.isArray(p.queue)) setQueue(p.queue as QueueItem[]);
            if (session.mode === 'local') break;
            setActivity(String(p.thought ?? '').slice(-16000));
            if (p.tools && typeof p.tools === 'object') setTools(p.tools as Record<string, Record<string, unknown>>);
            if (Array.isArray(p.permissions)) {
              if (p.permissions.length) showLatestMessages();
              setPermissions(p.permissions as PermissionRequest[]);
            }
            if (p.executionMode === 'plan' || p.executionMode === 'review' || p.executionMode === 'turbo') setExecutionMode(p.executionMode);
            break;
          case 'subagents':
            if (canDelegateRef.current && Array.isArray(p.items)) setSubagents(p.items);
            break;
          case 'queue_update':
            if (Array.isArray(p.items)) setQueue(p.items as QueueItem[]);
            break;
          case 'message_chunk':
            streamBuf.current += String(p.text ?? '');
            scheduleFlush();
            break;
          case 'thought_chunk':
            if (session.mode === 'local') break;
            activityBuf.current = (activityBuf.current + String(p.text ?? '')).slice(-16000);
            scheduleFlush();
            break;
          case 'tool_call': case 'tool_call_update': {
            if (session.mode === 'local') break;
            const id = String(p.toolCallId ?? p.id ?? `tool-${Date.now()}-${Math.random()}`);
            setTools(prev => ({ ...prev, [id]: mergeToolCallPayload(prev[id], p, id) }));
            if (type === 'tool_call_update') notifyFilesChanged();
            break;
          }
          case 'permission_request':
            if (session.mode !== 'local') {
              showLatestMessages();
              setPermissions(prev => [...prev.filter(item => item.rpcId !== p.rpcId), p]);
            }
            break;
          case 'turn_complete':
            flushStream();
            setRunning(false); setPermissions([]); setNextModelLabel(''); sending.current = false; void refresh(true);
            setSessions(previous => previous.map(item => item.id === session.id ? { ...item, status: 'idle', updated_at: Date.now() } : item));
            if (session.mode !== 'local') {
              notifyFilesChanged(true);
              if (canViewQuota && session.mode !== 'codex') setQuotaRevision(value => value + 1);
            }
            break;
          case 'error':
            flushStream();
            setError(String(p.message ?? 'Agent request failed.')); setRunning(false); setChanging(false); setPermissions([]); sending.current = false; void refresh(); break;
        }
      } catch { /* Ignore invalid events. */ }
    };
    return () => { active = false; latestRequest?.abort(); if (reconnectTimer !== null) window.clearTimeout(reconnectTimer); if (socket.current === ws) socket.current = null; ws.close(); };
  }, [session?.id, session?.mode, session?.local_model_id, codexBlocked, reconnect, canViewQuota, showLatestMessages, currentUserId]);

  // Never block switching or starting a new conversation while the current one runs in the background.
  const canStartNew = !busy;
  const runningBgCount = sessions.filter(item => item.status === 'running' && item.id !== session?.id).length;

  function startDraft(next: Provider = preferredProvider, keepPrompt = false) {
    if (busy) return;
    pendingSelection.current = null;
    pendingReasoning.current = null;
    queued.current = null;
    sending.current = false;
    setDraftProfileId(undefined);
    setMode(next);
    setSession(undefined);
    setError('');
    setModelError('');
    if (!keepPrompt) { setPrompt(''); setAttachments([]); }
  }

  async function create(text?: string, files: ClientAttachment[] = [], targetProvider: Provider = mode, modelId?: string) {
    if (busy || (targetProvider === 'codex' && !codexConnected) || ((targetProvider === 'local' || targetProvider === 'external' || targetProvider === 'opencode') && !modelId)) return;
    setBusy(true); setError('');
    const consentRevision = consent.current.revision;
    try {
      if (!pendingSelection.current && defaultModel && defaultModel.provider === targetProvider && targetProvider !== 'local' && targetProvider !== 'external' && targetProvider !== 'opencode') {
        pendingSelection.current = {
          provider: targetProvider,
          modelId: defaultModel.modelId,
          reasoningId: defaultModel.reasoningId ?? undefined,
        };
      }
      const titleSource = text || (files.length ? `Attached ${files.map(f => f.name).join(', ')}` : undefined);
      const data = await api<{ session: AgentSession }>(`/api/projects/${project.id}/sessions`, {
        method: 'POST',
        body: JSON.stringify({ mode: targetProvider, ...(targetProvider === 'codex' ? { codexProfileId: codexProfile?.id } : {}), ...((targetProvider === 'local' || targetProvider === 'external' || targetProvider === 'opencode') ? { modelId } : {}), ...(titleSource ? { title: titleSource.replace(/\s+/g, ' ').slice(0, 70) } : {}) }),
      });
      if (text || files.length) queued.current = { id: data.session.id, text: text ?? '', attachments: files, consentRevision };
      setMode(targetProvider);
      setSession(data.session);
      if (isLocal && targetProvider !== 'local') {
        setPrompt('');
        setSkillTrigger(null);
        setProviderNotice(`Started a new ${providerLabel(targetProvider)} conversation. Local history was not shared.`);
      } else {
        setProviderNotice('');
      }
    } catch (err) {
      pendingSelection.current = null;
      setError(err instanceof Error ? err.message : 'Could not create conversation.');
    }
    finally { setBusy(false); }
  }

  useEffect(() => {
    setVerifyHook({
      verifyCommand: project.verify_command ?? '',
      autoVerify: Boolean(project.auto_verify),
    });
  }, [project.id, project.verify_command, project.auto_verify]);

  useEffect(() => {
    let active = true;
    const loadPrefs = () => {
      api<{
        autoCompact?: AutoCompactConfig;
        orchestrationPref?: { enabled: boolean; config: Orchestration | null } | null;
      }>('/api/auth/preferences', { cache: 'no-store' })
        .then((res) => {
          if (!active) return;
          if (res.autoCompact) {
            setAutoCompact({
              enabled: Boolean(res.autoCompact.enabled),
              threshold: clampAutoCompactThreshold(res.autoCompact.threshold),
            });
          }
          if (res.orchestrationPref) {
            const cfg = res.orchestrationPref.config ?? undefined;
            const enabled = Boolean(res.orchestrationPref.enabled && cfg);
            setSavedOrchestration(cfg);
            savedOrchRef.current = cfg;
            setOrchEnabled(enabled);
            orchEnabledRef.current = enabled;
            if (canDelegateRef.current) {
              const nextActive = enabled ? cfg : undefined;
              consent.current = { revision: consent.current.revision + 1, settings: nextActive };
              setOrchestration(nextActive);
            }
          }
          autoCompactLoadedRef.current = true;
        })
        .catch(() => {
          autoCompactLoadedRef.current = true;
        });
    };
    loadPrefs();
    window.addEventListener('orchestration-pref-changed', loadPrefs);
    return () => {
      active = false;
      window.removeEventListener('orchestration-pref-changed', loadPrefs);
    };
  }, [currentUserId]);

  function handleAutoCompactChange(next: AutoCompactConfig) {
    const normalized: AutoCompactConfig = {
      enabled: Boolean(next.enabled),
      threshold: clampAutoCompactThreshold(next.threshold),
    };
    setAutoCompact(normalized);
    if (autoCompactLoadedRef.current) {
      void api('/api/auth/preferences', {
        method: 'PUT',
        body: JSON.stringify({ autoCompact: normalized }),
      }).catch(() => {});
    }
  }

  useEffect(() => {
    if (!session || isViewingOtherUser || running || compacting || !autoCompact.enabled || !contextUsage) return;
    if (contextUsage.percent < autoCompact.threshold || contextUsage.activeMessageCount < 4) return;
    const key = `${session.id}:${contextUsage.activeMessageCount}:${contextUsage.compactedAt ?? 0}`;
    if (autoCompactAttemptedRef.current === key) return;
    autoCompactAttemptedRef.current = key;
    void runCompact(undefined, true);
  }, [session?.id, isViewingOtherUser, running, compacting, autoCompact.enabled, autoCompact.threshold, contextUsage]);

  async function runCompact(instructions?: string, isAuto = false) {
    if (!session || compacting) return;
    setCompacting(true);
    setError('');
    try {
      const res = await api<{ compacted: boolean; reason?: string; compactedMessageCount: number; contextUsage: ContextUsageInfo }>(
        `/api/sessions/${encodeURIComponent(session.id)}/compact`,
        {
          method: 'POST',
          body: JSON.stringify({
            ...(instructions ? { instructions } : {}),
            ...(isAuto ? { auto: true } : {}),
          }),
        },
      );
      setContextUsage(res.contextUsage);
      if (res.compacted) {
        const page = await fetchMessagePage(session.id, new AbortController().signal);
        setHistory(page);
        setProviderNotice(
          `${isAuto ? 'Auto-compacted' : 'Compacted'} ${res.compactedMessageCount} message(s) into a fresh context summary.`,
        );
      } else if (res.reason && !isAuto) {
        setProviderNotice(res.reason);
      }
    } catch (err) {
      if (!isAuto) {
        setError(err instanceof Error ? err.message : 'Failed to compact session.');
      }
    } finally {
      setCompacting(false);
    }
  }

  async function runBtw(question: string) {
    if (!session) {
      setError('Start a conversation before asking a /btw side question.');
      return;
    }
    const q = question.trim();
    if (!q) {
      setError('Enter a question after /btw (e.g. /btw what does this config do?).');
      return;
    }
    setBtwState({ question: q, answer: '', loading: true });
    try {
      const res = await api<{ answer: string; modelUsed: string }>(
        `/api/sessions/${encodeURIComponent(session.id)}/btw`,
        {
          method: 'POST',
          body: JSON.stringify({ question: q }),
        },
      );
      setBtwState({ question: q, answer: res.answer, modelUsed: res.modelUsed, loading: false });
    } catch (err) {
      setBtwState({
        question: q,
        answer: '',
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to answer /btw side question.',
      });
    }
  }

  function handleSlashSubmit(rawText: string): boolean {
    const match = rawText.match(/^\/(compact|init|learn|verify|plan|btw|rewind|clear)(?:\s+([\s\S]*))?$/i);
    if (!match) return false;
    const cmd = match[1].toLowerCase() as SlashCommandDef['name'];
    const args = (match[2] ?? '').trim();
    setSkillTrigger(null);

    if (cmd === 'clear') {
      setPrompt('');
      setProviderNotice('');
      startDraft(preferredProvider);
      return true;
    }
    if (cmd === 'init') {
      setPrompt('');
      setInitOpen(true);
      return true;
    }
    if (cmd === 'learn') {
      if (!session) {
        setError('Start a conversation before running /learn.');
        return true;
      }
      setPrompt('');
      setLearnFocus(args || undefined);
      setLearnOpen(true);
      return true;
    }
    if (cmd === 'verify') {
      setPrompt('');
      setVerifyAutoRun(/^run$/i.test(args));
      setVerifyOpen(true);
      return true;
    }
    if (cmd === 'rewind') {
      if (!session) {
        setError('No active conversation to rewind.');
        return true;
      }
      setPrompt('');
      rewindPromptRef.current = null;
      setRewindInitialCheckpointId(null);
      setRewindOpen(true);
      return true;
    }
    if (cmd === 'compact') {
      if (!session) {
        setError('Start a conversation before compacting.');
        return true;
      }
      setPrompt('');
      void runCompact(args || undefined);
      return true;
    }
    if (cmd === 'btw') {
      setPrompt('');
      void runBtw(args);
      return true;
    }
    if (cmd === 'plan') {
      switchExecutionMode('plan');
      if (!args) {
        setPrompt('');
        setProviderNotice('Switched to Plan mode (read-only).');
        return true;
      }
      setPrompt(args);
      return false;
    }
    return false;
  }

  function startQueueEdit(item: QueueItem) {
    setEditingQueueId(item.id);
    setPrompt(item.text);
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  }

  function cancelQueueEdit() {
    setEditingQueueId(null);
    setPrompt('');
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const rawText = prompt.trim();
    if (busy || changing || restoringSession.current) return;
    if (editingQueueId) {
      const target = queue.find(item => item.id === editingQueueId);
      if (target && (rawText || target.attachmentNames.length > 0)) {
        if (send({ type: 'queue_edit', id: editingQueueId, text: rawText })) {
          setEditingQueueId(null);
          setPrompt('');
        }
        return;
      }
      setEditingQueueId(null);
    }
    if (rawText.startsWith('/') && handleSlashSubmit(rawText)) return;
    const text = rawText.replace(/^\/plan\s+/i, '').trim();
    if ((!text && attachments.length === 0) || (isLocal && !localChatAvailable) || (selectedProvider === 'codex' && (!codexConnected || (session && !models?.options.length)))) return;
    setError('');
    const files = isLocal ? [] : attachments;
    if (!session) {
      if (running || sending.current) return;
      const initialModelId = selectedProvider === 'local'
        ? (localModelId ?? undefined)
        : selectedProvider === 'external'
          ? (externalModelId ?? undefined)
          : selectedProvider === 'opencode'
            ? (opencodeModelId ?? undefined)
            : undefined;
      void create(text, files, selectedProvider, initialModelId);
      return;
    }
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN) {
      if (running || sending.current) {
        sendPrompt(text, files, ws);
        setPrompt(previous => previous.trim() === text ? '' : previous);
        setAttachments([]);
      } else {
        sending.current = true;
        publish(text, files, ws);
      }
    }
  }

  function deleteQueueItem(id: string) {
    if (send({ type: 'queue_delete', id }) && editingQueueId === id) {
      setEditingQueueId(null);
      setPrompt('');
    }
  }

  function runQueueItemNow(id: string) {
    if (send({ type: 'queue_run_now', id }) && editingQueueId === id) {
      setEditingQueueId(null);
      setPrompt('');
    }
  }

  async function remove(targetId: string) {
    if (!isAdmin) return;
    const isActive = pendingConversation.current.id === targetId;
    if (isActive && pendingConversation.current.running) return;
    try {
      await api(`/api/sessions/${encodeURIComponent(targetId)}`, { method: 'DELETE' });
      setSessions(prev => prev.filter(item => item.id !== targetId));
      setSession(current => current?.id === targetId ? undefined : current);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not delete conversation.'); }
  }

  async function addFiles(fileList: FileList | File[]) {
    if (isLocal) { setError('Local chat accepts text only.'); return; }
    const scopeAtStart = attachmentScope.current;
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
    if (attachmentScope.current === scopeAtStart) setAttachments(prev => [...prev, ...added]);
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

  function insertWorkspacePath(filePath: string) {
    const el = input.current;
    const mention = `@[${filePath}] `;
    setPrompt((prev) => {
      const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : prev.length;
      const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : prev.length;
      const before = prev.slice(0, start);
      const after = prev.slice(end);
      const prefix = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
      const next = `${before}${prefix}${mention}${after}`;
      const cursor = before.length + prefix.length + mention.length;
      requestAnimationFrame(() => {
        if (!input.current) return;
        input.current.focus();
        input.current.setSelectionRange(cursor, cursor);
      });
      return next;
    });
  }

  function isSupportedDrag(event: DragEvent<HTMLElement>): boolean {
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (types.includes(EXPLORER_DRAG_MIME) || types.includes(REST_API_DRAG_MIME)) return true;
    return !isLocal && types.includes('Files');
  }

  function handleDragEnter(event: DragEvent<HTMLElement>) {
    if (isViewingOtherUser || !isSupportedDrag(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (isViewingOtherUser || !isSupportedDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    if (!dragging) setDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    if (isViewingOtherUser || !isSupportedDrag(event)) return;
    if (dragDepth.current > 0) dragDepth.current -= 1;
    if (dragDepth.current === 0) setDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (isViewingOtherUser) return;
    const rawWorkspace = event.dataTransfer?.getData(EXPLORER_DRAG_MIME);
    if (rawWorkspace) {
      try {
        const parsed = JSON.parse(rawWorkspace) as { path?: unknown };
        if (typeof parsed.path === 'string' && parsed.path.trim()) {
          insertWorkspacePath(parsed.path.trim());
          return;
        }
      } catch {
        // Ignore malformed workspace drag payload
      }
    }
    const rawRestApi = event.dataTransfer?.getData(REST_API_DRAG_MIME);
    if (rawRestApi) {
      try {
        const parsed = JSON.parse(rawRestApi) as Partial<RestApiDragPayload>;
        if (typeof parsed.markdown === 'string' && parsed.markdown.trim()) {
          if (!isLocal) {
            const name = (typeof parsed.fileName === 'string' && parsed.fileName.trim()) || 'api-request.md';
            const data = parsed.markdown;
            const size = new Blob([data]).size;
            setAttachments(prev => {
              if (prev.some(a => a.name === name)) return prev;
              if (prev.length >= MAX_FILES) {
                setError(`You can attach up to ${MAX_FILES} files per message.`);
                return prev;
              }
              return [...prev, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, mimeType: 'text/markdown', kind: 'text', data, size }];
            });
          } else {
            setPrompt(prev => (prev.trim() ? `${prev.trimEnd()}\n\n${parsed.markdown}` : parsed.markdown!));
          }
          input.current?.focus();
          return;
        }
      } catch {
        // Ignore malformed REST API drag payload
      }
    }
    if (!isLocal && event.dataTransfer?.files?.length) void addFiles(event.dataTransfer.files);
  }

  async function switchSessionProvider(targetProvider: Provider, modelId: string, reasoningId?: string) {
    if (!session || busy) return;
    setBusy(true); setError(''); setModelError('');
    try {
      pendingReasoning.current = null;
      pendingSelection.current = targetProvider !== 'local' && targetProvider !== 'external' && modelId ? { provider: targetProvider, modelId, reasoningId } : null;
      const data = await api<{ session: AgentSession }>(`/api/sessions/${encodeURIComponent(session.id)}/provider`, {
        method: 'POST',
        body: JSON.stringify({ mode: targetProvider, ...(targetProvider === 'codex' ? { codexProfileId: codexProfile?.id } : {}), ...((targetProvider === 'local' || targetProvider === 'external') ? { modelId } : {}) }),
      });
      setMode(targetProvider);
      setSession(data.session);
      setSessions(previous => previous.map(item => item.id === data.session.id ? data.session : item));
      setProviderNotice(targetProvider === selectedProvider
        ? (targetProvider === 'external' ? 'External model changed for this conversation.' : 'Local model changed for this conversation.')
        : `Switched to ${providerLabel(targetProvider)} in this conversation. Context carries over on your next message.`);
    } catch (err) {
      pendingSelection.current = null;
      setModelError(err instanceof Error ? err.message : 'Could not switch provider.');
    } finally {
      setBusy(false);
    }
  }

  async function forkSession() {
    if (!session || busy || running || isLocal || isViewingOtherUser) return;
    setBusy(true); setError(''); setModelError('');
    try {
      const data = await api<{ session: AgentSession; nativeFork: boolean }>(
        `/api/sessions/${encodeURIComponent(session.id)}/fork`,
        { method: 'POST', body: '{}' },
      );
      setSessions(previous => [data.session, ...previous.filter(item => item.id !== data.session.id)]);
      setMode(chatProvider(data.session.mode));
      setSession(data.session);
      setProviderNotice(
        data.nativeFork
          ? 'Forked conversation using native ACP context.'
          : 'Forked conversation with full history context.',
      );
      requestAnimationFrame(() => input.current?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fork conversation.');
    } finally {
      setBusy(false);
    }
  }

  function handleSelectUnifiedModel(targetProvider: Provider, modelId: string, reasoningId?: string) {
    if (busy || restoringSession.current) return;
    if (targetProvider === 'codex' && !codexConnected) { onOpenAccounts?.(); return; }
    setModelError('');
    if (targetProvider === 'local') {
      if (localLoading || !localCatalog.some(model => model.id === modelId)) { setModelError('This local model is unavailable.'); return; }
      if (selectedProvider === 'local' && modelId === localModelId) return;
      if (running || sending.current) { setModelError('Wait for the current turn to finish before selecting a local model.'); return; }
      if (session) void switchSessionProvider('local', modelId);
      else void create(undefined, [], 'local', modelId);
      return;
    }
    if (targetProvider === 'external') {
      if (!externalCatalog.some(model => model.id === modelId)) { setModelError('This external model is unavailable.'); return; }
      if (selectedProvider === 'external' && modelId === externalModelId) return;
      if (running || sending.current) { setModelError('Wait for the current turn to finish before switching external models.'); return; }
      if (session) void switchSessionProvider('external', modelId);
      else void create(undefined, [], 'external', modelId);
      return;
    }
    if (targetProvider === 'opencode') {
      if (!opencodeCatalog.some(model => model.modelId === modelId)) { setModelError('This OpenCode model is unavailable.'); return; }
      if (selectedProvider === 'opencode' && modelId === opencodeModelId) return;
      if (running || sending.current) { setModelError('Wait for the current turn to finish before switching OpenCode models.'); return; }
      if (session) void switchSessionProvider('opencode', modelId);
      else void create(undefined, [], 'opencode', modelId);
      return;
    }
    if (running || sending.current) {
      if (targetProvider !== selectedProvider && !isLocal) {
        setModelError('Wait for the current turn to finish before switching providers.');
        return;
      }
      if (session && !isLocal) {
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
      if (!isLocal) return;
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
    if (session && targetProvider !== selectedProvider && selectedProvider !== 'local') {
      void switchSessionProvider(targetProvider, modelId, reasoningId);
      return;
    }
    pendingSelection.current = modelId ? { provider: targetProvider, modelId, reasoningId } : null;
    void create(undefined, [], targetProvider);
  }

  function handleRefreshCatalog() {
    void fetchCodexCatalog();
    void fetchLocalCatalog();
    void fetchExternalCatalog();
    void fetchOpenCodeCatalog(true);
    if (session && selectedProvider !== 'codex' && link === 'ready') send({ type: 'prepare' });
    // Retain the explicit ACP refresh for the cold catalog without opening ACP on menu hover/open.
    else if (!session && selectedProvider === 'acp' && !agyCatalog?.options.length && !localCatalog.length && !restoringSession.current) void create(undefined, [], 'acp');
  }

  function switchExecutionMode(next: ExecutionMode) {
    execModeRef.current = next;
    setExecutionMode(next);
    if (session && selectedProvider !== 'local' && link === 'ready') {
      send({ type: 'set_execution_mode', mode: next });
    }
  }

  const isEmpty = !messages.length && !stream && !activity && !Object.keys(tools).length && !subagents.length;
  const provider = session?.mode ?? mode;
  const isHeadless = provider === 'headless';
  const isCodex = selectedProvider === 'codex';
  const settingsDisabled = busy || changing || Boolean(session && !isLocal && link !== 'ready');
  const localChatAvailable = Boolean(localModelId && localCatalog.some(model => model.id === localModelId) && !localLoading);
  const localCatalogStatus = localLoading ? 'Loading local models…' : localCatalogError || (!localCatalog.length ? 'No local models configured.' : '');
  const sendLabel = running ? 'Queue message' : 'Send message';

  const effectiveAgyModels = selectedProvider === 'acp' && models ? models : agyCatalog;
  const draftDefaultMatches = !session && defaultModel && defaultModel.provider === selectedProvider;
  const menuAgyModels = draftDefaultMatches && selectedProvider === 'acp' && effectiveAgyModels
    ? {
        ...effectiveAgyModels,
        currentId: defaultModel.modelId,
        ...(effectiveAgyModels.reasoning && defaultModel.reasoningId
          ? { reasoning: { ...effectiveAgyModels.reasoning, currentId: defaultModel.reasoningId } }
          : {}),
      }
    : effectiveAgyModels;
  const activeModelId = draftDefaultMatches
    ? defaultModel.modelId
    : isCodex
      ? (models?.currentId ?? null)
      : (effectiveAgyModels?.currentId ?? null);
  const activeModelName = isLocal
    ? (localCatalog.find(model => model.id === localModelId)?.name ?? localModelId ?? 'Local')
    : isExternal
    ? (externalCatalog.find(model => model.id === externalModelId)?.name ?? externalModelId ?? 'External')
    : isOpenCode
    ? (opencodeCatalog.find(model => model.modelId === opencodeModelId)?.name ?? opencodeModelId ?? 'OpenCode')
    : draftDefaultMatches && defaultModel.label
    ? defaultModel.label
    : isCodex
      ? (models?.options.find(m => m.id === activeModelId)?.name ?? codexCatalog.find(m => m.id === activeModelId)?.name ?? 'Codex')
      : (effectiveAgyModels?.options.find(m => m.id === activeModelId)?.name ?? 'Antigravity');
  const activeReasoningName = isLocal || (draftDefaultMatches && defaultModel.label)
    ? undefined
    : models?.reasoning?.options.find(r => r.id === models.reasoning?.currentId)?.name;

  const matchingCommands = skillTrigger?.char === '/' && skillTrigger.start === 0
    ? SLASH_COMMANDS.filter((c) => {
        const q = skillTrigger.query.toLowerCase();
        return !q || c.name.includes(q) || c.description.toLowerCase().includes(q);
      })
    : [];

  const matchingSkills = skillTrigger
    ? skills.filter((s) => {
        const q = skillTrigger.query.toLowerCase();
        return !q || s.slug.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
      }).slice(0, 8)
    : [];

  const totalPaletteCount = matchingCommands.length + matchingSkills.length;

  function applySlashCommandChoice(cmd: SlashCommandDef) {
    setSkillTrigger(null);
    if (cmd.name === 'init' || cmd.name === 'rewind' || cmd.name === 'clear') {
      handleSlashSubmit(`/${cmd.name}`);
      return;
    }
    const token = `/${cmd.name} `;
    setPrompt(token);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(token.length, token.length);
    });
  }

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

  function insertSkill(skill: (typeof matchingSkills)[number], _activate = true) {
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'n') {
        if (!canStartNew) return;
        event.preventDefault();
        setProviderNotice('');
        startDraft(preferredProvider);
        input.current?.focus();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && key === 'f') {
        const target = event.target as HTMLElement | null;
        if (target?.closest('.xterm, .monaco-editor, .agy-editor-panel, .project-search')) return;
        event.preventDefault();
        setChatSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canStartNew, preferredProvider, startDraft]);

  return <section
    className="chat-shell"
    style={{ position: 'relative' }}
    aria-label="Agent conversation"
    data-dragging={dragging || undefined}
    onDragEnter={handleDragEnter}
    onDragOver={handleDragOver}
    onDragLeave={handleDragLeave}
    onDrop={handleDrop}
  >
    <header className="chat-header">
      <div className="chat-heading"><Bot size={18} /><div><strong>{session?.title ?? 'New conversation'}</strong><small>{project.name} · {providerLabel(selectedProvider)}{isCodex && codexProfile && ' · ' + codexProfile.name}{running ? ' · Working' : session && link === 'connecting' ? ' · Connecting' : ''}</small></div></div>
      <div className="chat-header-actions">
        {session && !isViewingOtherUser && messages.length > 0 && (
          <button type="button" className="ui-button" aria-label="Rewind conversation" title="Rewind to a previous turn (/rewind)" onClick={() => { rewindPromptRef.current = null; setRewindInitialCheckpointId(null); setRewindOpen(true); }} disabled={!canStartNew || running}><RotateCcw size={15} /><span className="chat-action-label">Rewind</span></button>
        )}
        {session && !isLocal && !isViewingOtherUser && messages.length > 0 && (
          <button type="button" className="ui-button" aria-label="Fork conversation" title="Fork conversation from here" onClick={() => void forkSession()} disabled={!canStartNew || running}><GitFork size={16} /><span className="chat-action-label">Fork</span></button>
        )}
        <button type="button" className="ui-button" aria-label="Conversation history" aria-expanded={historyOpen} aria-controls={historyOpen ? 'conversation-history' : undefined} onClick={onToggleHistory}><History size={16} /><span className="chat-action-label">History</span>{runningBgCount > 0 && <span className="history-bg-badge" title={`${runningBgCount} running in background`}>{runningBgCount}</span>}</button>
        <button type="button" className="ui-button" aria-label="New conversation" onClick={() => { setProviderNotice(''); startDraft(preferredProvider); input.current?.focus(); }} disabled={!canStartNew}><Plus size={17} /><span className="chat-action-label">New</span></button>
      </div>
    </header>
    <ChatSearchBar
      open={chatSearchOpen}
      containerRef={scroll}
      onClose={() => {
        setChatSearchOpen(false);
        input.current?.focus();
      }}
    />
    {historyOpen && historyTarget && createPortal(<>
      <header className="ide-pane-bar"><strong>History</strong><div className="chat-history-actions">
        <button type="button" className="ui-button" aria-label="Close conversation history" title="Close history" onClick={onCloseHistory}><X size={16} /></button>
      </div></header>
      <div className="chat-history">
        {!sessions.length && <p>No conversations with messages for this project yet.</p>}
        {sessions.map(item => {
          const itemRunning = item.id === session?.id ? running : item.status === 'running';
          const isCurrent = item.id === session?.id;
          const modelLabel = item.model_id || providerLabel(chatProvider(item.mode));
          const inTok = item.input_tokens ?? 0;
          const outTok = item.output_tokens ?? 0;
          const hasTokens = inTok > 0 || outTok > 0;
          return <div key={item.id} className="history-row" data-current={isCurrent || undefined}>
            <button type="button" className="history-item" aria-current={isCurrent} disabled={!canStartNew} onClick={() => { if (isLocal && item.mode !== 'local') { setPrompt(''); setSkillTrigger(null); } setError(''); setProviderNotice(''); setMode(chatProvider(item.mode)); setSession(item); onCloseHistory(); }}>
              <span className="history-item-title" title={item.title}>
                {itemRunning && <span className="history-running-dot" aria-label="Running" title="Working in background" />}
                <span className="history-item-title-text">{item.title}</span>
              </span>
              <div className="history-item-stats">
                <span className="history-model-tag" title={modelLabel}>
                  <Cpu size={11} aria-hidden="true" />
                  <span>{modelLabel}</span>
                </span>
                {hasTokens && (
                  <span
                    className="history-token-tag"
                    title={`Input: ${inTok.toLocaleString()} tokens · Output: ${outTok.toLocaleString()} tokens`}
                  >
                    ↑ {formatTokenCount(inTok)} · ↓ {formatTokenCount(outTok)}
                  </span>
                )}
              </div>
              <div className="history-item-meta">
                {isAdmin && item.owner_username && (
                  <span
                    className="history-user-tag"
                    data-other={item.user_id && currentUserId && item.user_id !== currentUserId ? 'true' : undefined}
                    title={`Owner: ${item.owner_username}`}
                  >
                    @{item.owner_username}
                  </span>
                )}
                <small className="history-item-date" data-running={itemRunning || undefined}>
                  {itemRunning ? 'Working…' : new Date(item.updated_at).toLocaleDateString()}
                </small>
              </div>
            </button>
            {isAdmin && <button
              type="button"
              className="ui-button history-item-delete"
              aria-label={`Delete ${item.title}`}
              title={itemRunning ? 'Wait for this conversation to finish before deleting' : 'Delete conversation'}
              disabled={itemRunning}
              onClick={() => { if (window.confirm(`Delete "${item.title}" and its history?`)) void remove(item.id); }}
            ><Trash2 size={14} /></button>}
          </div>;
        })}
      </div>
    </>, historyTarget)}
    <div className="chat-scroll" ref={scroll} tabIndex={0} role="region" aria-label="Conversation messages" onScroll={e => {
      const el = e.currentTarget;
      keepBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
      if (el.scrollTop < 64 && el.scrollHeight - el.scrollTop - el.clientHeight > 1 && !pageError) void loadOlderMessages();
    }} onWheel={e => {
      if (e.deltaY < 0 && e.currentTarget.scrollTop < 64 && !pageError) void loadOlderMessages();
    }} onKeyDown={e => {
      if (e.target === e.currentTarget && ['Home', 'PageUp', 'ArrowUp'].includes(e.key) && e.currentTarget.scrollTop < 64 && !pageError) void loadOlderMessages();
    }}>
      {(pageLoading || pageError) && <div className="chat-history-load" role="status"><span>
        {pageLoading ? 'Loading older messages…' : <>{pageError} <button type="button" className="ui-button" onClick={() => void loadOlderMessages()}>Retry</button></>}
      </span></div>}
      <div className={`chat-canvas${isEmpty ? ' chat-canvas-empty' : ''}`}>
        {isEmpty && <div className="chat-welcome"><div className="chat-mark"><Bot size={26} /></div><h1>{welcomeTitle ?? 'What are we building?'}</h1><p>{welcomeSubtitle ?? <>Ask about your code, review changes, or plan your next step in <strong>{project.name}</strong>.</>}</p><div className="chat-suggestions">{(welcomeSuggestions ?? suggestions).map(text => <button type="button" key={text} onClick={() => { setPrompt(text); input.current?.focus(); }}>{text}</button>)}</div></div>}
        {groupedMessages.map(entry => entry.kind === 'tools'
          ? <ToolCallGroup key={entry.key} items={entry.items} projectRoot={project.root_path} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />
          : <Message
              key={entry.message.id}
              message={entry.message}
              providerName={providerLabel(selectedProvider)}
              projectId={project.id}
              projectRoot={project.root_path}
              onPreviewFile={handlePreviewFile}
              onOpenFile={onOpenFile}
              onOpenDiff={onOpenDiff}
              onUndoToPoint={session && !running && !isViewingOtherUser ? (checkpointId, msgText) => {
                rewindPromptRef.current = msgText;
                setRewindInitialCheckpointId(checkpointId);
                setRewindOpen(true);
              } : undefined}
            />)}
        {canDelegate && subagents.length > 0 && <SubagentCards items={subagents} onCancel={id => {
          if (!send({ type: 'cancel_subagent', id })) setError('Reconnect to cancel this worker.');
        }} />}
        {!isLocal && activity && <details className="chat-detail"><summary><ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" /><CircleHelp size={14} aria-hidden="true" /><span className="chat-detail-title">Agent activity</span></summary><pre>{activity}</pre></details>}
        {!isLocal && liveTools.length > 0 && <ToolCallGroup items={liveTools} live projectRoot={project.root_path} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />}
        {streamMessage && <Message providerName={providerLabel(selectedProvider)} message={streamMessage} projectId={project.id} projectRoot={project.root_path} onPreviewFile={handlePreviewFile} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />}
        {running && !stream && <p className="chat-working" role="status">Agent is working…</p>}
        {!isLocal && permissions.map(item => <PermissionCard key={item.rpcId} item={item} projectRoot={project.root_path} onRespond={respond} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />)}
      </div>
    </div>
    <footer className="chat-footer">
      {(error || modelError) && <div className="chat-error" role="alert">{error || modelError} <button type="button" onClick={() => { setError(''); setModelError(''); }}>Dismiss</button></div>}
      {session && link === 'offline' && !isViewingOtherUser && <div className="chat-error" role="status">Disconnected. Your draft stays here. <button type="button" onClick={() => setReconnect(v => v + 1)}><RefreshCw size={13} /> Reconnect</button></div>}
      {providerNotice && <p className="composer-provider-note" role="status">{providerNotice}</p>}
      {isLocal && !localChatAvailable && <p className="composer-provider-note" role="status">{localCatalogStatus || 'The selected local model is unavailable. Choose another local model.'}</p>}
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
                      <>
                        <span className="chat-queue-text" title={label}>Editing in chat box below…</span>
                        <div className="chat-queue-actions">
                          <button type="button" className="ui-button" aria-label="Cancel editing" title="Cancel editing" onClick={cancelQueueEdit}><X size={12} /></button>
                        </div>
                      </>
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
                            aria-label="Send queued message now"
                            title="Send now (interrupt current turn and run immediately)"
                            onClick={() => runQueueItemNow(item.id)}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="ui-button"
                            aria-label="Edit queued message"
                            title={item.status === 'running' ? 'Edit & rerun' : 'Edit queued message'}
                            onClick={() => startQueueEdit(item)}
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
      {btwState && (
        <BtwOverlayCard
          question={btwState.question}
          answer={btwState.answer}
          modelUsed={btwState.modelUsed}
          loading={btwState.loading}
          error={btwState.error}
          onClose={() => setBtwState(null)}
        />
      )}
      {isViewingOtherUser ? (
        <div className="chat-readonly-bar" role="status">
          <span>Viewing chat history of <strong>@{session?.owner_username || 'user'}</strong> (read-only)</span>
          <button type="button" className="ui-button settings-secondary" onClick={() => { setProviderNotice(''); startDraft(preferredProvider); input.current?.focus(); }}>
            <Plus size={14} /> New conversation
          </button>
        </div>
      ) : (
      <>
      {(() => {
        const showComposerUsage =
          (selectedProvider === 'acp' && canViewQuota) ||
          (selectedProvider === 'codex' && codexConnected && Boolean(codexProfile));
        const showContextMeter = Boolean(session && contextUsage);
        if (!showComposerUsage && !showContextMeter) return null;
        return (
          <div className="composer-context-bar">
            <div className="composer-context-left">
              {showComposerUsage && (
                <ComposerUsagePill
                  provider={selectedProvider === 'codex' ? 'codex' : 'acp'}
                  canViewQuota={canViewQuota}
                  revision={quotaRevision}
                  usage={quotaUsage}
                  onUsage={onQuotaUsage}
                  projectId={project.id}
                  sessionId={session?.id}
                  codexProfile={codexProfile ? { id: codexProfile.id, name: codexProfile.name, connected: codexProfile.connected } : undefined}
                />
              )}
            </div>
            <div className="composer-context-right">
              {showContextMeter && contextUsage && (
                <ContextUsageMeter
                  usage={contextUsage}
                  compacting={compacting}
                  disabled={running}
                  autoCompact={autoCompact}
                  onAutoCompactChange={handleAutoCompactChange}
                  onCompact={() => void runCompact()}
                />
              )}
            </div>
          </div>
        );
      })()}
      <form
        className="chat-composer"
        data-dragging={dragging}
        onSubmit={submit}
      >
        {codexBlocked && codexProfiles && <p className="chat-error" role="status">
          This conversation’s Codex account is unavailable. Reconnect it or start a new conversation with another account.
        </p>}
        {skillTrigger && (
          <div className="composer-skill-menu" role="listbox" aria-label="Composer commands and skills">
            <header className="composer-skill-header">
              <span>{matchingCommands.length > 0 ? 'Commands & Skills (/)' : `Skills (${skillTrigger.char})`}</span>
              {onOpenSkills && (
                <button type="button" className="ui-button" onClick={() => { setSkillTrigger(null); onOpenSkills(); }}>
                  Manage skills
                </button>
              )}
            </header>
            {totalPaletteCount === 0 ? (
              <p className="composer-skill-empty">No matching commands or skills. Open Skills to create or sync one.</p>
            ) : (
              <div className="composer-skill-list">
                {matchingCommands.map((cmd, idx) => (
                  <button
                    key={`cmd-${cmd.name}`}
                    type="button"
                    role="option"
                    aria-selected={idx === skillIndex}
                    className="composer-skill-item"
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => applySlashCommandChoice(cmd)}
                  >
                    <code>/{cmd.name}{cmd.args ? ` ${cmd.args}` : ''}</code>
                    <span className="composer-skill-name">/{cmd.name}</span>
                    <small className="composer-skill-desc">{cmd.description}</small>
                    <span className="composer-skill-badge" data-source="builtin">Command</span>
                  </button>
                ))}
                {matchingSkills.map((skill, idx) => {
                  const paletteIdx = matchingCommands.length + idx;
                  return (
                    <button
                      key={skill.id}
                      type="button"
                      role="option"
                      aria-selected={paletteIdx === skillIndex}
                      className="composer-skill-item"
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => insertSkill(skill)}
                    >
                      <code>{skillTrigger.char}{skill.slug}</code>
                      <span className="composer-skill-name">{skill.name}</span>
                      {skill.description && <small className="composer-skill-desc">{skill.description}</small>}
                      <span className="composer-skill-badge" data-source={skill.source}>{SKILL_SOURCE_LABELS[skill.source]}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {!isLocal && attachments.length > 0 && (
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
          aria-label={`Message ${providerLabel(selectedProvider)}`}
          ref={input}
          placeholder={running ? 'Queue next message…' : `Message ${providerLabel(selectedProvider)}… (type / or @ for skills)`}
          rows={2}
          value={prompt}
          maxLength={16000}
          onPaste={handlePaste}
          onChange={e => {
            setPrompt(e.target.value);
            detectSkillTrigger(e.target.value, e.target.selectionStart);
          }}
          onKeyUp={e => {
            if (!['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown'].includes(e.key)) detectSkillTrigger(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onKeyDown={e => {
            if (skillTrigger && totalPaletteCount > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSkillIndex((i) => (i + 1) % totalPaletteCount);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSkillIndex((i) => (i - 1 + totalPaletteCount) % totalPaletteCount);
                return;
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                const pickedIdx = Math.min(skillIndex, totalPaletteCount - 1);
                if (pickedIdx < matchingCommands.length) {
                  applySlashCommandChoice(matchingCommands[pickedIdx]);
                } else {
                  insertSkill(matchingSkills[pickedIdx - matchingCommands.length], e.key === 'Enter');
                }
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
            {!isLocal && <>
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
            </>}

            {!isHeadless && !isLocal && (
              <ComposerPopover
                label={`Mode: ${executionMode === 'turbo' ? 'Turbo' : executionMode === 'plan' ? 'Plan' : isCodex ? 'Read-only' : 'Request Review'}`}
                trigger={
                  executionMode === 'turbo'
                    ? <><Zap size={14} /><span>Turbo</span><ChevronDown size={13} aria-hidden="true" style={composerChevronSpacing} /></>
                    : executionMode === 'plan'
                      ? <><Compass size={14} /><span>Plan</span><ChevronDown size={13} aria-hidden="true" style={composerChevronSpacing} /></>
                      : <><ShieldCheck size={14} /><span>{isCodex ? 'Read-only' : 'Request Review'}</span><ChevronDown size={13} aria-hidden="true" style={composerChevronSpacing} /></>
                }
              >
                {close => (
                  <div className="composer-picker">
                    <div className="composer-popover-heading"><strong>{isCodex ? 'Codex sandbox mode' : 'Execution mode'}</strong></div>
                    <button
                      type="button"
                      className="composer-option"
                      aria-pressed={executionMode === 'plan'}
                      onClick={() => { switchExecutionMode('plan'); close(); }}
                    >
                      <Compass size={15} />
                      <span><strong>Plan</strong><small>Read-only exploration and step-by-step planning</small></span>
                      {executionMode === 'plan' && <Check size={15} />}
                    </button>
                    <button
                      type="button"
                      className="composer-option"
                      aria-pressed={executionMode === 'review'}
                      onClick={() => { switchExecutionMode('review'); close(); }}
                    >
                      <ShieldCheck size={15} />
                      <span><strong>{isCodex ? 'Read-only' : 'Request Review'}</strong><small>{isCodex ? 'Inspect code without editing files' : 'Ask before running commands or editing'}</small></span>
                      {executionMode === 'review' && <Check size={15} />}
                    </button>
                    <button
                      type="button"
                      className="composer-option"
                      aria-pressed={executionMode === 'turbo'}
                      onClick={() => { switchExecutionMode('turbo'); close(); }}
                    >
                      <Zap size={15} />
                      <span><strong>Turbo</strong><small>{isCodex ? 'Allow Codex to edit files in this project (workspace-write)' : 'Auto-approve tool permissions in this session'}</small></span>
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
                trigger={
                  <>
                    {isLocal ? <Cpu size={15} /> : isExternal ? <Globe size={15} /> : isCodex ? <Bot size={15} /> : <Sparkles size={15} />}
                    <span title={running && nextModelLabel ? `Next: ${nextModelLabel}` : activeModelName}>
                      {changing
                        ? 'Applying…'
                        : running && nextModelLabel
                          ? `Next: ${nextModelLabel}`
                          : activeModelName}
                      {activeReasoningName && !changing && !(running && nextModelLabel) && <small className="composer-trigger-sub"> {activeReasoningName}</small>}
                    </span>
                    <ChevronDown size={13} aria-hidden="true" style={composerChevronSpacing} />
                  </>
                }
              >
                {close => (
                  <UnifiedModelMenu
                    orchestration={canDelegate ? {
                      mode: orchestration?.mode,
                      savedMode: savedOrchestration?.mode,
                      configure: () => setConfigOpen(true),
                      enable: savedOrchestration ? () => applyOrchestration(savedOrchestration) : undefined,
                      disable: () => applyOrchestration(),
                    } : undefined}
                    selectedProvider={selectedProvider}
                    agyModels={menuAgyModels}
                    codexModels={codexCatalog}
                    externalModels={externalCatalog}
                    activeExternalModelId={externalModelId}
                    opencodeModels={opencodeCatalog}
                    activeOpenCodeModelId={opencodeModelId}
                    localModels={localCatalog}
                    activeLocalModelId={localModelId}
                    localCatalogStatus={localCatalogStatus}
                    activeCodexModelId={isCodex ? (draftDefaultMatches ? defaultModel.modelId : (models?.currentId ?? null)) : null}
                    activeCodexReasoningId={isCodex ? (draftDefaultMatches ? (defaultModel.reasoningId ?? null) : (models?.reasoning?.currentId ?? null)) : null}
                    codexProfiles={codexProfiles}
                    codexProfile={codexProfile}
                    onCodexProfileChange={boundProfileId == null && !busy ? setDraftProfileId : undefined}
                    loading={catalogLoading || localLoading || busy}
                    canViewQuota={canViewQuota}
                    quotaRevision={quotaRevision}
                    quotaUsage={quotaUsage}
                    onQuotaUsage={onQuotaUsage}
                    projectId={project.id}
                    sessionId={session?.id}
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
              aria-label={sendLabel}
              title={sendLabel}
              disabled={busy || changing || ((!prompt.trim() && attachments.length === 0) || (isLocal && !localChatAvailable) || (isCodex && (!codexConnected || Boolean(session && !models?.options.length))) || Boolean(session && link !== 'ready'))}
            >
              <ArrowUp size={19} />
            </button>
          </div>
        </div>
      </form>
      </>
      )}
      <div className="composer-caption">
        <button type="button" onClick={onOpenProjects}>Project: {project.name}</button>
        {canDelegate && orchestration ? <div className="orch-active">
          <button type="button" title="Configure AGY Orchestrator" onClick={() => setConfigOpen(true)}>
            <Network size={13} /> AGY · {orchestration.mode === 'auto' ? 'Auto' : 'Pipeline'}{orchestration.allowExternal && ' · External'}
          </button>
          <button type="button" title="Turn off AGY Orchestrator" aria-label="Turn off AGY Orchestrator" onClick={() => applyOrchestration()}><X size={13} /></button>
        </div> : <span>{changing ? 'Applying settings…' : 'Shift + Enter for a new line'}</span>}
      </div>
    </footer>
    {canDelegate && configOpen && <OrchestrationDialog projectId={project.id} main={activeModelName} value={orchestration ?? savedOrchestration}
      onApply={applyOrchestration} onClose={() => setConfigOpen(false)} />}
    {previewFile && (
      <FilePreviewModal
        projectId={project.id}
        filePath={previewFile.path}
        title={previewFile.title}
        onClose={() => setPreviewFile(null)}
      />
    )}
    {session && (
      <RewindDialog
        sessionId={session.id}
        open={rewindOpen}
        initialCheckpointId={rewindInitialCheckpointId}
        onClose={() => { setRewindOpen(false); setRewindInitialCheckpointId(null); rewindPromptRef.current = null; }}
        onRewound={(res) => {
          if (res.contextUsage) setContextUsage(res.contextUsage);
          const restoredText = (rewindPromptRef.current ?? res.promptPreview ?? '').trim();
          rewindPromptRef.current = null;
          if (restoredText) {
            setPrompt(restoredText);
            requestAnimationFrame(() => {
              const el = input.current;
              if (!el) return;
              el.focus();
              const end = el.value.length;
              el.setSelectionRange(end, end);
            });
          }
          void fetchMessagePage(session.id, new AbortController().signal).then((page) => setHistory(page));
          setProviderNotice(
            `Rewound to Turn #${res.rewoundToTurn} (${res.deletedMessages} message(s) removed${res.restoredFiles ? ', project files restored' : ''}).`,
          );
        }}
      />
    )}
    {session && (
      <LearnDialog
        sessionId={session.id}
        projectName={project.name}
        open={learnOpen}
        initialFocus={learnFocus}
        onClose={() => setLearnOpen(false)}
        onSaved={(msg) => setProviderNotice(msg)}
      />
    )}
    <VerifyHookDialog
      projectId={project.id}
      projectName={project.name}
      initialCommand={verifyHook.verifyCommand}
      initialAutoVerify={verifyHook.autoVerify}
      autoRunOnOpen={verifyAutoRun}
      open={verifyOpen}
      onClose={() => { setVerifyOpen(false); setVerifyAutoRun(false); }}
      onSaved={(next, notice) => {
        setVerifyHook(next);
        setProviderNotice(notice);
      }}
    />
    <InitProjectDialog
      projectId={project.id}
      projectName={project.name}
      open={initOpen}
      onClose={() => setInitOpen(false)}
      onSaved={(msg) => setProviderNotice(msg)}
    />
  </section>;

  function respond(item: PermissionRequest, optionId: string | null) {
    if (!isLocal && send({ type: 'permission_response', rpcId: item.rpcId, optionId })) setPermissions(prev => prev.filter(p => p.rpcId !== item.rpcId));
  }
});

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
  projectRoot,
  onPreviewFile,
  onOpenFile,
  onOpenDiff,
  onUndoToPoint,
}: {
  message: AgentMessage;
  providerName?: string;
  projectId?: string;
  projectRoot?: string;
  onPreviewFile?: (path: string, title?: string) => void;
  onOpenFile?: (path: string, location?: SearchLocation) => void;
  onOpenDiff?: (path: string, original: string, modified: string, context?: string) => void;
  onUndoToPoint?: (checkpointId: string, text: string) => void;
}) {
  if (message.role === 'tool') return <ToolCallRow item={{ id: message.id, content: message.content }} projectRoot={projectRoot} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />;
  if (message.role === 'system' && message.content.kind === 'compaction') {
    const summaryText = typeof message.content.summary === 'string' ? message.content.summary : '';
    const isAutoCompaction = message.content.auto === true;
    return (
      <div className="compaction-divider" role="status">
        <span className="compaction-divider-title">
          <Minimize2 size={14} /> {String(message.content.text ?? 'Context compacted')}
          {isAutoCompaction && <span className="compaction-auto-badge">Auto</span>}
        </span>
        {summaryText && (
          <details>
            <summary>View compacted summary</summary>
            <pre>{summaryText}</pre>
          </details>
        )}
      </div>
    );
  }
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
        {message.checkpoint && onUndoToPoint && (
          <div className="chat-user-actions">
            <button
              type="button"
              className="chat-user-undo"
              title={`Undo to Turn #${message.checkpoint.turnIndex}${message.checkpoint.hasCodeSnapshot ? ' (chat + code)' : ' (chat)'}`}
              onClick={() => onUndoToPoint(message.checkpoint!.id, text)}
            >
              <RotateCcw size={11} aria-hidden="true" />
              <span>Undo to this point</span>
            </button>
          </div>
        )}
      </>
    ) : (
      <div className="chat-markdown">
        <Markdown
          skipHtml
          remarkPlugins={CHAT_REMARK_PLUGINS}
          urlTransform={safeUrlTransform}
          components={{
            table: ({ node: _node, ...props }) => (
              <div className="chat-markdown-table" tabIndex={0} role="region" aria-label="Markdown table">
                <table {...props} />
              </div>
            ),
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
