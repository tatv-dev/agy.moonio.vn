import { hasProfileAccess, profileHome } from './profiles.js';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { getDb, recordSessionUsage } from '../db/index.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';
import { CodexRpc, object, type RpcObject } from './rpc.js';
import { getProcessIdentity } from '../system/cli-identity.js';
import type { ExecutionMode, PromptAttachment, QueueItemView, QueuedPrompt } from '../antigravity/acp-bridge.js';
import { maybeAutoTitleSession } from '../antigravity/session-title.js';
import { consumeSessionHandoff } from '../antigravity/session-handoff.js';
import { captureTurnCheckpoint } from '../antigravity/session-checkpoints.js';
import { isRestScriptsWorkspace, wrapRestAiPrompt } from '../rest-client/ai-policy.js';

const enabled = () => Boolean(config.codex.bin && config.codex.owner);
type Profile = { account_key: string; identity: string };
type Stored = { thread_id: string | null; model_id: string | null; account_key: string };
type ReasoningOption = { id: string; name: string; description?: string };
type Model = { id: string; name: string; isDefault: boolean; efforts: ReasoningOption[]; defaultEffort: string | null };
type Login = { session: string; id?: string; url?: string; code?: string; expiresAt: number; timer: NodeJS.Timeout };
const runtimes = new Map<string, CodexSession>();

export function getCodexLiveStatus(sessionId: string): string | null {
  return runtimes.get(sessionId)?.getStatus() ?? null;
}

export type CodexQuotaWindow = { label: string; usedPercent: number; remainingPercent: number; resetsAt: string | null };
export type CodexQuotaBucket = { id: string; name: string; windows: CodexQuotaWindow[] };
export type CodexQuotaSnapshot = {
  checkedAt: string;
  planType: string | null;
  buckets: CodexQuotaBucket[];
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
};

const CODEX_QUOTA_TTL_MS = 5 * 60_000;
function formatWindowLabel(mins: unknown, fallback: string): string {
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return fallback;
  if (mins === 300) return '5h window';
  if (mins === 10080) return 'Weekly';
  if (mins < 60) return `${Math.round(mins)}m window`;
  if (mins < 1440) return `${Math.round(mins / 60)}h window`;
  return `${Math.round(mins / 1440)}d window`;
}

function parseResetTime(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    return new Date(ms).toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const ts = Date.parse(raw);
    if (Number.isFinite(ts) && ts > 0) return new Date(ts).toISOString();
  }
  return null;
}

function parseQuotaWindow(raw: unknown, fallbackLabel: string): CodexQuotaWindow | null {
  const w = object(raw);
  if (typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) return null;
  const usedPercent = Math.max(0, Math.min(100, Math.round(w.usedPercent)));
  return {
    label: formatWindowLabel(w.windowDurationMins, fallbackLabel),
    usedPercent,
    remainingPercent: Math.max(0, 100 - usedPercent),
    resetsAt: parseResetTime(w.resetsAt),
  };
}

function parseQuotaBucket(idFallback: string, nameFallback: string, raw: unknown): CodexQuotaBucket | null {
  const entry = object(raw);
  const windows: CodexQuotaWindow[] = [];
  const primary = parseQuotaWindow(entry.primary, 'Primary');
  if (primary) windows.push(primary);
  const secondary = parseQuotaWindow(entry.secondary, 'Secondary');
  if (secondary) windows.push(secondary);
  if (!windows.length) return null;
  return {
    id: typeof entry.limitId === 'string' && entry.limitId ? entry.limitId : idFallback,
    name: typeof entry.limitName === 'string' && entry.limitName ? entry.limitName : nameFallback,
    windows,
  };
}

function parseCodexRateLimits(raw: RpcObject): CodexQuotaSnapshot {
  const rateLimits = object(raw.rateLimits);
  const byId = object(raw.rateLimitsByLimitId);
  const buckets: CodexQuotaBucket[] = [];
  for (const [key, val] of Object.entries(byId)) {
    const b = parseQuotaBucket(key, key, val);
    if (b) buckets.push(b);
  }
  if (buckets.length === 0) {
    const single = parseQuotaBucket('codex', 'Codex', rateLimits);
    if (single) buckets.push(single);
  }
  const rawCredits = object(rateLimits.credits);
  const credits = Object.keys(rawCredits).length > 0 && typeof rawCredits.hasCredits === 'boolean'
    ? {
        hasCredits: rawCredits.hasCredits,
        unlimited: rawCredits.unlimited === true,
        balance: typeof rawCredits.balance === 'string' ? rawCredits.balance : null,
      }
    : null;
  const planType = typeof rateLimits.planType === 'string' && rateLimits.planType ? rateLimits.planType : null;
  return {
    checkedAt: new Date().toISOString(),
    planType,
    buckets,
    credits,
  };
}

