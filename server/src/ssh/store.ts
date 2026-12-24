import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from '../auth/crypto.js';
import { getDb } from '../db/index.js';

export type SshConnectionType = 'direct' | 'cloudflare';
export type SshAuthMethod = 'key' | 'password';

export type SshServerDTO = {
  id: string;
  name: string;
  connectionType: SshConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshUser: string;
  authMethod: SshAuthMethod;
  colorToken: string;
  tags: string[];
  description: string;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
  createdAt: number;
  updatedAt: number;
};

export type SshServerWithSecrets = SshServerDTO & {
  password?: string;
  privateKey?: string;
  passphrase?: string;
};

export type SshServerInput = {
  name: string;
  connectionType: SshConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshUser: string;
  authMethod: SshAuthMethod;
  colorToken: string;
  tags: string[];
  description: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
};

type SshServerRow = {
  id: string;
  user_id: string;
  name: string;
  connection_type: SshConnectionType;
  host: string;
  port: number;
  cf_hostname: string;
  ssh_user: string;
  auth_method: SshAuthMethod;
  password_enc: string | null;
  password_iv: string | null;
  password_tag: string | null;
  private_key_enc: string | null;
  private_key_iv: string | null;
  private_key_tag: string | null;
  passphrase_enc: string | null;
  passphrase_iv: string | null;
  passphrase_tag: string | null;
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

function toDTO(row: SshServerRow): SshServerDTO {
  return {
    id: row.id,
    name: row.name,
    connectionType: row.connection_type,
    host: row.host,
    port: row.port,
    cfHostname: row.cf_hostname,
    sshUser: row.ssh_user,
    authMethod: row.auth_method,
    colorToken: row.color_token,
    tags: parseTags(row.tags_json),
    description: row.description,
    hasPassword: Boolean(row.password_enc && row.password_iv && row.password_tag),
    hasPrivateKey: Boolean(row.private_key_enc && row.private_key_iv && row.private_key_tag),
    hasPassphrase: Boolean(row.passphrase_enc && row.passphrase_iv && row.passphrase_tag),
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

export function listSshServers(userId: string): SshServerDTO[] {
  const rows = getDb()
    .prepare('SELECT * FROM ssh_servers WHERE user_id = ? ORDER BY updated_at DESC, created_at DESC')
    .all(userId) as SshServerRow[];
  return rows.map(toDTO);
}

export function getSshServer(userId: string, id: string): SshServerDTO | null {
  const row = getDb()
    .prepare('SELECT * FROM ssh_servers WHERE id = ? AND user_id = ?')
    .get(id, userId) as SshServerRow | undefined;
  return row ? toDTO(row) : null;
}

export function getSshServerWithSecrets(userId: string, id: string): SshServerWithSecrets | null {
  const row = getDb()
    .prepare('SELECT * FROM ssh_servers WHERE id = ? AND user_id = ?')
    .get(id, userId) as SshServerRow | undefined;
  if (!row) return null;
  return {
    ...toDTO(row),
    password: unpackSecret(row.password_enc, row.password_iv, row.password_tag),
    privateKey: unpackSecret(row.private_key_enc, row.private_key_iv, row.private_key_tag),
    passphrase: unpackSecret(row.passphrase_enc, row.passphrase_iv, row.passphrase_tag),
  };
}

export function createSshServer(userId: string, input: SshServerInput): SshServerDTO {
  const id = crypto.randomUUID();
  const now = Date.now();
  const pwd = packSecret(input.password);
  const key = packSecret(input.privateKey);
  const pass = packSecret(input.passphrase);
  getDb()
    .prepare(
      `INSERT INTO ssh_servers (
        id, user_id, name, connection_type, host, port, cf_hostname, ssh_user, auth_method,
        password_enc, password_iv, password_tag,
        private_key_enc, private_key_iv, private_key_tag,
        passphrase_enc, passphrase_iv, passphrase_tag,
        color_token, tags_json, description, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      userId,
      input.name,
      input.connectionType,
      input.host,
      input.port,
      input.cfHostname,
      input.sshUser,
      input.authMethod,
      pwd.enc,
      pwd.iv,
      pwd.tag,
      key.enc,
      key.iv,
      key.tag,
      pass.enc,
      pass.iv,
      pass.tag,
      input.colorToken,
      JSON.stringify(input.tags),
      input.description,
      now,
      now,
    );
  return getSshServer(userId, id)!;
}

export function updateSshServer(userId: string, id: string, input: SshServerInput): SshServerDTO | null {
  const existing = getDb()
    .prepare('SELECT * FROM ssh_servers WHERE id = ? AND user_id = ?')
    .get(id, userId) as SshServerRow | undefined;
  if (!existing) return null;

  const pwd = input.password
    ? packSecret(input.password)
    : { enc: existing.password_enc, iv: existing.password_iv, tag: existing.password_tag };
  const key = input.privateKey
    ? packSecret(input.privateKey)
    : { enc: existing.private_key_enc, iv: existing.private_key_iv, tag: existing.private_key_tag };
  const pass = input.passphrase
    ? packSecret(input.passphrase)
    : { enc: existing.passphrase_enc, iv: existing.passphrase_iv, tag: existing.passphrase_tag };

  getDb()
    .prepare(
      `UPDATE ssh_servers SET
        name = ?, connection_type = ?, host = ?, port = ?, cf_hostname = ?, ssh_user = ?, auth_method = ?,
        password_enc = ?, password_iv = ?, password_tag = ?,
        private_key_enc = ?, private_key_iv = ?, private_key_tag = ?,
        passphrase_enc = ?, passphrase_iv = ?, passphrase_tag = ?,
        color_token = ?, tags_json = ?, description = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
    )
    .run(
      input.name,
      input.connectionType,
      input.host,
      input.port,
      input.cfHostname,
      input.sshUser,
      input.authMethod,
      pwd.enc,
      pwd.iv,
      pwd.tag,
      key.enc,
      key.iv,
      key.tag,
      pass.enc,
      pass.iv,
      pass.tag,
      input.colorToken,
      JSON.stringify(input.tags),
      input.description,
      Date.now(),
      id,
      userId,
    );

  return getSshServer(userId, id);
}

export function duplicateSshServer(userId: string, id: string): SshServerDTO | null {
  const existing = getDb()
    .prepare('SELECT * FROM ssh_servers WHERE id = ? AND user_id = ?')
    .get(id, userId) as SshServerRow | undefined;
  if (!existing) return null;

  const newId = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO ssh_servers (
        id, user_id, name, connection_type, host, port, cf_hostname, ssh_user, auth_method,
        password_enc, password_iv, password_tag,
        private_key_enc, private_key_iv, private_key_tag,
        passphrase_enc, passphrase_iv, passphrase_tag,
        color_token, tags_json, description, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId,
      userId,
      `${existing.name} (Copy)`,
      existing.connection_type,
      existing.host,
      existing.port,
      existing.cf_hostname,
      existing.ssh_user,
      existing.auth_method,
      existing.password_enc,
      existing.password_iv,
      existing.password_tag,
      existing.private_key_enc,
      existing.private_key_iv,
      existing.private_key_tag,
      existing.passphrase_enc,
      existing.passphrase_iv,
      existing.passphrase_tag,
      existing.color_token,
      existing.tags_json,
      existing.description,
      now,
      now,
    );

  return getSshServer(userId, newId);
}

export function deleteSshServer(userId: string, id: string): boolean {
  const info = getDb().prepare('DELETE FROM ssh_servers WHERE id = ? AND user_id = ?').run(id, userId);
  return info.changes > 0;
}
