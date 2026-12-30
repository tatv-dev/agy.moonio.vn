import { useEffect, useState } from 'react';
import { Shield } from 'lucide-react';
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
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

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

  return (
    <section className="settings-card" aria-labelledby="toolcall-rules-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading">
          <Shield size={17} />
          <h3 id="toolcall-rules-heading">Toolcall Redaction Rules</h3>
        </header>
      </div>
      <p className="settings-help">
        Automatically replaces matching secrets with <code>***</code> before External API models, attachments, or subagents receive them, and in displayed/stored tool outputs for ACP and Codex CLIs.
      </p>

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
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label={`${rule.name}: ${rule.enabled ? 'Enabled' : 'Disabled'}`}
                  disabled={busyId === rule.id}
                  className="tcr-switch"
                  onClick={() => void handleToggle(rule)}
                >
                  <span className="tcr-switch-label">{rule.enabled ? 'Enabled' : 'Disabled'}</span>
                  <span className="tcr-switch-track" aria-hidden="true">
                    <span className="tcr-switch-knob" />
                  </span>
                </button>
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
    </section>
  );
}
