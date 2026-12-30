import { useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, Pencil, Plus, Shield, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import './ToolcallRulesSettings.css';

type RedactionScope = 'git_config' | 'env_file' | 'private_key' | 'db_uri' | 'custom';

interface ToolcallRedactionRule {
  id: string;
  name: string;
  scope: RedactionScope;
  pathPattern: string;
  valuePattern: string;
  replacement: string;
  enabled: boolean;
  isBuiltin: boolean;
}

interface RulePreset {
  label: string;
  name: string;
  scope: RedactionScope;
  pathPattern: string;
  valuePattern: string;
  replacement: string;
  sampleInput: string;
}

const SCOPE_LABELS: Record<RedactionScope, string> = {
  git_config: 'Git config',
  env_file: '.env file',
  private_key: 'Private / SSH keys',
  db_uri: 'DB / Cache URIs',
  custom: 'Custom regex',
};

const SCOPE_OPTIONS: Array<{ value: RedactionScope; title: string; desc: string }> = [
  { value: 'custom', title: 'Custom regex', desc: 'Match any regex pattern in matching files' },
  { value: 'git_config', title: 'Git config', desc: 'Mask remote URL tokens, extraheader & keys' },
  { value: 'env_file', title: '.env file', desc: 'Mask right-hand side (KEY=value) lines' },
  { value: 'private_key', title: 'Private / SSH keys', desc: 'Mask PEM & OpenSSH private key bodies' },
  { value: 'db_uri', title: 'DB / Cache URIs', desc: 'Mask MariaDB, MySQL, Postgres, SQL, Mongo, Redis' },
];

const DEFAULT_SAMPLES: Record<RedactionScope, string> = {
  git_config: '[remote "origin"]\n  url = https://user:ghp_secretToken123@github.com/org/repo.git\n  extraheader = AUTHORIZATION: basic dXNlcjpwYXNz',
  env_file: '# Database config\nDB_PASSWORD=super_secret_123\nexport API_KEY="sk_live_987654"\nEMPTY_VAR=',
  private_key: '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\nsecret-key-body-material\n-----END OPENSSH PRIVATE KEY-----',
  db_uri: 'mariadb://root:maria_pass@127.0.0.1:3306/app\npostgres://pguser:pg_pass@db:5432/main\nmysql://admin:mysql_pass@db:3306/prod\nsqlserver://sa:mssql_pass@10.0.0.5:1433/erp\nredis://:redis_pass@cache:6379/0\nServer=10.0.0.5;Database=erp;User Id=sa;Password=ado_secret;',
  custom: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secretPayload.sig\nSTRIPE_KEY=sk_live_51NxSecretKey999',
};

const RULE_PRESETS: RulePreset[] = [
  {
    label: 'API Key (sk_live / sk_test)',
    name: 'Stripe / OpenAI API keys',
    scope: 'custom',
    pathPattern: '',
    valuePattern: '\\b(?:sk_live|sk_test|sk-proj)-[A-Za-z0-9_-]{8,}\\b',
    replacement: '***',
    sampleInput: 'STRIPE_KEY=sk_live_51NxSecretKey999\nOPENAI_KEY=sk-proj-AbCdEf1234567890',
  },
  {
    label: 'Bearer / JWT Token',
    name: 'Bearer & JWT tokens',
    scope: 'custom',
    pathPattern: '',
    valuePattern: '(?<=Bearer\\s+)[A-Za-z0-9._-]+',
    replacement: '***',
    sampleInput: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload123.sig456',
  },
  {
    label: 'GitHub / GitLab Token',
    name: 'GitHub & GitLab PATs',
    scope: 'custom',
    pathPattern: '',
    valuePattern: '\\b(?:ghp|gho|github_pat|glpat)[_-][A-Za-z0-9_-]{10,}\\b',
    replacement: '***',
    sampleInput: 'GITHUB_TOKEN=ghp_1234567890abcdefg\nGITLAB_TOKEN=glpat-secret_token_99',
  },
  {
    label: 'YAML / JSON Secret',
    name: 'YAML & JSON password/secret fields',
    scope: 'custom',
    pathPattern: '**/*.yml, **/*.yaml, **/*.json',
    valuePattern: '(?<=["\']?(?:password|secret|api_key|apiKey|token)["\']?\\s*:\\s*["\'])[^"\']+(?=["\'])',
    replacement: '***',
    sampleInput: '{\n  "apiKey": "my-secret-value-123",\n  "host": "localhost"\n}',
  },
  {
    label: 'Secrets .env file',
    name: 'Custom .env.local / .env.prod',
    scope: 'env_file',
    pathPattern: '**/.env.local, **/.env.prod*',
    valuePattern: '',
    replacement: '***',
    sampleInput: 'DB_PASS=my_prod_password\nPORT=3000',
  },
];

const PATH_CHIPS: Array<{ label: string; value: string }> = [
  { label: 'All files', value: '' },
  { label: '.env files', value: '**/.env, **/.env.*' },
  { label: 'Git config', value: '**/.git/config, **/.gitconfig' },
  { label: 'YAML', value: '**/*.yml, **/*.yaml' },
  { label: 'JSON', value: '**/*.json' },
];

function previewGitConfig(text: string, replacement = '***'): string {
  let out = text;
  out = out.replace(/(https?:\/\/[^/\s:@]+):([^/\s@]+)@/gi, `$1:${replacement}@`);
  out = out.replace(/(https?:\/\/)([^/\s:@]+)@/gi, `$1${replacement}@`);
  out = out.replace(/^(\s*(?:\d+:\s*)?extraheader\s*=\s*)(.+)$/gim, `$1${replacement}`);
  out = out.replace(/^(\s*(?:\d+:\s*)?(?:token|password|passwd|secret|oauth|access_token|auth_token|credential)\s*=\s*)(.+)$/gim, `$1${replacement}`);
  out = out.replace(/\b(?:ghp_[A-Za-z0-9_]+|gho_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+)\b/g, replacement);
  return out;
}

function previewEnv(text: string, replacement = '***'): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return line;
      const match = line.match(/^((?:[^\r\n:]+:\d+:\s*|\d+:\s*)?(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*)(.*)$/);
      if (!match || !match[2].trim()) return line;
      return `${match[1]}${replacement}`;
    })
    .join('\n');
}

