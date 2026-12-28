import { useEffect, useRef, useState, type CSSProperties, type ClipboardEvent, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  Clock,
  Code2,
  Cookie,
  Copy,
  Download,
  Eraser,
  Eye,
  FileCode2,
  FileJson,
  FlaskConical,
  HardDrive,
  KeyRound,
  List,
  ListFilter,
  Maximize2,
  Minimize2,
  Plus,
  Save,
  ScrollText,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  WrapText,
  X,
  XCircle,
} from 'lucide-react';
import '../../styles/rest-editor-mobile.css';
import { SidebarSplitter, clamp } from '../SidebarSplitter';
import { CODE_LANGUAGES, CODE_LANGUAGE_LABELS, generateCodeSnippet, type CodeLanguage } from './codegen';
import {
  applyParamsToUrl,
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
  activeEnvVariables?: KeyValueItem[];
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

function serializeBulkKv(items: KeyValueItem[]): string {
  return items
    .filter((item) => item.key.trim() || item.value.trim())
    .map((item) => `${item.enabled ? '' : '# '}${item.key}: ${item.value}`)
    .join('\n');
}

function parseBulkKv(text: string): KeyValueItem[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const enabled = !line.startsWith('#');
      const clean = enabled ? line : line.slice(1).trim();
      const colon = clean.indexOf(':');
      if (colon >= 0) {
        return { key: clean.slice(0, colon).trim(), value: clean.slice(colon + 1).trim(), enabled };
      }
      const eq = clean.indexOf('=');
      if (eq >= 0) {
        return { key: clean.slice(0, eq).trim(), value: clean.slice(eq + 1).trim(), enabled };
      }
      return { key: clean, value: '', enabled };
    });
}

