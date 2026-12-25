import { memo, useState } from 'react';
import {
  Check, ChevronRight, Copy, FileCode2, FileText, Globe, Pencil, Search, ShieldAlert, Terminal, Trash2, Wrench,
} from 'lucide-react';
import type { PermissionRequest, SearchLocation } from '../lib/types';

export type ToolItem = { id: string; content: Record<string, unknown> };

type DiffContent = { path: string; oldText: string; newText: string };
type LocationRef = { path: string; line?: number };

export function mergeToolCallPayload(
  prev: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
  toolId: string,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {
    ...(prev ?? {}),
    ...next,
    toolCallId: next.toolCallId ?? toolId,
  };
  if (prev) {
    for (const key of ['title', 'kind', 'rawInput', 'locations'] as const) {
      const val = next[key];
      const empty = val === undefined || val === null || val === '' || (Array.isArray(val) && val.length === 0);
      if (empty && prev[key] !== undefined) merged[key] = prev[key];
    }
    if ((!Array.isArray(next.content) || next.content.length === 0) && Array.isArray(prev.content) && prev.content.length > 0) {
      merged.content = prev.content;
    }
  }
  return merged;
}

export function toolTitle(content: Record<string, unknown>): string {
  return String(content.title ?? content.kind ?? 'Tool activity').replace(/\s+/g, ' ').trim();
}

export function toolStatus(content: Record<string, unknown>): string {
  return String(content.status ?? '').trim();
}

export function toolTone(status: string): 'active' | 'error' | 'done' | undefined {
  const s = status.toLowerCase();
  if (!s) return undefined;
  if (s.includes('fail') || s.includes('error') || s.includes('denied') || s.includes('cancel')) return 'error';
  if (s.includes('progress') || s.includes('run') || s.includes('pend')) return 'active';
  return 'done';
}

function ToolKindIcon({ kind }: { kind: string }) {
  const k = kind.toLowerCase();
  if (k.includes('exec') || k.includes('bash') || k.includes('term') || k.includes('cmd')) return <Terminal size={13} aria-hidden="true" />;
  if (k.includes('edit') || k.includes('write') || k.includes('patch') || k.includes('replace')) return <Pencil size={13} aria-hidden="true" />;
  if (k.includes('read') || k.includes('view')) return <FileText size={13} aria-hidden="true" />;
  if (k.includes('search') || k.includes('grep') || k.includes('find') || k.includes('glob')) return <Search size={13} aria-hidden="true" />;
  if (k.includes('del') || k.includes('remove')) return <Trash2 size={13} aria-hidden="true" />;
  if (k.includes('fetch') || k.includes('web') || k.includes('http')) return <Globe size={13} aria-hidden="true" />;
  return <Wrench size={13} aria-hidden="true" />;
}

function toProjectRelativePath(rawPath: string, projectRoot?: string): string | null {
  const norm = rawPath.trim().replace(/\\/g, '/');
  if (!norm) return null;
  if (!projectRoot) return norm.startsWith('/') ? null : norm;
  const normRoot = projectRoot.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normRoot) return norm;
  if (norm === normRoot) return null;
  if (norm.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
    return norm.slice(normRoot.length + 1);
  }
  if (!norm.startsWith('/') && !/^[a-zA-Z]:\//.test(norm)) {
    return norm.replace(/^\.\//, '');
  }
  return null;
}

function extractCommand(rawInput: unknown): { command: string; cwd?: string } | null {
  if (!rawInput || typeof rawInput !== 'object') return null;
  const rec = rawInput as Record<string, unknown>;
  const cmd = rec.command ?? rec.cmd ?? rec.CommandLine ?? rec.script;
  if (typeof cmd === 'string' && cmd.trim()) {
    const cwd = typeof rec.cwd === 'string' ? rec.cwd : typeof rec.Cwd === 'string' ? rec.Cwd : undefined;
    return { command: cmd.trim(), cwd };
  }
  if (Array.isArray(cmd) && cmd.every((c) => typeof c === 'string')) {
    const cwd = typeof rec.cwd === 'string' ? rec.cwd : undefined;
    return { command: cmd.join(' '), cwd };
  }
  return null;
}