async function listModels(child: CodexRpc): Promise<Model[]> {
  const models = new Map<string, Model>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
    const page = await child.call('model/list', { limit: 50, cursor, includeHidden: false });
    for (const value of Array.isArray(page.data) ? page.data : []) {
      const m = object(value);
      const id = typeof m.model === 'string' ? m.model : m.id;
      if (typeof id !== 'string' || !id.length || id.length > 256 || m.hidden === true) continue;
      const choices = new Map<string, ReasoningOption>();
      for (const item of Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts.slice(0, 32) : []) {
        const entry = object(item);
        const level = entry.reasoningEffort;
        if (typeof level !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(level)) continue;
        choices.set(level, { id: level, name: level === 'xhigh' ? 'Extra' : level.charAt(0).toUpperCase() + level.slice(1), description: typeof entry.description === 'string' ? entry.description.slice(0, 400) : undefined });
      }
      models.set(id, { id, name: typeof m.displayName === 'string' ? m.displayName.slice(0, 120) : id, isDefault: m.isDefault === true, efforts: [...choices.values()], defaultEffort: typeof m.defaultReasoningEffort === 'string' && choices.has(m.defaultReasoningEffort) ? m.defaultReasoningEffort : null });
    }
    if (typeof page.nextCursor !== 'string' || page.nextCursor === cursor || models.size >= 200) break;
    cursor = page.nextCursor;
  }
  return [...models.values()];
}

