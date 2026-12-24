import crypto from 'node:crypto';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { MongoClient, ObjectId, type Document } from 'mongodb';
import mysql from 'mysql2/promise';
import pg from 'pg';
import type { Client as SshClient } from 'ssh2';
import { acquireCloudflareBridge, openSshConnection } from '../ssh/connection.js';
import { getSshServerWithSecrets } from '../ssh/store.js';
import type { DbConnectionWithSecrets, DbEngine } from './store.js';

const DB_IDLE_TTL_MS = 30 * 60_000;

export type DbTableInfo = {
  name: string;
  type: 'table' | 'view';
  rows: number | null;
  engine?: string;
  sizeBytes?: number | null;
};

export type DbColumnInfo = {
  name: string;
  type: string;
  nullable: boolean;
  key: string;
  defaultValue: string | null;
  extra: string;
  comment: string;
};

export type DbIndexInfo = {
  name: string;
  columns: string[];
  unique: boolean;
  type: string;
};

export type DbDataResult = {
  columns: string[];
  primaryKeys: string[];
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
};

export type DbQueryResult = {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  affectedRows: number | null;
  durationMs: number;
  message?: string;
};

function quoteMysqlId(id: string): string {
  return '`' + id.replace(/`/g, '``') + '`';
}

function quotePgId(id: string): string {
  return '"' + id.replace(/"/g, '""') + '"';
}

function normalizeRowValue(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (v instanceof ObjectId) return v.toHexString();
  if (Buffer.isBuffer(v)) return v.toString('utf8');
  if (typeof v === 'bigint') return v.toString();
  if (v && typeof v === 'object') return JSON.stringify(v);
  return v;
}

function defaultPortFor(engine: DbEngine): number {
  return engine === 'postgres' ? 5432 : engine === 'mongodb' ? 27017 : 3306;
}

function parseMongoInputValue(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

function toMongoIdFilter(rawId: unknown): Document {
  if (typeof rawId === 'string' && ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(rawId)) {
    return { _id: new ObjectId(rawId) };
  }
  return { _id: rawId };
}

function openSshLoopbackProxy(
  sshClient: SshClient,
  targetHost: string,
  targetPort: number,
): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<net.Socket>();
    const srv = net.createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      sshClient.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, stream) => {
        if (err || !stream) {
          socket.destroy();
          return;
        }
        socket.pipe(stream).pipe(socket);
        socket.on('error', () => stream.destroy());
        stream.on('error', () => socket.destroy());
      });
    });
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to bind local SSH proxy port'));
        return;
      }
      resolve({
        port: addr.port,
        close: () => {
          for (const s of sockets) s.destroy();
          sockets.clear();
          srv.close();
        },
      });
    });
  });
}

function normalizeRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = normalizeRowValue(v);
    }
    return out;
  });
}

type TransportHandle = {
  host: string;
  port: number;
  stream?: Duplex;
  close: () => void;
};

async function openTransport(
  userId: string,
  conn: DbConnectionWithSecrets,
  timeoutMs: number,
  preferProxy = false,
): Promise<TransportHandle> {
  if (conn.connectionType === 'cloudflare') {
    const bridge = await acquireCloudflareBridge(conn.cfHostname, timeoutMs);
    return {
      host: '127.0.0.1',
      port: bridge.port,
      close: bridge.release,
    };
  }

  if (conn.connectionType === 'ssh_tunnel') {
    if (!conn.sshServerId) {
      throw new Error('SSH server is required for SSH tunnel');
    }
    const sshServer = getSshServerWithSecrets(userId, conn.sshServerId);
    if (!sshServer) {
      throw new Error('Selected SSH server not found');
    }
    const sshConn = await openSshConnection(sshServer, timeoutMs, { retry: true });
    try {
      const targetHost = conn.host || '127.0.0.1';
      const targetPort = conn.port || defaultPortFor(conn.engine);
      if (preferProxy) {
        const proxy = await openSshLoopbackProxy(sshConn.client, targetHost, targetPort);
        return {
          host: '127.0.0.1',
          port: proxy.port,
          close: () => {
            proxy.close();
            sshConn.close();
          },
        };
      }
      const stream = await new Promise<Duplex>((resolve, reject) => {
        sshConn.client.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, ch) => {
          if (err) reject(err);
          else resolve(ch);
        });
      });
      return {
        host: targetHost,
        port: targetPort,
        stream,
        close: () => {
          try {
            stream.destroy();
          } catch {
            // Ignore
          }
          sshConn.close();
        },
      };
    } catch (err) {
      sshConn.close();
      throw err;
    }
  }

  return {
    host: conn.host || '127.0.0.1',
    port: conn.port || defaultPortFor(conn.engine),
    close: () => {},
  };
}

