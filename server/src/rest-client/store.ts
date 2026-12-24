import crypto from 'node:crypto';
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
};

export type RestHistorySnapshot = {
  method: string;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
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

export function createRestCollection(userId: string, name: string, colorToken: string): RestCollectionDTO {
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare('INSERT INTO rest_collections (id, user_id, name, color_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, userId, name, colorToken, now, now);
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

export function deleteRestCollection(userId: string, id: string): boolean {
  const info = getDb().prepare('DELETE FROM rest_collections WHERE id = ? AND user_id = ?').run(id, userId);
  return info.changes > 0;
}

export function createRestRequest(userId: string, input: RestRequestInput): RestRequestDTO {
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO rest_requests (
        id, user_id, collection_id, name, method, url, params_json, headers_json, auth_json, body_type, body_content, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        collection_id = ?, name = ?, method = ?, url = ?, params_json = ?, headers_json = ?, auth_json = ?, body_type = ?, body_content = ?, updated_at = ?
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
        id, user_id, collection_id, name, method, url, params_json, headers_json, auth_json, body_type, body_content, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

export function importRestCollection(
  userId: string,
  name: string,
  colorToken: string,
  requests: Array<Omit<RestRequestInput, 'collectionId'>>,
): { collection: RestCollectionDTO; importedCount: number } {
  const db = getDb();
  const colId = crypto.randomUUID();
  const now = Date.now();
  const insertCol = db.prepare(
    'INSERT INTO rest_collections (id, user_id, name, color_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertReq = db.prepare(
    `INSERT INTO rest_requests (
      id, user_id, collection_id, name, method, url, params_json, headers_json, auth_json, body_type, body_content, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  db.transaction(() => {
    insertCol.run(colId, userId, name, colorToken, now, now);
    for (const req of requests) {
      insertReq.run(
        crypto.randomUUID(),
        userId,
        colId,
        req.name,
        req.method,
        req.url,
        JSON.stringify(req.params),
        JSON.stringify(req.headers),
        JSON.stringify(req.auth),
        req.bodyType,
        req.bodyContent,
        now,
        now,
      );
    }
  })();

  const row = db.prepare('SELECT * FROM rest_collections WHERE id = ?').get(colId) as CollectionRow;
  return { collection: toCollectionDTO(row), importedCount: requests.length };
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
