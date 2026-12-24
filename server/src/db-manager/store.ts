import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from '../auth/crypto.js';
import { getDb } from '../db/index.js';

export type DbEngine = 'mysql' | 'postgres' | 'mongodb';
export type DbConnectionType = 'direct' | 'cloudflare' | 'ssh_tunnel';

export type DbConnectionDTO = {
  id: string;
  name: string;
  engine: DbEngine;
  connectionType: DbConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshServerId: string | null;
  dbUser: string;
  defaultDatabase: string;
  useSsl: boolean;
  colorToken: string;
  tags: string[];
  description: string;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
};

export type DbConnectionWithSecrets = DbConnectionDTO & {
  password?: string;
};

export type DbConnectionInput = {
  name: string;
  engine: DbEngine;
  connectionType: DbConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshServerId?: string | null;
  dbUser: string;
  password?: string;
  defaultDatabase: string;
  useSsl: boolean;
  colorToken: string;
  tags: string[];
  description: string;
};

type DbConnectionRow = {
  id: string;
  user_id: string;
  name: string;
  engine: DbEngine;
  connection_type: DbConnectionType;
  host: string;
  port: number;
  cf_hostname: string;
  ssh_server_id: string | null;
  db_user: string;
  password_enc: string | null;
  password_iv: string | null;
  password_tag: string | null;
  default_database: string;
  use_ssl: number;
  color_token: string;
  tags_json: string;
  description: string;
  created_at: number;
  updated_at: number;
};

function parseTags(raw: string): string[] {
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((t): t is string => typeof t === 'string' && t.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function toDTO(row: DbConnectionRow): DbConnectionDTO {
  return {
    id: row.id,
    name: row.name,
    engine: row.engine,
    connectionType: row.connection_type,
    host: row.host,
    port: row.port,
    cfHostname: row.cf_hostname,
    sshServerId: row.ssh_server_id,
    dbUser: row.db_user,
    defaultDatabase: row.default_database,
    useSsl: Boolean(row.use_ssl),
    colorToken: row.color_token,
    tags: parseTags(row.tags_json),
    description: row.description,
    hasPassword: Boolean(row.password_enc && row.password_iv && row.password_tag),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function packSecret(value: string | undefined): { enc: string | null; iv: string | null; tag: string | null } {
  if (!value) return { enc: null, iv: null, tag: null };
  const encrypted = encryptSecret(value);
  return { enc: encrypted.ciphertext, iv: encrypted.iv, tag: encrypted.authTag };
}

function unpackSecret(enc: string | null, iv: string | null, tag: string | null): string | undefined {
  if (!enc || !iv || !tag) return undefined;
  return decryptSecret(enc, iv, tag);
}

export function listDbConnections(userId: string): DbConnectionDTO[] {
  const rows = getDb()
    .prepare('SELECT * FROM db_connections WHERE user_id = ? ORDER BY updated_at DESC, created_at DESC')
    .all(userId) as DbConnectionRow[];
  return rows.map(toDTO);
}

export function getDbConnection(userId: string, id: string): DbConnectionDTO | null {
  const row = getDb()
    .prepare('SELECT * FROM db_connections WHERE id = ? AND user_id = ?')
    .get(id, userId) as DbConnectionRow | undefined;
  return row ? toDTO(row) : null;
}

export function getDbConnectionWithSecrets(userId: string, id: string): DbConnectionWithSecrets | null {
  const row = getDb()
    .prepare('SELECT * FROM db_connections WHERE id = ? AND user_id = ?')
    .get(id, userId) as DbConnectionRow | undefined;
  if (!row) return null;
  return {
    ...toDTO(row),
    password: unpackSecret(row.password_enc, row.password_iv, row.password_tag),
  };
}

export function createDbConnection(userId: string, input: DbConnectionInput): DbConnectionDTO {
  const id = crypto.randomUUID();
  const now = Date.now();
  const pwd = packSecret(input.password);
  getDb()
    .prepare(
      `INSERT INTO db_connections (
        id, user_id, name, engine, connection_type, host, port, cf_hostname, ssh_server_id,
        db_user, password_enc, password_iv, password_tag, default_database, use_ssl,
        color_token, tags_json, description, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      userId,
      input.name,
      input.engine,
      input.connectionType,
      input.host,
      input.port,
      input.cfHostname,
      input.sshServerId || null,
      input.dbUser,
      pwd.enc,
      pwd.iv,
      pwd.tag,
      input.defaultDatabase,
      input.useSsl ? 1 : 0,
      input.colorToken,
      JSON.stringify(input.tags),
      input.description,
      now,
      now,
    );
  return getDbConnection(userId, id)!;
}

export function updateDbConnection(userId: string, id: string, input: DbConnectionInput): DbConnectionDTO | null {
  const existing = getDb()
    .prepare('SELECT * FROM db_connections WHERE id = ? AND user_id = ?')
    .get(id, userId) as DbConnectionRow | undefined;
  if (!existing) return null;

  const pwd = input.password
    ? packSecret(input.password)
    : { enc: existing.password_enc, iv: existing.password_iv, tag: existing.password_tag };

  getDb()
    .prepare(
      `UPDATE db_connections SET
        name = ?, engine = ?, connection_type = ?, host = ?, port = ?, cf_hostname = ?, ssh_server_id = ?,
        db_user = ?, password_enc = ?, password_iv = ?, password_tag = ?, default_database = ?, use_ssl = ?,
        color_token = ?, tags_json = ?, description = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
    )
    .run(
      input.name,
      input.engine,
      input.connectionType,
      input.host,
      input.port,
      input.cfHostname,
      input.sshServerId || null,
      input.dbUser,
      pwd.enc,
      pwd.iv,
      pwd.tag,
      input.defaultDatabase,
      input.useSsl ? 1 : 0,
      input.colorToken,
      JSON.stringify(input.tags),
      input.description,
      Date.now(),
      id,
      userId,
    );

  return getDbConnection(userId, id);
}

export function duplicateDbConnection(userId: string, id: string): DbConnectionDTO | null {
  const existing = getDb()
    .prepare('SELECT * FROM db_connections WHERE id = ? AND user_id = ?')
    .get(id, userId) as DbConnectionRow | undefined;
  if (!existing) return null;

  const newId = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO db_connections (
        id, user_id, name, engine, connection_type, host, port, cf_hostname, ssh_server_id,
        db_user, password_enc, password_iv, password_tag, default_database, use_ssl,
        color_token, tags_json, description, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId,
      userId,
      `${existing.name} (Copy)`,
      existing.engine,
      existing.connection_type,
      existing.host,
      existing.port,
      existing.cf_hostname,
      existing.ssh_server_id,
      existing.db_user,
      existing.password_enc,
      existing.password_iv,
      existing.password_tag,
      existing.default_database,
      existing.use_ssl,
      existing.color_token,
      existing.tags_json,
      existing.description,
      now,
      now,
    );

  return getDbConnection(userId, newId);
}

export function deleteDbConnection(userId: string, id: string): boolean {
  const info = getDb().prepare('DELETE FROM db_connections WHERE id = ? AND user_id = ?').run(id, userId);
  return info.changes > 0;
}
