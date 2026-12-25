import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from '../auth/crypto.js';
import { getDb } from '../db/index.js';

export type KeyValueItem = {
  key: string;
  value: string;
  enabled: boolean;
};

export type RestAuthConfig =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'basic'; username: string; password: string }
  | { type: 'apikey'; key: string; value: string; addTo: 'header' | 'query' };

export type RestBodyType = 'none' | 'json' | 'raw' | 'urlencoded';

export type RestCollectionDTO = {
  id: string;
  parentId: string | null;
  name: string;
  colorToken: string;
  createdAt: number;
  updatedAt: number;
};

export type RestRequestDTO = {
  id: string;
  collectionId: string | null;
  name: string;
  method: string;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
  preScript: string;
  postScript: string;
  createdAt: number;
  updatedAt: number;
};

export type RestRequestInput = {
  collectionId: string | null;
  name: string;
  method: string;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
  preScript: string;
  postScript: string;
};

export type RestHistorySnapshot = {
  method: string;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
  preScript?: string;
  postScript?: string;
};

export type RestHistoryDTO = {
  id: string;
  method: string;
  url: string;
  status: number | null;
  durationMs: number;
  sizeBytes: number;
  request: RestHistorySnapshot;
  createdAt: number;
};

export type RestEnvironmentDTO = {
  id: string;
  name: string;
  variables: KeyValueItem[];
  createdAt: number;
  updatedAt: number;
};

type CollectionRow = {
  id: string;
  parent_id: string | null;
  name: string;
  color_token: string;
  created_at: number;
  updated_at: number;
};

type RequestRow = {
  id: string;
  collection_id: string | null;
  name: string;
  method: string;
  url: string;
  params_json: string;
  headers_json: string;
  auth_json: string;
  body_type: RestBodyType;
  body_content: string;
  pre_script: string;
  post_script: string;
  created_at: number;
  updated_at: number;
};

type HistoryRow = {
  id: string;
  method: string;
  url: string;
  status: number | null;
  duration_ms: number;
  size_bytes: number;
  request_json: string;
  created_at: number;
};

