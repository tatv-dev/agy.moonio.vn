import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Editor, { DiffEditor, type Monaco } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import {
  ArrowDown, ArrowUp, ChevronRight, Code2, Columns2, Eye, FileCode2, GitCompare, ListCollapse,
  LoaderCircle, Lock, Redo2, Replace, Save, Search, Undo2, WrapText, X,
} from 'lucide-react';
import { MarkdownPreview } from './MarkdownPreview';
import './MarkdownPreview.css';
import type { OpenTab, SearchLocation } from '../lib/types';
import './EditorPanel.css';

type Diff = { path: string; original: string; modified: string; context?: string };

interface EditorPanelProps {
  projectId?: string;
  theme: 'dark' | 'light';
  tabs: OpenTab[];
  activeTabPath: string | null;
  diffView: Diff | null;
  savingPath?: string | null;
  searchTarget: (SearchLocation & { path: string }) | null;
  onSearchTargetRevealed: (target: null) => void;
  onCloseDiff: () => void;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onChangeContent: (path: string, content: string) => void;
  onSaveTab: (path: string) => void;
}

const extensionLanguages: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript',
  cjs: 'javascript', json: 'json', jsonc: 'json', md: 'markdown', markdown: 'markdown', mdx: 'markdown', css: 'css', scss: 'scss',
  html: 'html', xml: 'xml', svg: 'xml', py: 'python', sh: 'shell', bash: 'shell', yml: 'yaml',
  yaml: 'yaml', sql: 'sql', rs: 'rust', go: 'go', java: 'java', php: 'php', rb: 'ruby',
  toml: 'ini', ini: 'ini', conf: 'ini', env: 'ini',
};

function detectLanguage(path: string): string {
  const base = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile') return 'dockerfile';
  if (base.startsWith('.env.')) return 'ini';
  return base.includes('.') ? (extensionLanguages[base.split('.').at(-1) ?? ''] ?? 'plaintext') : 'plaintext';
}

function definePanelThemes(monaco: Monaco) {
  monaco.editor.defineTheme('agy-editor-dark', {
    base: 'vs-dark', inherit: true, rules: [],
    colors: {
      'editor.background': '#101114',
      'editorGutter.background': '#101114',
      'editorLineNumber.foreground': '#85899a',
      'editorLineNumber.activeForeground': '#efeff4',
      'editor.lineHighlightBackground': '#1a1c22',
      'diffEditor.insertedLineBackground': '#2ea04326',
      'diffEditor.removedLineBackground': '#f8514926',
      'diffEditor.insertedTextBackground': '#2ea04360',
      'diffEditor.removedTextBackground': '#f8514960',
    },
  });
  monaco.editor.defineTheme('agy-editor-light', {
    base: 'vs', inherit: true, rules: [],
    colors: {
      'editor.background': '#ffffff',
      'editorGutter.background': '#ffffff',
      'editor.lineHighlightBackground': '#f1f5f9',
      'diffEditor.insertedLineBackground': '#2da44e20',
      'diffEditor.removedLineBackground': '#cf222e19',
      'diffEditor.insertedTextBackground': '#2da44e4d',
      'diffEditor.removedTextBackground': '#cf222e42',
    },
  });
}

const editorOptions: editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  minimap: { enabled: false },
  fontSize: 13,
  fontFamily: 'JetBrains Mono, ui-monospace, monospace',
  lineHeight: 21,
  scrollBeyondLastLine: false,
  lineNumbersMinChars: 3,
  padding: { top: 10, bottom: 10 },
};

function ToolButton({ label, title = label, onClick, disabled, pressed, children }: {
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  children: ReactNode;
}) {
  return <button type="button" className="agy-editor-tool" title={title} aria-label={label}
    disabled={disabled} aria-pressed={pressed} onClick={onClick}>{children}</button>;
}

function Breadcrumbs({ path }: { path: string }) {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const folders = parts.slice(0, -1);
  return <nav className="agy-editor-crumbs" aria-label="File path" title={path}>
    <FileCode2 size={14} aria-hidden="true" />
    {folders.length > 0 && <>
      <span className="agy-editor-folders">{folders.map((part, index) => <Fragment key={index}>
        {index > 0 && <ChevronRight size={12} aria-hidden="true" />} {part}
      </Fragment>)}</span>
      <ChevronRight size={12} aria-hidden="true" />
    </>}
    <strong className="agy-editor-truncate" aria-current="page">{parts.at(-1) ?? path}</strong>
  </nav>;
}

const emptyEditorInfo = { line: 1, column: 1, canUndo: false, canRedo: false };

