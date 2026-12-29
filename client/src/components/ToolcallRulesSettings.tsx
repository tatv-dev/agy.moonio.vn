import { useEffect, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Pencil, Plus, Shield, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';

type RedactionScope = 'git_config' | 'env_file' | 'custom';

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
  custom: 'Custom regex',
};

function renderRuleExamples(scope: RedactionScope, replacement: string, valuePattern?: string) {
  const rep = replacement || '***';
  const codeStyle = { fontSize: 11, display: 'block', marginTop: 2, wordBreak: 'break-all' as const };
  if (scope === 'git_config') {
    return (
      <div style={{ whiteSpace: 'normal', fontSize: 12 }}>
        <div>Masks Git remote URL tokens, extraheader &amp; credential values</div>
        <code style={codeStyle}>https://token@github.com/... → https://{rep}@github.com/...</code>
        <code style={codeStyle}>https://user:token@github.com/... → https://user:{rep}@github.com/...</code>
        <code style={codeStyle}>extraheader = ... / token = ... → = {rep}</code>
      </div>
    );
  }
  if (scope === 'env_file') {
    return (
      <div style={{ whiteSpace: 'normal', fontSize: 12 }}>
        <div>Masks right-hand side (RHS) of every KEY=value line</div>
        <code style={codeStyle}>DB_PASSWORD=secret → DB_PASSWORD={rep}</code>
        <code style={codeStyle}>export API_KEY=&quot;abc&quot; → export API_KEY={rep}</code>
        <small style={{ color: 'var(--muted)', display: 'block', marginTop: 2 }}>(Keeps # comments and empty KEY= lines)</small>
      </div>
    );
  }
  return (
    <div style={{ whiteSpace: 'normal', fontSize: 12 }}>
      <div>Replaces every regex match with <code>{rep}</code></div>
      <code style={codeStyle}>/{valuePattern || '...'}/gm → {rep}</code>
    </div>
  );
}

export function ToolcallRulesSettings() {
  const [rules, setRules] = useState<ToolcallRedactionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const [name, setName] = useState('');
  const [scope, setScope] = useState<RedactionScope>('custom');
  const [pathPattern, setPathPattern] = useState('');
  const [valuePattern, setValuePattern] = useState('');
  const [replacement, setReplacement] = useState('***');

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

  function openNewForm() {
    setEditingId(null);
    setName('');
    setScope('custom');
    setPathPattern('');
    setValuePattern('');
    setReplacement('***');
    setError('');
    setFormOpen(true);
  }

  function openEditForm(rule: ToolcallRedactionRule) {
    setEditingId(rule.id);
    setName(rule.name);
    setScope(rule.scope);
    setPathPattern(rule.pathPattern);
    setValuePattern(rule.valuePattern);
    setReplacement(rule.replacement);
    setError('');
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const body = {
        name: name.trim(),
        scope,
        pathPattern: pathPattern.trim(),
        valuePattern: valuePattern.trim(),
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
            className="ui-button settings-secondary"
            disabled={busy || formOpen}
            onClick={openNewForm}
          >
            <Plus size={14} /> Add rule
          </button>
        </div>
      </div>
      <p className="settings-help">
        Automatically replaces matching secrets with <code>***</code> before External API models, attachments, or subagents receive them, and in displayed/stored tool outputs for ACP and Codex CLIs.
      </p>

      {error && <p className="chat-error" role="alert">{error}</p>}

      {formOpen && (
        <form className="settings-inline-confirm" onSubmit={(e) => void handleSave(e)}>
          <strong>{editingRule ? `Edit rule: ${editingRule.name}` : 'New redaction rule'}</strong>
          <div className="settings-grid">
            <label className="settings-field">
              <span>Rule name</span>
              <input
                type="text"
                value={name}
                maxLength={120}
                required
                placeholder="e.g. Stripe API keys"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="settings-field">
              <span>Type</span>
              <span className="settings-select-wrap">
                <select
                  className="settings-select"
                  value={scope}
                  disabled={Boolean(editingRule?.isBuiltin)}
                  onChange={(e) => setScope(e.target.value as RedactionScope)}
                >
                  <option value="custom">Custom regex</option>
                  <option value="git_config">Git config</option>
                  <option value="env_file">.env file</option>
                </select>
                <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
              </span>
            </label>
            <label className="settings-field">
              <span>Path pattern (comma-separated globs, optional)</span>
              <input
                type="text"
                value={pathPattern}
                maxLength={500}
                placeholder="e.g. **/.env, **/.env.*, config/*.yml"
                onChange={(e) => setPathPattern(e.target.value)}
              />
            </label>
            {scope === 'custom' && (
              <label className="settings-field">
                <span>Regex pattern</span>
                <input
                  type="text"
                  value={valuePattern}
                  maxLength={200}
                  required
                  placeholder="e.g. sk_live_[A-Za-z0-9]+"
                  onChange={(e) => setValuePattern(e.target.value)}
                />
              </label>
            )}
            <label className="settings-field">
              <span>Replacement</span>
              <input
                type="text"
                value={replacement}
                maxLength={64}
                required
                placeholder="***"
                onChange={(e) => setReplacement(e.target.value)}
              />
            </label>
          </div>
          <div
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: '8px 10px',
            }}
          >
            <strong style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>Masking behavior</strong>
            {renderRuleExamples(scope, replacement.trim() || '***', valuePattern.trim())}
          </div>
          <div className="settings-actions">
            <button type="submit" className="ui-button settings-save" disabled={busy || !name.trim() || (scope === 'custom' && !valuePattern.trim())}>
              <Check size={14} /> {editingRule ? 'Save' : 'Create'}
            </button>
            <button type="button" className="ui-button settings-secondary" disabled={busy} onClick={closeForm}>
              <X size={14} /> Cancel
            </button>
          </div>
        </form>
      )}

      <div className="settings-table-wrap">
        <table className="settings-table">
          <thead>
            <tr>
              <th>On</th>
              <th>Rule</th>
              <th>Type</th>
              <th>How it masks</th>
              <th>Path pattern</th>
              <th>Replace</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7}>Loading rules…</td></tr>
            ) : rules.length === 0 ? (
              <tr><td colSpan={7}>No rules configured.</td></tr>
            ) : (
              rules.map((rule) => (
                <tr key={rule.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      disabled={busy}
                      aria-label={`Enable ${rule.name}`}
                      onChange={() => void handleToggle(rule)}
                    />
                  </td>
                  <td>
                    <strong>{rule.name}</strong>
                    {rule.isBuiltin && <small style={{ marginLeft: 6, color: 'var(--muted)' }}>(Built-in)</small>}
                    {rule.scope === 'custom' && rule.valuePattern && (
                      <div><code style={{ fontSize: 11 }}>{rule.valuePattern}</code></div>
                    )}
                  </td>
                  <td>{SCOPE_LABELS[rule.scope]}</td>
                  <td style={{ whiteSpace: 'normal', minWidth: 260 }}>
                    {renderRuleExamples(rule.scope, rule.replacement, rule.valuePattern)}
                  </td>
                  <td className="settings-audit-target" style={{ whiteSpace: 'normal', maxWidth: 220 }}>
                    <code>{rule.pathPattern || '*'}</code>
                  </td>
                  <td><code>{rule.replacement}</code></td>
                  <td>
                    <div className="settings-actions">
                      <button
                        type="button"
                        className="ui-button"
                        title="Edit rule"
                        aria-label={`Edit ${rule.name}`}
                        disabled={busy}
                        onClick={() => openEditForm(rule)}
                      >
                        <Pencil size={13} />
                      </button>
                      {!rule.isBuiltin && (
                        <button
                          type="button"
                          className="ui-button"
                          title="Delete rule"
                          aria-label={`Delete ${rule.name}`}
                          disabled={busy}
                          onClick={() => void handleDelete(rule)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