// Each profile owns its login, RPC child, active turn and quota cache.
function createRuntime(profileId: string) {
  let login: Login | undefined;
  let process: CodexRpc | undefined;
  let changing = false;
  let active: CodexSession | undefined;
  const workers = new Map<CodexRpc, string>();
  let codexQuotaCache: { snapshot: CodexQuotaSnapshot; fetchedAt: number } | undefined;

  function clearLogin() { if (login) clearTimeout(login.timer); login = undefined; }
  function resetProfile() {
    stopWorkers();
    codexQuotaCache = undefined;
    getDb().prepare('UPDATE codex_profiles SET account_key = NULL, identity = NULL WHERE id = ?').run(profileId);
    getDb().prepare('DELETE FROM codex_grants WHERE profile_id = ?').run(profileId);
  }
  function stopCodex() { clearLogin(); codexQuotaCache = undefined; process?.stop(); }
  function stopWorkers() { for (const child of workers.keys()) child.stop(); }

  async function rpc() {
    if (maintenance) throw new Error('Codex profile maintenance in progress.');
    if (!enabled()) throw new Error('Codex not configured');
    if (!process) {
      const child = new CodexRpc(profileHome(profileId));
      process = child;
      child.on('stopped', () => { if (process !== child) return; process = undefined; clearLogin(); active?.finish(false); for (const session of runtimes.values()) if (session.profileId === profileId) session.thread = null; });
      child.on('notification', (method: string, params: RpcObject) => {
        if (method === 'account/login/completed' && login && typeof params.loginId === 'string' && login.id === params.loginId) clearLogin();
        if (method === 'account/rateLimits/updated') {
          codexQuotaCache = { snapshot: parseCodexRateLimits(params), fetchedAt: Date.now() };
        }
        active?.notify(method, params);
      });
    }
    const child = process;
    await child.ready;
    return child;
  }

  async function readAccount(child: CodexRpc) {
    const { account } = await child.call('account/read', { refreshToken: false });
    const a = object(account);
    if (a.type !== 'chatgpt' || typeof a.email !== 'string' || !a.email) return null;
    const identity = crypto.createHash('sha256').update(JSON.stringify([a.email.toLowerCase(), a.workspaceName ?? ''])).digest('hex');
    return { identity, email: a.email, plan: typeof a.planType === 'string' ? a.planType : null };
  }

  function storedProfile() {
    return getDb().prepare('SELECT account_key, identity FROM codex_profiles WHERE id = ?').get(profileId) as Profile | undefined;
  }

  async function account() {
    const current = await readAccount(await rpc());
    if (!current) return null;
    const { identity, email, plan } = current;
    const db = getDb();
    const profile = storedProfile();
    const key = profile?.identity === identity && profile.account_key ? profile.account_key : crypto.randomUUID();
    if (key !== profile?.account_key) {
      if (profile?.identity) resetProfile();
      db.prepare('UPDATE codex_profiles SET account_key = ?, identity = ? WHERE id = ?').run(key, identity, profileId);
    }
    return { key, email, plan };
  }

  // Workers may use an existing connection, never establish or rebind one. Verify
  // the actual process that will receive the prompt, not just the shared RPC.
  function workerAccess(userId: string) {
    const binding = storedProfile();
    function check() {
      const current = storedProfile();
      if (!enabled() || maintenance || changing || login || !binding?.account_key || !binding.identity ||
          current?.account_key !== binding.account_key || current.identity !== binding.identity ||
          !hasProfileAccess(userId, profileId)) throw new Error('Codex profile unavailable.');
    }
    async function verify(child: CodexRpc) {
      const current = await readAccount(child);
      check();
      if (!current || current.identity !== binding?.identity) throw new Error('Codex account unavailable.');
    }
    async function models(child: CodexRpc) {
      await verify(child);
      const catalog = await listModels(child);
      check();
      return catalog;
    }
    check();
    return {
      async list() { return models(await rpc()); },
      open() {
        check();
        const child = new CodexRpc(profileHome(profileId));
        workers.set(child, userId);
        child.once('stopped', () => workers.delete(child));
        return { child, models: () => models(child), verify: () => verify(child) };
      },
    };
  }

  function revokeWorkers() {
    for (const [child, userId] of workers) if (!hasProfileAccess(userId, profileId)) child.stop();
  }

  async function accountState(session: string) {
    if (!enabled()) return { configured: false, connected: false };
    if (changing || login) return { configured: true, connected: false, pending: true, device: login?.session === session && login.code ? { url: login.url, code: login.code, expiresAt: login.expiresAt } : null };
    const a = await account();
    return { configured: true, connected: Boolean(a), account: a ? { email: a.email, plan: a.plan } : null };
  }

  async function startLogin(session: string) {
    if (changing || login || active || workers.size) throw new Error('Another Codex operation is running');
    changing = true;
    try {
      if (await account()) throw new Error('Disconnect the existing Codex account first');
      resetProfile();
      const child = await rpc();
      const request: Login = { session, expiresAt: Date.now() + 10 * 60_000, timer: setTimeout(() => child.stop(), 10 * 60_000) };
      request.timer.unref();
      login = request;
      try {
        const result = await child.call('account/login/start', { type: 'chatgptDeviceCode' });
        if (result.type !== 'chatgptDeviceCode' || typeof result.loginId !== 'string' || typeof result.verificationUrl !== 'string' || typeof result.userCode !== 'string') throw new Error('Unsupported device login response');
        const url = new URL(result.verificationUrl);
        if (url.protocol !== 'https:' || !['auth.openai.com', 'chatgpt.com'].includes(url.hostname) || url.port || url.username || url.password) throw new Error('Invalid device verification URL');
        Object.assign(request, { id: result.loginId, url: url.href, code: result.userCode });
      } catch (err) { child.stop(); throw err; }
    } finally { changing = false; }
    return accountState(session);
  }

  async function cancelLogin(session: string) {
    if (changing || !login || login.session !== session) return;
    changing = true;
    const id = login.id;
    const child = process;
    try { if (id && child) await child.call('account/login/cancel', { loginId: id }); }
    finally { clearLogin(); child?.stop(); changing = false; }
  }

  async function disconnect() {
    if (changing || login || active || workers.size) throw new Error('Stop the active Codex operation before disconnecting');
    changing = true;
    try { await (await rpc()).call('account/logout'); resetProfile(); codexQuotaCache = undefined; }
    finally { stopCodex(); changing = false; }
  }

  async function getCodexQuota(force = false): Promise<{ connected: boolean; quota: CodexQuotaSnapshot | null }> {
    if (!enabled() || !(await connectedKey())) {
      return { connected: false, quota: null };
    }
    if (!force && codexQuotaCache && Date.now() - codexQuotaCache.fetchedAt < CODEX_QUOTA_TTL_MS) {
      return { connected: true, quota: codexQuotaCache.snapshot };
    }
    const raw = await (await rpc()).call('account/rateLimits/read', {});
    const snapshot = parseCodexRateLimits(raw);
    codexQuotaCache = { snapshot, fetchedAt: Date.now() };
    return { connected: true, quota: snapshot };
  }

  async function connectedKey() {
    if (!enabled() || changing || login) return null;
    return (await account())?.key ?? null;
  }

  async function listCodexModels() {
    if (!enabled() || !(await connectedKey())) {
      return { connected: false, models: [] as Array<{ id: string; name: string; isDefault: boolean; efforts: ReasoningOption[]; defaultEffort: string | null }> };
    }
    const models = await listModels(await rpc());
    return { connected: true, models };
  }

  return {
    accountState, startLogin, cancelLogin, disconnect, getCodexQuota, connectedKey, listCodexModels, rpc, stopCodex,
    workerAccess, revokeWorkers, stopWorkers,
    get hasWorkers() { return workers.size > 0; },
    get active() { return active; },
    set active(session: CodexSession | undefined) { active = session; },
    get changing() { return changing; },
    get login() { return login; },
    get process() { return process; },
  };
}

