import { useState, type ClipboardEvent, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  Plus,
  Save,
  Search,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  WrapText,
  X,
} from 'lucide-react';
import {
  applyParamsToUrl,
  buildCurlCommand,
  extractParamsFromUrl,
  isCurlCommand,
  parseCurlCommand,
} from './curl';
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

function JsonHighlightedView({ text }: { text: string }) {
  if (text.length > 300_000) {
    return <>{text}</>;
  }
  const nodes: ReactNode[] = [];
  const tokenRe = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const token = match[0];
    let cls = 'json-num';
    if (token.startsWith('"')) {
      cls = token.endsWith(':') ? 'json-key' : 'json-str';
    } else if (token === 'true' || token === 'false') {
      cls = 'json-bool';
    } else if (token === 'null') {
      cls = 'json-null';
    }
    nodes.push(<span key={idx++} className={cls}>{token}</span>);
    last = tokenRe.lastIndex;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return <>{nodes}</>;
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
    onChange(items.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }

  return (
    <div className="rest-kv-wrap">
      {items.length > 0 && (
        <div className="settings-table-wrap">
          <table className="settings-table rest-kv-table">
            <thead>
              <tr>
                <th style={{ width: 34 }} />
                <th>Key</th>
                <th>Value</th>
                <th style={{ width: 38 }} />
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
        </div>
      )}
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

function parseSetCookieHeaders(headers: [string, string][]): Array<{ name: string; value: string; attrs: string }> {
  return headers
    .filter(([k]) => k.toLowerCase() === 'set-cookie')
    .map(([, raw]) => {
      const parts = raw.split(';').map((p) => p.trim()).filter(Boolean);
      const first = parts[0] ?? '';
      const eq = first.indexOf('=');
      return {
        name: eq >= 0 ? first.slice(0, eq) : first,
        value: eq >= 0 ? first.slice(eq + 1) : '',
        attrs: parts.slice(1).join('; '),
      };
    });
}

function SearchHighlightedView({ text, query }: { text: string; query: string }) {
  if (!query || text.length > 300_000) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(re);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? <mark key={i} className="rest-mark">{part}</mark> : part,
      )}
    </>
  );
}

