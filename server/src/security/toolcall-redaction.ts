import crypto from 'node:crypto';
import { getDb } from '../db/index.js';

export type RedactionScope = 'git_config' | 'env_file' | 'private_key' | 'db_uri' | 'custom';

export interface RuleProviderHit {
  provider: string;
  count: number;
  lastHitAt: number;
}

export interface ToolcallRedactionRule {
  id: string;
  name: string;
  scope: RedactionScope;
  pathPattern: string;
  valuePattern: string;
  replacement: string;
  enabled: boolean;
  isBuiltin: boolean;
  createdAt: number;
  updatedAt: number;
}

type RuleRow = {
  id: string;
  name: string;
  scope: RedactionScope;
  path_pattern: string;
  value_pattern: string;
  replacement: string;
  enabled: number;
  is_builtin: number;
  created_at: number;
  updated_at: number;
};

let cachedRules: ToolcallRedactionRule[] | null = null;

export function invalidateRedactionCache(): void {
  cachedRules = null;
}

export function recordToolcallRuleHit(
  ruleType: 'redaction' | 'blocked_path',
  ruleId: string,
  providerLabel?: string,
): void {
  try {
    const label = (providerLabel?.trim() || 'System').slice(0, 80);
    const now = Date.now();
    getDb()
      .prepare(`
        INSERT INTO toolcall_rule_hits (rule_type, rule_id, provider_label, hit_count, last_hit_at)
        VALUES (?, ?, ?, 1, ?)
        ON CONFLICT(rule_type, rule_id, provider_label) DO UPDATE SET
          hit_count = hit_count + 1,
          last_hit_at = excluded.last_hit_at
      `)
      .run(ruleType, ruleId, label, now);
  } catch {
    // Telemetry must never break tool execution
  }
}

export function listToolcallRuleHits(
  ruleType: 'redaction' | 'blocked_path',
): Record<string, RuleProviderHit[]> {
  const rows = getDb()
    .prepare(
      'SELECT rule_id, provider_label, hit_count, last_hit_at FROM toolcall_rule_hits WHERE rule_type = ? ORDER BY hit_count DESC, last_hit_at DESC',
    )
    .all(ruleType) as Array<{ rule_id: string; provider_label: string; hit_count: number; last_hit_at: number }>;
  const grouped: Record<string, RuleProviderHit[]> = {};
  for (const row of rows) {
    if (!grouped[row.rule_id]) grouped[row.rule_id] = [];
    grouped[row.rule_id].push({
      provider: row.provider_label,
      count: row.hit_count,
      lastHitAt: row.last_hit_at,
    });
  }
  return grouped;
}

