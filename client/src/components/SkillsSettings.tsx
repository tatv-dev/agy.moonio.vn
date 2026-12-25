import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeftRight, ArrowRight, Check, ChevronDown, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../lib/api';

export type SkillSource = 'workspace' | 'project' | 'gemini' | 'codex';

export interface WorkspaceSkill {
  id: string;
  slug: string;
  name: string;
  description: string;
  content: string;
  source: SkillSource;
  filePath?: string;
  updatedAt: number;
}

export interface SkillTargetInfo {
  available: boolean;
  label: string;
  path?: string;
}

interface GroupedSkill {
  slug: string;
  primary: WorkspaceSkill;
  sources: SkillSource[];
  bySource: Partial<Record<SkillSource, WorkspaceSkill>>;
}

const SOURCE_ORDER: SkillSource[] = ['workspace', 'project', 'gemini', 'codex'];

export const SKILL_SOURCE_LABELS: Record<SkillSource, string> = {
  workspace: 'DB',
  project: '.agents',
  gemini: 'Gemini',
  codex: 'Codex',
};

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function SkillsSettings({
  projectId,
  isAdmin = false,
  onChanged,
}: {
  projectId?: string;
  isAdmin?: boolean;
  onChanged?: () => void;
}) {
  const [skills, setSkills] = useState<WorkspaceSkill[]>([]);
  const [targets, setTargets] = useState<Partial<Record<SkillSource, SkillTargetInfo>>>({});
  const [filter, setFilter] = useState<'all' | SkillSource>('all');
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncFrom, setSyncFrom] = useState<SkillSource>('gemini');
  const [syncTo, setSyncTo] = useState<SkillSource>('workspace');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ all: '1' });
      if (projectId) qs.set('projectId', projectId);
      const data = await api<{
        skills: WorkspaceSkill[];
        targets?: Partial<Record<SkillSource, SkillTargetInfo>>;
      }>(`/api/skills?${qs.toString()}`, { cache: 'no-store' });
      setSkills(data.skills);
      if (data.targets) setTargets(data.targets);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load skills.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const groupedSkills = useMemo<GroupedSkill[]>(() => {
    const bySlug = new Map<string, Partial<Record<SkillSource, WorkspaceSkill>>>();
    for (const item of skills) {
      let bucket = bySlug.get(item.slug);
      if (!bucket) {
        bucket = {};
        bySlug.set(item.slug, bucket);
      }
      if (!bucket[item.source]) bucket[item.source] = item;
    }
    const rows: GroupedSkill[] = [];
    for (const [skillSlug, bySource] of bySlug) {
      const sources = SOURCE_ORDER.filter((src) => Boolean(bySource[src]));
      if (!sources.length) continue;
      let primary = bySource[sources[0]]!;
      if (!primary.description) {
        const withDesc = sources.map((src) => bySource[src]!).find((s) => Boolean(s.description));
        if (withDesc) primary = { ...primary, description: withDesc.description };
      }
      rows.push({ slug: skillSlug, primary, sources, bySource });
    }
    return rows;
  }, [skills]);

  const counts = useMemo(() => {
    const map: Record<'all' | SkillSource, number> = {
      all: groupedSkills.length,
      workspace: 0,
      project: 0,
      gemini: 0,
      codex: 0,
    };
    for (const item of skills) {
      map[item.source] = (map[item.source] ?? 0) + 1;
    }
    return map;
  }, [groupedSkills.length, skills]);

  const slugsBySource = useMemo(() => {
    const map: Record<SkillSource, Set<string>> = {
      workspace: new Set(),
      project: new Set(),
      gemini: new Set(),
      codex: new Set(),
    };
    for (const item of skills) {
      map[item.source].add(item.slug);
    }
    return map;
  }, [skills]);

  const visibleRows = useMemo<GroupedSkill[]>(() => {
    if (filter === 'all') return groupedSkills;
    return skills
      .filter((s) => s.source === filter)
      .map((s) => ({
        slug: s.slug,
        primary: s,
        sources: [s.source],
        bySource: { [s.source]: s },
      }));
  }, [filter, groupedSkills, skills]);

  const availableTargets = useMemo(
    () => SOURCE_ORDER.filter((src) => (src === 'project' ? Boolean(targets.project?.available) : true)),
    [targets],
  );

  useEffect(() => {
    if (!availableTargets.includes(syncFrom)) setSyncFrom('workspace');
    if (!availableTargets.includes(syncTo)) setSyncTo('workspace');
  }, [availableTargets, syncFrom, syncTo]);

  function openCreate() {
    setEditingId(null);
    setName('');
    setSlug('');
    setSlugTouched(false);
    setDescription('');
    setContent('');
    setError('');
    setNotice('');
    setFormOpen(true);
  }

  function openEdit(skill: WorkspaceSkill) {
    setEditingId(skill.id);
    setName(skill.name);
    setSlug(skill.slug);
    setSlugTouched(true);
    setDescription(skill.description);
    setContent(skill.content);
    setError('');
    setNotice('');
    setFormOpen(true);
  }

  function closeForm() {
    if (busy) return;
    setFormOpen(false);
    setEditingId(null);
    setError('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const payload = {
        name: name.trim(),
        slug: (slug.trim() || toSlug(name)).toLowerCase(),
        description: description.trim(),
        content: content.trim(),
      };
      if (editingId) {
        await api(`/api/skills/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await api('/api/skills', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setFormOpen(false);
      setEditingId(null);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save skill.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(skill: WorkspaceSkill) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/api/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE' });
      if (editingId === skill.id) closeForm();
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete skill.');
    } finally {
      setBusy(false);
    }
  }

  async function syncSkills(from: SkillSource, to: SkillSource, targetSlug?: string) {
    if (busy || from === to) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ ok: boolean; synced: number; skipped: number; total: number }>('/api/skills/sync', {
        method: 'POST',
        body: JSON.stringify({
          from,
          to,
          ...(targetSlug ? { slug: targetSlug } : {}),
          ...(projectId ? { projectId } : {}),
          overwrite: true,
        }),
      });
      setNotice(
        targetSlug
          ? `Synced /${targetSlug} (${SKILL_SOURCE_LABELS[from]} → ${SKILL_SOURCE_LABELS[to]}).`
          : `Synced ${res.synced}/${res.total} skill(s) (${SKILL_SOURCE_LABELS[from]} → ${SKILL_SOURCE_LABELS[to]}).`,
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sync skills.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="skills-panel" aria-label="Skills">
      <div className="skills-toolbar">
        <div className="skills-filters" role="group" aria-label="Filter skills by source">
          <button
            type="button"
            className="ui-button skills-filter-pill"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            All <span>{counts.all}</span>
          </button>
          {SOURCE_ORDER.map((src) => (
            <button
              key={src}
              type="button"
              className="ui-button skills-filter-pill"
              aria-pressed={filter === src}
              disabled={src === 'project' && !targets.project?.available && counts.project === 0}
              title={targets[src]?.path ?? SKILL_SOURCE_LABELS[src]}
              onClick={() => setFilter(src)}
            >
              <span className="skill-source-dot" data-source={src} aria-hidden="true" />
              {SKILL_SOURCE_LABELS[src]} <span>{counts[src]}</span>
            </button>
          ))}
        </div>

        <div className="skills-toolbar-actions">
          {isAdmin && (
            <button
              type="button"
              className="ui-button settings-secondary settings-compact-btn"
              aria-expanded={syncOpen}
              aria-pressed={syncOpen}
              title="Bulk sync between skill folders"
              onClick={() => setSyncOpen((v) => !v)}
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              <span>Sync</span>
            </button>
          )}
          <button
            type="button"
            className="ui-button settings-secondary settings-compact-btn"
            aria-label="Rescan skill folders"
            title="Rescan skill folders"
            disabled={loading || busy}
            onClick={() => void load()}
          >
            <RefreshCw size={14} className={loading ? 'ssh-spin' : undefined} aria-hidden="true" />
          </button>
          {isAdmin && !formOpen && (
            <button
              type="button"
              className="ui-button settings-secondary settings-compact-btn"
              aria-label="New skill"
              title="New skill"
              onClick={openCreate}
            >
              <Plus size={14} aria-hidden="true" />
              <span>New</span>
            </button>
          )}
        </div>
      </div>

      {isAdmin && syncOpen && (
        <div className="skills-sync-bar">
          <div className="skills-sync-row">
            <div className="settings-select-wrap">
              <select
                className="settings-select"
                aria-label="Sync from source"
                disabled={busy}
                value={syncFrom}
                onChange={(e) => {
                  const next = e.target.value as SkillSource;
                  setSyncFrom(next);
                  if (next === syncTo) {
                    const fallback = availableTargets.find((t) => t !== next);
                    if (fallback) setSyncTo(fallback);
                  }
                }}
              >
                {availableTargets.map((src) => (
                  <option key={src} value={src}>
                    From: {SKILL_SOURCE_LABELS[src]} ({counts[src]})
                  </option>
                ))}
              </select>
              <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
            </div>
            <ArrowRight size={15} className="skills-sync-arrow" aria-hidden="true" />
            <div className="settings-select-wrap">
              <select
                className="settings-select"
                aria-label="Sync to target"
                disabled={busy}
                value={syncTo}
                onChange={(e) => setSyncTo(e.target.value as SkillSource)}
              >
                {availableTargets.map((src) => (
                  <option key={src} value={src} disabled={src === syncFrom}>
                    To: {SKILL_SOURCE_LABELS[src]}
                  </option>
                ))}
              </select>
              <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
            </div>
            <button
              type="button"
              className="ui-button settings-secondary settings-compact-btn"
              disabled={busy || syncFrom === syncTo || counts[syncFrom] === 0}
              onClick={() => void syncSkills(syncFrom, syncTo)}
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              Sync all
            </button>
          </div>
          {targets[syncTo]?.path && (
            <small className="skills-sync-path" title={targets[syncTo]?.path}>
              Target: <code>{targets[syncTo]?.path}</code>
            </small>
          )}
        </div>
      )}

      {error && <p className="chat-error" role="alert">{error}</p>}
      {notice && <p className="settings-status" data-tone="positive" role="status">{notice}</p>}

      {formOpen && (
        <form className="settings-form settings-password-form" onSubmit={save}>
          <label>
            Name
            <input
              type="text"
              required
              maxLength={80}
              disabled={busy}
              placeholder="Code Review"
              value={name}
              onChange={(e) => {
                const nextName = e.target.value;
                setName(nextName);
                if (!slugTouched) setSlug(toSlug(nextName));
              }}
            />
          </label>
          <label>
            Command slug (/ or @)
            <input
              type="text"
              required
              maxLength={48}
              pattern="[a-z0-9][a-z0-9_-]{0,47}"
              disabled={busy}
              placeholder="code-review"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value.toLowerCase());
              }}
            />
          </label>
          <label>
            Description
            <input
              type="text"
              maxLength={240}
              disabled={busy}
              placeholder="Short summary shown in autocomplete"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label>
            Instructions (Markdown)
            <textarea
              required
              rows={6}
              maxLength={32000}
              disabled={busy}
              placeholder="Write instructions the agent should follow when this skill is invoked…"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </label>
          <div className="settings-actions">
            <button type="submit" className="ui-button settings-save" disabled={busy}>
              <Check size={16} aria-hidden="true" />
              {busy ? 'Saving…' : editingId ? 'Update skill' : 'Create skill'}
            </button>
            <button type="button" className="ui-button settings-secondary" disabled={busy} onClick={closeForm}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading && !skills.length ? (
        <p className="skills-empty" role="status">Loading skills…</p>
      ) : visibleRows.length === 0 ? (
        <p className="skills-empty">No skills found for this source.</p>
      ) : (
        <ul className="skills-list">
          {visibleRows.map((row) => {
            const dbSkill = row.bySource.workspace;
            const showName = row.primary.name.trim().toLowerCase() !== row.slug.trim().toLowerCase();
            const missingTargets = isAdmin
              ? availableTargets.filter((target) => !slugsBySource[target].has(row.slug))
              : [];
            return (
              <li className="skills-item" key={filter === 'all' ? row.slug : row.primary.id}>
                <div className="skills-item-info">
                  <div className="skills-item-title">
                    <code>/{row.slug}</code>
                    {showName && <strong>{row.primary.name}</strong>}
                  </div>
                  {row.primary.description && (
                    <small className="skills-item-desc" title={row.primary.description}>
                      {row.primary.description}
                    </small>
                  )}
                  <div className="skills-item-footer">
                    {row.sources.map((src) => (
                      <span
                        key={src}
                        className="skill-source-badge"
                        data-source={src}
                        title={row.bySource[src]?.filePath ?? 'Workspace SQLite DB'}
                      >
                        {SKILL_SOURCE_LABELS[src]}
                      </span>
                    ))}
                    {missingTargets.map((target) => (
                      <button
                        key={target}
                        type="button"
                        className="ui-button skills-sync-chip"
                        disabled={busy}
                        title={`Copy /${row.slug} from ${SKILL_SOURCE_LABELS[row.primary.source]} to ${SKILL_SOURCE_LABELS[target]}`}
                        onClick={() => void syncSkills(row.primary.source, target, row.slug)}
                      >
                        + {SKILL_SOURCE_LABELS[target]}
                      </button>
                    ))}
                  </div>
                </div>
                {isAdmin && dbSkill && (
                  <div className="skills-item-actions">
                    <button
                      type="button"
                      className="ui-button"
                      aria-label={`Edit ${dbSkill.name}`}
                      title="Edit"
                      disabled={busy}
                      onClick={() => openEdit(dbSkill)}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="ui-button settings-danger"
                      aria-label={`Delete ${dbSkill.name}`}
                      title="Delete"
                      disabled={busy}
                      onClick={() => void remove(dbSkill)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
