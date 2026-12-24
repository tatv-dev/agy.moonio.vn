import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../lib/api';

export interface WorkspaceSkill {
  id: string;
  slug: string;
  name: string;
  description: string;
  content: string;
  source: 'workspace' | 'project';
  updatedAt: number;
}

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function SkillsSettings({ onChanged }: { onChanged?: () => void }) {
  const [skills, setSkills] = useState<WorkspaceSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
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
      const data = await api<{ skills: WorkspaceSkill[] }>('/api/skills', { cache: 'no-store' });
      setSkills(data.skills.filter((s) => s.source === 'workspace'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load skills.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setEditingId(null);
    setName('');
    setSlug('');
    setSlugTouched(false);
    setDescription('');
    setContent('');
    setError('');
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

  return (
    <section className="settings-card" aria-labelledby="skills-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading">
          <Sparkles size={17} />
          <h3 id="skills-heading">Workspace skills</h3>
        </header>
        {!formOpen && (
          <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="New skill" title="New skill" onClick={openCreate}>
            <Plus size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      <p>
        Create reusable instructions and call them in chat with <code>/slug</code> or <code>@slug</code>.
        Project skills in <code>.agents/skills/*/SKILL.md</code> are also detected automatically.
      </p>

      {error && <p className="chat-error" role="alert">{error}</p>}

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
        <p role="status">Loading skills…</p>
      ) : skills.length === 0 ? (
        <p>No workspace skills created yet.</p>
      ) : (
        <ul className="skills-list">
          {skills.map((skill) => (
            <li className="skills-item" key={skill.id}>
              <div className="skills-item-info">
                <div className="skills-item-title">
                  <code>/{skill.slug}</code>
                  <strong>{skill.name}</strong>
                </div>
                {skill.description && <small>{skill.description}</small>}
              </div>
              <div className="skills-item-actions">
                <button
                  type="button"
                  className="ui-button"
                  aria-label={`Edit ${skill.name}`}
                  title="Edit"
                  disabled={busy}
                  onClick={() => openEdit(skill)}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="ui-button settings-danger"
                  aria-label={`Delete ${skill.name}`}
                  title="Delete"
                  disabled={busy}
                  onClick={() => void remove(skill)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