function previewPrivateKey(text: string, replacement = '***'): string {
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

function previewDbUri(text: string, replacement = '***'): string {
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

function previewRule(
  scope: RedactionScope,
  text: string,
  replacement: string,
  valuePattern: string,
): { output: string; changed: boolean; regexError: string } {
  const rep = replacement || '***';
  if (scope === 'git_config') {
    const output = previewGitConfig(text, rep);
    return { output, changed: output !== text, regexError: '' };
  }
  if (scope === 'env_file') {
    const output = previewEnv(text, rep);
    return { output, changed: output !== text, regexError: '' };
  }
  if (scope === 'private_key') {
    const output = previewPrivateKey(text, rep);
    return { output, changed: output !== text, regexError: '' };
  }
  if (scope === 'db_uri') {
    const output = previewDbUri(text, rep);
    return { output, changed: output !== text, regexError: '' };
  }
  if (!valuePattern.trim()) {
    return { output: text, changed: false, regexError: '' };
  }
  try {
    const re = new RegExp(valuePattern, 'gm');
    const output = text.replace(re, rep);
    return { output, changed: output !== text, regexError: '' };
  } catch (err) {
    return {
      output: text,
      changed: false,
      regexError: err instanceof Error ? err.message : 'Invalid regular expression.',
    };
  }
}

function renderRuleSummary(rule: ToolcallRedactionRule) {
  const rep = rule.replacement || '***';
  if (rule.scope === 'git_config') {
    return (
      <div className="tcr-card-examples">
        <span>Masks Git remote URL tokens, extraheader &amp; credential keys:</span>
        <code>https://user:token@github.com/... → https://user:{rep}@github.com/...</code>
      </div>
    );
  }
  if (rule.scope === 'env_file') {
    return (
      <div className="tcr-card-examples">
        <span>Masks right-hand side (RHS) of every KEY=value line:</span>
        <code>DB_PASSWORD=secret → DB_PASSWORD={rep}</code>
      </div>
    );
  }
  if (rule.scope === 'private_key') {
    return (
      <div className="tcr-card-examples">
        <span>Masks PEM &amp; OpenSSH private key bodies:</span>
        <code>-----BEGIN PRIVATE KEY----- ... → -----BEGIN PRIVATE KEY----- {rep} -----END PRIVATE KEY-----</code>
      </div>
    );
  }
  if (rule.scope === 'db_uri') {
    return (
      <div className="tcr-card-examples">
        <span>Masks passwords in MariaDB, MySQL, Postgres, SQL/MSSQL, MongoDB, Redis &amp; ADO.NET strings:</span>
        <code>mariadb://user:pass@host/db → mariadb://user:{rep}@host/db</code>
      </div>
    );
  }
  return (
    <div className="tcr-card-examples">
      <span>Replaces every regex match with <code>{rep}</code>:</span>
      <code>/{rule.valuePattern}/gm → {rep}</code>
    </div>
  );
}

export function ToolcallRulesSettings() {
  const [rules, setRules] = useState<ToolcallRedactionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [scope, setScope] = useState<RedactionScope>('custom');
  const [pathPattern, setPathPattern] = useState('');
  const [valuePattern, setValuePattern] = useState('');
  const [replacement, setReplacement] = useState('***');
  const [sampleInput, setSampleInput] = useState(DEFAULT_SAMPLES.custom);

  const editingRule = rules.find((r) => r.id === editingId) ?? null;

  async function loadRules() {
    setLoading(true);
    setError('');
    try {
      const data = await api<{ rules: ToolcallRedactionRule[] }>('/api/system/toolcall-rules', { cache: 'no-store' });
      setRules(data.rules);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load toolcall rules.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadRules();
  }, []);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) closeForm();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen, busy]);

  function openNewForm() {
    setEditingId(null);
    setName('');
    setScope('custom');
    setPathPattern('');
    setValuePattern('');
    setReplacement('***');
    setSampleInput(DEFAULT_SAMPLES.custom);
    setError('');
    setModalOpen(true);
  }

  function openEditForm(rule: ToolcallRedactionRule) {
    setEditingId(rule.id);
    setName(rule.name);
    setScope(rule.scope);
    setPathPattern(rule.pathPattern);
    setValuePattern(rule.valuePattern);
    setReplacement(rule.replacement);
    setSampleInput(DEFAULT_SAMPLES[rule.scope]);
    setError('');
    setModalOpen(true);
  }

  function closeForm() {
    setModalOpen(false);
    setEditingId(null);
  }

  function applyPreset(preset: RulePreset) {
    setName(preset.name);
    setScope(preset.scope);
    setPathPattern(preset.pathPattern);
    setValuePattern(preset.valuePattern);
    setReplacement(preset.replacement);
    setSampleInput(preset.sampleInput);
  }

  function selectScope(next: RedactionScope) {
    if (editingRule?.isBuiltin) return;
    setScope(next);
    if (sampleInput === DEFAULT_SAMPLES[scope]) {
      setSampleInput(DEFAULT_SAMPLES[next]);
    }
  }

  const livePreview = previewRule(scope, sampleInput, replacement.trim() || '***', valuePattern.trim());
  const canSave = !busy && Boolean(name.trim()) && (scope !== 'custom' || (Boolean(valuePattern.trim()) && !livePreview.regexError));

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError('');
    try {
      const body = {
        name: name.trim(),
        scope,
        pathPattern: pathPattern.trim(),
        valuePattern: scope === 'custom' ? valuePattern.trim() : '',
        replacement: replacement.trim() || '***',
      };
      if (editingId) {
        const res = await api<{ rule: ToolcallRedactionRule }>(`/api/system/toolcall-rules/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
        setRules((prev) => prev.map((r) => (r.id === editingId ? res.rule : r)));
      } else {
        const res = await api<{ rule: ToolcallRedactionRule }>('/api/system/toolcall-rules', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setRules((prev) => [...prev, res.rule]);
      }
      closeForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save rule.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggle(rule: ToolcallRedactionRule) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<{ rule: ToolcallRedactionRule }>(`/api/system/toolcall-rules/${encodeURIComponent(rule.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      setRules((prev) => prev.map((r) => (r.id === rule.id ? res.rule : r)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not toggle rule.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(rule: ToolcallRedactionRule) {
    if (busy || rule.isBuiltin) return;
    if (!window.confirm(`Delete toolcall rule "${rule.name}"?`)) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/system/toolcall-rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
      if (editingId === rule.id) closeForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete rule.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-card" aria-labelledby="toolcall-rules-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading">
          <Shield size={17} />
          <h3 id="toolcall-rules-heading">Toolcall Redaction Rules</h3>
        </header>
        <div className="settings-actions">
          <button
            type="button"
            className="ui-button settings-secondary settings-compact-btn"
            aria-label="Add rule"
            title="Add rule"
            disabled={busy}
            onClick={openNewForm}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add</span>
          </button>
        </div>
      </div>
      <p className="settings-help">
        Automatically replaces matching secrets with <code>***</code> before External API models, attachments, or subagents receive them, and in displayed/stored tool outputs for ACP and Codex CLIs.
      </p>

      {error && !modalOpen && <p className="chat-error" role="alert">{error}</p>}

      {loading ? (
        <p className="tcr-empty">Loading rules…</p>
      ) : rules.length === 0 ? (
        <p className="tcr-empty">No rules configured. Click &ldquo;Add&rdquo; to create one.</p>
      ) : (
        <div className="tcr-list">
          {rules.map((rule) => (
            <article key={rule.id} className="tcr-card" data-disabled={!rule.enabled || undefined}>
              <div className="tcr-card-top">
                <div className="tcr-card-title">
                  <label className="tcr-toggle" title={rule.enabled ? 'Disable rule' : 'Enable rule'}>
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      disabled={busy}
                      aria-label={`Enable ${rule.name}`}
                      onChange={() => void handleToggle(rule)}
                    />
                  </label>
                  <strong>{rule.name}</strong>
                  <span className="tcr-badge tcr-badge-scope">{SCOPE_LABELS[rule.scope]}</span>
                  {rule.isBuiltin && <span className="tcr-badge">Built-in</span>}
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="ui-button settings-secondary settings-compact-btn"
                    disabled={busy}
                    onClick={() => openEditForm(rule)}
                  >
                    <Pencil size={12} /> Edit
                  </button>
                  {!rule.isBuiltin && (
                    <button
                      type="button"
                      className="ui-button settings-danger settings-compact-btn"
                      title="Delete rule"
                      aria-label={`Delete ${rule.name}`}
                      disabled={busy}
                      onClick={() => void handleDelete(rule)}
                    >
                      <Trash2 size={12} /> Delete
                    </button>
                  )}
                </div>
              </div>
              {renderRuleSummary(rule)}
              <div className="tcr-card-meta">
                <span>Files: <code>{rule.pathPattern || 'All files (*)'}</code></span>
                <span>Replace with: <code>{rule.replacement}</code></span>
              </div>
            </article>
          ))}
        </div>
      )}

      {modalOpen && createPortal(
        <div
          className="tcr-modal-backdrop"
          role="presentation"
          onClick={() => { if (!busy) closeForm(); }}
        >
          <form
            className="tcr-modal"
            role="dialog"
            aria-modal="true"
            aria-label={editingRule ? `Edit rule: ${editingRule.name}` : 'New redaction rule'}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSave(e)}
          >
            <header className="tcr-modal-header">
              <span className="tcr-modal-title">
                <Shield size={16} />
                <strong>{editingRule ? `Edit Rule: ${editingRule.name}` : 'New Redaction Rule'}</strong>
              </span>
              <button
                type="button"
                className="ui-button"
                aria-label="Close modal"
                disabled={busy}
                onClick={closeForm}
              >
                <X size={15} />
              </button>
            </header>

            <div className="tcr-modal-body">
              {error && <p className="chat-error" role="alert">{error}</p>}

              {!editingRule && (
                <div>
                  <span className="tcr-section-label">Quick presets (optional)</span>
                  <div className="tcr-presets">
                    {RULE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className="tcr-chip"
                        onClick={() => applyPreset(preset)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <span className="tcr-section-label">
                  Rule type{editingRule?.isBuiltin ? ' (locked for built-in rule)' : ''}
                </span>
                <div className="tcr-scope-grid">
                  {SCOPE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className="tcr-scope-card"
                      data-active={scope === opt.value || undefined}
                      disabled={Boolean(editingRule?.isBuiltin)}
                      onClick={() => selectScope(opt.value)}
                    >
                      <strong>{opt.title}</strong>
                      <small>{opt.desc}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="tcr-form-row">
                <label className="tcr-field">
                  <span>Rule name</span>
                  <input
                    type="text"
                    className="tcr-input"
                    value={name}
                    maxLength={120}
                    required
                    autoFocus
                    placeholder="e.g. Stripe API keys"
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="tcr-field">
                  <span>Replacement</span>
                  <input
                    type="text"
                    className="tcr-input tcr-input-mono"
                    value={replacement}
                    maxLength={64}
                    required
                    placeholder="***"
                    onChange={(e) => setReplacement(e.target.value)}
                  />
                </label>
              </div>

              {scope === 'custom' && (
                <label className="tcr-field">
                  <span>Regex pattern (JS RegExp, flags gm)</span>
                  <input
                    type="text"
                    className="tcr-input tcr-input-mono"
                    value={valuePattern}
                    maxLength={200}
                    required
                    placeholder="e.g. sk_live_[A-Za-z0-9]+"
                    onChange={(e) => setValuePattern(e.target.value)}
                  />
                  {livePreview.regexError ? (
                    <span className="tcr-field-error">Invalid regex: {livePreview.regexError}</span>
                  ) : (
                    <span className="tcr-field-hint">Every match in tool outputs or attachments is replaced with <code>{replacement.trim() || '***'}</code>.</span>
                  )}
                </label>
              )}

              <div className="tcr-field">
                <span>File path filter (optional, comma-separated globs)</span>
                <input
                  type="text"
                  className="tcr-input tcr-input-mono"
                  value={pathPattern}
                  maxLength={500}
                  placeholder="Leave empty to apply to all files, or e.g. **/.env, **/.env.*"
                  onChange={(e) => setPathPattern(e.target.value)}
                />
                <div className="tcr-path-chips">
                  {PATH_CHIPS.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      className="tcr-chip tcr-chip-sm"
                      onClick={() => setPathPattern(chip.value)}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="tcr-tester-box">
                <div className="tcr-tester-head">
                  <strong>Live redaction tester</strong>
                  <span className="tcr-tester-status" data-masked={livePreview.changed || undefined}>
                    {livePreview.changed ? 'Masked' : 'No changes'}
                  </span>
                </div>
                <div className="tcr-tester">
                  <label className="tcr-tester-col">
                    <span>Sample input (editable)</span>
                    <textarea
                      className="tcr-tester-textarea"
                      value={sampleInput}
                      onChange={(e) => setSampleInput(e.target.value)}
                    />
                  </label>
                  <div className="tcr-tester-col">
                    <span>Masked output</span>
                    <pre className="tcr-tester-output">{livePreview.output}</pre>
                  </div>
                </div>
              </div>
            </div>

            <footer className="tcr-modal-footer">
              <button type="button" className="ui-button settings-secondary" disabled={busy} onClick={closeForm}>
                Cancel
              </button>
              <button type="submit" className="ui-button work-primary" disabled={!canSave}>
                <Check size={14} /> {busy ? 'Saving…' : editingRule ? 'Save changes' : 'Create rule'}
              </button>
            </footer>
          </form>
        </div>,
        document.body,
      )}
    </section>
  );
}
