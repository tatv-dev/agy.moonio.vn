import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, FolderLock, Info, Plus, Shield, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import './ToolcallRulesSettings.css';

interface RuleProviderHit {
  provider: string;
  count: number;
  lastHitAt: number;
}

interface ProviderBlockedPath {
  id: string;
  providerId: string;
  pathPattern: string;
  createdAt: number;
  hits?: RuleProviderHit[];
}

interface ProviderOption {
  id: string;
  name: string;
  enabled: boolean;
}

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
  hits?: RuleProviderHit[];
}

const SCOPE_LABELS: Record<RedactionScope, string> = {
  git_config: 'Git config',
  env_file: '.env file',
  private_key: 'Private / SSH keys',
  db_uri: 'DB / Cache URIs',
  custom: 'Custom regex',
};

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
  const [blockedPaths, setBlockedPaths] = useState<ProviderBlockedPath[]>([]);
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState('*');
  const [pathInput, setPathInput] = useState('');
  const [addingPath, setAddingPath] = useState(false);
  const [deletingPathId, setDeletingPathId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function loadRules() {
    setLoading(true);
    setError('');
    try {
      const [rulesData, pathsData] = await Promise.all([
        api<{ rules: ToolcallRedactionRule[] }>('/api/system/toolcall-rules', { cache: 'no-store' }),
        api<{ items: ProviderBlockedPath[]; providers: ProviderOption[] }>('/api/system/toolcall-blocked-paths', { cache: 'no-store' }),
      ]);
      setRules(rulesData.rules);
      setBlockedPaths(pathsData.items);
      setProviders(pathsData.providers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load toolcall rules.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadRules();
  }, []);

  async function handleToggle(rule: ToolcallRedactionRule) {
    if (busyId) return;
    setBusyId(rule.id);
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
      setBusyId(null);
    }
  }

  async function handleAddBlockedPath(e: FormEvent) {
    e.preventDefault();
    const pattern = pathInput.trim();
    if (!pattern || addingPath) return;
    setAddingPath(true);
    setError('');
    try {
      const res = await api<{ item: ProviderBlockedPath }>('/api/system/toolcall-blocked-paths', {
        method: 'POST',
        body: JSON.stringify({ providerId: selectedProviderId, pathPattern: pattern }),
      });
      setBlockedPaths((prev) => [res.item, ...prev]);
      setPathInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add blocked path.');
    } finally {
      setAddingPath(false);
    }
  }

  async function handleDeleteBlockedPath(id: string) {
    if (deletingPathId) return;
    setDeletingPathId(id);
    setError('');
    try {
      await api(`/api/system/toolcall-blocked-paths/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setBlockedPaths((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove blocked path.');
    } finally {
      setDeletingPathId(null);
    }
  }

  const providerName = (id: string) => {
    if (id === '*') return 'All Custom Providers';
    return providers.find((p) => p.id === id)?.name ?? 'Removed provider';
  };

  const TOOLCALL_RULES_DESC =
    'Automatically replaces matching secrets with *** before External API models, attachments, or subagents receive them, and in displayed/stored tool outputs for ACP and Codex CLIs.';

  return (
    <section className="settings-card" aria-labelledby="toolcall-rules-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading tcr-heading-wrap" title={TOOLCALL_RULES_DESC} tabIndex={0}>
          <Shield size={17} />
          <h3 id="toolcall-rules-heading">Toolcall Redaction Rules</h3>
          <Info size={13} className="tcr-heading-info" aria-hidden="true" />
          <span className="tcr-heading-tip" role="tooltip">{TOOLCALL_RULES_DESC}</span>
        </header>
      </div>

      {error && <p className="chat-error" role="alert">{error}</p>}

      {loading ? (
        <p className="tcr-empty">Loading rules…</p>
      ) : rules.length === 0 ? (
        <p className="tcr-empty">No rules configured.</p>
      ) : (
        <div className="tcr-list">
          {rules.map((rule) => (
            <article key={rule.id} className="tcr-card" data-disabled={!rule.enabled || undefined}>
              <div className="tcr-card-top">
                <div className="tcr-card-title">
                  <strong>{rule.name}</strong>
                  <span className="tcr-badge tcr-badge-scope">{SCOPE_LABELS[rule.scope]}</span>
                  {rule.isBuiltin && <span className="tcr-badge">Built-in</span>}
                </div>
                <button
                  type="button"
                  className="ui-button users-active-switch"
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label={`${rule.name}: ${rule.enabled ? 'Enabled' : 'Disabled'}`}
                  title={rule.enabled ? 'Disable rule' : 'Enable rule'}
                  disabled={busyId === rule.id}
                  onClick={() => void handleToggle(rule)}
                >
                  <span className="users-active-switch-track" aria-hidden="true" />
                </button>
              </div>
              {renderRuleSummary(rule)}
              <div className="tcr-card-meta">
                <span>Files: <code>{rule.pathPattern || 'All files (*)'}</code></span>
                <span>Replace with: <code>{rule.replacement}</code></span>
              </div>
              <div className="tcr-hits-row">
                <span className="tcr-hits-label">Violations:</span>
                {rule.hits && rule.hits.length > 0 ? (
                  rule.hits.map((h) => (
                    <span
                      key={h.provider}
                      className="tcr-hit-chip"
                      title={`Last triggered: ${new Date(h.lastHitAt).toLocaleString()}`}
                    >
                      {h.provider} <b>{h.count}</b>
                    </span>
                  ))
                ) : (
                  <span className="tcr-hits-none">0</span>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <div className="tcr-blocked-section">
        <header className="tcr-blocked-header">
          <FolderLock size={15} />
          <h4>Custom Provider Blocked Paths</h4>
        </header>
        <p className="settings-help">
          Block specific directories or files per Custom Provider across <code>read_file</code>, <code>write_file</code>, <code>edit_file</code>, <code>list_dir</code>, <code>search_files</code>, and shell commands.
        </p>

        <form className="tcr-blocked-form" onSubmit={(e) => void handleAddBlockedPath(e)}>
          <div className="tcr-select-wrap">
            <select
              aria-label="Custom provider"
              value={selectedProviderId}
              onChange={(e) => setSelectedProviderId(e.target.value)}
            >
              <option value="*">All Custom Providers</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.enabled ? '' : ' (disabled)'}
                </option>
              ))}
            </select>
            <ChevronDown size={15} className="tcr-select-chevron" aria-hidden="true" />
          </div>
          <input
            type="text"
            className="tcr-blocked-input"
            aria-label="Blocked directory or file path"
            placeholder="e.g. /opt/agy-control, .env, secrets/"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
          />
          <button
            type="submit"
            className="ui-button settings-secondary"
            disabled={addingPath || !pathInput.trim()}
          >
            <Plus size={14} />
            <span>{addingPath ? 'Adding…' : 'Add'}</span>
          </button>
        </form>

        {blockedPaths.length === 0 ? (
          <p className="tcr-empty">No blocked paths configured.</p>
        ) : (
          <div className="tcr-blocked-list">
            {blockedPaths.map((item) => (
              <div key={item.id} className="tcr-blocked-row">
                <span className="tcr-badge tcr-badge-scope">{providerName(item.providerId)}</span>
                <code className="tcr-blocked-path">{item.pathPattern}</code>
                {item.hits && item.hits.length > 0 && (
                  <span className="tcr-blocked-hits">
                    {item.hits.map((h) => (
                      <span
                        key={h.provider}
                        className="tcr-hit-chip"
                        title={`Last blocked: ${new Date(h.lastHitAt).toLocaleString()}`}
                      >
                        {h.provider} <b>{h.count}</b>
                      </span>
                    ))}
                  </span>
                )}
                <button
                  type="button"
                  className="ui-button tcr-blocked-del"
                  aria-label={`Remove blocked path ${item.pathPattern}`}
                  title="Remove"
                  disabled={deletingPathId === item.id}
                  onClick={() => void handleDeleteBlockedPath(item.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