type DriverClient =
  | { engine: 'mysql'; client: mysql.Connection; close: () => Promise<void> }
  | { engine: 'postgres'; client: pg.Client; database: string; close: () => Promise<void> }
  | { engine: 'mongodb'; client: MongoClient; close: () => Promise<void> };

async function connectDriver(
  userId: string,
  conn: DbConnectionWithSecrets,
  databaseOverride?: string,
  timeoutMs = 15_000,
): Promise<DriverClient> {
  const transport = await openTransport(userId, conn, timeoutMs, conn.engine === 'mongodb');
  try {
    if (conn.engine === 'mongodb') {
      const uri = `mongodb://${transport.host}:${transport.port}/${encodeURIComponent(conn.defaultDatabase || '')}`;
      const baseOpts = {
        directConnection: true,
        serverSelectionTimeoutMS: timeoutMs,
        connectTimeoutMS: timeoutMs,
        ...(conn.useSsl ? { tls: true, tlsAllowInvalidCertificates: true } : {}),
        ...(conn.dbUser ? { auth: { username: conn.dbUser, password: conn.password ?? '' } } : {}),
      };
      const connectWithAuthSource = async (authSource?: string) => {
        const client = new MongoClient(uri, {
          ...baseOpts,
          ...(authSource ? { authSource } : {}),
        });
        await client.connect();
        return client;
      };
      let client: MongoClient;
      if (conn.dbUser && conn.defaultDatabase) {
        try {
          client = await connectWithAuthSource(conn.defaultDatabase);
        } catch (err) {
          if (/auth/i.test(err instanceof Error ? err.message : '')) {
            client = await connectWithAuthSource('admin');
          } else {
            throw err;
          }
        }
      } else {
        client = await connectWithAuthSource(conn.dbUser ? 'admin' : undefined);
      }
      return {
        engine: 'mongodb',
        client,
        close: async () => {
          try {
            await client.close();
          } catch {
            // Ignore
          } finally {
            transport.close();
          }
        },
      };
    }

    if (conn.engine === 'mysql') {
      const client = await mysql.createConnection({
        host: transport.host,
        port: transport.port,
        user: conn.dbUser,
        password: conn.password ?? '',
        database: (databaseOverride || conn.defaultDatabase) || undefined,
        connectTimeout: timeoutMs,
        ...(transport.stream ? { stream: transport.stream } : {}),
        ...(conn.useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
        dateStrings: true,
      });
      return {
        engine: 'mysql',
        client,
        close: async () => {
          try {
            await client.end();
          } catch {
            client.destroy();
          } finally {
            transport.close();
          }
        },
      };
    }

    const targetDb = (databaseOverride || conn.defaultDatabase || 'postgres').trim();
    const client = new pg.Client({
      host: transport.host,
      port: transport.port,
      user: conn.dbUser,
      password: conn.password ?? '',
      database: targetDb,
      connectionTimeoutMillis: timeoutMs,
      ...(transport.stream ? { stream: () => transport.stream } : {}),
      ...(conn.useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    await client.connect();
    return {
      engine: 'postgres',
      client,
      database: targetDb,
      close: async () => {
        try {
          await client.end();
        } catch {
          // Ignore
        } finally {
          transport.close();
        }
      },
    };
  } catch (err) {
    transport.close();
    throw err;
  }
}

type DbSession = {
  id: string;
  userId: string;
  conn: DbConnectionWithSecrets;
  driver: DriverClient;
  lastUsedAt: number;
};

class DbSessionManager {
  private sessions = new Map<string, DbSession>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  private ensureTimer() {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, s] of this.sessions) {
        if (now - s.lastUsedAt > DB_IDLE_TTL_MS) {
          this.sessions.delete(id);
          void s.driver.close();
        }
      }
    }, 60_000);
    this.cleanupTimer.unref();
  }

  async testConnection(
    userId: string,
    conn: DbConnectionWithSecrets,
  ): Promise<{ ok: true; latencyMs: number; version: string }> {
    const started = Date.now();
    const driver = await connectDriver(userId, conn, undefined, 10_000);
    try {
      let version = '';
      if (driver.engine === 'mongodb') {
        const info = await driver.client.db('admin').command({ buildInfo: 1 }).catch(async () => {
          await driver.client.db('admin').command({ ping: 1 });
          return { version: '' };
        });
        version = info.version ? `MongoDB ${String(info.version)}` : 'MongoDB';
      } else if (driver.engine === 'mysql') {
        const [rows] = await driver.client.query('SELECT VERSION() AS v');
        version = String((rows as Array<{ v?: string }>)[0]?.v ?? '');
      } else {
        const res = await driver.client.query('SELECT version() AS v');
        version = String((res.rows[0] as { v?: string } | undefined)?.v ?? '').split(' on ')[0];
      }
      return { ok: true, latencyMs: Date.now() - started, version };
    } finally {
      await driver.close();
    }
  }

  async open(
    userId: string,
    conn: DbConnectionWithSecrets,
  ): Promise<{
    sessionId: string;
    engine: DbEngine;
    version: string;
    databases: string[];
    activeDatabase: string;
  }> {
    this.ensureTimer();
    const driver = await connectDriver(userId, conn, undefined, 20_000);
    const sessionId = crypto.randomUUID();
    const session: DbSession = {
      id: sessionId,
      userId,
      conn,
      driver,
      lastUsedAt: Date.now(),
    };
    this.sessions.set(sessionId, session);

    try {
      let version = '';
      if (driver.engine === 'mongodb') {
        const info = await driver.client.db('admin').command({ buildInfo: 1 }).catch(async () => {
          await driver.client.db('admin').command({ ping: 1 });
          return { version: '' };
        });
        version = info.version ? `MongoDB ${String(info.version)}` : 'MongoDB';
      } else if (driver.engine === 'mysql') {
        const [rows] = await driver.client.query('SELECT VERSION() AS v');
        version = String((rows as Array<{ v?: string }>)[0]?.v ?? '');
      } else {
        const res = await driver.client.query('SELECT version() AS v');
        version = String((res.rows[0] as { v?: string } | undefined)?.v ?? '').split(' on ')[0];
      }
      const databases = await this.listDatabases(userId, sessionId);
      const activeDatabase =
        conn.defaultDatabase && databases.includes(conn.defaultDatabase)
          ? conn.defaultDatabase
          : driver.engine === 'postgres'
            ? driver.database
            : driver.engine === 'mongodb'
              ? databases.find((d) => !['admin', 'local', 'config'].includes(d)) ?? databases[0] ?? ''
              : databases.find((d) => !['information_schema', 'mysql', 'performance_schema', 'sys'].includes(d)) ??
                databases[0] ??
                '';
      return { sessionId, engine: driver.engine, version, databases, activeDatabase };
    } catch (err) {
      this.sessions.delete(sessionId);
      await driver.close();
      throw err;
    }
  }

  private get(userId: string, sessionId: string): DbSession {
    const s = this.sessions.get(sessionId);
    if (!s || s.userId !== userId) {
      throw new Error('Database session not found or expired');
    }
    s.lastUsedAt = Date.now();
    return s;
  }

  async close(userId: string, sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s || s.userId !== userId) return;
    this.sessions.delete(sessionId);
    await s.driver.close();
  }

  private async ensureDatabase(session: DbSession, database: string): Promise<DriverClient> {
    if (!database || session.driver.engine === 'mongodb') return session.driver;
    if (session.driver.engine === 'mysql') {
      await session.driver.client.query(`USE ${quoteMysqlId(database)}`);
      return session.driver;
    }
    if (session.driver.database !== database) {
      const next = await connectDriver(session.userId, session.conn, database, 20_000);
      await session.driver.close();
      session.driver = next;
    }
    return session.driver;
  }

  async listDatabases(userId: string, sessionId: string): Promise<string[]> {
    const session = this.get(userId, sessionId);
    if (session.driver.engine === 'mongodb') {
      const res = await session.driver.client.db('admin').admin().listDatabases();
      return res.databases.map((d) => d.name).sort((a, b) => a.localeCompare(b));
    }
    if (session.driver.engine === 'mysql') {
      const [rows] = await session.driver.client.query('SHOW DATABASES');
      return (rows as Array<Record<string, unknown>>).map((r) => String(Object.values(r)[0] ?? ''));
    }
    const res = await session.driver.client.query(
      'SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname ASC',
    );
    return res.rows.map((r) => String((r as { datname: string }).datname));
  }

  async listTables(userId: string, sessionId: string, database: string): Promise<DbTableInfo[]> {
    const session = this.get(userId, sessionId);
    const driver = await this.ensureDatabase(session, database);
    if (driver.engine === 'mongodb') {
      const db = driver.client.db(database);
      const collections = await db.listCollections().toArray();
      const items = await Promise.all(
        collections.map(async (c) => {
          const isView = c.type === 'view';
          const count = isView ? null : await db.collection(c.name).estimatedDocumentCount().catch(() => null);
          return {
            name: c.name,
            type: (isView ? 'view' : 'table') as 'table' | 'view',
            rows: count,
          };
        }),
      );
      return items.sort((a, b) => a.name.localeCompare(b.name));
    }
    if (driver.engine === 'mysql') {
      const [rows] = await driver.client.query(
        `SELECT TABLE_NAME AS name, TABLE_TYPE AS tableType, TABLE_ROWS AS rowCount, ENGINE AS engine,
                (COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0)) AS sizeBytes
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = ?
         ORDER BY TABLE_TYPE ASC, TABLE_NAME ASC`,
        [database],
      );
      return (rows as Array<Record<string, unknown>>).map((r) => ({
        name: String(r.name),
        type: String(r.tableType).toUpperCase().includes('VIEW') ? 'view' : 'table',
        rows: r.rowCount != null ? Number(r.rowCount) : null,
        engine: r.engine ? String(r.engine) : undefined,
        sizeBytes: r.sizeBytes != null ? Number(r.sizeBytes) : null,
      }));
    }

    const res = await driver.client.query(
      `SELECT t.table_name AS name, t.table_type AS table_type,
              c.reltuples::bigint AS row_count,
              pg_total_relation_size(c.oid) AS size_bytes
       FROM information_schema.tables t
       LEFT JOIN pg_namespace n ON n.nspname = t.table_schema
       LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = t.table_name
       WHERE t.table_schema = 'public'
       ORDER BY t.table_type ASC, t.table_name ASC`,
    );
    return res.rows.map((r) => ({
      name: String(r.name),
      type: String(r.table_type).toUpperCase().includes('VIEW') ? 'view' : 'table',
      rows: r.row_count != null && Number(r.row_count) >= 0 ? Number(r.row_count) : null,
      sizeBytes: r.size_bytes != null ? Number(r.size_bytes) : null,
    }));
  }

  async getTableStructure(
    userId: string,
    sessionId: string,
    database: string,
    table: string,
  ): Promise<{
    columns: DbColumnInfo[];
    indexes: DbIndexInfo[];
    ddl: string;
    primaryKeys: string[];
  }> {
    const session = this.get(userId, sessionId);
    const driver = await this.ensureDatabase(session, database);

    if (driver.engine === 'mongodb') {
      const col = driver.client.db(database).collection(table);
      const sample = await col.find({}).limit(50).toArray();
      const fieldTypes = new Map<string, Set<string>>();
      for (const doc of sample) {
        for (const [k, v] of Object.entries(doc)) {
          const set = fieldTypes.get(k) ?? new Set<string>();
          const t = v === null ? 'null' : Array.isArray(v) ? 'array' : v instanceof ObjectId ? 'ObjectId' : v instanceof Date ? 'Date' : typeof v;
          set.add(t);
          fieldTypes.set(k, set);
        }
      }
      if (!fieldTypes.has('_id')) fieldTypes.set('_id', new Set(['ObjectId']));
      const columns: DbColumnInfo[] = [...fieldTypes.entries()].map(([name, types]) => ({
        name,
        type: [...types].join(' | '),
        nullable: name !== '_id',
        key: name === '_id' ? 'PRI' : '',
        defaultValue: null,
        extra: '',
        comment: '',
      }));
      const rawIndexes = await col.indexes().catch(() => []);
      const indexes: DbIndexInfo[] = rawIndexes.map((ix) => ({
        name: String(ix.name ?? ''),
        columns: Object.keys((ix.key as Record<string, unknown>) ?? {}),
        unique: Boolean(ix.unique) || ix.name === '_id_',
        type: 'BTREE',
      }));
      const ddl = JSON.stringify({ collection: table, indexes: rawIndexes }, null, 2);
      return { columns, indexes, ddl, primaryKeys: ['_id'] };
    }

    if (driver.engine === 'mysql') {
      const [colRows] = await driver.client.query(
        `SHOW FULL COLUMNS FROM ${quoteMysqlId(table)} FROM ${quoteMysqlId(database)}`,
      );
      const columns: DbColumnInfo[] = (colRows as Array<Record<string, unknown>>).map((r) => ({
        name: String(r.Field),
        type: String(r.Type),
        nullable: String(r.Null).toUpperCase() === 'YES',
        key: String(r.Key || ''),
        defaultValue: r.Default == null ? null : String(r.Default),
        extra: String(r.Extra || ''),
        comment: String(r.Comment || ''),
      }));
      const primaryKeys = columns.filter((c) => c.key === 'PRI').map((c) => c.name);

      const [idxRows] = await driver.client.query(
        `SHOW INDEX FROM ${quoteMysqlId(table)} FROM ${quoteMysqlId(database)}`,
      );
      const idxMap = new Map<string, DbIndexInfo>();
      for (const r of idxRows as Array<Record<string, unknown>>) {
        const name = String(r.Key_name);
        const existing = idxMap.get(name);
        const col = String(r.Column_name);
        if (existing) {
          existing.columns.push(col);
        } else {
          idxMap.set(name, {
            name,
            columns: [col],
            unique: Number(r.Non_unique) === 0,
            type: String(r.Index_type || ''),
          });
        }
      }

      let ddl = '';
      try {
        const [ddlRows] = await driver.client.query(
          `SHOW CREATE TABLE ${quoteMysqlId(database)}.${quoteMysqlId(table)}`,
        );
        const row = (ddlRows as Array<Record<string, unknown>>)[0];
        ddl = String(row?.['Create Table'] ?? row?.['Create View'] ?? '');
      } catch {
        ddl = '';
      }

      return { columns, indexes: [...idxMap.values()], ddl, primaryKeys };
    }

    const colRes = await driver.client.query(
      `SELECT a.attname AS name,
              pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
              NOT a.attnotnull AS nullable,
              pg_get_expr(d.adbin, d.adrelid) AS default_value,
              col_description(c.oid, a.attnum) AS comment
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped
       ORDER BY a.attnum ASC`,
      [table],
    );

    const pkRes = await driver.client.query(
      `SELECT a.attname AS name
       FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
       JOIN pg_class c ON c.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = $1 AND i.indisprimary`,
      [table],
    );
    const pkSet = new Set(pkRes.rows.map((r) => String(r.name)));

    const columns: DbColumnInfo[] = colRes.rows.map((r) => ({
      name: String(r.name),
      type: String(r.type),
      nullable: Boolean(r.nullable),
      key: pkSet.has(String(r.name)) ? 'PRI' : '',
      defaultValue: r.default_value == null ? null : String(r.default_value),
      extra: '',
      comment: r.comment ? String(r.comment) : '',
    }));

    const idxRes = await driver.client.query(
      `SELECT idx.relname AS name, ix.indisunique AS is_unique, am.amname AS type,
              ARRAY(
                SELECT a.attname
                FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = k.attnum
                ORDER BY k.ord
              ) AS columns
       FROM pg_index ix
       JOIN pg_class tbl ON tbl.oid = ix.indrelid
       JOIN pg_class idx ON idx.oid = ix.indexrelid
       JOIN pg_namespace n ON n.oid = tbl.relnamespace
       JOIN pg_am am ON am.oid = idx.relam
       WHERE n.nspname = 'public' AND tbl.relname = $1`,
      [table],
    );
    const indexes: DbIndexInfo[] = idxRes.rows.map((r) => ({
      name: String(r.name),
      columns: Array.isArray(r.columns) ? r.columns.map(String) : [],
      unique: Boolean(r.is_unique),
      type: String(r.type || ''),
    }));

    const ddlCols = columns.map(
      (c) => `  ${quotePgId(c.name)} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.defaultValue ? ` DEFAULT ${c.defaultValue}` : ''}`,
    );
    if (pkSet.size > 0) {
      ddlCols.push(`  PRIMARY KEY (${[...pkSet].map(quotePgId).join(', ')})`);
    }
    const ddl = `CREATE TABLE ${quotePgId(table)} (\n${ddlCols.join(',\n')}\n);`;

    return { columns, indexes, ddl, primaryKeys: [...pkSet] };
  }

  async getTableData(
    userId: string,
    sessionId: string,
    database: string,
    table: string,
    opts: { page: number; pageSize: number; orderBy?: string; orderDir?: 'asc' | 'desc'; where?: string },
  ): Promise<DbDataResult> {
    const session = this.get(userId, sessionId);
    const driver = await this.ensureDatabase(session, database);
    if (driver.engine === 'mongodb') {
      const col = driver.client.db(database).collection(table);
      const page = Math.max(1, Math.floor(opts.page || 1));
      const pageSize = Math.max(1, Math.min(500, Math.floor(opts.pageSize || 100)));
      const skip = (page - 1) * pageSize;
      let filter: Document = {};
      if (opts.where?.trim()) {
        try {
          const parsed = JSON.parse(opts.where.trim()) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('MongoDB filter must be a JSON object');
          }
          filter = parsed as Document;
        } catch (err) {
          throw new Error(err instanceof Error ? err.message : 'Invalid JSON filter');
        }
      }
      const total = await col.countDocuments(filter);
      const cursor = col.find(filter);
      if (opts.orderBy) {
        cursor.sort({ [opts.orderBy]: opts.orderDir === 'desc' ? -1 : 1 });
      }
      const docs = await cursor.skip(skip).limit(pageSize).toArray();
      const rows = normalizeRows(docs as Record<string, unknown>[]);
      const colSet = new Set<string>(['_id']);
      for (const r of rows) {
        for (const k of Object.keys(r)) colSet.add(k);
      }
      return {
        columns: [...colSet],
        primaryKeys: ['_id'],
        rows,
        total,
        page,
        pageSize,
      };
    }

    const structure = await this.getTableStructure(userId, sessionId, database, table);
    const columns = structure.columns.map((c) => c.name);
    const page = Math.max(1, Math.floor(opts.page || 1));
    const pageSize = Math.max(1, Math.min(500, Math.floor(opts.pageSize || 100)));
    const offset = (page - 1) * pageSize;

    const validOrderCol = opts.orderBy && columns.includes(opts.orderBy) ? opts.orderBy : '';
    const orderDir = opts.orderDir === 'desc' ? 'DESC' : 'ASC';
    const whereClause = opts.where?.trim() ? `WHERE ${opts.where.trim()}` : '';

    if (driver.engine === 'mysql') {
      const tbl = `${quoteMysqlId(database)}.${quoteMysqlId(table)}`;
      const orderSql = validOrderCol ? `ORDER BY ${quoteMysqlId(validOrderCol)} ${orderDir}` : '';
      const [countRows] = await driver.client.query(`SELECT COUNT(*) AS total FROM ${tbl} ${whereClause}`);
      const total = Number((countRows as Array<{ total?: number }>)[0]?.total ?? 0);
      const [rows] = await driver.client.query(
        `SELECT * FROM ${tbl} ${whereClause} ${orderSql} LIMIT ? OFFSET ?`,
        [pageSize, offset],
      );
      return {
        columns,
        primaryKeys: structure.primaryKeys,
        rows: normalizeRows(rows as Record<string, unknown>[]),
        total,
        page,
        pageSize,
      };
    }

    const tbl = `${quotePgId('public')}.${quotePgId(table)}`;
    const orderSql = validOrderCol ? `ORDER BY ${quotePgId(validOrderCol)} ${orderDir}` : '';
    const countRes = await driver.client.query(`SELECT COUNT(*)::bigint AS total FROM ${tbl} ${whereClause}`);
    const total = Number((countRes.rows[0] as { total?: string | number } | undefined)?.total ?? 0);
    const dataRes = await driver.client.query(
      `SELECT * FROM ${tbl} ${whereClause} ${orderSql} LIMIT $1 OFFSET $2`,
      [pageSize, offset],
    );
    return {
      columns,
      primaryKeys: structure.primaryKeys,
      rows: normalizeRows(dataRes.rows as Record<string, unknown>[]),
      total,
      page,
      pageSize,
    };
  }

  async insertRow(
    userId: string,
    sessionId: string,
    database: string,
    table: string,
    values: Record<string, unknown>,
  ): Promise<void> {
    const session = this.get(userId, sessionId);
    const driver = await this.ensureDatabase(session, database);
    const entries = Object.entries(values);
    if (driver.engine === 'mongodb') {
      const doc: Document = {};
      for (const [k, v] of entries) {
        doc[k] = k === '_id' && typeof v === 'string' && /^[0-9a-fA-F]{24}$/.test(v) ? new ObjectId(v) : parseMongoInputValue(v);
      }
      await driver.client.db(database).collection(table).insertOne(doc);
      return;
    }
    if (entries.length === 0) throw new Error('No column values provided');

    if (driver.engine === 'mysql') {
      const cols = entries.map(([k]) => quoteMysqlId(k)).join(', ');
      const placeholders = entries.map(() => '?').join(', ');
      await driver.client.query(
        `INSERT INTO ${quoteMysqlId(database)}.${quoteMysqlId(table)} (${cols}) VALUES (${placeholders})`,
        entries.map(([, v]) => v),
      );
      return;
    }

    const cols = entries.map(([k]) => quotePgId(k)).join(', ');
    const placeholders = entries.map((_, i) => `$${i + 1}`).join(', ');
    await driver.client.query(
      `INSERT INTO ${quotePgId('public')}.${quotePgId(table)} (${cols}) VALUES (${placeholders})`,
      entries.map(([, v]) => v),
    );
  }

  async updateRow(
    userId: string,
    sessionId: string,
    database: string,
    table: string,
    primaryKeyValues: Record<string, unknown>,
    changes: Record<string, unknown>,
  ): Promise<void> {
    const session = this.get(userId, sessionId);
    const driver = await this.ensureDatabase(session, database);
    const changeEntries = Object.entries(changes);
    const pkEntries = Object.entries(primaryKeyValues);
    if (changeEntries.length === 0) return;
    if (pkEntries.length === 0) throw new Error('Primary key is required to update a row');
    if (driver.engine === 'mongodb') {
      const $set: Document = {};
      for (const [k, v] of changeEntries) {
        if (k !== '_id') $set[k] = parseMongoInputValue(v);
      }
      if (Object.keys($set).length === 0) return;
      await driver.client.db(database).collection(table).updateOne(toMongoIdFilter(primaryKeyValues._id), { $set });
      return;
    }

    if (driver.engine === 'mysql') {
      const setSql = changeEntries.map(([k]) => `${quoteMysqlId(k)} = ?`).join(', ');
      const whereSql = pkEntries.map(([k]) => `${quoteMysqlId(k)} = ?`).join(' AND ');
      await driver.client.query(
        `UPDATE ${quoteMysqlId(database)}.${quoteMysqlId(table)} SET ${setSql} WHERE ${whereSql} LIMIT 1`,
        [...changeEntries.map(([, v]) => v), ...pkEntries.map(([, v]) => v)],
      );
      return;
    }

    let idx = 1;
    const setSql = changeEntries.map(([k]) => `${quotePgId(k)} = $${idx++}`).join(', ');
    const whereSql = pkEntries.map(([k]) => `${quotePgId(k)} = $${idx++}`).join(' AND ');
    await driver.client.query(
      `UPDATE ${quotePgId('public')}.${quotePgId(table)} SET ${setSql} WHERE ${whereSql}`,
      [...changeEntries.map(([, v]) => v), ...pkEntries.map(([, v]) => v)],
    );
  }

  async deleteRow(
    userId: string,
    sessionId: string,
    database: string,
    table: string,
    primaryKeyValues: Record<string, unknown>,
  ): Promise<void> {
    const session = this.get(userId, sessionId);
    const driver = await this.ensureDatabase(session, database);
    const pkEntries = Object.entries(primaryKeyValues);
    if (pkEntries.length === 0) throw new Error('Primary key is required to delete a row');
    if (driver.engine === 'mongodb') {
      await driver.client.db(database).collection(table).deleteOne(toMongoIdFilter(primaryKeyValues._id));
      return;
    }

    if (driver.engine === 'mysql') {
      const whereSql = pkEntries.map(([k]) => `${quoteMysqlId(k)} = ?`).join(' AND ');
      await driver.client.query(
        `DELETE FROM ${quoteMysqlId(database)}.${quoteMysqlId(table)} WHERE ${whereSql} LIMIT 1`,
        pkEntries.map(([, v]) => v),
      );
      return;
    }

    const whereSql = pkEntries.map(([k], i) => `${quotePgId(k)} = $${i + 1}`).join(' AND ');
    await driver.client.query(
      `DELETE FROM ${quotePgId('public')}.${quotePgId(table)} WHERE ${whereSql}`,
      pkEntries.map(([, v]) => v),
    );
  }

  async runQuery(
    userId: string,
    sessionId: string,
    database: string,
    sql: string,
  ): Promise<DbQueryResult> {
    const session = this.get(userId, sessionId);
    const driver = await this.ensureDatabase(session, database);
    const started = Date.now();

    if (driver.engine === 'mongodb') {
      let parsed: Record<string, unknown>;
      try {
        const raw = JSON.parse(sql) as unknown;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('MongoDB query must be a JSON object');
        }
        parsed = raw as Record<string, unknown>;
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : 'Invalid JSON query');
      }
      const targetDb = driver.client.db(database || 'admin');
      if (typeof parsed.collection === 'string' && parsed.collection) {
        const col = targetDb.collection(parsed.collection);
        const docs = Array.isArray(parsed.aggregate)
          ? await col.aggregate(parsed.aggregate as Document[]).toArray()
          : await col
              .find((parsed.filter && typeof parsed.filter === 'object' ? parsed.filter : {}) as Document)
              .sort((parsed.sort && typeof parsed.sort === 'object' ? parsed.sort : {}) as Record<string, 1 | -1>)
              .limit(typeof parsed.limit === 'number' && parsed.limit > 0 ? Math.min(500, parsed.limit) : 100)
              .toArray();
        const rows = normalizeRows(docs as Record<string, unknown>[]);
        const colSet = new Set<string>();
        for (const r of rows) for (const k of Object.keys(r)) colSet.add(k);
        return {
          columns: [...colSet],
          rows,
          rowCount: rows.length,
          affectedRows: null,
          durationMs: Date.now() - started,
        };
      }
      const res = await targetDb.command(parsed as Document);
      const rows = normalizeRows([res as Record<string, unknown>]);
      return {
        columns: Object.keys(rows[0] ?? {}),
        rows,
        rowCount: 1,
        affectedRows: null,
        durationMs: Date.now() - started,
      };
    }

    if (driver.engine === 'mysql') {
      const [result, fields] = await driver.client.query(sql);
      const durationMs = Date.now() - started;
      if (Array.isArray(result)) {
        const rows = normalizeRows(result as Record<string, unknown>[]);
        const columns =
          Array.isArray(fields) && fields.length > 0
            ? fields.map((f) => f.name)
            : rows[0]
              ? Object.keys(rows[0])
              : [];
        return {
          columns,
          rows,
          rowCount: rows.length,
          affectedRows: null,
          durationMs,
        };
      }
      const okPacket = result as mysql.ResultSetHeader;
      return {
        columns: [],
        rows: [],
        rowCount: 0,
        affectedRows: okPacket.affectedRows ?? 0,
        durationMs,
        message: `Query OK, ${okPacket.affectedRows ?? 0} row(s) affected`,
      };
    }

    const res = await driver.client.query(sql);
    const durationMs = Date.now() - started;
    if (res.fields && res.fields.length > 0) {
      const columns = res.fields.map((f) => f.name);
      const rows = normalizeRows(res.rows as Record<string, unknown>[]);
      return {
        columns,
        rows,
        rowCount: rows.length,
        affectedRows: null,
        durationMs,
      };
    }
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      affectedRows: res.rowCount ?? 0,
      durationMs,
      message: `${res.command || 'Query'} OK, ${res.rowCount ?? 0} row(s) affected`,
    };
  }

  stopAll(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const s of this.sessions.values()) {
      void s.driver.close();
    }
    this.sessions.clear();
  }
}

export const dbSessionManager = new DbSessionManager();