const providers = new Map<string, ReturnType<typeof createRuntime>>();
export function codexFor(profileId: string) {
  let runtime = providers.get(profileId);
  if (!runtime) {
    runtime = createRuntime(profileId);
    providers.set(profileId, runtime);
  }
  return runtime;
}

let maintenance = false;
export const codexMaintenance = () => maintenance;
export async function withIdleCodex<T>(work: () => Promise<T>): Promise<T> {
  const all = [...providers.values()];
  if (maintenance || all.some(p => p.active || p.login || p.changing || p.hasWorkers)) throw new Error('Finish Codex turns and sign-ins before syncing.');
  maintenance = true;
  try {
    const exits = all.map(p => p.process?.exited);
    stopCodex();
    await Promise.all(exits);
    return await work();
  } finally { maintenance = false; }
}

export function stopCodex() {
  for (const provider of providers.values()) {
    provider.stopWorkers();
    provider.stopCodex();
  }
}

export function getCodexLiveProcesses(): Array<{ profileId: string; pid: number; runAs: string }> {
  const list: Array<{ profileId: string; pid: number; runAs: string }> = [];
  for (const [profileId, runtime] of providers) {
    const pid = runtime.process?.pid ?? null;
    if (!pid) continue;
    const runAs = getProcessIdentity(pid) ?? runtime.process!.launchedRunAs;
    list.push({ profileId, pid, runAs });
  }
  return list;
}

export function revokeCodexSessions(profileId: string) {
  providers.get(profileId)?.revokeWorkers();
  for (const [id, session] of runtimes) {
    if (session.profileId === profileId && !hasProfileAccess(session.userId, profileId)) deleteCodexSession(id);
  }
}

export class CodexSession extends EventEmitter {
  readonly mode = 'codex';
  thread: string | null = null;
  private models: Model[] = [];
  private model: string | null = null;
  private selectedEffort: { model: string; id: string } | undefined;
  private preparing = false;
  private turn: string | null = null;
  private turnTimer?: NodeJS.Timeout;
  private response = new Map<string, string>();
  private emittedBytes = 0;
  private stopping = false;
  private cancelRequested = false;
  private activePrompt: QueuedPrompt | null = null;
  private queue: QueuedPrompt[] = [];
  private queuedSelection: { modelId?: string; reasoningId?: string } | null = null;
  private turnUsageRecorded = false;
  private executionMode: ExecutionMode = 'review';