function resolveMarkdownImage(projectId: string | undefined, filePath: string, src: string | undefined): string | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!projectId || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  let target = trimmed.split('#')[0]?.split('?')[0] ?? '';
  if (!target) return null;
  if (target.startsWith('/')) {
    target = target.slice(1);
  } else {
    const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
    const parts = (dir ? `${dir}/${target}` : target).split('/');
    const resolved: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') resolved.pop();
      else resolved.push(part);
    }
    target = resolved.join('/');
  }
  if (!target) return null;
  return `/api/projects/${encodeURIComponent(projectId)}/preview?path=${encodeURIComponent(target)}&raw=1&scope=project`;
}

function safeMarkdownUrl(url: string): string {
  const trimmed = url.trim();
  if (/^(https?:|mailto:|#|\/|\.\.?\/)/i.test(trimmed)) return trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return '';
  return trimmed;
}

type MarkdownView = 'preview' | 'split' | 'code';

type FileEditorProps = {
  projectId?: string;
  tab: OpenTab;
  tabs: OpenTab[];
  theme: string;
  hidden: boolean;
  saving: boolean;
  saveBusy: boolean;
  wrap: boolean;
  isNarrow: boolean;
  searchTarget: EditorPanelProps['searchTarget'];
  onSearchTargetRevealed: EditorPanelProps['onSearchTargetRevealed'];
  onToggleWrap: () => void;
  onChange: EditorPanelProps['onChangeContent'];
  onSave: () => void;
};

function FileEditor({ projectId, tab, tabs, theme, hidden, saving, saveBusy, wrap, isNarrow,
  searchTarget, onSearchTargetRevealed, onToggleWrap, onChange, onSave }: FileEditorProps) {
  const [instance, setInstance] = useState<editor.IStandaloneCodeEditor | null>(null);
  const [info, setInfo] = useState(emptyEditorInfo);
  const [mdView, setMdView] = useState<MarkdownView>(() => (searchTarget?.path === tab.path ? 'code' : 'preview'));
  const modelScope = useId();
  const models = useRef(new Map<string, editor.ITextModel>());
  const viewStates = useRef(new Map<string, editor.ICodeEditorViewState>());
  // Keep each open tab's undo history, but never reuse models from closed files or another workspace.
  const path = `agy-editor://workspace/${encodeURIComponent(modelScope)}/${tab.path.split('/').map(encodeURIComponent).join('/')}`;
  const dirty = tab.content !== tab.savedContent;
  const language = detectLanguage(tab.path);
  const isMarkdown = language === 'markdown';
  const effectiveMdView: MarkdownView = !isMarkdown ? 'code' : (isNarrow && mdView === 'split' ? 'preview' : mdView);

  useEffect(() => {
    if (isMarkdown && searchTarget?.path === tab.path) {
      setMdView('code');
    }
  }, [isMarkdown, searchTarget, tab.path]);

  useEffect(() => {
    if (!instance) return;
    const refresh = () => {
      const position = instance.getPosition();
      const model = instance.getModel();
      if (model) models.current.set(model.uri.path, model);
      setInfo({ line: position?.lineNumber ?? 1, column: position?.column ?? 1,
        canUndo: model?.canUndo() ?? false, canRedo: model?.canRedo() ?? false });
    };
    const subscriptions = [
      instance.onDidChangeCursorPosition(refresh),
      instance.onDidChangeModelContent(refresh),
      instance.onWillChangeModel(({ oldModelUrl }) => {
        const state = instance.saveViewState();
        if (oldModelUrl && state) viewStates.current.set(oldModelUrl.path, state);
      }),
      instance.onDidChangeModel(({ newModelUrl }) => {
        const state = newModelUrl && viewStates.current.get(newModelUrl.path);
        if (state) instance.restoreViewState(state);
        refresh();
      }),
    ];
    refresh();
    return () => subscriptions.forEach(subscription => subscription.dispose());
  }, [instance]);

  useEffect(() => {
    if (!instance) return;
    // Model switching is handled by Monaco before this parent effect runs.
    const current = instance.getModel();
    const openPaths = new Set(tabs.map(tab => `/${modelScope}/${tab.path}`));
    for (const [uriPath, model] of models.current) {
      if (model !== current && !openPaths.has(uriPath)) {
        model.dispose();
        models.current.delete(uriPath);
        viewStates.current.delete(uriPath);
      }
    }
  }, [instance, path, modelScope, tabs]);

  useEffect(() => {
    const ownedModels = models.current;
    return () => {
      for (const model of ownedModels.values()) model.dispose();
      ownedModels.clear();
    };
  }, []);

  useEffect(() => {
    if (!instance || hidden || !searchTarget || searchTarget.path !== tab.path) return;
    const frame = window.requestAnimationFrame(() => {
      const model = instance.getModel();
      if (!model || model.uri.path !== `/${modelScope}/${tab.path}`) return;
      const line = Math.min(searchTarget.line, model.getLineCount());
      const maxColumn = model.getLineMaxColumn(line);
      const column = Math.min(searchTarget.column, maxColumn);
      instance.setSelection({ startLineNumber: line, startColumn: column, endLineNumber: line,
        endColumn: Math.min(column + searchTarget.length, maxColumn) });
      instance.revealLineInCenter(line);
      instance.focus();
      onSearchTargetRevealed(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [instance, hidden, modelScope, tab.path, searchTarget, onSearchTargetRevealed]);

  function runFind(action: 'actions.find' | 'editor.action.startFindReplaceAction') {
    if (!instance) return;
    instance.focus();
    void instance.getAction(action)?.run();
  }

  function runHistory(action: 'undo' | 'redo') {
    if (!instance) return;
    instance.focus();
    instance.trigger('editorToolbar', action, null);
  }

  return <div className="agy-editor-body" hidden={hidden}>
    <div className="agy-editor-controls">
      <Breadcrumbs path={tab.path} />
      <div className="agy-editor-tools" role="group" aria-label="File actions">
        {isMarkdown && <>
          <ToolButton label="Markdown preview" title="Preview" pressed={effectiveMdView === 'preview'} onClick={() => setMdView('preview')}>
            <Eye size={15} /><span className="agy-editor-tool-text">Preview</span>
          </ToolButton>
          {!isNarrow && <ToolButton label="Split preview" title="Split view" pressed={effectiveMdView === 'split'} onClick={() => setMdView('split')}>
            <Columns2 size={15} /><span className="agy-editor-tool-text">Split</span>
          </ToolButton>}
          <ToolButton label="Edit Markdown source" title="Edit code" pressed={effectiveMdView === 'code'} onClick={() => setMdView('code')}>
            <Code2 size={15} /><span className="agy-editor-tool-text">Code</span>
          </ToolButton>
          <span className="agy-editor-separator" aria-hidden="true" />
        </>}
        {effectiveMdView !== 'preview' && <>
          <ToolButton label="Find" title="Find (Ctrl/⌘+F)" onClick={() => runFind('actions.find')} disabled={!instance}><Search size={15} /></ToolButton>
          <ToolButton label="Replace" onClick={() => runFind('editor.action.startFindReplaceAction')} disabled={!instance}><Replace size={15} /></ToolButton>
          <span className="agy-editor-separator" aria-hidden="true" />
          <ToolButton label="Undo" onClick={() => runHistory('undo')} disabled={!info.canUndo}><Undo2 size={15} /></ToolButton>
          <ToolButton label="Redo" onClick={() => runHistory('redo')} disabled={!info.canRedo}><Redo2 size={15} /></ToolButton>
          <ToolButton label="Word wrap" onClick={onToggleWrap} pressed={wrap}><WrapText size={15} /></ToolButton>
          <span className="agy-editor-separator" aria-hidden="true" />
        </>}
        <ToolButton label="Save file" title="Save file (Ctrl/⌘+S)" onClick={onSave} disabled={!dirty || saveBusy}>
          {saving ? <LoaderCircle className="agy-editor-spin" size={15} /> : <Save size={15} />}
          <span className="agy-editor-tool-text">Save</span>
        </ToolButton>
      </div>
    </div>
    <div className="agy-editor-workspace" data-md-view={effectiveMdView}>
      <div className="agy-editor-monaco" hidden={effectiveMdView === 'preview'}>
        <Editor width="100%" height="100%" path={path} value={tab.content} language={language} theme={theme}
          keepCurrentModel saveViewState={false} beforeMount={definePanelThemes} onMount={setInstance}
          onChange={value => onChange(tab.path, value ?? '')}
          options={{
            ...editorOptions,
            ...(isNarrow ? { fontSize: 12, lineHeight: 19, glyphMargin: false, folding: false, lineDecorationsWidth: 4, lineNumbersMinChars: 2 } : {}),
            wordWrap: wrap ? 'on' : 'off',
            tabSize: 2,
            ariaLabel: `Editor for ${tab.path}`,
          }}
          loading={<span className="agy-editor-loading">Loading editor…</span>}
        />
      </div>
      {isMarkdown && effectiveMdView !== 'code' && (
        <article className="agy-editor-md-preview" aria-label={`Markdown preview for ${tab.path}`}>
          <div className="agy-editor-md-content">
            <MarkdownPreview
              urlTransform={safeMarkdownUrl}
              components={{
                a: ({ href, children }) => (
                  <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
                ),
                img: ({ src, alt }) => {
                  const resolved = resolveMarkdownImage(projectId, tab.path, src);
                  if (!resolved) return null;
                  return <img src={resolved} alt={alt || ''} loading="lazy" />;
                },
              }}
            >
              {tab.content}
            </MarkdownPreview>
          </div>
        </article>
      )}
    </div>
    <div className="agy-editor-status">
      <span role="status" className={dirty && !saving ? 'agy-editor-dirty-text' : undefined}>
        {saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved'}
      </span>
      <span className="agy-editor-position" aria-label={`Line ${info.line}, column ${info.column}`}>Ln {info.line}, Col {info.column}</span>
      <span>{language === 'plaintext' ? 'Plain text' : language}</span>
    </div>
  </div>;
}

function FileDiff({ diff, theme, isNarrow, onClose }: { diff: Diff; theme: string; isNarrow: boolean; onClose: () => void }) {
  const [instance, setInstance] = useState<editor.IStandaloneDiffEditor | null>(null);
  const [stats, setStats] = useState<{ hunks: number; added: number; removed: number } | null>(null);
  const [split, setSplit] = useState(() => !window.matchMedia('(max-width: 767px)').matches);
  const [collapse, setCollapse] = useState(false);

  useEffect(() => {
    if (!instance) return;
    const refresh = () => {
      const changes = instance.getLineChanges();
      setStats(changes && {
        hunks: changes.length,
        added: changes.reduce((sum, change) => sum + (change.modifiedEndLineNumber ? change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1 : 0), 0),
        removed: changes.reduce((sum, change) => sum + (change.originalEndLineNumber ? change.originalEndLineNumber - change.originalStartLineNumber + 1 : 0), 0),
      });
    };
    const subscription = instance.onDidUpdateDiff(refresh);
    refresh();
    return () => subscription.dispose();
  }, [instance]);

  return <div className="agy-editor-body">
    <div className="agy-editor-controls">
      <Breadcrumbs path={diff.path} />
      <div className="agy-editor-tools" role="group" aria-label="Diff actions">
        <ToolButton label="Previous change" disabled={!stats?.hunks} onClick={() => instance?.goToDiff('previous')}><ArrowUp size={15} /></ToolButton>
        <ToolButton label="Next change" disabled={!stats?.hunks} onClick={() => instance?.goToDiff('next')}><ArrowDown size={15} /></ToolButton>
        <span className="agy-editor-separator" aria-hidden="true" />
        <ToolButton label="Prefer side-by-side diff" title="Prefer side-by-side diff when space permits" pressed={split} onClick={() => setSplit(value => !value)}><Columns2 size={15} /></ToolButton>
        <ToolButton label="Hide unchanged lines" pressed={collapse} onClick={() => setCollapse(value => !value)}><ListCollapse size={15} /></ToolButton>
      </div>
      <ToolButton label="Close diff" onClick={onClose}><X size={15} /><span>Close</span></ToolButton>
    </div>
    <div className="agy-editor-diff-meta">
      <span className="agy-editor-diff-context" title={diff.context}><GitCompare size={14} aria-hidden="true" /><span className="agy-editor-truncate">{diff.context || 'Diff'}</span></span>
      <span className="agy-editor-diff-stats" role="status">
        {stats ? stats.hunks ? <>
          <span aria-label={`${stats.added} lines added`} className="agy-editor-add">+{stats.added}</span>
          <span aria-label={`${stats.removed} lines removed`} className="agy-editor-remove">−{stats.removed}</span>
        </> : 'No differences' : 'Comparing…'}
      </span>
      <span className="agy-editor-readonly"><Lock size={12} aria-hidden="true" /> Read-only</span>
    </div>
    <div className="agy-editor-monaco">
      <DiffEditor width="100%" height="100%" original={diff.original} modified={diff.modified} language={detectLanguage(diff.path)} theme={theme}
        beforeMount={definePanelThemes} onMount={setInstance}
        options={{ ...editorOptions,
          ...(isNarrow ? { fontSize: 12, lineHeight: 19, glyphMargin: false, folding: false, lineDecorationsWidth: 4, lineNumbersMinChars: 2 } : {}),
          readOnly: true, originalEditable: false, renderSideBySide: split,
          useInlineViewWhenSpaceIsLimited: true, renderIndicators: true, renderMarginRevertIcon: false,
          diffWordWrap: 'on', ignoreTrimWhitespace: false, hideUnchangedRegions: { enabled: collapse },
          originalAriaLabel: `Original ${diff.path}`, modifiedAriaLabel: `Modified ${diff.path}, read-only`,
        }}
        loading={<span className="agy-editor-loading">Loading diff…</span>}
      />
    </div>
  </div>;
}

export function EditorPanel({ projectId, theme, tabs, activeTabPath, diffView, savingPath, searchTarget, onSearchTargetRevealed, onCloseDiff,
  onSelectTab, onCloseTab, onChangeContent, onSaveTab }: EditorPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLDivElement>(null);
  const [wrap, setWrap] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  const [isNarrow, setIsNarrow] = useState(() => window.matchMedia('(max-width: 640px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = () => setIsNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const activeTab = tabs.find(tab => tab.path === activeTabPath) ?? null;
  const dirty = Boolean(activeTab && activeTab.content !== activeTab.savedContent);
  const saveBusy = savingPath != null;
  const saving = saveBusy && savingPath === activeTabPath;
  const monacoTheme = `agy-editor-${theme}`;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return;
      if (!(activeTabPath || diffView) || !panelRef.current?.getClientRects().length) return;
      event.preventDefault();
      if (!diffView && activeTabPath && dirty && !saveBusy && !event.repeat) onSaveTab(activeTabPath);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabPath, diffView, dirty, saveBusy, onSaveTab]);

  useEffect(() => {
    const strip = stripRef.current;
    const current = currentRef.current;
    if (!strip || !current) return;
    const viewport = strip.getBoundingClientRect();
    const item = current.getBoundingClientRect();
    if (item.right > viewport.right) strip.scrollLeft += item.right - viewport.right;
    if (item.left < viewport.left) strip.scrollLeft += item.left - viewport.left;
  }, [activeTabPath, diffView]);

  return <div className="agy-editor-panel" ref={panelRef}>
    {(tabs.length > 0 || diffView) && <div className="agy-editor-tabs" ref={stripRef} role="group" aria-label="Open files">
      {tabs.map(tab => {
        const active = !diffView && tab.path === activeTabPath;
        const unsaved = tab.content !== tab.savedContent;
        return <div key={tab.path} ref={active ? currentRef : undefined} className="agy-editor-tab" data-active={active}>
          <button type="button" className="agy-editor-select" aria-current={active || undefined}
            aria-label={`${tab.path}${unsaved ? ' (unsaved changes)' : ''}`}
            title={`${tab.path}${unsaved ? ' — Unsaved changes' : ''}`} onClick={() => onSelectTab(tab.path)}>
            <FileCode2 size={14} aria-hidden="true" />
            <span className="agy-editor-truncate">{tab.name}</span>
            {unsaved && <span className="agy-editor-dirty-dot" aria-hidden="true" />}
          </button>
          <ToolButton label={`Close ${tab.path}`} onClick={() => onCloseTab(tab.path)}><X size={13} /></ToolButton>
        </div>;
      })}
      {diffView && <div className="agy-editor-tab agy-editor-current-diff" ref={currentRef} data-active="true" title={diffView.path}>
        <span className="agy-editor-select" aria-current="true"><GitCompare size={14} aria-hidden="true" /><span className="agy-editor-truncate">{diffView.path.split(/[\\/]/).at(-1)} (diff)</span></span>
        <ToolButton label="Close diff tab" onClick={onCloseDiff}><X size={13} /></ToolButton>
      </div>}
    </div>}
    {activeTab && <FileEditor projectId={projectId} tab={activeTab} tabs={tabs} theme={monacoTheme} hidden={Boolean(diffView)} saving={saving} saveBusy={saveBusy}
      wrap={wrap} isNarrow={isNarrow} searchTarget={searchTarget} onSearchTargetRevealed={onSearchTargetRevealed} onToggleWrap={() => setWrap(value => !value)} onChange={onChangeContent} onSave={() => onSaveTab(activeTab.path)} />}
    {diffView ? <FileDiff key={JSON.stringify([diffView.path, diffView.context])} diff={diffView} theme={monacoTheme} isNarrow={isNarrow} onClose={onCloseDiff} /> : !activeTab &&
      <div className="agy-editor-empty"><span><FileCode2 size={24} aria-hidden="true" /></span>
        <h2>No file open</h2><p>Choose a file from Files to start editing.</p></div>}
  </div>;
}
