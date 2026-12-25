import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check, ChevronDown, ChevronRight, Eye, EyeOff, Globe, Pencil, Plus, Power, RefreshCw, Terminal, Trash2, Zap,
} from 'lucide-react';
import { api } from '../lib/api';

type ApiFormat = 'openai-compatible' | 'anthropic-messages';

type ExternalPreset = {
  id: string;
  label: string;
  apiFormat: ApiFormat;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
};

type ExternalProvider = {
  id: string;
  name: string;
  preset: string;
  apiFormat: ApiFormat;
  baseUrl: string;
  models: string[];
  enabled: boolean;
  hasApiKey: boolean;
  maskedKey: string;
};

function tokenizeCurl(text: string): string[] {
  if (!text || text.length > 65536) throw new Error('Paste a cURL example up to 64 KB.');
  const out: string[] = [];
  let word = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && quote !== "'") {
      if (text[i + 1] === '\r') i++;
      if (text[++i] === '\n') continue;
      if (i >= text.length) throw new Error('Incomplete cURL escape.');
      word += text[i];
    } else if (quote) {
      if (c === quote) quote = '';
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (/\s/.test(c)) {
      if (word) out.push(word);
      word = '';
    } else if (/[;|&<>`$]/.test(c)) {
      throw new Error('Only literal cURL arguments are supported.');
    } else {
      word += c;
    }
  }
  if (quote) throw new Error('Unclosed cURL quote.');
  if (word) out.push(word);
  return out;
}

function parseCurlSnippet(text: string): {
  name: string;
  apiFormat: ApiFormat;
  baseUrl: string;
  apiKey: string;
  model: string;
} {
  const args = tokenizeCurl(text);
  if (!/^curl(?:\.exe)?$/i.test(args[0] ?? '')) throw new Error('Expected a curl command.');
  let url = '';
  let apiKey = '';
  let model = '';
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if ((arg === '-X' || arg === '--request') && /^post$/i.test(args[i + 1] ?? '')) {
      i++;
      continue;
    }
    if (arg === '-H' || arg === '--header') {
      const header = (args[++i] ?? '').trim();
      const match = /^(?:authorization:\s*bearer\s+|x-api-key:\s*)([^\s$`]+)$/i.exec(header);
      if (match) apiKey = match[1];
      continue;
    }
    if (['-d', '--data', '--data-raw', '--data-binary', '--json'].includes(arg)) {
      try {
        const body = JSON.parse(args[++i] ?? '{}') as { model?: unknown };
        if (typeof body.model === 'string') model = body.model;
      } catch {
        throw new Error('Expected literal JSON request body.');
      }
      continue;
    }
    if (!url && (arg === '--url' || /^https?:\/\//i.test(arg))) {
      url = arg === '--url' ? (args[++i] ?? '') : arg;
    }
  }
  if (!url) throw new Error('Could not find URL in cURL command.');
  const u = new URL(url);
  let p = u.pathname.replace(/\/+$/, '');
  let apiFormat: ApiFormat = 'openai-compatible';
  if (p.endsWith('/messages')) {
    apiFormat = 'anthropic-messages';
    p = p.slice(0, -'/messages'.length);
  } else if (p.endsWith('/chat/completions')) {
    p = p.slice(0, -'/chat/completions'.length);
  } else if (p.endsWith('/responses')) {
    p = p.slice(0, -'/responses'.length);
  }
  return {
    name: u.hostname.replace(/^api\./, ''),
    apiFormat,
    baseUrl: `${u.origin}${p}`,
    apiKey,
    model,
  };
}

