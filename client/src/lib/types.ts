export interface DefaultModelPref {
  provider: ChatProvider;
  modelId: string;
  reasoningId?: string | null;
  label?: string;
}

export interface ToolPermissions {
  chat: boolean;
  chatRest: boolean;
  rest: boolean;
  db: boolean;
  ssh: boolean;
}

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'viewer';
  permissions?: ToolPermissions;
  defaultModel?: DefaultModelPref | null;
  autoCompact?: { enabled: boolean; threshold: number };
  orchestrationPref?: { enabled: boolean; config: Record<string, unknown> | null } | null;
}

export interface AllowedRoot {
  id: string;
  label: string;
  path: string;
  exists: boolean;
}

export interface Project {
  id: string;
  name: string;
  root_path: string;
  description: string;
  default_model: string;
  verify_command?: string;
  auto_verify?: number;
  last_opened_at: number | null;
  created_at: number;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export interface SearchLocation {
  line: number;
  column: number;
  length: number;
}

export interface OpenTab {
  path: string;
  name: string;
  content: string;
  savedContent: string;
  loading?: boolean;
}

export interface GitFileChange {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitStatusResult {
  isRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
  reason?: 'not_repo' | 'dubious_ownership' | 'git_unavailable' | 'permission_denied' | 'error';
  error?: string;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitRepoSummary {
  path: string;
  name: string;
  status: GitStatusResult;
}

export interface GitReposResult {
  repos: GitRepoSummary[];
  error?: string;
}

export type ChatProvider = 'acp' | 'codex' | 'external' | 'local' | 'opencode';

export interface OpenCodeCatalogModel {
  id: string;
  name: string;
  modelId: string;
}

export interface LocalCatalogModel {
  id: string;
  name: string;
}

export interface ExternalCatalogModel {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  modelId: string;
  apiFormat: 'openai-compatible' | 'anthropic-messages';
}

export interface AgentSession {
  id: string;
  project_id: string;
  user_id?: string;
  owner_username?: string;
  owner_role?: string;
  title: string;
  mode: ChatProvider | 'headless';
  local_model_id?: string | null;
  external_model_id?: string | null;
  codexProfileId?: string | null;
  model_id?: string | null;
  input_tokens?: number;
  output_tokens?: number;
  status: 'idle' | 'running' | 'stopped';
  created_at: number;
  updated_at: number;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: Record<string, unknown>;
  createdAt: number;
  checkpoint?: {
    id: string;
    turnIndex: number;
    hasCodeSnapshot: boolean;
  };
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export interface PermissionRequest {
  rpcId: number | string;
  toolCall?: {
    toolCallId?: string;
    title?: string;
    kind?: string;
    status?: string;
    rawInput?: unknown;
    locations?: Array<{ path?: string; line?: number }>;
    content?: unknown[];
  };
  options?: PermissionOption[];
}

export interface SystemStatus {
  hostname: string;
  platform: string;
  release: string;
  uptimeSec: number;
  loadAvg: number[];
  memory: {
    totalMb: number;
    usedMb: number;
    percent: number;
  };
  agy: {
    available: boolean;
    version: string;
  };
}

export interface AuditLog {
  id: string;
  user_id: string | null;
  username: string | null;
  action: string;
  target: string;
  ip_address: string | null;
  created_at: number;
  status_code: number | null;
  method: string | null;
  route: string | null;
  duration_ms: number | null;
}

export interface AuditLogPage {
  logs: AuditLog[];
  total: number;
  page: number;
  pageSize: number;
  actions: string[];
}
