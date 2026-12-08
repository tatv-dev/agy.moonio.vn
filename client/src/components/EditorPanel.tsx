import { useEffect, useState } from 'react';
import Editor, { DiffEditor, type Monaco } from '@monaco-editor/react';
import { FileCode2, Save, X } from 'lucide-react';
import type { OpenTab } from '../lib/types';

interface EditorPanelProps {
  theme: 'dark' | 'light';
  tabs: OpenTab[];
  activeTabPath: string | null;
  diffView: { path: string; original: string; modified: string } | null;
  onCloseDiff: () => void;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onChangeContent: (path: string, content: string) => void;
  onSaveTab: (path: string) => void;
}

function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    md: 'markdown',
    css: 'css',
    scss: 'scss',
    html: 'html',
    xml: 'xml',
    svg: 'xml',
    py: 'python',
    sh: 'shell',
    bash: 'shell',
    yml: 'yaml',
    yaml: 'yaml',
    sql: 'sql',
    rs: 'rust',
    go: 'go',
    java: 'java',
    php: 'php',
    rb: 'ruby',
    toml: 'ini',
    ini: 'ini',
    conf: 'ini',
    env: 'ini',
    dockerfile: 'dockerfile',
  };
  const base = filePath.split('/').pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile') return 'dockerfile';
  return map[ext] ?? 'plaintext';
}

function defineFlatThemes(monaco: Monaco) {
  monaco.editor.defineTheme('dev-lite-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#09090b',
      'editorGutter.background': '#09090b',
      'editorLineNumber.foreground': '#52525b',
      'editorLineNumber.activeForeground': '#f4f4f5',
      'editor.lineHighlightBackground': '#111113',
    },
  });
  monaco.editor.defineTheme('dev-lite-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#ffffff',
      'editorGutter.background': '#ffffff',
      'editor.lineHighlightBackground': '#f8fafc',
    },
  });
}

export function EditorPanel({
  theme,
  tabs,
  activeTabPath,
  diffView,
  onCloseDiff,
  onSelectTab,
  onCloseTab,
  onChangeContent,
  onSaveTab,
}: EditorPanelProps) {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const activeTab = tabs.find((t) => t.path === activeTabPath) ?? null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (activeTab && !diffView) {
          e.preventDefault();
          onSaveTab(activeTab.path);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, diffView, onSaveTab]);

  if (diffView) {
    return (
      <div className="h-full flex flex-col" style={{ backgroundColor: 'var(--bg)' }}>
        <div
          className="h-9 px-3 border-b flex items-center justify-between text-xs shrink-0"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <span className="font-mono truncate">Diff: {diffView.path}</span>
          <button
            type="button"
            onClick={onCloseDiff}
            className="px-2 py-1 border text-xs flex items-center gap-1 cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            <X size={13} />
            <span>Close Diff</span>
          </button>
        </div>
        <div className="flex-1 min-h-0">
          <DiffEditor
            original={diffView.original}
            modified={diffView.modified}
            language={detectLanguage(diffView.path)}
            theme={theme === 'dark' ? 'dev-lite-dark' : 'dev-lite-light'}
            beforeMount={defineFlatThemes}
            options={{
              readOnly: true,
              renderSideBySide: !isMobile,
              minimap: { enabled: false },
              fontSize: 13,
              fontFamily: 'JetBrains Mono, ui-monospace, monospace',
              scrollBeyondLastLine: false,
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: 'var(--bg)' }}>
      {/* Tabs Bar */}
      <div
        className="h-9 border-b flex items-center justify-between overflow-x-auto shrink-0"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center h-full min-w-0">
          {tabs.map((tab) => {
            const active = tab.path === activeTabPath;
            const dirty = tab.content !== tab.savedContent;
            return (
              <div
                key={tab.path}
                onClick={() => onSelectTab(tab.path)}
                className="h-full px-3 border-r flex items-center gap-2 text-xs font-mono cursor-pointer shrink-0"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: active ? 'var(--bg)' : 'var(--surface)',
                  color: active ? 'var(--text)' : 'var(--muted)',
                  borderTop: active ? '2px solid var(--accent)' : '2px solid transparent',
                }}
              >
                <span className="max-w-[140px] truncate">{tab.name}</span>
                {dirty && (
                  <span
                    className="w-1.5 h-1.5 inline-block"
                    style={{ backgroundColor: 'var(--warning)' }}
                  />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.path);
                  }}
                  className="hover:opacity-80 cursor-pointer"
                  style={{ color: 'var(--muted)' }}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>

        {activeTab && (
          <button
            type="button"
            onClick={() => onSaveTab(activeTab.path)}
            disabled={activeTab.content === activeTab.savedContent}
            className="mx-2 px-2.5 py-1 border text-xs flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-40"
            style={{
              backgroundColor: 'var(--surface-2)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            <Save size={12} />
            <span>Save</span>
          </button>
        )}
      </div>

      {/* Monaco Core */}
      <div className="flex-1 min-h-0">
        {activeTab ? (
          <Editor
            path={activeTab.path}
            value={activeTab.content}
            language={detectLanguage(activeTab.path)}
            theme={theme === 'dark' ? 'dev-lite-dark' : 'dev-lite-light'}
            beforeMount={defineFlatThemes}
            onChange={(val) => onChangeContent(activeTab.path, val ?? '')}
            options={{
              minimap: { enabled: !isMobile },
              wordWrap: isMobile ? 'on' : 'off',
              fontSize: 13,
              fontFamily: 'JetBrains Mono, ui-monospace, monospace',
              tabSize: 2,
              automaticLayout: true,
              scrollBeyondLastLine: false,
              lineNumbersMinChars: isMobile ? 3 : 4,
              folding: !isMobile,
            }}
          />
        ) : (
          <div className="h-full flex flex-col items-center justify-center gap-2 p-6 text-center" style={{ color: 'var(--muted)' }}>
            <FileCode2 size={24} />
            <p className="text-xs">Select a file from the sidebar to edit with Monaco (VS Code core).</p>
          </div>
        )}
      </div>
    </div>
  );
}