  private readonly provider: ReturnType<typeof createRuntime>;
  constructor(private id: string, private root: string, readonly profileId: string, readonly userId: string) {
    super();
    this.provider = codexFor(profileId);
  }
  getStatus() { return this.provider.active === this ? 'running' : 'idle'; }
  getQueueView(): QueueItemView[] {
    const items: QueueItemView[] = [];
    if (this.activePrompt) {
      items.push({
        id: this.activePrompt.id,
        text: this.activePrompt.text,
        attachmentNames: this.activePrompt.attachments.map((a) => a.name),
        status: 'running',
        createdAt: this.activePrompt.createdAt,
      });
    }
    for (const item of this.queue) {
      items.push({
        id: item.id,
        text: item.text,
        attachmentNames: item.attachments.map((a) => a.name),
        status: 'pending',
        createdAt: item.createdAt,
      });
    }
    return items;
  }
  private emitQueueUpdate() { this.event('queue_update', { items: this.getQueueView() }); }
  getSnapshot() {
    if (this.provider.active !== this && !this.activePrompt && this.queue.length === 0) return null;
    return {
      stream: [...this.response.values()].join('\n\n'),
      thought: '',
      tools: {},
      permissions: [],
      queue: this.getQueueView(),
      executionMode: this.executionMode,
    };
  }
  private event(type: string, payload: RpcObject) { if (!this.stopping) this.emit('event', { type, sessionId: this.id, payload }); }
  private get saved() { return getDb().prepare('SELECT thread_id, model_id, account_key FROM codex_sessions WHERE session_id = ? AND profile_id = ?').get(this.id, this.profileId) as Stored | undefined; }
  private async context() {
    const saved = this.saved;
    if (!saved || this.stopping || !hasProfileAccess(this.userId, this.profileId)) throw new Error('Profile unavailable.');
    if (saved.account_key !== await this.provider.connectedKey() || !hasProfileAccess(this.userId, this.profileId)) {
      throw new Error('Connect the original Codex account or start a new conversation.');
    }
    return { saved, child: await this.provider.rpc() };
  }
  private effortFor(model: Model): string | null {
    const choice = this.selectedEffort;
    return choice?.model === model.id && model.efforts.some(level => level.id === choice.id) ? choice.id : model.defaultEffort;
  }
  private announceModels() {
    const selected = this.models.find(model => model.id === this.model);
    this.event('models', {
      options: this.models.map(({ id, name, isDefault }) => ({ id, name, isDefault })),
      currentId: this.model,
      ...(selected?.efforts.length ? { reasoning: { options: selected.efforts, currentId: this.effortFor(selected) } } : {}),
    });
  }

  async prepare() {
    if (this.preparing || this.stopping) return;
    this.preparing = true;
    try {
      const { saved, child } = await this.context();
      this.models = await listModels(child);
      this.model = this.models.find(m => m.id === saved.model_id)?.id ?? this.models.find(m => m.isDefault)?.id ?? this.models[0]?.id ?? null;
      if (!this.model) throw new Error('Empty model catalog');
      this.announceModels();
    } catch { this.event('model_error', { message: 'No Codex models available. Check the connected account in Settings.' }); }
    finally { this.preparing = false; }
  }

  async setModel(id: string) {
    if (this.provider.active === this || this.preparing || this.stopping || !this.models.some(m => m.id === id)) {
      this.event('model_error', { message: 'Choose a listed Codex model between turns.' }); return;
    }
    getDb().prepare('UPDATE codex_sessions SET model_id = ? WHERE session_id = ?').run(id, this.id);
    if (this.model !== id) this.selectedEffort = undefined;
    this.model = id;
    const picked = this.models.find(m => m.id === id);
    recordSessionUsage(this.id, { modelId: picked?.name || id });
    this.announceModels();
  }

  async setReasoning(id: string) {
    const selected = this.models.find(model => model.id === this.model);
    if (this.provider.active === this || this.preparing || this.stopping || !selected?.efforts.some(level => level.id === id)) {
      this.event('model_error', { message: 'Choose a listed Codex reasoning level between turns.' }); return;
    }
    this.selectedEffort = { model: selected.id, id };
    this.announceModels();
  }

  setExecutionMode(mode: ExecutionMode) {
    this.executionMode = mode;
    this.event('execution_mode', { mode });
  }

  get delegation() { return this.activePrompt?.delegation; }

