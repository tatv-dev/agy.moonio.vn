import type { GitFileChange } from './types';

const decorations = {
  conflict: { badge: '!', label: 'Merge conflict', priority: 6 },
  deleted: { badge: 'D', label: 'Deleted', priority: 5 },
  modified: { badge: 'M', label: 'Modified', priority: 4 },
  renamed: { badge: 'R', label: 'Renamed', priority: 3 },
  copied: { badge: 'C', label: 'Copied', priority: 3 },
  added: { badge: 'A', label: 'Added', priority: 2 },
  untracked: { badge: 'U', label: 'Untracked', priority: 1 },
} as const;

type Kind = keyof typeof decorations;
type Decoration = { kind: Kind; badge: string; label: string; priority: number };

function classify(file: GitFileChange): Kind | undefined {
  const xy = file.indexStatus + file.workTreeStatus;
  if (file.untracked || xy === '??') return 'untracked';
  if (/^(DD|AU|UD|UA|DU|AA|UU)$/.test(xy)) return 'conflict';
  if (xy.includes('D')) return 'deleted';
  if (xy.includes('R')) return 'renamed';
  if (xy.includes('C')) return 'copied';
  if (xy.includes('A')) return 'added';
  if (/[MT]/.test(xy)) return 'modified';
}

export function gitDecorations(changes: GitFileChange[]) {
  const files = new Map<string, Decoration>();
  const folders = new Map<string, Decoration>();
  for (const file of changes) {
    const kind = classify(file);
    if (!kind) continue;
    const { badge, label, priority } = decorations[kind];
    const detail = file.untracked ? label : `${label} (${file.staged && file.unstaged ? 'staged and unstaged' : file.staged ? 'staged' : 'unstaged'})`;
    const decoration = { kind, badge, label: detail, priority };
    files.set(file.path, decoration);
    for (let i = file.path.lastIndexOf('/'); i > 0; i = file.path.lastIndexOf('/', i - 1)) {
      const folder = file.path.slice(0, i);
      if ((folders.get(folder)?.priority ?? 0) < priority) {
        folders.set(folder, { ...decoration, badge: '•', label: 'Contains Git changes' });
      }
    }
  }
  return { files, folders };
}
