import type { AuthUser } from '../auth/session.js';

export interface WorkerEffortOption {
  id: string;
  name: string;
  description?: string;
}

export interface WorkerModel {
  id: string;
  name: string;
  provider: 'acp' | 'codex' | 'external' | 'local' | 'opencode';
  modelId: string;
  profileId?: string;
  description?: string;
  efforts?: WorkerEffortOption[];
  defaultEffort?: string | null;
}

export interface WorkerContext {
  user: AuthUser;
  root: string;
  model: WorkerModel;
  task: string;
  signal: AbortSignal;
  sessionId?: string;
  effort?: string;
  onProgress?: (step: string) => void;
}