  async sendPrompt(text: string, attachments: PromptAttachment[] = [], delegation?: QueuedPrompt['delegation']) {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || this.stopping) return;
    if (this.provider.active === this) {
      if (this.queue.length >= 20) { this.event('error', { message: 'Queue limit reached (20 messages).' }); return; }
      this.queue.push({ id: crypto.randomUUID(), text: trimmed, attachments, delegation, createdAt: Date.now() });
      this.emitQueueUpdate();
      return;
    }
    if (this.provider.active || this.provider.changing || this.provider.login) { this.event('error', { message: 'Another Codex operation is running.' }); return; }
    await this.startTurn({ id: crypto.randomUUID(), text: trimmed, attachments, delegation, createdAt: Date.now() }, false);
  }

  editQueuedPrompt(id: string, newText: string) {
    const trimmed = newText.trim();
    if (this.stopping) return;
    const pending = this.queue.find((item) => item.id === id);
    if (pending) {
      if (!trimmed && pending.attachments.length === 0) return;
      pending.text = trimmed;
      pending.delegation = undefined; // Consent was for the original message.
      this.emitQueueUpdate();
      return;
    }
    if (this.activePrompt && this.activePrompt.id === id) {
      if (!trimmed && this.activePrompt.attachments.length === 0) return;
      this.queue.unshift({
        id: crypto.randomUUID(),
        text: trimmed,
        attachments: this.activePrompt.attachments,
        createdAt: Date.now(),
      });
      this.emitQueueUpdate();
      this.cancel();
    }
  }

  deleteQueuedPrompt(id: string) {
    if (this.stopping) return;
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
      this.emitQueueUpdate();
      return;
    }
    if (this.activePrompt && this.activePrompt.id === id) {
      this.cancel();
    }
  }

  runQueuedPromptNow(id: string) {
    if (this.stopping) return;
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const [item] = this.queue.splice(idx, 1);
    this.queue.unshift(item);
    this.emitQueueUpdate();
    if (this.provider.active === this) {
      this.cancel();
    } else if (!this.provider.active && !this.provider.changing && !this.provider.login) {
      const next = this.queue.shift();
      if (next) void this.startTurn(next, true);
    }
  }

  private async startTurn(entry: QueuedPrompt, fromQueue: boolean) {
    const { text: trimmed, attachments } = entry;
    this.provider.active = this;
    this.activePrompt = entry;
    this.turn = null; this.cancelRequested = false; this.turnUsageRecorded = false; this.response.clear(); this.emittedBytes = 0;
    this.emitQueueUpdate();
    if (fromQueue) this.event('status', { status: 'running', mode: this.mode, fromQueue: true });
    this.turnTimer = setTimeout(() => { if (this.provider.active === this) { this.event('error', { message: 'Codex turn timed out.' }); this.provider.stopCodex(); } }, 8 * 60_000);
    this.turnTimer.unref();
    try {
      const { saved, child } = await this.context();
      if (!this.models.length) this.models = await listModels(child);
      const selected = this.models.find(m => m.id === (this.model ?? saved.model_id)) ?? this.models.find(m => m.isDefault) ?? this.models[0];
      if (!selected || (saved.model_id && saved.model_id !== selected.id)) throw new Error('Model is unavailable');
      const model = selected.id;
      const effort = this.effortFor(selected);
      if (this.provider.active !== this || this.cancelRequested) { this.finish(false); return; }
      const cwd = assertPathInAllowedRoots(this.root);
      const writable = this.executionMode === 'turbo';
      const sandbox = writable ? 'workspace-write' : 'read-only';
      const delegated = getDb().prepare('SELECT 1 FROM codex_grants WHERE profile_id = ? AND user_id = ?').get(this.profileId, this.userId);
      const sandboxPolicy = {
        type: writable ? 'workspaceWrite' : 'readOnly', networkAccess: false,
        ...(delegated ? { readOnlyAccess: { type: 'restricted', includePlatformDefaults: true, readableRoots: [cwd] } } : {}),
      };
      if (!this.thread) {
        const result = await child.call(saved.thread_id ? 'thread/resume' : 'thread/start', { ...(saved.thread_id ? { threadId: saved.thread_id } : {}), cwd, model, approvalPolicy: 'never', sandbox });
        if (this.provider.active !== this || this.stopping) return;
        const id = object(result.thread).id;
        if (typeof id !== 'string' || (saved.thread_id && id !== saved.thread_id)) throw new Error('Invalid thread identifier');
        this.thread = id;
        getDb().prepare('UPDATE codex_sessions SET thread_id = ? WHERE session_id = ?').run(id, this.id);
      }
      if (this.cancelRequested) { this.finish(false); return; }
      const handoffPrefix = consumeSessionHandoff(this.id);
      const autoTitle = maybeAutoTitleSession(this.id, trimmed, attachments.map((a) => a.name));
      if (autoTitle) this.event('session_title', { title: autoTitle });
      const userMsgId = this.save('user', trimmed, attachments.length
        ? attachments.map(({ name, mimeType, kind, size }) => ({ name, mimeType, kind, size }))
        : undefined);
      try {
        captureTurnCheckpoint({
          sessionId: this.id,
          projectRoot: this.root,
          messageId: userMsgId,
          userPrompt: trimmed,
        });
      } catch {
        // non-fatal
      }
      this.model = model;
      recordSessionUsage(this.id, { modelId: selected.name || model });
      this.announceModels();
      const basePromptText = handoffPrefix ? `${handoffPrefix}${trimmed}` : trimmed;
      const rawPromptText = this.executionMode === 'plan'
        ? `[PLAN MODE - READ ONLY]: Inspect the codebase and produce a concrete implementation plan without modifying files or running mutating commands.\n\n${basePromptText}`
        : basePromptText;
      const promptText = isRestScriptsWorkspace(this.root)
        ? wrapRestAiPrompt(this.root, rawPromptText)
        : rawPromptText;
      if (entry.delegation) this.event('status', { status: 'running', mode: this.mode });
      let reports: string | undefined;
      try {
        if (entry.delegation) reports = await entry.delegation.prepare(trimmed);
      } catch {
        if (this.provider.active === this && this.activePrompt === entry) {
          if (!this.cancelRequested && !this.stopping) this.event('error', { message: 'Cannot delegate. Check model access and AGY Orchestrator settings.' });
          this.finish(false);
        }
        return;
      }
      if (this.provider.active !== this || this.activePrompt !== entry) return;
      if (this.cancelRequested || this.stopping) { this.finish(false); return; }
      const textParts = [
        promptText,
        reports ? `\n\n${reports}` : '',
        ...attachments
          .filter((a) => a.kind === 'text')
          .map((a) => `\n\n--- Attached file: ${a.name} ---\n${redactToolOutput(a.data, { filePath: a.name, provider: 'Codex' })}`),
        ...attachments
          .filter((a) => a.kind === 'audio' || a.kind === 'file')
          .map((a) => `\n\n[Attached ${a.kind}: ${a.name} (${a.mimeType})]`),
      ].filter(Boolean).join('');
      const input: RpcObject[] = [
        { type: 'text', text: textParts || 'Please inspect the attached image.', text_elements: [] },
        ...attachments
          .filter((a) => a.kind === 'image')
          .map((a) => ({ type: 'image', image_url: `data:${a.mimeType};base64,${a.data}` })),
      ];
      const started = await child.call('turn/start', { threadId: this.thread, cwd, model, ...(effort ? { effort } : {}), approvalPolicy: 'never', sandboxPolicy, input });
      if (this.provider.active === this && !this.turn) this.turn = typeof object(started.turn).id === 'string' ? String(object(started.turn).id) : null;
      if (this.cancelRequested && this.provider.active === this) this.cancel();
    } catch {
      if (this.provider.active === this && this.activePrompt === entry) { this.event('error', { message: 'Codex turn could not start. Check the connected account and selected model.' }); this.finish(false); }
    }
  }

  notify(method: string, params: RpcObject) {
    if (!this.thread || params.threadId !== this.thread) return;
    if (method === 'thread/tokenUsage/updated') {
      const tokenUsage = object(params.tokenUsage);
      const total = object(tokenUsage.total);
      const last = object(tokenUsage.last);
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
      const totalIn = num(total.inputTokens) || num(total.input_tokens);
      const totalOut = num(total.outputTokens) || num(total.output_tokens);
      if (totalIn > 0 || totalOut > 0) {
        recordSessionUsage(this.id, { setTotalInputTokens: totalIn, setTotalOutputTokens: totalOut });
        this.turnUsageRecorded = true;
      } else {
        const lastIn = num(last.inputTokens) || num(last.input_tokens);
        const lastOut = num(last.outputTokens) || num(last.output_tokens);
        if (lastIn > 0 || lastOut > 0) {
          recordSessionUsage(this.id, { addInputTokens: lastIn, addOutputTokens: lastOut });
          this.turnUsageRecorded = true;
        }
      }
      return;
    }
    const turn = object(params.turn);
    if (method === 'turn/started' && typeof turn.id === 'string' && !this.turn) this.turn = turn.id;
    if (!this.turn || (params.turnId ?? turn.id) !== this.turn) return;
    if (method === 'item/agentMessage/delta' && typeof params.delta === 'string' && typeof params.itemId === 'string' && this.emittedBytes < 256_000) {
      const chunk = params.delta.slice(0, 256_000 - this.emittedBytes);
      this.emittedBytes += chunk.length;
      this.response.set(params.itemId, (this.response.get(params.itemId) ?? '') + chunk);
      this.event('message_chunk', { text: chunk });
    }
    if (method === 'item/completed') {
      const item = object(params.item);
      if (item.type === 'agentMessage' && typeof item.id === 'string' && typeof item.text === 'string' && !this.response.has(item.id) && this.emittedBytes < 256_000) {
        const text = item.text.slice(0, 256_000 - this.emittedBytes);
        this.emittedBytes += text.length;
        this.response.set(item.id, text);
        this.event('message_chunk', { text });
      }
    }
    if (method === 'turn/completed') {
      if (!this.turnUsageRecorded) {
        const usage = object(turn.usage ?? params.usage);
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
        const addInputTokens = num(usage.inputTokens) || num(usage.input_tokens);
        const addOutputTokens = num(usage.outputTokens) || num(usage.output_tokens);
        if (addInputTokens > 0 || addOutputTokens > 0) {
          recordSessionUsage(this.id, { addInputTokens, addOutputTokens });
          this.turnUsageRecorded = true;
        }
      }
      if (turn.status === 'failed') this.event('error', { message: 'Codex could not complete this turn.' });
      this.finish(turn.status !== 'failed');
    }
  }

  queueModelSelection(modelId?: string, reasoningId?: string) {
    if (this.stopping) return;
    if (this.provider.active !== this && !this.provider.changing && !this.provider.login) {
      if (modelId && modelId !== this.model) void this.setModel(modelId);
      if (reasoningId) void this.setReasoning(reasoningId);
      return;
    }
    this.queuedSelection = { modelId, reasoningId };
  }

  finish(save: boolean) {
    if (this.provider.active !== this) return;
    clearTimeout(this.turnTimer);
    this.delegation?.stop();
    this.provider.active = undefined;
    this.turn = null;
    this.activePrompt = null;
    if (save && !this.stopping && this.response.size) this.save('assistant', [...this.response.values()].join('\n\n'));
    this.response.clear();
    this.emitQueueUpdate();
    this.event('turn_complete', {});
    if (!this.stopping && (this.queue.length > 0 || this.queuedSelection) && !this.provider.changing && !this.provider.login) {
      const next = this.queue.shift();
      const sel = this.queuedSelection;
      this.queuedSelection = null;
      setImmediate(() => {
        void (async () => {
          if (this.stopping || this.provider.active || this.provider.changing || this.provider.login) return;
          if (sel?.modelId && sel.modelId !== this.model) await this.setModel(sel.modelId);
          if (sel?.reasoningId) await this.setReasoning(sel.reasoningId);
          if (next && !this.stopping && !this.provider.active && !this.provider.changing && !this.provider.login) {
            void this.startTurn(next, true);
          }
        })();
      });
    }
  }

  cancel() {
    if (this.provider.active !== this) return;
    this.delegation?.stop();
    this.cancelRequested = true;
    if (this.thread && this.turn) void this.provider.process?.call('turn/interrupt', { threadId: this.thread, turnId: this.turn }).catch(() => this.provider.stopCodex());
  }
  sendPermissionResponse() { /* Never accept approvals for this provider. */ }
  stop() { this.stopping = true; this.delegation?.stop(); if (this.provider.active === this) this.provider.stopCodex(); }
  private save(role: string, text: string, attachments?: Array<Pick<PromptAttachment, 'name' | 'mimeType' | 'kind' | 'size'>>): string {
    const id = crypto.randomUUID();
    const content = attachments?.length ? { text, attachments } : { text };
    getDb().prepare('INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)').run(id, this.id, role, JSON.stringify(content), Date.now());
    return id;
  }
}

export function resetCodexSessionThread(sessionId: string) {
  try {
    getDb().prepare('UPDATE codex_sessions SET thread_id = NULL WHERE session_id = ?').run(sessionId);
  } catch {
    // ignore if table not present
  }
  const runtime = runtimes.get(sessionId);
  if (runtime) {
    runtime.thread = null;
  }
}

export function findCodexSession(id: string, userId: string) {
  if (!enabled()) return null;
  const row = getDb().prepare(`SELECT p.root_path, c.profile_id FROM agent_sessions s JOIN projects p ON p.id = s.project_id JOIN codex_sessions c ON c.session_id = s.id WHERE s.id = ? AND s.user_id = ? AND s.mode = 'codex'`).get(id, userId) as { root_path: string; profile_id: string } | undefined;
  if (!row || !hasProfileAccess(userId, row.profile_id)) return null;
  let session = runtimes.get(id);
  if (!session) { session = new CodexSession(id, row.root_path, row.profile_id, userId); runtimes.set(id, session); }
  return session;
}

export function deleteCodexSession(id: string) { runtimes.get(id)?.stop(); runtimes.delete(id); }