function decodeFormPart(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

function parseUrlEncoded(text: string): KeyValueItem[] {
  if (!text.trim()) return [];
  return text.split('&').map((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return { key: decodeFormPart(part), value: '', enabled: true };
    return {
      key: decodeFormPart(part.slice(0, eq)),
      value: decodeFormPart(part.slice(eq + 1)),
      enabled: true,
    };
  });
}

function serializeUrlEncoded(items: KeyValueItem[]): string {
  return items
    .filter((item) => item.enabled && (item.key.length > 0 || item.value.length > 0))
    .map((item) => `${encodeURIComponent(item.key)}=${encodeURIComponent(item.value)}`)
    .join('&');
}

function KeyValueTable({
  items,
  keyPlaceholder,
  valuePlaceholder,
  onChange,
  bulkEditable = false,
  headerActions,
}: {
  items: KeyValueItem[];
  keyPlaceholder: string;
  valuePlaceholder: string;
  onChange: (next: KeyValueItem[]) => void;
  bulkEditable?: boolean;
  headerActions?: ReactNode;
}) {
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkText, setBulkText] = useState('');

  function updateRow(idx: number, patch: Partial<KeyValueItem>) {
    onChange(items.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }

  function toggleBulk() {
    if (!bulkMode) {
      setBulkText(serializeBulkKv(items));
      setBulkMode(true);
    } else {
      onChange(parseBulkKv(bulkText));
      setBulkMode(false);
    }
  }

  return (
    <div className="rest-kv-wrap">
      <div className="rest-kv-bar">
        <div className="rest-quick-chips">{headerActions}</div>
        <div className="rest-kv-bar-actions">
          {!bulkMode && (
            <button
              type="button"
              className="rest-kv-tool-btn"
              onClick={() => onChange([...items, { key: '', value: '', enabled: true }])}
              title="Add row"
              aria-label="Add row"
            >
              <Plus size={12} />
              <span>Add</span>
            </button>
          )}
          {bulkEditable && (
            <button
              type="button"
              className="rest-kv-tool-btn"
              data-active={bulkMode || undefined}
              onClick={toggleBulk}
            >
              {bulkMode ? <List size={12} /> : <FileCode2 size={12} />}
              <span>{bulkMode ? 'Key-Value' : 'Bulk Edit'}</span>
            </button>
          )}
        </div>
      </div>

      {bulkMode ? (
        <textarea
          className="rest-bulk-textarea"
          value={bulkText}
          onChange={(e) => {
            setBulkText(e.target.value);
            onChange(parseBulkKv(e.target.value));
          }}
          placeholder={`${keyPlaceholder}: ${valuePlaceholder}\n# disabled_key: value`}
          spellCheck={false}
        />
      ) : (
        <div className="rest-kv-card">
          <div className="rest-kv-head">
            <span />
            <span>Key</span>
            <span>Value</span>
            <span />
          </div>
          {items.length === 0 ? (
            <button
              type="button"
              className="rest-kv-empty"
              onClick={() => onChange([{ key: '', value: '', enabled: true }])}
            >
              <Plus size={12} aria-hidden="true" />
              <span>No items yet — click to add a row</span>
            </button>
          ) : (
            items.map((row, idx) => (
              <div key={idx} className="rest-kv-row">
                <input
                  type="checkbox"
                  checked={row.enabled}
                  onChange={(e) => updateRow(idx, { enabled: e.target.checked })}
                  aria-label="Enable row"
                />
                <input
                  type="text"
                  value={row.key}
                  placeholder={keyPlaceholder}
                  onChange={(e) => updateRow(idx, { key: e.target.value })}
                />
                <input
                  type="text"
                  value={row.value}
                  placeholder={valuePlaceholder}
                  onChange={(e) => updateRow(idx, { value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && idx === items.length - 1) {
                      e.preventDefault();
                      onChange([...items, { key: '', value: '', enabled: true }]);
                    }
                  }}
                />
                <button
                  type="button"
                  className="rest-res-icon-btn"
                  onClick={() => onChange(items.filter((_, i) => i !== idx))}
                  title="Remove row"
                  aria-label="Remove row"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </div>
      )}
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

export function RestRequestEditor({ tab, active, activeEnvVariables = [], onChange, onSend, onSave }: RestRequestEditorProps) {
  const splitRef = useRef<HTMLDivElement>(null);
  const savedShareRef = useRef(46);
  const [mobilePane, setMobilePane] = useState<'request' | 'response'>('request');
  useEffect(() => {
    if (tab.sending) setMobilePane('response');
  }, [tab.sending]);
  const [reqShare, setReqShare] = useState(() => {
    const v = Number(localStorage.getItem('agy-rest-split') ?? 46);
    return clamp(Number.isFinite(v) ? Math.round(v) : 46, 18, 82);
  });
  useEffect(() => {
    localStorage.setItem('agy-rest-split', String(reqShare));
  }, [reqShare]);

  const [reqSection, setReqSection] = useState<'params' | 'auth' | 'headers' | 'body' | 'scripts'>('params');
  const [scriptPhase, setScriptPhase] = useState<'pre' | 'post'>('pre');
  const [resSection, setResSection] = useState<'body' | 'headers' | 'cookies' | 'tests'>('body');
  const [resViewMode, setResViewMode] = useState<'pretty' | 'raw' | 'preview'>('pretty');
  const [urlEncodedRaw, setUrlEncodedRaw] = useState(false);
  const [wordWrap, setWordWrap] = useState(true);
  const [resSearchOpen, setResSearchOpen] = useState(false);
  const [resSearch, setResSearch] = useState('');
  const [copiedRes, setCopiedRes] = useState(false);
  const [curlNotice, setCurlNotice] = useState('');

  const [curlModalOpen, setCurlModalOpen] = useState(false);
  const [curlText, setCurlText] = useState('');
  const [curlError, setCurlError] = useState('');

  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [codeLang, setCodeLang] = useState<CodeLanguage>('curl');
  const [copiedCode, setCopiedCode] = useState(false);

  const resMaximized = reqShare <= 20;
  function toggleResMaximize() {
    if (resMaximized) {
      setReqShare(clamp(savedShareRef.current || 46, 22, 82));
    } else {
      savedShareRef.current = reqShare;
      setReqShare(18);
    }
  }

  function addPresetHeader(key: string, value: string) {
    const exists = tab.headers.some((h) => h.key.trim().toLowerCase() === key.toLowerCase());
    if (exists) {
      onChange({
        headers: tab.headers.map((h) =>
          h.key.trim().toLowerCase() === key.toLowerCase() ? { ...h, value, enabled: true } : h,
        ),
      });
    } else {
      onChange({ headers: [...tab.headers, { key, value, enabled: true }] });
    }
  }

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
    if (resViewMode === 'pretty' && tab.response.isJson) {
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
      data-mobile-pane={mobilePane}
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
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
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
          onClick={() => setCodeModalOpen(true)}
          title="Generate code snippet"
          aria-label="Generate code snippet"
        >
          <Code2 size={14} />
        </button>

        <button
          type="submit"
          className="ui-button work-primary ssh-icon-btn rest-send-btn"
          data-sending={tab.sending || undefined}
          disabled={tab.sending || !tab.url.trim()}
          title={tab.sending ? 'Sending…' : 'Send request (Ctrl+Enter)'}
          aria-label="Send request"
        >
          {tab.sending ? (
            <span className="rest-send-dots" aria-hidden="true">
              <span /><span /><span />
            </span>
          ) : (
            <Send size={15} />
          )}
        </button>

        <button
          type="button"
          className="ui-button settings-secondary ssh-icon-btn rest-save-btn"
          data-dirty={tab.dirty || undefined}
          onClick={onSave}
          title={tab.savedId ? 'Save request (Ctrl+S)' : 'Save to collection (Ctrl+S)'}
          aria-label="Save request"
        >
          <Save size={15} />
        </button>
      </form>

      <div className="rest-pane-switch" role="group" aria-label="Editor pane">
        <button type="button" aria-pressed={mobilePane === 'request'} onClick={() => setMobilePane('request')}>
          Request
        </button>
        <button type="button" aria-pressed={mobilePane === 'response'} onClick={() => setMobilePane('response')}>
          Response {tab.sending ? '…' : tab.error ? '· Error' : tab.response?.status}
        </button>
      </div>

      <div ref={splitRef} className="rest-split" style={{ '--rest-req-share': `${reqShare}%` } as CSSProperties}>
        <section id={`rest-req-${tab.tabId}`} className="rest-pane">
          <div className="ssh-subtabs">
            <div className="ssh-subtabs-list" role="tablist">
              {([
                { id: 'params', label: 'Params', Icon: SlidersHorizontal },
                { id: 'auth', label: 'Auth', Icon: KeyRound },
                { id: 'headers', label: 'Headers', Icon: ListFilter },
                { id: 'body', label: 'Body', Icon: FileJson },
                { id: 'scripts', label: 'Scripts', Icon: ScrollText },
              ] as const).map(({ id: sec, label, Icon }) => {
                const count =
                  sec === 'params'
                    ? tab.params.filter((p) => p.enabled && p.key.trim()).length
                    : sec === 'headers'
                      ? tab.headers.filter((h) => h.enabled && h.key.trim()).length
                      : 0;
                const hasDot =
                  (sec === 'auth' && tab.auth.type !== 'none') ||
                  (sec === 'body' && tab.bodyType !== 'none' && tab.bodyContent.trim().length > 0) ||
                  (sec === 'scripts' && Boolean(tab.preScript?.trim() || tab.postScript?.trim()));
                return (
                  <div key={sec} className="ssh-subtab" data-active={reqSection === sec}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={reqSection === sec}
                      className="ssh-subtab-btn"
                      onClick={() => setReqSection(sec)}
                    >
                      <Icon size={13} aria-hidden="true" />
                      <span>{label}</span>
                      {count > 0 && <small className="rest-badge-count">{count}</small>}
                      {hasDot && <span className="rest-active-dot" aria-hidden="true" />}
                    </button>
                  </div>
                );
              })}
            </div>

            {reqSection === 'body' && tab.bodyType === 'json' && (
              <button
                type="button"
                className="ui-button settings-secondary settings-compact-btn"
                onClick={formatRequestBodyJson}
                title="Beautify JSON"
                aria-label="Beautify JSON"
              >
                <Sparkles size={12} />
                <span>Beautify</span>
              </button>
            )}
            {reqSection === 'body' && tab.bodyType === 'urlencoded' && (
              <button
                type="button"
                className="ui-button settings-secondary settings-compact-btn"
                onClick={() => setUrlEncodedRaw((v) => !v)}
              >
                {urlEncodedRaw ? <List size={12} /> : <FileCode2 size={12} />}
                <span>{urlEncodedRaw ? 'Key-Value' : 'Raw'}</span>
              </button>
            )}
          </div>

          <div className="rest-pane-body">
            {reqSection === 'params' && (
              <KeyValueTable
                items={tab.params}
                keyPlaceholder="param"
                valuePlaceholder="value"
                bulkEditable
                onChange={handleParamsChange}
              />
            )}

            {reqSection === 'headers' && (
              <KeyValueTable
                items={tab.headers}
                keyPlaceholder="Header-Name"
                valuePlaceholder="value"
                bulkEditable
                headerActions={
                  <>
                    <button type="button" className="rest-quick-chip" onClick={() => addPresetHeader('Accept', 'application/json')}>
                      + Accept: JSON
                    </button>
                    <button type="button" className="rest-quick-chip" onClick={() => addPresetHeader('Content-Type', 'application/json')}>
                      + Content-Type: JSON
                    </button>
                    <button type="button" className="rest-quick-chip" onClick={() => addPresetHeader('Cache-Control', 'no-cache')}>
                      + No-Cache
                    </button>
                  </>
                }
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

                {tab.auth.type === 'none' && (
                  <div className="rest-empty-state">
                    <span className="rest-empty-icon"><KeyRound size={18} /></span>
                    <strong>No authorization configured</strong>
                    <small>Select Bearer Token, Basic Auth, or API Key above.</small>
                  </div>
                )}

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
                {tab.bodyType === 'none' ? (
                  <div className="rest-empty-state">
                    <span className="rest-empty-icon"><FileJson size={18} /></span>
                    <strong>This request does not have a body</strong>
                    <small>Choose JSON, RAW, or x-www-form-urlencoded above to send a payload.</small>
                  </div>
                ) : tab.bodyType === 'urlencoded' && !urlEncodedRaw ? (
                  <div className="rest-pane-body">
                    <KeyValueTable
                      items={parseUrlEncoded(tab.bodyContent)}
                      keyPlaceholder="field"
                      valuePlaceholder="value"
                      onChange={(rows) => onChange({ bodyContent: serializeUrlEncoded(rows) })}
                    />
                  </div>
                ) : (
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
                )}
              </div>
            )}

            {reqSection === 'scripts' && (
              <div className="rest-body-box">
                <div className="rest-script-head">
                  <div className="rest-res-modes" role="group" aria-label="Script phase">
                    <button type="button" aria-pressed={scriptPhase === 'pre'} onClick={() => setScriptPhase('pre')}>
                      Pre-request
                      {Boolean(tab.preScript?.trim()) && <span className="rest-active-dot" aria-hidden="true" />}
                    </button>
                    <button type="button" aria-pressed={scriptPhase === 'post'} onClick={() => setScriptPhase('post')}>
                      Post-response (Tests)
                      {Boolean(tab.postScript?.trim()) && <span className="rest-active-dot" aria-hidden="true" />}
                    </button>
                  </div>
                  <div className="rest-quick-chips">
                    {scriptPhase === 'pre' ? (
                      <>
                        <button
                          type="button"
                          className="rest-quick-chip"
                          onClick={() => onChange({ preScript: `${tab.preScript ? `${tab.preScript}\n` : ''}pm.environment.set("key", "value");` })}
                        >
                          + Set env
                        </button>
                        <button
                          type="button"
                          className="rest-quick-chip"
                          onClick={() => onChange({ preScript: `${tab.preScript ? `${tab.preScript}\n` : ''}pm.environment.set("timestamp", Math.floor(Date.now() / 1000));` })}
                        >
                          + Timestamp
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="rest-quick-chip"
                          onClick={() =>
                            onChange({
                              postScript: `${tab.postScript ? `${tab.postScript}\n` : ''}const data = pm.response.json();\nif (data?.token) pm.environment.set("token", data.token);`,
                            })
                          }
                        >
                          + Save token to env
                        </button>
                        <button
                          type="button"
                          className="rest-quick-chip"
                          onClick={() =>
                            onChange({
                              postScript: `${tab.postScript ? `${tab.postScript}\n` : ''}pm.test("Status is 200", () => {\n  pm.expect(pm.response.code).to.equal(200);\n});`,
                            })
                          }
                        >
                          + Status 200
                        </button>
                        <button
                          type="button"
                          className="rest-quick-chip"
                          onClick={() =>
                            onChange({
                              postScript: `${tab.postScript ? `${tab.postScript}\n` : ''}console.log(pm.response.code, pm.response.json());`,
                            })
                          }
                        >
                          + Log JSON
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {activeEnvVariables.some((v) => v.enabled && v.key.trim()) && (
                  <div className="rest-script-vars">
                    <small>Active env:</small>
                    {activeEnvVariables
                      .filter((v) => v.enabled && v.key.trim())
                      .slice(0, 8)
                      .map((v, i) => (
                        <code key={`${v.key}-${i}`}>{`{{${v.key}}}`}</code>
                      ))}
                  </div>
                )}
                <textarea
                  className="rest-body-textarea"
                  value={scriptPhase === 'pre' ? (tab.preScript ?? '') : (tab.postScript ?? '')}
                  onChange={(e) =>
                    onChange(
                      scriptPhase === 'pre'
                        ? { preScript: e.target.value }
                        : { postScript: e.target.value },
                    )
                  }
                  placeholder={
                    scriptPhase === 'pre'
                      ? '// Runs before request is sent\n// pm.environment.set("token", "abc");\n// console.log(pm.request.url);'
                      : '// Runs after response is received\n// const data = pm.response.json();\n// pm.environment.set("token", data.access_token);\n// pm.test("Status 200", () => pm.expect(pm.response.code).to.equal(200));'
                  }
                  spellCheck={false}
                />
              </div>
            )}
          </div>
        </section>

        <SidebarSplitter
          axis="y"
          className="rest-split-bar"
          controls={`rest-req-${tab.tabId}`}
          label="Resize request and response panes"
          min={18}
          max={82}
          step={4}
          value={reqShare}
          scale={() => 100 / Math.max(1, (splitRef.current?.clientHeight ?? 0) - 7)}
          onChange={setReqShare}
        />

        <section className="rest-pane rest-response-pane">
          {tab.sending && <div className="rest-progress-bar" role="progressbar" aria-label="Sending request" />}
          <div className="rest-res-header">
            <div className="rest-res-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={resSection === 'body'}
                className="rest-res-tab"
                data-active={resSection === 'body'}
                onClick={() => setResSection('body')}
              >
                <FileCode2 size={13} aria-hidden="true" />
                <span>Body</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resSection === 'headers'}
                className="rest-res-tab"
                data-active={resSection === 'headers'}
                onClick={() => setResSection('headers')}
              >
                <List size={13} aria-hidden="true" />
                <span>Headers</span>
                {tab.response && tab.response.headers.length > 0 && (
                  <span className="rest-tab-badge">{tab.response.headers.length}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resSection === 'cookies'}
                className="rest-res-tab"
                data-active={resSection === 'cookies'}
                onClick={() => setResSection('cookies')}
              >
                <Cookie size={13} aria-hidden="true" />
                <span>Cookies</span>
                {resCookies.length > 0 && <span className="rest-tab-badge">{resCookies.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resSection === 'tests'}
                className="rest-res-tab"
                data-active={resSection === 'tests'}
                onClick={() => setResSection('tests')}
              >
                <FlaskConical size={13} aria-hidden="true" />
                <span>Tests</span>
                {tab.scriptResult && tab.scriptResult.tests.length > 0 && (
                  <span className="rest-tab-badge">
                    {tab.scriptResult.tests.filter((t) => t.passed).length}/{tab.scriptResult.tests.length}
                  </span>
                )}
                {tab.scriptResult?.error && <span className="rest-fail-dot" aria-hidden="true" />}
              </button>
            </div>

            <div className="rest-res-meta">
              {tab.response && (
                <>
                  <span className="rest-status-pill" data-tone={statusTone}>
                    {tab.response.status} {tab.response.statusText}
                  </span>
                  <span className="rest-meta-item" title="Response time">
                    <Clock size={11} aria-hidden="true" />
                    {tab.response.durationMs} ms
                  </span>
                  <span className="rest-meta-item" title="Response size">
                    <HardDrive size={11} aria-hidden="true" />
                    {formatBytes(tab.response.sizeBytes)}
                  </span>
                  {tab.response.truncated && (
                    <span className="rest-status-pill" data-tone="warning">Truncated 5 MB</span>
                  )}
                </>
              )}
              <button
                type="button"
                className="rest-res-icon-btn"
                data-maximize-response
                onClick={toggleResMaximize}
                title={resMaximized ? 'Restore pane size' : 'Maximize response pane'}
                aria-label={resMaximized ? 'Restore pane size' : 'Maximize response pane'}
              >
                {resMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
            </div>
          </div>

          {tab.response && resSection === 'body' && (
            <div className="rest-res-subbar">
              <div className="rest-res-modes" role="group" aria-label="Response view mode">
                <button type="button" aria-pressed={resViewMode === 'pretty'} onClick={() => setResViewMode('pretty')}>
                  <Sparkles size={11} aria-hidden="true" />
                  Pretty
                </button>
                <button type="button" aria-pressed={resViewMode === 'raw'} onClick={() => setResViewMode('raw')}>
                  Raw
                </button>
                <button type="button" aria-pressed={resViewMode === 'preview'} onClick={() => setResViewMode('preview')}>
                  <Eye size={11} aria-hidden="true" />
                  Preview
                </button>
              </div>

              <div className="rest-res-actions">
                {resViewMode !== 'preview' && (
                  <>
                    <button
                      type="button"
                      className="rest-res-icon-btn"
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
                    <button
                      type="button"
                      className="rest-res-icon-btn"
                      aria-pressed={wordWrap}
                      onClick={() => setWordWrap((v) => !v)}
                      title="Toggle word wrap"
                      aria-label="Toggle word wrap"
                    >
                      <WrapText size={13} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="rest-res-icon-btn"
                  onClick={downloadResponse}
                  title="Download response"
                  aria-label="Download response"
                >
                  <Download size={13} />
                </button>
                <button
                  type="button"
                  className="rest-res-icon-btn"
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
                <button
                  type="button"
                  className="rest-res-icon-btn"
                  onClick={() => onChange({ response: null, error: '' })}
                  title="Clear response"
                  aria-label="Clear response"
                >
                  <Eraser size={13} />
                </button>
              </div>
            </div>
          )}

          {tab.error && <p className="chat-error ssh-sftp-error" role="alert">{tab.error}</p>}

          {resSearchOpen && resSection === 'body' && resViewMode !== 'preview' && tab.response && (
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
              <div className="rest-empty-state">
                <span className="rest-empty-icon"><Send size={18} className="ssh-spin" /></span>
                <strong>Sending request…</strong>
                <small>Waiting for server response</small>
              </div>
            ) : !tab.response ? (
              <div className="rest-empty-state">
                <span className="rest-empty-icon"><Send size={18} /></span>
                <strong>Ready to send</strong>
                <small>Enter a URL or paste a cURL command, then click Send (Ctrl+Enter).</small>
              </div>
            ) : resSection === 'body' ? (
              resViewMode === 'preview' ? (
                <iframe
                  sandbox=""
                  title="Response preview"
                  className="rest-preview-frame"
                  srcDoc={`<!doctype html><style>
                    :root { color-scheme: light dark; }
                    html, body { background-color: transparent !important; color: CanvasText; }
                  </style>${tab.response.body}`}
                />
              ) : (
                <pre className="rest-response-pre" data-wrap={wordWrap}>
                  {resSearch.trim() ? (
                    <SearchHighlightedView text={renderedRes.text} query={resSearch.trim()} />
                  ) : renderedRes.isFormattedJson ? (
                    <JsonHighlightedView text={renderedRes.text} />
                  ) : (
                    renderedRes.text
                  )}
                </pre>
              )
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
            ) : resSection === 'tests' ? (
              !tab.scriptResult || (
                tab.scriptResult.tests.length === 0 &&
                tab.scriptResult.logs.length === 0 &&
                tab.scriptResult.envChanges.length === 0 &&
                !tab.scriptResult.error
              ) ? (
                <div className="rest-empty-state">
                  <span className="rest-empty-icon"><FlaskConical size={18} /></span>
                  <strong>No script output</strong>
                  <small>Add Pre-request or Post-response scripts in the Scripts tab and send the request.</small>
                </div>
              ) : (
                <div className="rest-tests-wrap">
                  {tab.scriptResult.error && (
                    <p className="chat-error ssh-sftp-error" role="alert">Script error: {tab.scriptResult.error}</p>
                  )}
                  {tab.scriptResult.envChanges.length > 0 && (
                    <div className="rest-tests-section">
                      <strong className="rest-tests-heading">Environment Updates</strong>
                      <div className="rest-env-changes">
                        {tab.scriptResult.envChanges.map((ch, idx) => (
                          <span key={idx} className="rest-env-change" data-action={ch.action}>
                            {ch.action === 'set' ? `SET ${ch.key} = ${ch.value ?? ''}` : `UNSET ${ch.key}`}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {tab.scriptResult.tests.length > 0 && (
                    <div className="rest-tests-section">
                      <strong className="rest-tests-heading">
                        Test Results ({tab.scriptResult.tests.filter((t) => t.passed).length}/{tab.scriptResult.tests.length})
                      </strong>
                      <div className="rest-tests-list">
                        {tab.scriptResult.tests.map((t, idx) => (
                          <div key={idx} className="rest-test-item" data-passed={t.passed ? 'true' : 'false'}>
                            {t.passed ? <Check size={14} /> : <XCircle size={14} />}
                            <div>
                              <strong>{t.name}</strong>
                              {t.error && <small>{t.error}</small>}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {tab.scriptResult.logs.length > 0 && (
                    <div className="rest-tests-section">
                      <strong className="rest-tests-heading">Console</strong>
                      <div className="rest-logs-list">
                        {tab.scriptResult.logs.map((l, idx) => (
                          <div key={idx} className="rest-log-item" data-level={l.level}>
                            <code>{l.text}</code>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : resCookies.length === 0 ? (
              <div className="rest-empty-state">
                <span className="rest-empty-icon"><Cookie size={18} /></span>
                <strong>No cookies returned</strong>
                <small>This response did not include any Set-Cookie headers.</small>
              </div>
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

      {codeModalOpen && (
        <div className="ssh-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setCodeModalOpen(false); }}>
          <div className="ssh-modal" role="dialog" aria-modal="true" aria-label="Generate code snippet">
            <header className="ssh-modal-header">
              <strong>Code Snippet</strong>
              <button type="button" className="ui-button popup-btn popup-btn-cancel" onClick={() => setCodeModalOpen(false)} aria-label="Close">
                <X size={15} />
              </button>
            </header>
            <div className="ssh-modal-body">
              <div className="rest-env-chips">
                {CODE_LANGUAGES.map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    className="ssh-conn-btn"
                    data-active={codeLang === lang}
                    onClick={() => setCodeLang(lang)}
                  >
                    {CODE_LANGUAGE_LABELS[lang]}
                  </button>
                ))}
              </div>
              <pre className="rest-code-pre">{generateCodeSnippet(tab, codeLang)}</pre>
              <footer className="ssh-modal-footer">
                <button
                  type="button"
                  className="ui-button popup-btn popup-btn-confirm"
                  onClick={() => {
                    void navigator.clipboard.writeText(generateCodeSnippet(tab, codeLang));
                    setCopiedCode(true);
                    setTimeout(() => setCopiedCode(false), 1200);
                  }}
                >
                  {copiedCode ? <Check size={15} /> : <Copy size={15} />}
                  <span>{copiedCode ? 'Copied' : 'Copy snippet'}</span>
                </button>
              </footer>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
