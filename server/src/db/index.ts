import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { config } from '../config.js';

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;

  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const db = new Database(config.dbPath);

  // Full-database encryption via SQLCipher
  db.pragma(`cipher = 'sqlcipher'`);
  db.pragma(`key = "x'${config.dbEncryptionKey}'"`);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  // Verify DB is readable with this key
  db.prepare('SELECT count(*) as cnt FROM sqlite_master').get();

  runMigrations(db);

  dbInstance = db;
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      is_active INTEGER NOT NULL DEFAULT 1,
      allow_chat INTEGER NOT NULL DEFAULT 1,
      allow_chat_rest INTEGER NOT NULL DEFAULT 0,
      allow_rest INTEGER NOT NULL DEFAULT 0,
      allow_db INTEGER NOT NULL DEFAULT 0,
      allow_ssh INTEGER NOT NULL DEFAULT 0,
      auto_compact_enabled INTEGER NOT NULL DEFAULT 1,
      auto_compact_threshold INTEGER NOT NULL DEFAULT 85,
      orchestration_pref_json TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      ip_address TEXT,
      user_agent TEXT,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      default_model TEXT NOT NULL DEFAULT 'default',
      verify_command TEXT NOT NULL DEFAULT '',
      auto_verify INTEGER NOT NULL DEFAULT 0,
      last_opened_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_project_access (
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, project_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_user_project_access_user ON user_project_access(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_project_access_project ON user_project_access(project_id);

    CREATE TABLE IF NOT EXISTS user_allowed_paths (
      user_id TEXT NOT NULL,
      folder_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, folder_path),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_user_allowed_paths_user ON user_allowed_paths(user_id);

    CREATE TABLE IF NOT EXISTS agy_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agy_project_profiles (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agy_routing_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      fallback TEXT NOT NULL CHECK (fallback IN ('user', 'workspace'))
    );

    CREATE TABLE IF NOT EXISTS cli_runtime_identities (
      provider TEXT PRIMARY KEY CHECK (provider IN ('agy', 'codex')),
      run_as TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'acp',
      status TEXT NOT NULL DEFAULT 'idle',
      acp_session_id TEXT,
      local_model_id TEXT,
      external_model_id TEXT,
      model_id TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS codex_sessions (
      session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id) ON DELETE CASCADE,
      account_key TEXT NOT NULL,
      thread_id TEXT,
      model_id TEXT
    );

    CREATE TABLE IF NOT EXISTS opencode_sessions (
      agent_session_id TEXT NOT NULL,
      worker_key TEXT NOT NULL,
      opencode_session_id TEXT NOT NULL,
      model_id TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (agent_session_id, worker_key),
      FOREIGN KEY (agent_session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS codex_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      is_default INTEGER NOT NULL DEFAULT 0,
      account_key TEXT,
      identity TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS codex_one_default ON codex_profiles(is_default) WHERE is_default = 1;
    CREATE TABLE IF NOT EXISTS codex_grants (
      profile_id TEXT NOT NULL REFERENCES codex_profiles(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(profile_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY,
      agent_session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (agent_session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_agent_messages_session ON agent_messages(agent_session_id, created_at);

    CREATE TABLE IF NOT EXISTS encrypted_secrets (
      id TEXT PRIMARY KEY,
      key_name TEXT NOT NULL UNIQUE,
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      ip_address TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_action_created ON audit_logs(action, created_at DESC);

    CREATE TABLE IF NOT EXISTS workspace_skills (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ssh_servers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      connection_type TEXT NOT NULL DEFAULT 'direct' CHECK (connection_type IN ('direct', 'cloudflare')),
      host TEXT NOT NULL DEFAULT '',
      port INTEGER NOT NULL DEFAULT 22,
      cf_hostname TEXT NOT NULL DEFAULT '',
      ssh_user TEXT NOT NULL DEFAULT 'root',
      auth_method TEXT NOT NULL DEFAULT 'key' CHECK (auth_method IN ('key', 'password')),
      password_enc TEXT,
      password_iv TEXT,
      password_tag TEXT,
      private_key_enc TEXT,
      private_key_iv TEXT,
      private_key_tag TEXT,
      passphrase_enc TEXT,
      passphrase_iv TEXT,
      passphrase_tag TEXT,
      color_token TEXT NOT NULL DEFAULT 'c1',
      tags_json TEXT NOT NULL DEFAULT '[]',
      description TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_ssh_servers_user ON ssh_servers(user_id);

    CREATE TABLE IF NOT EXISTS db_connections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'mysql' CHECK (engine IN ('mysql', 'postgres', 'mongodb')),
      connection_type TEXT NOT NULL DEFAULT 'direct' CHECK (connection_type IN ('direct', 'cloudflare', 'ssh_tunnel')),
      host TEXT NOT NULL DEFAULT '127.0.0.1',
      port INTEGER NOT NULL DEFAULT 3306,
      cf_hostname TEXT NOT NULL DEFAULT '',
      ssh_server_id TEXT,
      db_user TEXT NOT NULL DEFAULT 'root',
      password_enc TEXT,
      password_iv TEXT,
      password_tag TEXT,
      default_database TEXT NOT NULL DEFAULT '',
      use_ssl INTEGER NOT NULL DEFAULT 0,
      color_token TEXT NOT NULL DEFAULT 'c3',
      tags_json TEXT NOT NULL DEFAULT '[]',
      description TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (ssh_server_id) REFERENCES ssh_servers(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_db_connections_user ON db_connections(user_id);

    CREATE TABLE IF NOT EXISTS rest_collections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      parent_id TEXT,
      name TEXT NOT NULL,
      color_token TEXT NOT NULL DEFAULT 'c7',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_rest_collections_user ON rest_collections(user_id);

    CREATE TABLE IF NOT EXISTS rest_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      collection_id TEXT,
      name TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT 'GET',
      url TEXT NOT NULL DEFAULT '',
      params_json TEXT NOT NULL DEFAULT '[]',
      headers_json TEXT NOT NULL DEFAULT '[]',
      auth_json TEXT NOT NULL DEFAULT '{"type":"none"}',
      body_type TEXT NOT NULL DEFAULT 'none',
      body_content TEXT NOT NULL DEFAULT '',
      pre_script TEXT NOT NULL DEFAULT '',
      post_script TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (collection_id) REFERENCES rest_collections(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rest_requests_user ON rest_requests(user_id);

    CREATE TABLE IF NOT EXISTS rest_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      method TEXT NOT NULL,
      url TEXT NOT NULL,
      status INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      request_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_rest_history_user_created ON rest_history(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS rest_environments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      variables_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_rest_environments_user ON rest_environments(user_id);

    CREATE TABLE IF NOT EXISTS rest_device_state (
      user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      active_env_id TEXT NOT NULL DEFAULT '',
      active_tab_id TEXT NOT NULL DEFAULT 'home',
      tabs_enc TEXT NOT NULL DEFAULT '',
      env_tabs_enc TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, device_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS external_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      preset TEXT NOT NULL DEFAULT 'custom',
      api_format TEXT NOT NULL CHECK (api_format IN ('openai-compatible', 'anthropic-messages')),
      base_url TEXT NOT NULL,
      api_key_enc TEXT NOT NULL DEFAULT '',
      models_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS toolcall_redaction_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      scope TEXT NOT NULL CHECK (scope IN ('git_config', 'env_file', 'private_key', 'db_uri', 'custom')),
      path_pattern TEXT NOT NULL DEFAULT '',
      value_pattern TEXT NOT NULL DEFAULT '',
      replacement TEXT NOT NULL DEFAULT '***',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS toolcall_provider_blocked_paths (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      path_pattern TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(provider_id, path_pattern)
    );
    CREATE INDEX IF NOT EXISTS idx_toolcall_provider_blocked_paths_provider
      ON toolcall_provider_blocked_paths(provider_id);

    CREATE TABLE IF NOT EXISTS toolcall_rule_hits (
      rule_type TEXT NOT NULL CHECK (rule_type IN ('redaction', 'blocked_path')),
      rule_id TEXT NOT NULL,
      provider_label TEXT NOT NULL,
      hit_count INTEGER NOT NULL DEFAULT 0,
      last_hit_at INTEGER NOT NULL,
      PRIMARY KEY (rule_type, rule_id, provider_label)
    );

    CREATE TABLE IF NOT EXISTS session_checkpoints (
      id TEXT PRIMARY KEY,
      agent_session_id TEXT NOT NULL,
      turn_index INTEGER NOT NULL,
      message_id TEXT NOT NULL,
      user_prompt_preview TEXT NOT NULL DEFAULT '',
      git_head_sha TEXT,
      git_status_json TEXT,
      snapshot_json TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (agent_session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_session_checkpoints_session
      ON session_checkpoints(agent_session_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS terminal_command_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      command TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_terminal_history_user_scope
      ON terminal_command_history(user_id, scope_key, id DESC);
  `);

  // Keep the original account key and CODEX_HOME so existing threads still resume.
  db.transaction(() => {
    const dbConnTable = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='db_connections'").get() as { sql?: string } | undefined;
    if (dbConnTable?.sql && !dbConnTable.sql.includes("'mongodb'")) {
      db.exec(`
        CREATE TABLE db_connections_next (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          engine TEXT NOT NULL DEFAULT 'mysql' CHECK (engine IN ('mysql', 'postgres', 'mongodb')),
          connection_type TEXT NOT NULL DEFAULT 'direct' CHECK (connection_type IN ('direct', 'cloudflare', 'ssh_tunnel')),
          host TEXT NOT NULL DEFAULT '127.0.0.1',
          port INTEGER NOT NULL DEFAULT 3306,
          cf_hostname TEXT NOT NULL DEFAULT '',
          ssh_server_id TEXT,
          db_user TEXT NOT NULL DEFAULT 'root',
          password_enc TEXT,
          password_iv TEXT,
          password_tag TEXT,
          default_database TEXT NOT NULL DEFAULT '',
          use_ssl INTEGER NOT NULL DEFAULT 0,
          color_token TEXT NOT NULL DEFAULT 'c3',
          tags_json TEXT NOT NULL DEFAULT '[]',
          description TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (ssh_server_id) REFERENCES ssh_servers(id) ON DELETE SET NULL
        );
        INSERT INTO db_connections_next SELECT * FROM db_connections;
        DROP TABLE db_connections;
        ALTER TABLE db_connections_next RENAME TO db_connections;
        CREATE INDEX IF NOT EXISTS idx_db_connections_user ON db_connections(user_id);
      `);
    }
    const redactionTable = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='toolcall_redaction_rules'").get() as { sql?: string } | undefined;
    if (redactionTable?.sql && !redactionTable.sql.includes("'db_uri'")) {
      db.exec(`
        CREATE TABLE toolcall_redaction_rules_next (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          scope TEXT NOT NULL CHECK (scope IN ('git_config', 'env_file', 'private_key', 'db_uri', 'custom')),
          path_pattern TEXT NOT NULL DEFAULT '',
          value_pattern TEXT NOT NULL DEFAULT '',
          replacement TEXT NOT NULL DEFAULT '***',
          enabled INTEGER NOT NULL DEFAULT 1,
          is_builtin INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO toolcall_redaction_rules_next SELECT * FROM toolcall_redaction_rules;
        DROP TABLE toolcall_redaction_rules;
        ALTER TABLE toolcall_redaction_rules_next RENAME TO toolcall_redaction_rules;
      `);
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_profile'").get()) {
      db.exec(`INSERT INTO codex_profiles(id, name, is_default, account_key, identity)
               SELECT 'default', 'Original', 1, account_key, identity FROM codex_profile WHERE id = 1;
               DROP TABLE codex_profile;`);
    }
    db.exec("INSERT OR IGNORE INTO codex_profiles(id, name, is_default) VALUES ('default', 'Original', 1)");
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('codex_sessions') WHERE name='profile_id'`).get()) {
      db.exec("ALTER TABLE codex_sessions ADD COLUMN profile_id TEXT NOT NULL DEFAULT 'default'");
    }
  })();

  const agentSessionCols = db.prepare('PRAGMA table_info(agent_sessions)').all() as Array<{ name: string }>;
  if (!agentSessionCols.some((c) => c.name === 'local_model_id')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN local_model_id TEXT');
  }
  if (!agentSessionCols.some((c) => c.name === 'external_model_id')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN external_model_id TEXT');
  }
  if (!agentSessionCols.some((c) => c.name === 'model_id')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN model_id TEXT');
  }
  if (!agentSessionCols.some((c) => c.name === 'input_tokens')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN input_tokens INTEGER NOT NULL DEFAULT 0');
  }
  if (!agentSessionCols.some((c) => c.name === 'output_tokens')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0');
  }
  if (!agentSessionCols.some((c) => c.name === 'compacted_summary')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN compacted_summary TEXT');
  }
  if (!agentSessionCols.some((c) => c.name === 'compacted_at')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN compacted_at INTEGER');
  }
  if (!agentSessionCols.some((c) => c.name === 'last_context_tokens')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN last_context_tokens INTEGER NOT NULL DEFAULT 0');
  }

  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'agy_profile_id')) {
    db.exec('ALTER TABLE users ADD COLUMN agy_profile_id TEXT');
  }
  if (!userCols.some((c) => c.name === 'default_model_json')) {
    db.exec('ALTER TABLE users ADD COLUMN default_model_json TEXT');
  }
  const auditCols = db.prepare('PRAGMA table_info(audit_logs)').all() as Array<{ name: string }>;
  for (const [column, type] of Object.entries({ actor: 'TEXT', method: 'TEXT', route: 'TEXT', status_code: 'INTEGER', duration_ms: 'INTEGER' })) {
    if (!auditCols.some(c => c.name === column)) db.exec(`ALTER TABLE audit_logs ADD COLUMN ${column} ${type}`);
  }
  if (!auditCols.some(c => c.name === 'actor')) {
    db.exec('UPDATE audit_logs SET actor = (SELECT username FROM users WHERE users.id = audit_logs.user_id)');
  }
  if (!userCols.some((c) => c.name === 'allow_chat')) {
    db.exec('ALTER TABLE users ADD COLUMN allow_chat INTEGER NOT NULL DEFAULT 1');
  }
  if (!userCols.some((c) => c.name === 'allow_chat_rest')) {
    db.exec('ALTER TABLE users ADD COLUMN allow_chat_rest INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.some((c) => c.name === 'allow_rest')) {
    db.exec('ALTER TABLE users ADD COLUMN allow_rest INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.some((c) => c.name === 'allow_db')) {
    db.exec('ALTER TABLE users ADD COLUMN allow_db INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.some((c) => c.name === 'allow_ssh')) {
    db.exec('ALTER TABLE users ADD COLUMN allow_ssh INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.some((c) => c.name === 'auto_compact_enabled')) {
    db.exec('ALTER TABLE users ADD COLUMN auto_compact_enabled INTEGER NOT NULL DEFAULT 1');
  }
  if (!userCols.some((c) => c.name === 'auto_compact_threshold')) {
    db.exec('ALTER TABLE users ADD COLUMN auto_compact_threshold INTEGER NOT NULL DEFAULT 85');
  }
  if (!userCols.some((c) => c.name === 'orchestration_pref_json')) {
    db.exec('ALTER TABLE users ADD COLUMN orchestration_pref_json TEXT');
  }

  const projectCols = db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>;
  if (!projectCols.some((c) => c.name === 'verify_command')) {
    db.exec("ALTER TABLE projects ADD COLUMN verify_command TEXT NOT NULL DEFAULT ''");
  }
  if (!projectCols.some((c) => c.name === 'auto_verify')) {
    db.exec('ALTER TABLE projects ADD COLUMN auto_verify INTEGER NOT NULL DEFAULT 0');
  }

  const restColCols = db.prepare('PRAGMA table_info(rest_collections)').all() as Array<{ name: string }>;
  if (!restColCols.some((c) => c.name === 'parent_id')) {
    db.exec('ALTER TABLE rest_collections ADD COLUMN parent_id TEXT');
  }

  const restReqCols = db.prepare('PRAGMA table_info(rest_requests)').all() as Array<{ name: string }>;
  if (!restReqCols.some((c) => c.name === 'pre_script')) {
    db.exec("ALTER TABLE rest_requests ADD COLUMN pre_script TEXT NOT NULL DEFAULT ''");
  }
  if (!restReqCols.some((c) => c.name === 'post_script')) {
    db.exec("ALTER TABLE rest_requests ADD COLUMN post_script TEXT NOT NULL DEFAULT ''");
  }
}

export function recordSessionUsage(
  sessionId: string,
  opts: {
    modelId?: string | null;
    addInputTokens?: number;
    addOutputTokens?: number;
    setTotalInputTokens?: number;
    setTotalOutputTokens?: number;
  },
): void {
  const sets: string[] = [];
  const params: unknown[] = [];

  if (typeof opts.modelId === 'string' && opts.modelId.trim()) {
    sets.push('model_id = ?');
    params.push(opts.modelId.trim().slice(0, 160));
  }

  const totalIn = typeof opts.setTotalInputTokens === 'number' && Number.isFinite(opts.setTotalInputTokens) && opts.setTotalInputTokens > 0
    ? Math.floor(opts.setTotalInputTokens)
    : 0;
  const totalOut = typeof opts.setTotalOutputTokens === 'number' && Number.isFinite(opts.setTotalOutputTokens) && opts.setTotalOutputTokens > 0
    ? Math.floor(opts.setTotalOutputTokens)
    : 0;

  if (totalIn > 0) {
    sets.push('input_tokens = MAX(input_tokens, ?)');
    params.push(totalIn);
  } else if (typeof opts.addInputTokens === 'number' && Number.isFinite(opts.addInputTokens) && opts.addInputTokens > 0) {
    const addedIn = Math.floor(opts.addInputTokens);
    sets.push('input_tokens = input_tokens + ?');
    params.push(addedIn);
    sets.push('last_context_tokens = ?');
    params.push(addedIn);
  }

  if (totalOut > 0) {
    sets.push('output_tokens = MAX(output_tokens, ?)');
    params.push(totalOut);
  } else if (typeof opts.addOutputTokens === 'number' && Number.isFinite(opts.addOutputTokens) && opts.addOutputTokens > 0) {
    sets.push('output_tokens = output_tokens + ?');
    params.push(Math.floor(opts.addOutputTokens));
  }

  if (!sets.length) return;
  params.push(sessionId);
  getDb().prepare(`UPDATE agent_sessions SET ${sets.join(', ')} WHERE id = ?`).run(...params);
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
