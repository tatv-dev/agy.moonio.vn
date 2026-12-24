import { useState } from 'react';
import { Check, ChevronDown, Copy, Plus, Save, Send, Sparkles, Trash2 } from 'lucide-react';
import {
  HTTP_METHODS,
  type HttpMethod,
  type KeyValueItem,
  type RestAuthConfig,
  type RestBodyType,
  type RestOpenTab,
} from './types';

interface RestRequestEditorProps {
  tab: RestOpenTab;
  active: boolean;
  onChange: (patch: Partial<RestOpenTab>) => void;
  onSend: () => void;
  onSave: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function KeyValueTable({
  items,
  keyPlaceholder,
  valuePlaceholder,
  onChange,
}: {
  items: KeyValueItem[];
  keyPlaceholder: string;
  valuePlaceholder: string;
  onChange: (next: KeyValueItem[]) => void;
}) {
  function updateRow(idx: number, patch: Partial<KeyValueItem>) {
    const next = items.map((item, i) => (i === idx ? { ...item, ...patch } : item));
    onChange(next);
  }

  return (
    <div className="rest-kv-wrap">
      <table className="settings-table rest-kv-table">
        <thead>
          <tr>
            <th style={{ width: 34 }} />
            <th>Key</th>
            <th>Value</th>
            <th style={{ width: 36 }} />
          </tr>
        </thead>
        <tbody>
          {items.map((row, idx) => (
            <tr key={idx}>
              <td className="settings-cell-center">
                <input
                  type="checkbox"
                  checked={row.enabled}
                  onChange={(e) => updateRow(idx, { enabled: e.target.checked })}
                  aria-label="Enable row"
                />
              </td>
              <td>
                <input
                  type="text"
                  value={row.key}
                  placeholder={keyPlaceholder}
                  onChange={(e) => updateRow(idx, { key: e.target.value })}
                />
              </td>
              <td>
                <input
                  type="text"
                  value={row.value}
                  placeholder={valuePlaceholder}
                  onChange={(e) => updateRow(idx, { value: e.target.value })}
                />
              </td>
              <td className="settings-cell-center">
                <button
                  type="button"
                  className="ui-button settings-danger ssh-icon-btn"
                  onClick={() => onChange(items.filter((_, i) => i !== idx))}
                  title="Remove row"
                  aria-label="Remove row"
                >
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="rest-kv-add">
        <button
          type="button"
          className="ui-button settings-secondary ssh-icon-btn"
          onClick={() => onChange([...items, { key: '', value: '', enabled: true }])}
          title="Add row"
          aria-label="Add row"
        >
          <Plus size={14} />
        </button>
      </div>
    </div>
  );
}

export function RestRequestEditor({ tab, active, onChange, onSend, onSave }: RestRequestEditorProps) {
  const [reqSection, setReqSection] = useState<'params' | 'auth' | 'headers' | 'body'>('params');
  const [resSection, setResSection] = useState<'body' | 'headers'>('body');
  const [prettyJson, setPrettyJson] = useState(true);
  const [copied, setCopied] = useState(false);

  function formatRequestBodyJson() {
    try {
      const formatted = JSON.stringify(JSON.parse(tab.bodyContent), null, 2);
      onChange({ bodyContent: formatted });
    } catch {
      // Ignore invalid JSON
    }
  }

  function renderResponseBody(): string {
    if (!tab.response) return '';
    if (prettyJson && tab.response.isJson) {
      try {
        return JSON.stringify(JSON.parse(tab.response.body), null, 2);
      } catch {
        return tab.response.body;
      }
    }
    return tab.response.body;
  }

  const statusTone = !tab.response
    ? undefined
    : tab.response.status >= 200 && tab.response.status < 300
      ? 'positive'
      : tab.response.status >= 400 && tab.response.status < 500
        ? 'warning'
        : tab.response.status >= 500
          ? 'danger'
          : undefined;

  return (
    <div className="rest-editor" hidden={!active}>
      <form
        className="rest-url-bar"
        onSubmit={(e) => {
          e.preventDefault();
          onSend();
        }}
      >
        <span className="settings-select-wrap rest-method-select" data-method={tab.method}>
          <select
            className="settings-select"
            value={tab.method}
            aria-label="HTTP method"
            onChange={(e) => onChange({ method: e.target.value as HttpMethod })}
          >
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
        </span>

        <input
          type="text"
          className="rest-url-input"
          value={tab.url}
          onChange={(e) => onChange({ url: e.target.value })}
          placeholder="https://api.example.com/v1/users"
          aria-label="Request URL"
        />

        <button
          type="submit"
          className="ui-button settings-secondary ssh-icon-btn"
          disabled={tab.sending || !tab.url.trim()}
          title="Send request (Enter)"
          aria-label="Send request"
        >
          <Send size={15} className={tab.sending ? 'ssh-spin' : ''} />
        </button>

        <button
          type="button"
          className="ui-button settings-save ssh-icon-btn"
          onClick={onSave}
          title={tab.savedId ? 'Save request' : 'Save to collection'}
          aria-label="Save request"
        >
          <Save size={15} />
        </button>
      </form>

      <div className="rest-split">
        <section className="rest-pane">
          <div className="ssh-subtabs">
            <div className="ssh-subtabs-list" role="tablist">
              {(['params', 'auth', 'headers', 'body'] as const).map((sec) => {
                const count =
                  sec === 'params'
                    ? tab.params.filter((p) => p.enabled && p.key.trim()).length
                    : sec === 'headers'
                      ? tab.headers.filter((h) => h.enabled && h.key.trim()).length
                      : 0;
                return (
                  <div key={sec} className="ssh-subtab" data-active={reqSection === sec}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={reqSection === sec}
                      className="ssh-subtab-btn"
                      onClick={() => setReqSection(sec)}
                    >
                      <span>{sec.charAt(0).toUpperCase() + sec.slice(1)}</span>
                      {count > 0 && <small className="rest-badge-count">{count}</small>}
                    </button>
                  </div>
                );
              })}
            </div>

            {reqSection === 'body' && tab.bodyType === 'json' && (
              <button
                type="button"
                className="ui-button settings-secondary ssh-icon-btn"
                onClick={formatRequestBodyJson}
                title="Format JSON"
                aria-label="Format JSON"
              >
                <Sparkles size={13} />
              </button>
            )}
          </div>

          <div className="rest-pane-body">
            {reqSection === 'params' && (
              <KeyValueTable
                items={tab.params}
                keyPlaceholder="param"
                valuePlaceholder="value"
                onChange={(params) => onChange({ params })}
              />
            )}

            {reqSection === 'headers' && (
              <KeyValueTable
                items={tab.headers}
                keyPlaceholder="Header-Name"
                valuePlaceholder="value"
                onChange={(headers) => onChange({ headers })}
              />
            )}

            {reqSection === 'auth' && (
              <div className="rest-auth-box">
                <label className="ssh-field">
                  <span>Auth type</span>
                  <span className="settings-select-wrap">
                    <select
                      className="settings-select"
                      value={tab.auth.type}
                      onChange={(e) => {
                        const t = e.target.value as RestAuthConfig['type'];
                        if (t === 'none') onChange({ auth: { type: 'none' } });
                        else if (t === 'bearer') onChange({ auth: { type: 'bearer', token: '' } });
                        else if (t === 'basic') onChange({ auth: { type: 'basic', username: '', password: '' } });
                        else onChange({ auth: { type: 'apikey', key: 'X-API-Key', value: '', addTo: 'header' } });
                      }}
                    >
                      <option value="none">No Auth</option>
                      <option value="bearer">Bearer Token</option>
                      <option value="basic">Basic Auth</option>
                      <option value="apikey">API Key</option>
                    </select>
                    <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                  </span>
                </label>

                {tab.auth.type === 'bearer' && (
                  <label className="ssh-field">
                    <span>Token</span>
                    <input
                      type="text"
                      value={tab.auth.token}
                      onChange={(e) => onChange({ auth: { type: 'bearer', token: e.target.value } })}
                      placeholder="eyJhbGciOi..."
                    />
                  </label>
                )}

                {tab.auth.type === 'basic' && (
                  <div className="ssh-form-grid">
                    <label className="ssh-field">
                      <span>Username</span>
                      <input
                        type="text"
                        value={tab.auth.username}
                        onChange={(e) =>
                          onChange({
                            auth: {
                              type: 'basic',
                              username: e.target.value,
                              password: tab.auth.type === 'basic' ? tab.auth.password : '',
                            },
                          })
                        }
                      />
                    </label>
                    <label className="ssh-field">
                      <span>Password</span>
                      <input
                        type="password"
                        value={tab.auth.password}
                        onChange={(e) =>
                          onChange({
                            auth: {
                              type: 'basic',
                              username: tab.auth.type === 'basic' ? tab.auth.username : '',
                              password: e.target.value,
                            },
                          })
                        }
                      />
                    </label>
                  </div>
                )}

                {tab.auth.type === 'apikey' && (
                  <div className="ssh-form-grid">
                    <label className="ssh-field">
                      <span>Key</span>
                      <input
                        type="text"
                        value={tab.auth.key}
                        onChange={(e) =>
                          onChange({
                            auth: {
                              type: 'apikey',
                              key: e.target.value,
                              value: tab.auth.type === 'apikey' ? tab.auth.value : '',
                              addTo: tab.auth.type === 'apikey' ? tab.auth.addTo : 'header',
                            },
                          })
                        }
                      />
                    </label>
                    <label className="ssh-field">
                      <span>Value</span>
                      <input
                        type="text"
                        value={tab.auth.value}
                        onChange={(e) =>
                          onChange({
                            auth: {
                              type: 'apikey',
                              key: tab.auth.type === 'apikey' ? tab.auth.key : 'X-API-Key',
                              value: e.target.value,
                              addTo: tab.auth.type === 'apikey' ? tab.auth.addTo : 'header',
                            },
                          })
                        }
                      />
                    </label>
                    <label className="ssh-field ssh-field-full">
                      <span>Add to</span>
                      <span className="settings-select-wrap">
                        <select
                          className="settings-select"
                          value={tab.auth.addTo}
                          onChange={(e) =>
                            onChange({
                              auth: {
                                type: 'apikey',
                                key: tab.auth.type === 'apikey' ? tab.auth.key : 'X-API-Key',
                                value: tab.auth.type === 'apikey' ? tab.auth.value : '',
                                addTo: e.target.value as 'header' | 'query',
                              },
                            })
                          }
                        >
                          <option value="header">Header</option>
                          <option value="query">Query Params</option>
                        </select>
                        <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                      </span>
                    </label>
                  </div>
                )}
              </div>
            )}

            {reqSection === 'body' && (
              <div className="rest-body-box">
                <div className="rest-body-types">
                  {(['none', 'json', 'raw', 'urlencoded'] as RestBodyType[]).map((bt) => (
                    <label key={bt} className="settings-toggle">
                      <input
                        type="radio"
                        name={`body-${tab.tabId}`}
                        checked={tab.bodyType === bt}
                        onChange={() => onChange({ bodyType: bt })}
                      />
                      {bt === 'urlencoded' ? 'x-www-form-urlencoded' : bt.toUpperCase()}
                    </label>
                  ))}
                </div>
                {tab.bodyType !== 'none' ? (
                  <textarea
                    className="rest-body-textarea"
                    value={tab.bodyContent}
                    onChange={(e) => onChange({ bodyContent: e.target.value })}
                    placeholder={
                      tab.bodyType === 'json'
                        ? '{\n  "key": "value"\n}'
                        : tab.bodyType === 'urlencoded'
                          ? 'key1=value1&key2=value2'
                          : 'Raw request body…'
                    }
                    spellCheck={false}
                  />
                ) : (
                  <div className="ssh-empty">This request does not have a body.</div>
                )}
              </div>
            )}
          </div>
        </section>

        <section className="rest-pane rest-response-pane">
          <div className="ssh-subtabs">
            <div className="ssh-subtabs-list" role="tablist">
              <div className="ssh-subtab" data-active={resSection === 'body'}>
                <button type="button" role="tab" aria-selected={resSection === 'body'} className="ssh-subtab-btn" onClick={() => setResSection('body')}>
                  Response Body
                </button>
              </div>
              <div className="ssh-subtab" data-active={resSection === 'headers'}>
                <button type="button" role="tab" aria-selected={resSection === 'headers'} className="ssh-subtab-btn" onClick={() => setResSection('headers')}>
                  Headers {tab.response ? `(${tab.response.headers.length})` : ''}
                </button>
              </div>
            </div>

            <div className="ssh-subtabs-add">
              {tab.response && (
                <>
                  <span className="settings-status" data-tone={statusTone}>
                    {tab.response.status} {tab.response.statusText}
                  </span>
                  <span className="settings-status">{tab.response.durationMs} ms</span>
                  <span className="settings-status">{formatBytes(tab.response.sizeBytes)}</span>
                  {tab.response.isJson && resSection === 'body' && (
                    <button
                      type="button"
                      className="ui-button settings-secondary ssh-icon-btn"
                      aria-pressed={prettyJson}
                      onClick={() => setPrettyJson((v) => !v)}
                      title={prettyJson ? 'Raw' : 'Pretty JSON'}
                      aria-label={prettyJson ? 'Raw' : 'Pretty JSON'}
                    >
                      <Sparkles size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ui-button settings-secondary ssh-icon-btn"
                    onClick={() => {
                      void navigator.clipboard.writeText(renderResponseBody());
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1200);
                    }}
                    title="Copy response"
                    aria-label="Copy response"
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </>
              )}
            </div>
          </div>

          {tab.error && <p className="chat-error ssh-sftp-error" role="alert">{tab.error}</p>}

          <div className="rest-pane-body">
            {tab.sending ? (
              <div className="ssh-empty">Sending request…</div>
            ) : !tab.response ? (
              <div className="ssh-empty">Enter a URL and click Send to inspect the response.</div>
            ) : resSection === 'body' ? (
              <pre className="rest-response-pre">{renderResponseBody()}</pre>
            ) : (
              <div className="settings-table-wrap">
                <table className="settings-table">
                  <thead><tr><th>Header</th><th>Value</th></tr></thead>
                  <tbody>
                    {tab.response.headers.map(([k, v], i) => (
                      <tr key={`${k}-${i}`}>
                        <td><strong>{k}</strong></td>
                        <td><code>{v}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