export function RestRequestEditor({ tab, active, onChange, onSend, onSave }: RestRequestEditorProps) {
  const [reqSection, setReqSection] = useState<'params' | 'auth' | 'headers' | 'body'>('params');
  const [resSection, setResSection] = useState<'body' | 'headers' | 'cookies'>('body');
  const [prettyJson, setPrettyJson] = useState(true);
  const [wordWrap, setWordWrap] = useState(true);
  const [resSearchOpen, setResSearchOpen] = useState(false);
  const [resSearch, setResSearch] = useState('');
  const [copiedRes, setCopiedRes] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [curlNotice, setCurlNotice] = useState('');

  const [curlModalOpen, setCurlModalOpen] = useState(false);
  const [curlText, setCurlText] = useState('');
  const [curlError, setCurlError] = useState('');

  function applyImportedCurl(raw: string) {
    const parsed = parseCurlCommand(raw);
    onChange({
      method: parsed.method,
      url: parsed.url,
      params: parsed.params,
      headers: parsed.headers,
      auth: parsed.auth,
      bodyType: parsed.bodyType,
      bodyContent: parsed.bodyContent,
      error: '',
    });
    if (parsed.bodyType !== 'none') setReqSection('body');
    else if (parsed.headers.length > 0) setReqSection('headers');
    else if (parsed.params.length > 0) setReqSection('params');
    setCurlNotice('Imported from cURL');
    setTimeout(() => setCurlNotice(''), 2400);
  }

  function handleUrlPaste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text');
    if (!isCurlCommand(text)) return;
    e.preventDefault();
    try {
      applyImportedCurl(text);
    } catch (err) {
      onChange({ error: err instanceof Error ? err.message : 'Could not parse cURL command.' });
    }
  }

  function handleUrlChange(nextUrl: string) {
    const disabled = tab.params.filter((p) => !p.enabled);
    const extracted = extractParamsFromUrl(nextUrl);
    onChange({ url: nextUrl, params: [...extracted, ...disabled] });
  }

  function handleParamsChange(nextParams: KeyValueItem[]) {
    onChange({ params: nextParams, url: applyParamsToUrl(tab.url, nextParams) });
  }

  function formatRequestBodyJson() {
    try {
      const formatted = JSON.stringify(JSON.parse(tab.bodyContent), null, 2);
      onChange({ bodyContent: formatted });
    } catch {
      // Ignore invalid JSON
    }
  }

  function renderResponseBody(): { text: string; isFormattedJson: boolean } {
    if (!tab.response) return { text: '', isFormattedJson: false };
    if (prettyJson && tab.response.isJson) {
      try {
        return { text: JSON.stringify(JSON.parse(tab.response.body), null, 2), isFormattedJson: true };
      } catch {
        return { text: tab.response.body, isFormattedJson: false };
      }
    }
    return { text: tab.response.body, isFormattedJson: false };
  }

  function downloadResponse() {
    if (!tab.response) return;
    const { text, isFormattedJson } = renderResponseBody();
    const ext = isFormattedJson ? 'json' : 'txt';
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `response.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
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

  const renderedRes = renderResponseBody();
  const resCookies = tab.response ? parseSetCookieHeaders(tab.response.headers) : [];
  const searchMatchCount =
    resSearchOpen && resSearch.trim() && renderedRes.text
      ? Math.max(0, renderedRes.text.toLowerCase().split(resSearch.trim().toLowerCase()).length - 1)
      : 0;

  return (
    <div
      className="rest-editor"
      hidden={!active}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          onSend();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          onSave();
        }
      }}
    >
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
          onChange={(e) => handleUrlChange(e.target.value)}
          onPaste={handleUrlPaste}
          placeholder="Enter URL or paste cURL command…"
          aria-label="Request URL"
        />

        {curlNotice && <span className="settings-status rest-toast" data-tone="positive">{curlNotice}</span>}

        <button
          type="button"
          className="ui-button settings-secondary ssh-icon-btn"
          onClick={() => { setCurlError(''); setCurlText(''); setCurlModalOpen(true); }}
          title="Import cURL"
          aria-label="Import cURL"
        >
          <Terminal size={14} />
        </button>

        <button
          type="button"
          className="ui-button settings-secondary ssh-icon-btn"
          onClick={() => {
            void navigator.clipboard.writeText(buildCurlCommand(tab));
            setCopiedCurl(true);
            setTimeout(() => setCopiedCurl(false), 1200);
          }}
          title="Copy as cURL"
          aria-label="Copy as cURL"
        >
          {copiedCurl ? <Check size={14} /> : <Code2 size={14} />}
        </button>

        <button
          type="submit"
          className="ui-button settings-secondary ssh-icon-btn"
          disabled={tab.sending || !tab.url.trim()}
          title="Send request (Ctrl+Enter)"
          aria-label="Send request"
        >
          <Send size={15} className={tab.sending ? 'ssh-spin' : ''} />
        </button>

        <button
          type="button"
          className="ui-button settings-save ssh-icon-btn"
          onClick={onSave}
          title={tab.savedId ? 'Save request (Ctrl+S)' : 'Save to collection (Ctrl+S)'}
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
                onChange={handleParamsChange}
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
              <div className="ssh-subtab" data-active={resSection === 'cookies'}>
                <button type="button" role="tab" aria-selected={resSection === 'cookies'} className="ssh-subtab-btn" onClick={() => setResSection('cookies')}>
                  Cookies {resCookies.length > 0 ? `(${resCookies.length})` : ''}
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
                  {tab.response.truncated && <span className="settings-status" data-tone="warning">Truncated 5 MB</span>}
                  {resSection === 'body' && (
                    <button
                      type="button"
                      className="ui-button settings-secondary ssh-icon-btn"
                      aria-pressed={resSearchOpen}
                      onClick={() => {
                        setResSearchOpen((v) => !v);
                        if (resSearchOpen) setResSearch('');
                      }}
                      title="Search response"
                      aria-label="Search response"
                    >
                      <Search size={13} />
                    </button>
                  )}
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
                  {resSection === 'body' && (
                    <button
                      type="button"
                      className="ui-button settings-secondary ssh-icon-btn"
                      aria-pressed={wordWrap}
                      onClick={() => setWordWrap((v) => !v)}
                      title="Toggle word wrap"
                      aria-label="Toggle word wrap"
                    >
                      <WrapText size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ui-button settings-secondary ssh-icon-btn"
                    onClick={downloadResponse}
                    title="Download response"
                    aria-label="Download response"
                  >
                    <Download size={13} />
                  </button>
                  <button
                    type="button"
                    className="ui-button settings-secondary ssh-icon-btn"
                    onClick={() => {
                      void navigator.clipboard.writeText(renderedRes.text);
                      setCopiedRes(true);
                      setTimeout(() => setCopiedRes(false), 1200);
                    }}
                    title="Copy response"
                    aria-label="Copy response"
                  >
                    {copiedRes ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </>
              )}
            </div>
          </div>

          {tab.error && <p className="chat-error ssh-sftp-error" role="alert">{tab.error}</p>}

          {resSearchOpen && resSection === 'body' && tab.response && (
            <div className="rest-res-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                value={resSearch}
                onChange={(e) => setResSearch(e.target.value)}
                placeholder="Search in response body…"
                autoFocus
              />
              {resSearch.trim() && <small>{searchMatchCount} matches</small>}
              <button
                type="button"
                className="ssh-subtab-close"
                onClick={() => { setResSearchOpen(false); setResSearch(''); }}
                aria-label="Close search"
              >
                <X size={12} />
              </button>
            </div>
          )}

          <div className="rest-pane-body">
            {tab.sending ? (
              <div className="ssh-empty">Sending request…</div>
            ) : !tab.response ? (
              <div className="ssh-empty">Enter a URL (or paste a cURL command) and click Send.</div>
            ) : resSection === 'body' ? (
              <pre className="rest-response-pre" data-wrap={wordWrap}>
                {resSearch.trim() ? (
                  <SearchHighlightedView text={renderedRes.text} query={resSearch.trim()} />
                ) : renderedRes.isFormattedJson ? (
                  <JsonHighlightedView text={renderedRes.text} />
                ) : (
                  renderedRes.text
                )}
              </pre>
            ) : resSection === 'headers' ? (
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
            ) : resCookies.length === 0 ? (
              <div className="ssh-empty">No Set-Cookie headers in this response.</div>
            ) : (
              <div className="settings-table-wrap">
                <table className="settings-table">
                  <thead><tr><th>Name</th><th>Value</th><th>Attributes</th></tr></thead>
                  <tbody>
                    {resCookies.map((c, i) => (
                      <tr key={`${c.name}-${i}`}>
                        <td><strong>{c.name}</strong></td>
                        <td><code>{c.value}</code></td>
                        <td><small>{c.attrs || '—'}</small></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      {curlModalOpen && (
        <div className="ssh-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setCurlModalOpen(false); }}>
          <div className="ssh-modal" role="dialog" aria-modal="true" aria-label="Import cURL command">
            <header className="ssh-modal-header">
              <strong>Import cURL</strong>
              <button type="button" className="ui-button popup-btn popup-btn-cancel" onClick={() => setCurlModalOpen(false)} aria-label="Close">
                <X size={15} />
              </button>
            </header>
            <div className="ssh-modal-body">
              {curlError && <p className="chat-error" role="alert">{curlError}</p>}
              <label className="ssh-field">
                <span>Paste cURL command (bash or cmd)</span>
                <textarea
                  rows={8}
                  value={curlText}
                  onChange={(e) => setCurlText(e.target.value)}
                  placeholder={"curl -X POST 'https://api.example.com/v1/login' \\\n  -H 'Content-Type: application/json' \\\n  -d '{\"email\":\"admin@example.com\"}'"}
                  autoFocus
                  spellCheck={false}
                />
              </label>
              <footer className="ssh-modal-footer">
                <button type="button" className="ui-button popup-btn popup-btn-cancel" onClick={() => setCurlModalOpen(false)} title="Cancel" aria-label="Cancel">
                  <X size={15} />
                </button>
                <button
                  type="button"
                  className="ui-button popup-btn popup-btn-confirm"
                  disabled={!curlText.trim()}
                  onClick={() => {
                    try {
                      applyImportedCurl(curlText);
                      setCurlModalOpen(false);
                    } catch (err) {
                      setCurlError(err instanceof Error ? err.message : 'Invalid cURL command');
                    }
                  }}
                  title="Import cURL"
                  aria-label="Import cURL"
                >
                  <Check size={16} />
                </button>
              </footer>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
