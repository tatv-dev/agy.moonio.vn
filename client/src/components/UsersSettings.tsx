import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Eye, EyeOff, FolderLock, Pencil, Plus, Trash2, UserPlus, Users, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { AuthUser, Project } from '../lib/types';

interface ManagedUser {
  id: string;
  username: string;
  role: 'admin' | 'viewer';
  isActive: boolean;
  agyProfileId: string | null;
  projectIds: string[];
  allowedPaths: string[];
  createdAt: number;
  updatedAt: number;
}

interface AgyProfileOption {
  id: string;
  name: string;
  isActive: boolean;
}

interface UsersResponse {
  codexOwnerRestricted: boolean;
  codexOwner: string | null;
  users: ManagedUser[];
}

function PasswordField({
  value,
  onChange,
  disabled,
  placeholder,
  required,
  minLength,
  maxLength,
  autoComplete = 'new-password',
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  autoComplete?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="password-input-wrap">
      <input
        type={visible ? 'text' : 'password'}
        autoComplete={autoComplete}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        minLength={minLength}
        maxLength={maxLength}
        disabled={disabled}
      />
      <button
        type="button"
        className="password-toggle-btn"
        aria-label={visible ? 'Hide password' : 'Show password'}
        title={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        disabled={disabled}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </div>
  );
}

function AllowedPathsEditor({
  paths,
  draft,
  onDraftChange,
  onChange,
  suggestions,
  disabled,
}: {
  paths: string[];
  draft: string;
  onDraftChange: (value: string) => void;
  onChange: (next: string[]) => void;
  suggestions: string[];
  disabled?: boolean;
}) {
  const listId = useId();

  function addPath() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (!paths.includes(trimmed)) onChange([...paths, trimmed]);
    onDraftChange('');
  }

  function removePath(target: string) {
    onChange(paths.filter((p) => p !== target));
  }

  return (
    <fieldset className="users-project-picker">
      <legend>Allowed project folders (paths)</legend>
      <div className="users-path-add">
        <input
          type="text"
          list={suggestions.length ? listId : undefined}
          placeholder="/srv/projects/my-app"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addPath();
            }
          }}
          disabled={disabled}
        />
        <button
          type="button"
          className="ui-button settings-secondary"
          disabled={disabled || !draft.trim()}
          onClick={addPath}
        >
          <Plus size={14} /> Add
        </button>
      </div>
      {suggestions.length > 0 && (
        <datalist id={listId}>
          {suggestions.map((s) => <option key={s} value={s} />)}
        </datalist>
      )}
      {paths.length === 0 ? (
        <p className="explorer-empty">No folder paths added yet. Enter an absolute folder path and click Add.</p>
      ) : (
        <ul className="users-path-list">
          {paths.map((p) => (
            <li key={p} className="users-path-item">
              <code title={p}>{p}</code>
              <button
                type="button"
                className="workspace-row-action"
                data-danger
                aria-label={`Remove ${p}`}
                title="Remove path"
                disabled={disabled}
                onClick={() => removePath(p)}
              >
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

export function UsersSettings({ currentUser, projects }: { currentUser: AuthUser; projects: Project[] }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [agyProfiles, setAgyProfiles] = useState<AgyProfileOption[]>([]);
  const [codexOwnerRestricted, setCodexOwnerRestricted] = useState(false);
  const [codexOwner, setCodexOwner] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Create form
  const [creating, setCreating] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'viewer' | 'admin'>('viewer');
  const [createAgyProfileId, setCreateAgyProfileId] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [createPathDraft, setCreatePathDraft] = useState('');
  const [busy, setBusy] = useState(false);

  // Edit form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<'viewer' | 'admin'>('viewer');
  const [editPassword, setEditPassword] = useState('');
  const [editAgyProfileId, setEditAgyProfileId] = useState('');
  const [editPaths, setEditPaths] = useState<string[]>([]);
  const [editPathDraft, setEditPathDraft] = useState('');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [data, profRes] = await Promise.all([
        api<UsersResponse>('/api/admin/users', { cache: 'no-store' }),
        api<{ profiles: AgyProfileOption[] }>('/api/agy/profiles', { cache: 'no-store' }).catch(() => ({ profiles: [] })),
      ]);
      setUsers(data.users);
      setCodexOwnerRestricted(data.codexOwnerRestricted);
      setCodexOwner(data.codexOwner);
      setAgyProfiles(profRes.profiles);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load users.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadUsers(); }, [loadUsers]);

  function mergeDraft(list: string[], draft: string): string[] {
    const trimmed = draft.trim();
    if (!trimmed || list.includes(trimmed)) return list;
    return [...list, trimmed];
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (busy || !username.trim() || password.length < 8) return;
    setBusy(true);
    setError('');
    setNotice('');
    const finalPaths = role === 'admin' ? [] : mergeDraft(selectedPaths, createPathDraft);
    try {
      const res = await api<{ user: ManagedUser }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          role,
          agyProfileId: createAgyProfileId || null,
          allowedPaths: finalPaths,
        }),
      });
      setUsers((prev) => [...prev, res.user]);
      setUsername('');
      setPassword('');
      setRole('viewer');
      setCreateAgyProfileId('');
      setSelectedPaths([]);
      setCreatePathDraft('');
      setCreating(false);
      setNotice(`Account "${res.user.username}" created.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create user.');
    } finally {
      setBusy(false);
    }
  }

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const pathSuggestions = [...new Set(projects.map((p) => p.root_path))];

  function startEdit(u: ManagedUser) {
    setEditingId(u.id);
    setEditRole(u.role);
    setEditPassword('');
    setEditAgyProfileId(u.agyProfileId ?? '');
    const legacyPaths = u.projectIds
      .map((pid) => projectMap.get(pid)?.root_path)
      .filter((p): p is string => Boolean(p));
    setEditPaths([...new Set([...u.allowedPaths, ...legacyPaths])]);
    setEditPathDraft('');
    setError('');
    setNotice('');
  }

  async function handleSaveEdit(e: FormEvent, userId: string) {
    e.preventDefault();
    if (busy) return;
    if (editPassword && editPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    const finalPaths = editRole === 'admin' ? [] : mergeDraft(editPaths, editPathDraft);
    try {
      const res = await api<{ user: ManagedUser }>(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          role: editRole,
          agyProfileId: editAgyProfileId || null,
          ...(editPassword ? { password: editPassword } : {}),
          projectIds: [],
          allowedPaths: finalPaths,
        }),
      });
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      setEditingId(null);
      setEditPassword('');
      setEditPathDraft('');
      setNotice(`Updated permissions for "${res.user.username}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update user.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive(u: ManagedUser) {
    if (busy || u.id === currentUser.id) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { user } = await api<{ user: ManagedUser }>(`/api/admin/users/${encodeURIComponent(u.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      setUsers((prev) => prev.map((item) => (item.id === user.id ? user : item)));
      setNotice(`Account "${user.username}" ${user.isActive ? 'activated' : 'disabled'}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change account status.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(u: ManagedUser) {
    if (busy || u.id === currentUser.id || u.role === 'admin') return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'DELETE' });
      setUsers((prev) => prev.filter((item) => item.id !== u.id));
      if (editingId === u.id) setEditingId(null);
      setNotice(`Deleted account "${u.username}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete user.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {codexOwnerRestricted && (
        <section className="settings-card">
          <header className="settings-card-heading"><FolderLock size={16} /><h3>Codex owner scope</h3></header>
          <p>
            ChatGPT Codex is restricted to <code>{codexOwner}</code>. Other accounts can still sign in normally and use Antigravity (AGY) inside their assigned folders.
          </p>
        </section>
      )}

      <section className="settings-card" aria-labelledby="users-heading">
        <div className="settings-card-toolbar">
          <header className="settings-card-heading"><Users size={17} /><h3 id="users-heading">Workspace accounts</h3></header>
          {!creating && (
            <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="New account" title="New account" onClick={() => { setCreating(true); setError(''); setNotice(''); }}>
              <UserPlus size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <p>Scoped users can only view and operate inside the project folder paths assigned to them.</p>

        {error && <p className="chat-error" role="alert">{error}</p>}
        {notice && <p className="settings-positive" role="status">{notice}</p>}

        {creating && (
          <form className="settings-form users-form" onSubmit={(e) => void handleCreate(e)}>
            <label>
              Username
              <input
                type="text"
                autoComplete="off"
                placeholder="e.g. dev-frontend"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                minLength={2}
                maxLength={64}
                disabled={busy}
              />
            </label>
            <label>
              Password (min 8 chars)
              <PasswordField
                value={password}
                onChange={setPassword}
                required
                minLength={8}
                maxLength={256}
                disabled={busy}
              />
            </label>
            <label>
              Role
              <div className="users-select-wrap">
                <select value={role} onChange={(e) => setRole(e.target.value as 'viewer' | 'admin')} disabled={busy}>
                  <option value="viewer">Scoped user (assigned folders only)</option>
                  <option value="admin">Administrator (all folders & settings)</option>
                </select>
                <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
              </div>
            </label>

            <label>
              AGY account profile
              <div className="users-select-wrap">
                <select value={createAgyProfileId} onChange={(e) => setCreateAgyProfileId(e.target.value)} disabled={busy}>
                  <option value="">Workspace default</option>
                  {agyProfiles.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.isActive ? ' (Active)' : ''}</option>
                  ))}
                </select>
                <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
              </div>
            </label>

            {role === 'viewer' && (
              <AllowedPathsEditor
                paths={selectedPaths}
                draft={createPathDraft}
                onDraftChange={setCreatePathDraft}
                onChange={setSelectedPaths}
                suggestions={pathSuggestions}
                disabled={busy}
              />
            )}

            <div className="settings-actions">
              <button type="submit" className="ui-button work-primary" disabled={busy || !username.trim() || password.length < 8}>
                <Plus size={14} /> {busy ? 'Creating…' : 'Create account'}
              </button>
              <button type="button" className="ui-button settings-secondary" disabled={busy} onClick={() => setCreating(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {loading ? (
          <p role="status">Loading accounts…</p>
        ) : (
          <ul className="settings-audit-list">
            {users.map((u) => {
              const isSelf = u.id === currentUser.id;
              const canEdit = u.role !== 'admin';
              const isEditing = canEdit && editingId === u.id;
              const displayPaths = [...new Set([
                ...u.allowedPaths,
                ...u.projectIds.map((pid) => projectMap.get(pid)?.root_path).filter((p): p is string => Boolean(p)),
              ])];
              return (
                <li key={u.id}>
                  <div className="settings-card-toolbar">
                    <div>
                      <strong>{u.username}{isSelf ? ' (you)' : ''}</strong>
                      <div className="users-badges">
                        <span className="settings-status" data-tone={u.role === 'admin' ? 'positive' : undefined}>
                          {u.role === 'admin' ? 'Admin' : 'Scoped user'}
                        </span>
                        {u.agyProfileId && (
                          <span className="settings-status">
                            AGY: {agyProfiles.find((p) => p.id === u.agyProfileId)?.name ?? u.agyProfileId}
                          </span>
                        )}
                        {!u.isActive && <span className="settings-status" data-tone="warning">Disabled</span>}
                      </div>
                    </div>
                    <div className="users-row-actions">
                      <button
                        type="button"
                        className="ui-button settings-secondary users-active-switch"
                        role="switch"
                        aria-checked={u.isActive}
                        aria-label={`Active account: ${u.username}`}
                        title={isSelf ? 'You cannot deactivate your own account' : undefined}
                        disabled={busy || isSelf}
                        onClick={() => void handleToggleActive(u)}
                      >
                        <span className="users-active-switch-track" aria-hidden="true" />
                        Active
                      </button>
                      {!isEditing && (
                        <>
                          <button type="button" className="ui-button settings-secondary users-icon-action" aria-label={`Edit ${u.username}`} title={canEdit ? `Edit ${u.username}` : 'Administrator accounts cannot be edited'} disabled={busy || !canEdit} onClick={() => startEdit(u)}>
                            <Pencil size={15} aria-hidden="true" />
                          </button>
                          <button type="button" className="ui-button settings-danger users-icon-action" aria-label={`Delete ${u.username}`} title={u.role === 'admin' ? 'Administrator accounts cannot be deleted' : `Delete ${u.username}`} disabled={busy || isSelf || u.role === 'admin'} onClick={() => void handleDelete(u)}>
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {!isEditing && (
                    <div className="users-assigned-summary">
                      {u.role === 'admin' ? (
                        <small>Full access to all projects and server settings.</small>
                      ) : displayPaths.length === 0 ? (
                        <small>No project folders assigned yet.</small>
                      ) : (
                        <div className="users-project-tags">
                          {displayPaths.map((p) => (
                            <code key={p} className="users-project-tag" title={p}>{p}</code>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {isEditing && (
                    <form className="settings-form users-form" onSubmit={(e) => void handleSaveEdit(e, u.id)}>
                      {!isSelf && (
                        <label>
                          Role
                          <div className="users-select-wrap">
                            <select value={editRole} onChange={(e) => setEditRole(e.target.value as 'viewer' | 'admin')} disabled={busy}>
                              <option value="viewer">Scoped user (assigned folders only)</option>
                              <option value="admin">Administrator (all folders & settings)</option>
                            </select>
                            <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
                          </div>
                        </label>
                      )}
                      <label>
                        Reset password (optional, min 8 chars)
                        <PasswordField
                          placeholder="Leave blank to keep current password"
                          value={editPassword}
                          onChange={setEditPassword}
                          minLength={8}
                          maxLength={256}
                          disabled={busy}
                        />
                      </label>

                      <label>
                        AGY account profile
                        <div className="users-select-wrap">
                          <select value={editAgyProfileId} onChange={(e) => setEditAgyProfileId(e.target.value)} disabled={busy}>
                            <option value="">Workspace default</option>
                            {agyProfiles.map((p) => (
                              <option key={p.id} value={p.id}>{p.name}{p.isActive ? ' (Active)' : ''}</option>
                            ))}
                          </select>
                          <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
                        </div>
                      </label>

                      {editRole === 'viewer' && (
                        <AllowedPathsEditor
                          paths={editPaths}
                          draft={editPathDraft}
                          onDraftChange={setEditPathDraft}
                          onChange={setEditPaths}
                          suggestions={pathSuggestions}
                          disabled={busy}
                        />
                      )}

                      <div className="users-row-actions">
                        <button type="submit" className="ui-button work-primary users-icon-action" aria-label={busy ? 'Saving…' : 'Save changes'} title="Save changes" disabled={busy}>
                          <Check size={16} aria-hidden="true" />
                        </button>
                        <button type="button" className="ui-button settings-secondary users-icon-action" aria-label="Cancel" title="Cancel" disabled={busy} onClick={() => setEditingId(null)}>
                          <X size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