export function ExternalProvidersSettings() {
  const [providers, setProviders] = useState<ExternalProvider[]>([]);
  const [presets, setPresets] = useState<ExternalPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [expanded, setExpanded] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [preset, setPreset] = useState('openrouter');
  const [name, setName] = useState('OpenRouter');
  const [apiFormat, setApiFormat] = useState<ApiFormat>('openai-compatible');
  const [baseUrl, setBaseUrl] = useState('https://openrouter.ai/api/v1');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [modelsText, setModelsText] = useState('anthropic/claude-sonnet-4');
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [curlOpen, setCurlOpen] = useState(false);
  const [curlText, setCurlText] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api<{ providers: ExternalProvider[]; presets: ExternalPreset[] }>('/api/external/providers', {
        cache: 'no-store',
      });
      setProviders(data.providers);
      setPresets(data.presets);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load external providers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    const def = presets[0];
    setEditingId(null);
    setPreset(def?.id ?? 'openrouter');
    setName(def?.label ?? 'OpenRouter');
    setApiFormat(def?.apiFormat ?? 'openai-compatible');
    setBaseUrl(def?.baseUrl ?? 'https://openrouter.ai/api/v1');
    setApiKey('');
    setShowKey(false);
    setModelsText(def?.defaultModel ?? '');
    setDiscoveredModels([]);
    setCurlOpen(false);
    setCurlText('');
    setError('');
    setNotice('');
    setExpanded(true);
    setFormOpen(true);
  }

  function openEdit(item: ExternalProvider) {
    setEditingId(item.id);
    setPreset(item.preset);
    setName(item.name);
    setApiFormat(item.apiFormat);
    setBaseUrl(item.baseUrl);
    setApiKey('');
    setShowKey(false);
    setModelsText(item.models.join(', '));
    setDiscoveredModels([]);
    setCurlOpen(false);
    setCurlText('');
    setError('');
    setNotice('');
    setExpanded(true);
    setFormOpen(true);
  }

  function applyPreset(nextId: string) {
    setPreset(nextId);
    const p = presets.find((item) => item.id === nextId);
    if (!p) return;
    if (!editingId) setName(p.id === 'custom' ? '' : p.label);
    setApiFormat(p.apiFormat);
    setBaseUrl(p.baseUrl);
    if (p.defaultModel) setModelsText(p.defaultModel);
    setDiscoveredModels([]);
  }

  function applyCurl() {
    setError('');
    try {
      const parsed = parseCurlSnippet(curlText);
      setPreset('custom');
      if (!editingId || !name.trim()) setName(parsed.name);
      setApiFormat(parsed.apiFormat);
      setBaseUrl(parsed.baseUrl);
      if (parsed.apiKey) setApiKey(parsed.apiKey);
      if (parsed.model) setModelsText(parsed.model);
      setCurlOpen(false);
      setNotice('Filled provider fields from cURL.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid cURL command.');
    }
  }

  function parseModelsList(): string[] {
    return [...new Set(modelsText.split(',').map((s) => s.trim()).filter(Boolean))];
  }

  function toggleDiscoveredModel(id: string) {
    const current = new Set(parseModelsList());
    if (current.has(id)) current.delete(id);
    else current.add(id);
    setModelsText([...current].join(', '));
  }

  async function handleFetchModels() {
    if (fetchingModels || busy) return;
    setFetchingModels(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ models: string[] }>('/api/external/providers/fetch-models', {
        method: 'POST',
        body: JSON.stringify({
          ...(editingId ? { providerId: editingId } : {}),
          baseUrl,
          apiFormat,
          apiKey,
        }),
      });
      setDiscoveredModels(res.models);
      if (!modelsText.trim() && res.models[0]) setModelsText(res.models[0]);
      setNotice(`Found ${res.models.length} model(s). Click to add/remove.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fetch models.');
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleTest() {
    if (testing || busy) return;
    const firstModel = parseModelsList()[0];
    if (!firstModel) {
      setError('Enter at least one model ID to test.');
      return;
    }
    setTesting(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ ok: boolean; detail: string }>('/api/external/providers/test', {
        method: 'POST',
        body: JSON.stringify({
          ...(editingId ? { providerId: editingId } : {}),
          baseUrl,
          apiFormat,
          apiKey,
          modelId: firstModel,
        }),
      });
      setNotice(res.detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setTesting(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const models = parseModelsList();
    if (!models.length) {
      setError('Enter at least one model ID.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const payload = {
        name: name.trim(),
        preset,
        apiFormat,
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() || !editingId ? { apiKey: apiKey.trim() } : {}),
        models,
      };
      if (editingId) {
        await api(`/api/external/providers/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await api('/api/external/providers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setFormOpen(false);
      setEditingId(null);
      await load();
      window.dispatchEvent(new Event('external-providers-changed'));
      setNotice('Provider saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save provider.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(item: ExternalProvider) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/external/providers/${encodeURIComponent(item.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !item.enabled }),
      });
      await load();
      window.dispatchEvent(new Event('external-providers-changed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update provider.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: ExternalProvider) {
    if (busy) return;
    if (!window.confirm(`Delete external provider "${item.name}"?`)) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/external/providers/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      if (editingId === item.id) setFormOpen(false);
      await load();
      window.dispatchEvent(new Event('external-providers-changed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete provider.');
    } finally {
      setBusy(false);
    }
  }

  const selectedSet = new Set(parseModelsList());
  const enabledCount = providers.filter((p) => p.enabled).length;

  return (
    <section className="settings-card external-card" aria-labelledby="external-providers-heading">
      <div className="settings-card-toolbar external-card-header">
        <button
          type="button"
          className="external-card-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <Globe size={17} aria-hidden="true" />
          <h3 id="external-providers-heading">External coding providers</h3>
          <span
            className="settings-status"
            data-tone={enabledCount > 0 ? 'positive' : undefined}
          >
            {loading && !providers.length
              ? '…'
              : providers.length > 0
                ? `${enabledCount}/${providers.length}`
                : '0'}
          </span>
        </button>
        <div className="external-card-controls">
          {!formOpen && (
            <button
              type="button"
              className="ui-button settings-secondary settings-compact-btn"
              aria-label="Add external provider"
              title="Add external provider"
              onClick={openCreate}
            >
              <Plus size={14} aria-hidden="true" />
              <span>Add</span>
            </button>
          )}
          <button
            type="button"
            className="ui-button settings-secondary settings-compact-btn external-expand-btn"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse external providers' : 'Expand external providers'}
            title={expanded ? 'Collapse' : 'Expand'}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="external-card-body">
          {error && <p className="chat-error" role="alert">{error}</p>}
          {notice && <p className="settings-status" data-tone="positive" role="status">{notice}</p>}

          {formOpen && (
            <form className="settings-form external-form" onSubmit={save}>
              <div className="external-form-head">
                <strong>{editingId ? 'Edit provider' : 'New provider'}</strong>
                <button
                  type="button"
                  className="ui-button settings-secondary settings-compact-btn"
                  onClick={() => setCurlOpen((v) => !v)}
                >
                  <Terminal size={13} aria-hidden="true" />
                  {curlOpen ? 'Hide cURL' : 'Import cURL'}
                </button>
              </div>

              {curlOpen && (
                <div className="external-curl-box">
                  <textarea
                    rows={4}
                    placeholder={'curl https://api.example.com/v1/chat/completions -H "Authorization: Bearer sk-..." -d \'{"model":"..."}\''}
                    value={curlText}
                    onChange={(e) => setCurlText(e.target.value)}
                  />
                  <div className="settings-actions">
                    <button type="button" className="ui-button settings-secondary settings-compact-btn" onClick={applyCurl}>
                      Parse &amp; Fill
                    </button>
                  </div>
                </div>
              )}

              <div className="external-form-grid">
                <label>
                  Preset
                  <span className="settings-select-wrap">
                    <select
                      className="settings-select"
                      disabled={busy}
                      value={preset}
                      onChange={(e) => applyPreset(e.target.value)}
                    >
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                    <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                  </span>
                </label>

                <label>
                  Name
                  <input
                    type="text"
                    required
                    maxLength={60}
                    disabled={busy}
                    placeholder="My Provider"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>

                <label>
                  API Format
                  <span className="settings-select-wrap">
                    <select
                      className="settings-select"
                      disabled={busy}
                      value={apiFormat}
                      onChange={(e) => setApiFormat(e.target.value as ApiFormat)}
                    >
                      <option value="openai-compatible">OpenAI-compatible (/chat/completions)</option>
                      <option value="anthropic-messages">Anthropic Messages (/messages)</option>
                    </select>
                    <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                  </span>
                </label>

                <label>
                  Base URL
                  <input
                    type="url"
                    required
                    maxLength={512}
                    disabled={busy}
                    placeholder="https://openrouter.ai/api/v1"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                  />
                </label>
              </div>

              <label>
                API Key {editingId && '(leave blank to keep existing)'}
                <div className="password-input-wrap">
                  <input
                    type={showKey ? 'text' : 'password'}
                    maxLength={1024}
                    disabled={busy}
                    placeholder={editingId ? '•••••••• (unchanged)' : 'sk-...'}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                  <button
                    type="button"
                    className="password-toggle-btn"
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    onClick={() => setShowKey((v) => !v)}
                  >
                    {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </label>

              <label>
                Model IDs (comma-separated)
                <input
                  type="text"
                  required
                  disabled={busy}
                  placeholder="anthropic/claude-sonnet-4, deepseek/deepseek-chat"
                  value={modelsText}
                  onChange={(e) => setModelsText(e.target.value)}
                />
              </label>

              <div className="settings-actions">
                <button
                  type="button"
                  className="ui-button settings-secondary settings-compact-btn"
                  disabled={busy || fetchingModels || !baseUrl.trim()}
                  onClick={() => void handleFetchModels()}
                >
                  <RefreshCw size={13} className={fetchingModels ? 'ssh-spin' : undefined} aria-hidden="true" />
                  {fetchingModels ? 'Fetching…' : 'Fetch models'}
                </button>
                <button
                  type="button"
                  className="ui-button settings-secondary settings-compact-btn"
                  disabled={busy || testing || !baseUrl.trim()}
                  onClick={() => void handleTest()}
                >
                  <Zap size={13} aria-hidden="true" />
                  {testing ? 'Testing…' : 'Test'}
                </button>
              </div>

              {discoveredModels.length > 0 && (
                <div className="external-provider-models" role="group" aria-label="Discovered models">
                  {discoveredModels.slice(0, 40).map((id) => {
                    const active = selectedSet.has(id);
                    return (
                      <button
                        key={id}
                        type="button"
                        className="ui-button external-model-chip"
                        aria-pressed={active}
                        onClick={() => toggleDiscoveredModel(id)}
                      >
                        {active && <Check size={12} aria-hidden="true" />}
                        <span>{id}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="external-form-footer">
                <button type="submit" className="ui-button settings-save" disabled={busy}>
                  <Check size={16} aria-hidden="true" />
                  {busy ? 'Saving…' : editingId ? 'Update provider' : 'Add provider'}
                </button>
                <button
                  type="button"
                  className="ui-button settings-secondary"
                  disabled={busy}
                  onClick={() => { setFormOpen(false); setEditingId(null); }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {loading && !providers.length ? (
            <p className="external-empty" role="status">Loading providers…</p>
          ) : providers.length === 0 ? (
            <p className="external-empty">No external providers configured yet.</p>
          ) : (
            <ul className="external-provider-list">
              {providers.map((item) => (
                <li
                  className="external-provider-card"
                  data-enabled={item.enabled ? 'true' : 'false'}
                  key={item.id}
                >
                  <div className="external-provider-head">
                    <div className="external-provider-title">
                      <span
                        className="external-status-dot"
                        data-enabled={item.enabled ? 'true' : 'false'}
                        aria-hidden="true"
                      />
                      <strong>{item.name}</strong>
                      <span className="external-format-badge" title={item.apiFormat}>
                        {item.apiFormat === 'anthropic-messages' ? 'Anthropic' : 'OpenAI'}
                      </span>
                    </div>
                    <div className="external-provider-actions">
                      <button
                        type="button"
                        className="ui-button settings-compact-btn"
                        data-active={item.enabled ? 'true' : 'false'}
                        aria-label={item.enabled ? `Disable ${item.name}` : `Enable ${item.name}`}
                        title={item.enabled ? 'Disable' : 'Enable'}
                        disabled={busy}
                        onClick={() => void toggleEnabled(item)}
                      >
                        <Power size={13} />
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-compact-btn"
                        aria-label={`Edit ${item.name}`}
                        title="Edit"
                        disabled={busy}
                        onClick={() => openEdit(item)}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-compact-btn settings-danger"
                        aria-label={`Delete ${item.name}`}
                        title="Delete"
                        disabled={busy}
                        onClick={() => void remove(item)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="external-provider-meta">
                    <span className="external-provider-url" title={item.baseUrl}>{item.baseUrl}</span>
                    {item.hasApiKey && <code className="external-provider-key">{item.maskedKey}</code>}
                  </div>
                  <div className="external-provider-tags" title={item.models.join(', ')}>
                    {item.models.slice(0, 6).map((m) => (
                      <span className="external-model-tag" key={m}>{m}</span>
                    ))}
                    {item.models.length > 6 && (
                      <span className="external-model-tag external-model-more">
                        +{item.models.length - 6}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