type EnvironmentRow = {
  id: string;
  name: string;
  variables_json: string;
  created_at: number;
  updated_at: number;
};

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toCollectionDTO(row: CollectionRow): RestCollectionDTO {
  return {
    id: row.id,
    parentId: row.parent_id ?? null,
    name: row.name,
    colorToken: row.color_token,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRequestDTO(row: RequestRow): RestRequestDTO {
  return {
    id: row.id,
    collectionId: row.collection_id,
    name: row.name,
    method: row.method,
    url: row.url,
    params: safeJson<KeyValueItem[]>(row.params_json, []),
    headers: safeJson<KeyValueItem[]>(row.headers_json, []),
    auth: safeJson<RestAuthConfig>(row.auth_json, { type: 'none' }),
    bodyType: row.body_type,
    bodyContent: row.body_content,
    preScript: row.pre_script ?? '',
    postScript: row.post_script ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toHistoryDTO(row: HistoryRow): RestHistoryDTO {
  return {
    id: row.id,
    method: row.method,
    url: row.url,
    status: row.status,
    durationMs: row.duration_ms,
    sizeBytes: row.size_bytes,
    request: safeJson<RestHistorySnapshot>(row.request_json, {
      method: row.method,
      url: row.url,
      params: [],
      headers: [],
      auth: { type: 'none' },
      bodyType: 'none',
      bodyContent: '',
      preScript: '',
      postScript: '',
    }),
    createdAt: row.created_at,
  };
}

function toEnvironmentDTO(row: EnvironmentRow): RestEnvironmentDTO {
  return {
    id: row.id,
    name: row.name,
    variables: safeJson<KeyValueItem[]>(row.variables_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listRestWorkspace(userId: string): {
  collections: RestCollectionDTO[];
  requests: RestRequestDTO[];
  history: RestHistoryDTO[];
  environments: RestEnvironmentDTO[];
} {
  const db = getDb();
  const collections = (
    db.prepare('SELECT * FROM rest_collections WHERE user_id = ? ORDER BY name ASC').all(userId) as CollectionRow[]
  ).map(toCollectionDTO);
  const requests = (
    db.prepare('SELECT * FROM rest_requests WHERE user_id = ? ORDER BY updated_at DESC').all(userId) as RequestRow[]
  ).map(toRequestDTO);
  const history = (
    db
      .prepare('SELECT * FROM rest_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(userId) as HistoryRow[]
  ).map(toHistoryDTO);
  const environments = (
    db.prepare('SELECT * FROM rest_environments WHERE user_id = ? ORDER BY name ASC').all(userId) as EnvironmentRow[]
  ).map(toEnvironmentDTO);

  return { collections, requests, history, environments };
}

export function createRestCollection(
  userId: string,
  name: string,
  colorToken: string,
  parentId: string | null = null,
): RestCollectionDTO {
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare('INSERT INTO rest_collections (id, user_id, parent_id, name, color_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, parentId || null, name, colorToken, now, now);
  const row = getDb().prepare('SELECT * FROM rest_collections WHERE id = ?').get(id) as CollectionRow;
  return toCollectionDTO(row);
}

export function updateRestCollection(
  userId: string,
  id: string,
  name: string,
  colorToken: string,
): RestCollectionDTO | null {
  const info = getDb()
    .prepare('UPDATE rest_collections SET name = ?, color_token = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(name, colorToken, Date.now(), id, userId);
  if (info.changes === 0) return null;
  const row = getDb().prepare('SELECT * FROM rest_collections WHERE id = ?').get(id) as CollectionRow;
  return toCollectionDTO(row);
}

function collectDescendantCollectionIds(userId: string, rootIds: string[]): string[] {
  const rows = getDb()
    .prepare('SELECT id, parent_id FROM rest_collections WHERE user_id = ?')
    .all(userId) as Array<{ id: string; parent_id: string | null }>;
  const existingIds = new Set(rows.map((r) => r.id));
  const children = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.parent_id) continue;
    const list = children.get(row.parent_id) ?? [];
    list.push(row.id);
    children.set(row.parent_id, list);
  }
  const seen = new Set<string>();
  const stack = rootIds.filter((id) => existingIds.has(id));
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const childId of children.get(cur) ?? []) {
      if (!seen.has(childId)) stack.push(childId);
    }
  }
  return [...seen];
}

export function deleteRestCollection(userId: string, id: string): boolean {
  const allIds = collectDescendantCollectionIds(userId, [id]);
  if (allIds.length === 0) return false;
  const db = getDb();
  const delCol = db.prepare('DELETE FROM rest_collections WHERE id = ? AND user_id = ?');
  db.transaction(() => {
    for (const colId of allIds) {
      delCol.run(colId, userId);
    }
  })();
  return true;
}

export function createRestRequest(userId: string, input: RestRequestInput): RestRequestDTO {
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO rest_requests (
        id, user_id, collection_id, name, method, url, params_json, headers_json, auth_json, body_type, body_content, pre_script, post_script, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      userId,
      input.collectionId || null,
      input.name,
      input.method,
      input.url,
      JSON.stringify(input.params),
      JSON.stringify(input.headers),
      JSON.stringify(input.auth),
      input.bodyType,
      input.bodyContent,
      input.preScript ?? '',
      input.postScript ?? '',
      now,
      now,
    );
  const row = getDb().prepare('SELECT * FROM rest_requests WHERE id = ?').get(id) as RequestRow;
  return toRequestDTO(row);
}

export function updateRestRequest(userId: string, id: string, input: RestRequestInput): RestRequestDTO | null {
  const info = getDb()
    .prepare(
      `UPDATE rest_requests SET
        collection_id = ?, name = ?, method = ?, url = ?, params_json = ?, headers_json = ?, auth_json = ?, body_type = ?, body_content = ?, pre_script = ?, post_script = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
    )
    .run(
      input.collectionId || null,
      input.name,
      input.method,
      input.url,
      JSON.stringify(input.params),
      JSON.stringify(input.headers),
      JSON.stringify(input.auth),
      input.bodyType,
      input.bodyContent,
      input.preScript ?? '',
      input.postScript ?? '',
      Date.now(),
      id,
      userId,
    );
  if (info.changes === 0) return null;
  const row = getDb().prepare('SELECT * FROM rest_requests WHERE id = ?').get(id) as RequestRow;
  return toRequestDTO(row);
}

export function duplicateRestRequest(userId: string, id: string): RestRequestDTO | null {
  const existing = getDb()
    .prepare('SELECT * FROM rest_requests WHERE id = ? AND user_id = ?')
    .get(id, userId) as RequestRow | undefined;
  if (!existing) return null;

  const newId = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO rest_requests (
        id, user_id, collection_id, name, method, url, params_json, headers_json, auth_json, body_type, body_content, pre_script, post_script, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId,
      userId,
      existing.collection_id,
      `${existing.name} (Copy)`,
      existing.method,
      existing.url,
      existing.params_json,
      existing.headers_json,
      existing.auth_json,
      existing.body_type,
      existing.body_content,
      existing.pre_script ?? '',
      existing.post_script ?? '',
      now,
      now,
    );
  const row = getDb().prepare('SELECT * FROM rest_requests WHERE id = ?').get(newId) as RequestRow;
  return toRequestDTO(row);
}

export function deleteRestRequest(userId: string, id: string): boolean {
  const info = getDb().prepare('DELETE FROM rest_requests WHERE id = ? AND user_id = ?').run(id, userId);
  return info.changes > 0;
}

export function addRestHistory(
  userId: string,
  entry: {
    status: number | null;
    durationMs: number;
    sizeBytes: number;
    request: RestHistorySnapshot;
  },
): RestHistoryDTO {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO rest_history (id, user_id, method, url, status, duration_ms, size_bytes, request_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    userId,
    entry.request.method,
    entry.request.url,
    entry.status,
    entry.durationMs,
    entry.sizeBytes,
    JSON.stringify(entry.request),
    now,
  );

  db.prepare(
    `DELETE FROM rest_history WHERE user_id = ? AND id NOT IN (
       SELECT id FROM rest_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 50
     )`,
  ).run(userId, userId);

  const row = db.prepare('SELECT * FROM rest_history WHERE id = ?').get(id) as HistoryRow;
  return toHistoryDTO(row);
}

export function clearRestHistory(userId: string): void {
  getDb().prepare('DELETE FROM rest_history WHERE user_id = ?').run(userId);
}

export type ImportedRestFolder = {
  name: string;
  requests: Array<Omit<RestRequestInput, 'collectionId'>>;
  folders?: ImportedRestFolder[];
};

export function importRestCollection(
  userId: string,
  name: string,
  colorToken: string,
  requests: Array<Omit<RestRequestInput, 'collectionId'>>,
  folders: ImportedRestFolder[] = [],
): { collection: RestCollectionDTO; importedCount: number; folderCount: number } {
  const db = getDb();
  const colId = crypto.randomUUID();
  const now = Date.now();
  const insertCol = db.prepare(
    'INSERT INTO rest_collections (id, user_id, parent_id, name, color_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insertReq = db.prepare(
    `INSERT INTO rest_requests (
      id, user_id, collection_id, name, method, url, params_json, headers_json, auth_json, body_type, body_content, pre_script, post_script, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  let importedCount = 0;
  let folderCount = 0;

  const insertFolderTree = (
    parentId: string,
    folderReqs: Array<Omit<RestRequestInput, 'collectionId'>>,
    subFolders: ImportedRestFolder[],
  ) => {
    for (const req of folderReqs) {
      insertReq.run(
        crypto.randomUUID(),
        userId,
        parentId,
        req.name,
        req.method,
        req.url,
        JSON.stringify(req.params),
        JSON.stringify(req.headers),
        JSON.stringify(req.auth),
        req.bodyType,
        req.bodyContent,
        req.preScript ?? '',
        req.postScript ?? '',
        now,
        now,
      );
      importedCount += 1;
    }
    for (const sub of subFolders) {
      const subId = crypto.randomUUID();
      insertCol.run(subId, userId, parentId, sub.name, colorToken, now, now);
      folderCount += 1;
      insertFolderTree(subId, sub.requests, sub.folders ?? []);
    }
  };

  db.transaction(() => {
    insertCol.run(colId, userId, null, name, colorToken, now, now);
    insertFolderTree(colId, requests, folders);
  })();

  const row = db.prepare('SELECT * FROM rest_collections WHERE id = ?').get(colId) as CollectionRow;
  return { collection: toCollectionDTO(row), importedCount, folderCount };
}

export function bulkDeleteRest(
  userId: string,
  opts: { collectionIds: string[]; requestIds: string[]; historyIds: string[] },
): { deletedCollections: number; deletedRequests: number; deletedHistory: number } {
  const db = getDb();
  const expandedCols = collectDescendantCollectionIds(userId, opts.collectionIds);
  let deletedCollections = 0;
  let deletedRequests = 0;
  let deletedHistory = 0;

  const delReqById = db.prepare('DELETE FROM rest_requests WHERE id = ? AND user_id = ?');
  const delReqByCol = db.prepare('DELETE FROM rest_requests WHERE collection_id = ? AND user_id = ?');
  const delColById = db.prepare('DELETE FROM rest_collections WHERE id = ? AND user_id = ?');
  const delHistById = db.prepare('DELETE FROM rest_history WHERE id = ? AND user_id = ?');

  db.transaction(() => {
    for (const colId of expandedCols) {
      deletedRequests += delReqByCol.run(colId, userId).changes;
    }
    for (const reqId of opts.requestIds) {
      deletedRequests += delReqById.run(reqId, userId).changes;
    }
    for (const colId of expandedCols) {
      deletedCollections += delColById.run(colId, userId).changes;
    }
    for (const histId of opts.historyIds) {
      deletedHistory += delHistById.run(histId, userId).changes;
    }
  })();

  return { deletedCollections, deletedRequests, deletedHistory };
}

export function createRestEnvironment(
  userId: string,
  name: string,
  variables: KeyValueItem[],
): RestEnvironmentDTO {
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare(
      'INSERT INTO rest_environments (id, user_id, name, variables_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, userId, name, JSON.stringify(variables), now, now);
  const row = getDb().prepare('SELECT * FROM rest_environments WHERE id = ?').get(id) as EnvironmentRow;
  return toEnvironmentDTO(row);
}

export function updateRestEnvironment(
  userId: string,
  id: string,
  name: string,
  variables: KeyValueItem[],
): RestEnvironmentDTO | null {
  const info = getDb()
    .prepare('UPDATE rest_environments SET name = ?, variables_json = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(name, JSON.stringify(variables), Date.now(), id, userId);
  if (info.changes === 0) return null;
  const row = getDb().prepare('SELECT * FROM rest_environments WHERE id = ?').get(id) as EnvironmentRow;
  return toEnvironmentDTO(row);
}

export function deleteRestEnvironment(userId: string, id: string): boolean {
  const info = getDb().prepare('DELETE FROM rest_environments WHERE id = ? AND user_id = ?').run(id, userId);
  return info.changes > 0;
}

export type RestSavedTabSnapshot = {
  tabId: string;
  savedId: string | null;
  collectionId: string | null;
  name: string;
  method: string;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
  preScript: string;
  postScript: string;
  dirty: boolean;
};

export type RestSavedEnvTabSnapshot = {
  tabId: string;
  envId: string | null;
  name: string;
  variables: KeyValueItem[];
  dirty: boolean;
};

export type RestDeviceStateDTO = {
  activeEnvId: string;
  activeTabId: string;
  tabs: RestSavedTabSnapshot[];
  envTabs: RestSavedEnvTabSnapshot[];
  updatedAt: number;
};

function encryptJson(value: unknown): string {
  return JSON.stringify(encryptSecret(JSON.stringify(value)));
}

function decryptJson<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as { ciphertext: string; iv: string; authTag: string };
    return JSON.parse(decryptSecret(parsed.ciphertext, parsed.iv, parsed.authTag)) as T;
  } catch {
    return fallback;
  }
}

export function getRestDeviceState(userId: string, deviceId: string): RestDeviceStateDTO | null {
  const row = getDb()
    .prepare(
      'SELECT active_env_id, active_tab_id, tabs_enc, env_tabs_enc, updated_at FROM rest_device_state WHERE user_id = ? AND device_id = ?',
    )
    .get(userId, deviceId) as
    | { active_env_id: string; active_tab_id: string; tabs_enc: string; env_tabs_enc: string; updated_at: number }
    | undefined;
  if (!row) return null;
  return {
    activeEnvId: row.active_env_id ?? '',
    activeTabId: row.active_tab_id || 'home',
    tabs: decryptJson<RestSavedTabSnapshot[]>(row.tabs_enc, []),
    envTabs: decryptJson<RestSavedEnvTabSnapshot[]>(row.env_tabs_enc, []),
    updatedAt: row.updated_at,
  };
}

export function saveRestDeviceState(
  userId: string,
  deviceId: string,
  input: Omit<RestDeviceStateDTO, 'updatedAt'>,
): void {
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO rest_device_state (user_id, device_id, active_env_id, active_tab_id, tabs_enc, env_tabs_enc, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         active_env_id = excluded.active_env_id,
         active_tab_id = excluded.active_tab_id,
         tabs_enc = excluded.tabs_enc,
         env_tabs_enc = excluded.env_tabs_enc,
         updated_at = excluded.updated_at`,
    )
    .run(
      userId,
      deviceId,
      input.activeEnvId,
      input.activeTabId || 'home',
      encryptJson(input.tabs),
      encryptJson(input.envTabs),
      now,
    );
}