function extractLocations(content: Record<string, unknown>): LocationRef[] {
  const refs: LocationRef[] = [];
  const seen = new Set<string>();
  const add = (pathVal: unknown, lineVal?: unknown) => {
    if (typeof pathVal !== 'string' || !pathVal.trim()) return;
    const p = pathVal.trim();
    const line = typeof lineVal === 'number' && Number.isFinite(lineVal) && lineVal > 0 ? Math.floor(lineVal) : undefined;
    const key = `${p}:${line ?? ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push({ path: p, line });
    }
  };

  if (Array.isArray(content.locations)) {
    for (const loc of content.locations) {
      if (loc && typeof loc === 'object') {
        const rec = loc as Record<string, unknown>;
        add(rec.path ?? rec.uri, rec.line ?? rec.startLine);
      }
    }
  }
  if (content.rawInput && typeof content.rawInput === 'object') {
    const rec = content.rawInput as Record<string, unknown>;
    add(
      rec.path ?? rec.filePath ?? rec.file_path ?? rec.targetFile ?? rec.TargetFile ?? rec.AbsolutePath,
      rec.line ?? rec.startLine ?? rec.StartLine,
    );
  }
  return refs.slice(0, 6);
}

function extractDiffs(contentArr: unknown): DiffContent[] {
  if (!Array.isArray(contentArr)) return [];
  const diffs: DiffContent[] = [];
  for (const entry of contentArr) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    if (rec.type === 'diff' && typeof rec.path === 'string') {
      diffs.push({
        path: rec.path,
        oldText: typeof rec.oldText === 'string' ? rec.oldText : '',
        newText: typeof rec.newText === 'string' ? rec.newText : '',
      });
    }
  }
  return diffs;
}

function extractOutputText(contentArr: unknown, rawOutput: unknown): string {
  const parts: string[] = [];
  if (Array.isArray(contentArr)) {
    for (const entry of contentArr) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      if (rec.type === 'diff') continue;
      if (typeof rec.text === 'string' && rec.text.trim()) {
        parts.push(rec.text.trimEnd());
      } else if (rec.content && typeof rec.content === 'object') {
        const inner = rec.content as Record<string, unknown>;
        if (typeof inner.text === 'string' && inner.text.trim()) parts.push(inner.text.trimEnd());
      }
    }
  }
  if (parts.length === 0 && rawOutput !== undefined && rawOutput !== null) {
    if (typeof rawOutput === 'string' && rawOutput.trim()) {
      parts.push(rawOutput.trimEnd());
    } else if (typeof rawOutput === 'object') {
      const rec = rawOutput as Record<string, unknown>;
      const stdout = typeof rec.stdout === 'string' ? rec.stdout.trimEnd() : '';
      const stderr = typeof rec.stderr === 'string' ? rec.stderr.trimEnd() : '';
      const output = typeof rec.output === 'string' ? rec.output.trimEnd() : '';
      if (stdout) parts.push(stdout);
      if (stderr) parts.push(stderr);
      if (!stdout && !stderr && output) parts.push(output);
    }
  }
  return parts.join('\n').slice(0, 6000);
}

type DiffLine = { kind: 'ctx' | 'add' | 'del'; text: string };

function buildInlineDiffLines(oldText: string, newText: string, maxLines = 80): { lines: DiffLine[]; truncated: boolean } {
  const oldLines = oldText === '' ? [] : oldText.split(/\r?\n/);
  const newLines = newText === '' ? [] : newText.split(/\r?\n/);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const lines: DiffLine[] = [];
  const ctxBefore = Math.max(0, prefix - 2);
  for (let i = ctxBefore; i < prefix; i++) lines.push({ kind: 'ctx', text: oldLines[i] });
  for (let i = prefix; i < oldLines.length - suffix; i++) lines.push({ kind: 'del', text: oldLines[i] });
  for (let i = prefix; i < newLines.length - suffix; i++) lines.push({ kind: 'add', text: newLines[i] });
  const ctxAfterEnd = Math.min(oldLines.length, oldLines.length - suffix + 2);
  for (let i = oldLines.length - suffix; i < ctxAfterEnd; i++) lines.push({ kind: 'ctx', text: oldLines[i] });

  if (lines.length > maxLines) {
    return { lines: lines.slice(0, maxLines), truncated: true };
  }
  return { lines, truncated: false };
}

function CommandBlock({ command, cwd }: { command: string; cwd?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="chat-tool-cmd">
      <div className="chat-tool-cmd-head">
        <span><Terminal size={12} aria-hidden="true" /> Shell</span>
        {cwd && <code className="chat-tool-cwd" title={cwd}>{cwd}</code>}
        <button
          type="button"
          className="ui-button"
          aria-label="Copy command"
          title="Copy command"
          onClick={() => {
            void navigator.clipboard?.writeText(command).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </div>
      <pre>$ {command}</pre>
    </div>
  );
}

function LocationChips({
  locations,
  projectRoot,
  onOpenFile,
}: {
  locations: LocationRef[];
  projectRoot?: string;
  onOpenFile?: (path: string, location?: SearchLocation) => void;
}) {
  if (!locations.length) return null;
  return (
    <div className="chat-tool-locs">
      {locations.map((loc, idx) => {
        const rel = toProjectRelativePath(loc.path, projectRoot);
        const name = (rel ?? loc.path).split(/[/\\]/).pop() || loc.path;
        const label = loc.line ? `${name}:${loc.line}` : name;
        return rel && onOpenFile ? (
          <button
            key={`${loc.path}-${idx}`}
            type="button"
            className="chat-tool-loc"
            title={`Open ${rel}${loc.line ? `:${loc.line}` : ''}`}
            onClick={() => onOpenFile(rel, loc.line ? { line: loc.line, column: 1, length: 1 } : undefined)}
          >
            <FileCode2 size={12} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ) : (
          <span key={`${loc.path}-${idx}`} className="chat-tool-loc" title={loc.path}>
            <FileCode2 size={12} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      })}
    </div>
  );
}

function DiffBlocks({
  diffs,
  contextTitle,
  projectRoot,
  onOpenDiff,
}: {
  diffs: DiffContent[];
  contextTitle?: string;
  projectRoot?: string;
  onOpenDiff?: (path: string, original: string, modified: string, context?: string) => void;
}) {
  if (!diffs.length) return null;
  return (
    <>
      {diffs.map((diff, idx) => {
        const rel = toProjectRelativePath(diff.path, projectRoot) ?? diff.path;
        const { lines, truncated } = buildInlineDiffLines(diff.oldText, diff.newText);
        return (
          <div className="chat-tool-diff" key={`${diff.path}-${idx}`}>
            <div className="chat-tool-diff-head">
              <span title={rel}>{rel}</span>
              {onOpenDiff && (
                <button
                  type="button"
                  className="ui-button"
                  onClick={() => onOpenDiff(rel, diff.oldText, diff.newText, contextTitle)}
                >
                  Open diff
                </button>
              )}
            </div>
            {lines.length > 0 && (
              <pre className="chat-tool-diff-code">
                {lines.map((line, i) => (
                  <span key={i} className="chat-tool-diff-line" data-kind={line.kind}>
                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '} {line.text}
                    {'\n'}
                  </span>
                ))}
                {truncated && <span className="chat-tool-diff-line" data-kind="ctx">… (open diff to view full changes)</span>}
              </pre>
            )}
          </div>
        );
      })}
    </>
  );
}

export function ToolCallRow({
  item,
  nested = false,
  projectRoot,
  onOpenFile,
  onOpenDiff,
}: {
  item: ToolItem;
  nested?: boolean;
  projectRoot?: string;
  onOpenFile?: (path: string, location?: SearchLocation) => void;
  onOpenDiff?: (path: string, original: string, modified: string, context?: string) => void;
}) {
  const title = toolTitle(item.content);
  const status = toolStatus(item.content);
  const kind = String(item.content.kind ?? '');
  const cmd = extractCommand(item.content.rawInput);
  const locations = extractLocations(item.content);
  const diffs = extractDiffs(item.content.content);
  const output = extractOutputText(item.content.content, item.content.rawOutput);
  const hasRichDetails = Boolean(cmd || locations.length || diffs.length || output);

  return (
    <details className={nested ? 'chat-tool-item' : 'chat-detail'}>
      <summary title={title}>
        <ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" />
        <ToolKindIcon kind={kind} />
        <span className="chat-detail-title">{title}</span>
        {status && <small className="chat-tool-status" data-tone={toolTone(status)}>{status}</small>}
      </summary>
      <div className="chat-tool-body">
        {cmd && <CommandBlock command={cmd.command} cwd={cmd.cwd} />}
        <LocationChips locations={locations} projectRoot={projectRoot} onOpenFile={onOpenFile} />
        <DiffBlocks diffs={diffs} contextTitle={title} projectRoot={projectRoot} onOpenDiff={onOpenDiff} />
        {output && <pre className="chat-tool-output">{output}</pre>}
        {hasRichDetails ? (
          <details className="chat-tool-raw">
            <summary>Raw payload</summary>
            <pre>{JSON.stringify(item.content, null, 2)}</pre>
          </details>
        ) : (
          <pre>{JSON.stringify(item.content, null, 2)}</pre>
        )}
      </div>
    </details>
  );
}

export const ToolCallGroup = memo(function ToolCallGroup({
  items,
  live = false,
  projectRoot,
  onOpenFile,
  onOpenDiff,
}: {
  items: ToolItem[];
  live?: boolean;
  projectRoot?: string;
  onOpenFile?: (path: string, location?: SearchLocation) => void;
  onOpenDiff?: (path: string, original: string, modified: string, context?: string) => void;
}) {
  if (items.length === 1) {
    return <ToolCallRow item={items[0]} projectRoot={projectRoot} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />;
  }
  const activeItem = [...items].reverse().find((item) => toolTone(toolStatus(item.content)) === 'active');
  const failedCount = items.filter((item) => toolTone(toolStatus(item.content)) === 'error').length;
  const doneCount = items.filter((item) => toolTone(toolStatus(item.content)) === 'done').length;
  const preview = toolTitle((activeItem ?? items[items.length - 1]).content);
  const summaryStatus = activeItem
    ? `${doneCount}/${items.length} · in progress`
    : failedCount > 0
      ? `${failedCount} failed`
      : live && doneCount < items.length
        ? `${doneCount}/${items.length}`
        : 'completed';
  const summaryTone = activeItem ? 'active' : failedCount > 0 ? 'error' : 'done';
  return (
    <details className="chat-detail chat-tool-group">
      <summary title={preview}>
        <ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" />
        <Wrench size={13} aria-hidden="true" />
        <strong className="chat-tool-count">{items.length} tool calls</strong>
        <span className="chat-tool-preview">{preview}</span>
        <small className="chat-tool-status" data-tone={summaryTone}>{summaryStatus}</small>
      </summary>
      <div className="chat-tool-list">
        {items.map((item) => (
          <ToolCallRow
            key={item.id}
            item={item}
            nested
            projectRoot={projectRoot}
            onOpenFile={onOpenFile}
            onOpenDiff={onOpenDiff}
          />
        ))}
      </div>
    </details>
  );
});

export function PermissionCard({
  item,
  projectRoot,
  onRespond,
  onOpenFile,
  onOpenDiff,
}: {
  item: PermissionRequest;
  projectRoot?: string;
  onRespond: (item: PermissionRequest, optionId: string | null) => void;
  onOpenFile?: (path: string, location?: SearchLocation) => void;
  onOpenDiff?: (path: string, original: string, modified: string, context?: string) => void;
}) {
  const toolCall = (item.toolCall ?? {}) as Record<string, unknown>;
  const title = String(toolCall.title ?? toolCall.kind ?? 'The agent requested permission to use a tool.');
  const kind = typeof toolCall.kind === 'string' ? toolCall.kind : '';
  const cmd = extractCommand(toolCall.rawInput);
  const locations = extractLocations(toolCall);
  const diffs = extractDiffs(toolCall.content);
  const showRawInput = !cmd && !diffs.length && toolCall.rawInput !== undefined && toolCall.rawInput !== null;

  return (
    <div className="chat-permission" role="region" aria-label="Permission required">
      <div className="chat-permission-head">
        <strong><ShieldAlert size={16} aria-hidden="true" /> Permission required</strong>
        {kind && <span className="chat-permission-kind">{kind}</span>}
      </div>
      <p>{title}</p>
      {cmd && <CommandBlock command={cmd.command} cwd={cmd.cwd} />}
      <LocationChips locations={locations} projectRoot={projectRoot} onOpenFile={onOpenFile} />
      <DiffBlocks diffs={diffs} contextTitle={title} projectRoot={projectRoot} onOpenDiff={onOpenDiff} />
      {showRawInput && (
        <pre className="chat-tool-output">
          {typeof toolCall.rawInput === 'string' ? toolCall.rawInput : JSON.stringify(toolCall.rawInput, null, 2)}
        </pre>
      )}
      <div className="chat-permission-actions">
        {(item.options ?? []).map((option) => (
          <button
            type="button"
            key={option.optionId}
            className={`ui-button ${option.kind?.startsWith('allow') ? 'chat-permission-allow' : ''}`}
            onClick={() => onRespond(item, option.optionId)}
          >
            {option.name}
          </button>
        ))}
        <button type="button" className="ui-button chat-permission-deny" onClick={() => onRespond(item, null)}>
          Deny
        </button>
      </div>
    </div>
  );
}