function mapRow(row: RuleRow): ToolcallRedactionRule {
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    pathPattern: row.path_pattern,
    valuePattern: row.value_pattern,
    replacement: row.replacement,
    enabled: row.enabled !== 0,
    isBuiltin: row.is_builtin !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function ensureBuiltins(): void {
  const db = getDb();
  const now = Date.now();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO toolcall_redaction_rules
      (id, name, scope, path_pattern, value_pattern, replacement, enabled, is_builtin, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
  `);
  insert.run('builtin-git-config', 'Git config tokens & credentials', 'git_config', '**/.git/config, **/.gitconfig, **/.git-credentials', '', '***', now, now);
  insert.run('builtin-env-file', 'Environment files (.env)', 'env_file', '**/.env, **/.env.*, **/*.env, **/*.env.*', '', '***', now + 1, now + 1);
  // Upgrade older default pattern so suffix files like `deploy/env/orchestrator.env` are also masked.
  db.prepare(
    "UPDATE toolcall_redaction_rules SET path_pattern = '**/.env, **/.env.*, **/*.env, **/*.env.*', updated_at = ? WHERE id = 'builtin-env-file' AND path_pattern = '**/.env, **/.env.*'",
  ).run(now);
  insert.run('builtin-private-key', 'Private keys & SSH keys', 'private_key', '**/*.pem, **/*.key, **/*.p12, **/.ssh/id_*, **/.ssh/*_key', '', '***', now + 2, now + 2);
  insert.run('builtin-db-uri', 'Database & cache connection strings', 'db_uri', '', '', '***', now + 3, now + 3);
}

export function listRedactionRules(): ToolcallRedactionRule[] {
  if (cachedRules) return cachedRules;
  ensureBuiltins();
  const rows = getDb()
    .prepare('SELECT * FROM toolcall_redaction_rules ORDER BY is_builtin DESC, created_at ASC')
    .all() as RuleRow[];
  cachedRules = rows.map(mapRow);
  return cachedRules;
}

export interface RedactionRuleInput {
  name?: string;
  scope?: RedactionScope;
  pathPattern?: string;
  valuePattern?: string;
  replacement?: string;
  enabled?: boolean;
}

function validateRuleInput(input: RedactionRuleInput, existing?: ToolcallRedactionRule) {
  const name = (input.name ?? existing?.name ?? '').trim();
  if (!name || name.length > 120) throw new Error('Rule name must be 1–120 characters.');
  const scope = input.scope ?? existing?.scope ?? 'custom';
  if (scope !== 'git_config' && scope !== 'env_file' && scope !== 'private_key' && scope !== 'db_uri' && scope !== 'custom') {
    throw new Error('Invalid rule scope.');
  }
  const pathPattern = (input.pathPattern ?? existing?.pathPattern ?? '').trim();
  if (pathPattern.length > 500) throw new Error('Path pattern is too long.');
  const valuePattern = (input.valuePattern ?? existing?.valuePattern ?? '').trim();
  if (valuePattern.length > 200) throw new Error('Regex pattern is too long.');
  if (scope === 'custom') {
    if (!valuePattern) throw new Error('Regex pattern is required for custom rules.');
    try {
      new RegExp(valuePattern, 'gm');
    } catch {
      throw new Error('Invalid regex pattern.');
    }
  }
  const replacement = (input.replacement ?? existing?.replacement ?? '***').trim() || '***';
  if (replacement.length > 64) throw new Error('Replacement is too long.');
  const enabled = input.enabled ?? existing?.enabled ?? true;
  return { name, scope, pathPattern, valuePattern, replacement, enabled };
}

export function createRedactionRule(input: RedactionRuleInput): ToolcallRedactionRule {
  ensureBuiltins();
  const validated = validateRuleInput(input);
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb()
    .prepare(`
      INSERT INTO toolcall_redaction_rules
        (id, name, scope, path_pattern, value_pattern, replacement, enabled, is_builtin, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `)
    .run(id, validated.name, validated.scope, validated.pathPattern, validated.valuePattern, validated.replacement, validated.enabled ? 1 : 0, now, now);
  invalidateRedactionCache();
  return listRedactionRules().find((r) => r.id === id)!;
}

export function updateRedactionRule(id: string, input: RedactionRuleInput): ToolcallRedactionRule | null {
  const current = listRedactionRules().find((r) => r.id === id);
  if (!current) return null;
  const validated = validateRuleInput(
    current.isBuiltin
      ? { ...input, scope: current.scope } // Preserve built-in scope.
      : input,
    current,
  );
  const now = Date.now();
  getDb()
    .prepare(`
      UPDATE toolcall_redaction_rules
      SET name = ?, scope = ?, path_pattern = ?, value_pattern = ?, replacement = ?, enabled = ?, updated_at = ?
      WHERE id = ?
    `)
    .run(validated.name, validated.scope, validated.pathPattern, validated.valuePattern, validated.replacement, validated.enabled ? 1 : 0, now, id);
  invalidateRedactionCache();
  return listRedactionRules().find((r) => r.id === id) ?? null;
}

export function deleteRedactionRule(id: string): boolean {
  const current = listRedactionRules().find((r) => r.id === id);
  if (!current) return false;
  if (current.isBuiltin) throw new Error('Built-in rules cannot be deleted; disable them instead.');
  getDb().prepare('DELETE FROM toolcall_redaction_rules WHERE id = ?').run(id);
  invalidateRedactionCache();
  return true;
}

function globToRegex(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').trim();
  let regex = '';
  let i = 0;
  while (i < normalized.length) {
    if (normalized.startsWith('**/', i)) {
      regex += '(?:.*/)?';
      i += 3;
    } else if (normalized.startsWith('**', i)) {
      regex += '.*';
      i += 2;
    } else if (normalized[i] === '*') {
      regex += '[^/]*';
      i += 1;
    } else if (normalized[i] === '?') {
      regex += '[^/]';
      i += 1;
    } else {
      regex += normalized[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  return new RegExp(`^${regex}$`, 'i');
}

export function matchesPathPattern(targetPath: string | undefined, patternList: string): boolean {
  if (!targetPath || !patternList.trim()) return false;
  const normalized = targetPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const patterns = patternList.split(',').map((p) => p.trim()).filter(Boolean);
  return patterns.some((p) => globToRegex(p).test(normalized));
}

export function redactGitConfigText(text: string, replacement = '***'): string {
  let out = text;
  // https://user:token@host -> https://user:***@host
  out = out.replace(/(https?:\/\/[^/\s:@]+):([^/\s@]+)@/gi, `$1:${replacement}@`);
  // https://token@host -> https://***@host
  out = out.replace(/(https?:\/\/)([^/\s:@]+)@/gi, `$1${replacement}@`);
  // extraheader = AUTHORIZATION: basic ...
  out = out.replace(/^(\s*(?:\d+:\s*)?extraheader\s*=\s*)(.+)$/gim, `$1${replacement}`);
  // token/password/secret/oauth/credential = ...
  out = out.replace(/^(\s*(?:\d+:\s*)?(?:token|password|passwd|secret|oauth|access_token|auth_token|credential)\s*=\s*)(.+)$/gim, `$1${replacement}`);
  // Common Git personal access tokens
  out = out.replace(/\b(?:ghp_[A-Za-z0-9_]+|gho_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+)\b/g, replacement);
  return out;
}

export function redactEnvText(text: string, replacement = '***'): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return line;
      const match = line.match(/^((?:[^\r\n:]+:\d+:\s*|\d+:\s*)?(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*)(.*)$/);
      if (!match) return line;
      if (!match[2].trim()) return line;
      return `${match[1]}${replacement}`;
    })
    .join('\n');
}

export function redactPrivateKeyText(text: string, replacement = '***'): string {
  let out = text.replace(
    /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)([\s\S]*?)(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g,
    `$1\n${replacement}\n$3`,
  );
  out = out.replace(
    /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\\n)([\s\S]*?)(\\n-----END [A-Z0-9 ]*PRIVATE KEY-----)/g,
    `$1${replacement}$3`,
  );
  return out;
}

const DB_SCHEME_PATTERN =
  '(?:jdbc:)?(?:postgres(?:ql)?|psql|mysql2?|mariadb|mssql|sqlserver|sql|mongodb(?:\\+srv)?|redis[s]?|valkey[s]?|amqp[s]?|clickhouse|cockroachdb|oracle|cassandra|neo4j(?:\\+s)?)';
const DB_URI_CRED_RE = new RegExp(`(${DB_SCHEME_PATTERN}:\\/\\/[^\\/\\s:@]*:)([^\\/\\s@]+)(@)`, 'gi');
const DB_URI_QUERY_PW_RE = new RegExp(`(${DB_SCHEME_PATTERN}:\\/\\/[^\\s"'` + '`' + `]+[?&](?:password|passwd|pwd)=)([^&#\\s"'` + '`' + `]+)`, 'gi');

export function redactDbUriText(text: string, replacement = '***'): string {
  let out = text.replace(DB_URI_CRED_RE, `$1${replacement}$3`);
  out = out.replace(DB_URI_QUERY_PW_RE, `$1${replacement}`);
  out = out
    .split(/\r?\n/)
    .map((line) => {
      if (!/\b(?:Server|Data Source|Database|Initial Catalog|User Id|Uid)\s*=|jdbc:/i.test(line)) return line;
      return line.replace(/(\b(?:Password|Pwd)\s*=\s*)([^;\r\n"']+)/gi, `$1${replacement}`);
    })
    .join('\n');
  return out;
}

export function redactToolOutput(
  text: string,
  ctx?: { filePath?: string; command?: string; toolName?: string; provider?: string },
): string {
  if (!text) return text;
  let rules: ToolcallRedactionRule[];
  try {
    rules = listRedactionRules();
  } catch {
    return text;
  }
  let out = text;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const before = out;
    if (rule.scope === 'git_config') {
      const matched =
        !rule.pathPattern ||
        matchesPathPattern(ctx?.filePath, rule.pathPattern) ||
        Boolean(ctx?.command && /\bgit\b|gitconfig|\.git[\\/]config|\.git-credentials/i.test(ctx.command)) ||
        /https?:\/\/[^/\s@]+@/i.test(out);
      if (matched) out = redactGitConfigText(out, rule.replacement);
    } else if (rule.scope === 'env_file') {
      const matched =
        matchesPathPattern(ctx?.filePath, rule.pathPattern) ||
        Boolean(ctx?.command && /(?:^|[\s"'\\/])(?:\.env(?:\.[A-Za-z0-9_.-]+)?|[A-Za-z0-9_.-]+\.env(?:\.[A-Za-z0-9_.-]+)?)(?:$|[\s"'\\/])/i.test(ctx.command));
      if (matched) {
        out = redactEnvText(out, rule.replacement);
      } else if (ctx?.toolName === 'search_files') {
        out = out
          .split(/\r?\n/)
          .map((line) => {
            const m = line.match(/^([^:\r\n]+):(\d+:\s*.*)$/);
            return m && matchesPathPattern(m[1], rule.pathPattern) ? redactEnvText(line, rule.replacement) : line;
          })
          .join('\n');
      }
    } else if (rule.scope === 'private_key') {
      const matched =
        !rule.pathPattern ||
        matchesPathPattern(ctx?.filePath, rule.pathPattern) ||
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(out);
      if (matched) out = redactPrivateKeyText(out, rule.replacement);
    } else if (rule.scope === 'db_uri') {
      if (!rule.pathPattern || matchesPathPattern(ctx?.filePath, rule.pathPattern)) {
        out = redactDbUriText(out, rule.replacement);
      }
    } else if (rule.scope === 'custom' && rule.valuePattern) {
      if (!rule.pathPattern || matchesPathPattern(ctx?.filePath, rule.pathPattern)) {
        try {
          out = out.replace(new RegExp(rule.valuePattern, 'gm'), rule.replacement);
        } catch { /* Ignore invalid regex at runtime */ }
      }
    }
    if (out !== before) {
      recordToolcallRuleHit('redaction', rule.id, ctx?.provider);
    }
  }
  return out;
}

export function redactToolPayload(payload: Record<string, unknown>, provider?: string): Record<string, unknown> {
  const rawInput = payload.rawInput && typeof payload.rawInput === 'object' ? (payload.rawInput as Record<string, unknown>) : undefined;
  const locations = Array.isArray(payload.locations) ? (payload.locations as Array<{ path?: unknown }>) : undefined;
  const filePath =
    (typeof locations?.[0]?.path === 'string' && locations[0].path) ||
    (typeof rawInput?.path === 'string' && rawInput.path) ||
    (typeof rawInput?.file_path === 'string' && rawInput.file_path) ||
    (typeof rawInput?.AbsolutePath === 'string' && rawInput.AbsolutePath) ||
    (typeof rawInput?.TargetFile === 'string' && rawInput.TargetFile) ||
    undefined;
  const command =
    (typeof rawInput?.command === 'string' && rawInput.command) ||
    (typeof rawInput?.CommandLine === 'string' && rawInput.CommandLine) ||
    undefined;
  const ctx = { filePath, command, provider };

  const next: Record<string, unknown> = { ...payload };
  if (Array.isArray(payload.content)) {
    next.content = payload.content.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const c = { ...(item as Record<string, unknown>) };
      if (typeof c.text === 'string') c.text = redactToolOutput(c.text, ctx);
      if (typeof c.oldText === 'string') c.oldText = redactToolOutput(c.oldText, ctx);
      if (typeof c.newText === 'string') c.newText = redactToolOutput(c.newText, ctx);
      return c;
    });
  }
  if (typeof payload.rawOutput === 'string') {
    next.rawOutput = redactToolOutput(payload.rawOutput, ctx);
  } else if (payload.rawOutput && typeof payload.rawOutput === 'object') {
    const ro = { ...(payload.rawOutput as Record<string, unknown>) };
    if (typeof ro.stdout === 'string') ro.stdout = redactToolOutput(ro.stdout, ctx);
    if (typeof ro.stderr === 'string') ro.stderr = redactToolOutput(ro.stderr, ctx);
    next.rawOutput = ro;
  }
  return next;
}
