import type { AuthUser } from '../auth/session.js';

export interface WorkerModel {
  id: string;
  name: string;
  provider: 'acp' | 'codex' | 'external' | 'local';
  modelId: string;
  profileId?: string;
  description?: string;
}

export interface WorkerContext {
  user: AuthUser;
  root: string;
  model: WorkerModel;
  task: string;
  signal: AbortSignal;
}
