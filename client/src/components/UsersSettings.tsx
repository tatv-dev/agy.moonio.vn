import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, FolderLock, Pencil, Plus, Trash2, UserPlus, Users, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { AuthUser, Project } from '../lib/types';

interface ManagedUser {
  id: string;
  username: string;
  role: 'admin' | 'viewer';
  isActive: boolean;
  projectIds: string[];
  createdAt: number;
  updatedAt: number;
}

interface UsersResponse {
  codexOwnerRestricted: boolean;
  codexOwner: string | null;
  users: ManagedUser[];
}

export function UsersSettings({ currentUser, projects }: { currentUser: AuthUser; projects: Project[] }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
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
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Edit form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<'viewer' | 'admin'>('viewer');
  const [editActive, setEditActive] = useState(true);
  const [editPassword, setEditPassword] = useState('');
  const [editProjects, setEditProjects] = useState<string[]>([]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api<UsersResponse>('/api/admin/users', { cache: 'no-store' });
      setUsers(data.users);
      setCodexOwnerRestricted(data.codexOwnerRestricted);
      setCodexOwner(data.codexOwner);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load users.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadUsers(); }, [loadUsers]);

  function toggleSelection(list: string[], id: string): string[] {
    return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (busy || !username.trim() || password.length < 8) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ user: ManagedUser }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          role,
          projectIds: role === 'admin' ? [] : selectedProjects,
        }),
      });
      setUsers((prev) => [...prev, res.user]);
      setUsername('');
      setPassword('');
      setRole('viewer');
      setSelectedProjects([]);
      setCreating(false);
      setNotice(`Account "${res.user.username}" created.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create user.');
    } finally {
      setBusy(false);
    }
  }

  function startEdit(u: ManagedUser) {
    setEditingId(u.id);
    setEditRole(u.role);
    setEditActive(u.isActive);
    setEditPassword('');
    setEditProjects(u.projectIds);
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
    try {
      const res = await api<{ user: ManagedUser }>(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          role: editRole,
          isActive: editActive,
          ...(editPassword ? { password: editPassword } : {}),
          projectIds: editRole === 'admin' ? [] : editProjects,
        }),
      });
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      setEditingId(null);
      setEditPassword('');
      setNotice(`Updated permissions for "${res.user.username}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update user.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(u: ManagedUser) {
    if (busy || u.id === currentUser.id) return;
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

  const projectMap = new Map(projects.map((p) => [p.id, p]));

  return (
    <>
      {codexOwnerRestricted && (
        <section className="settings-card">
          <header className="settings-card-heading"><FolderLock size={16} /><h3>Single-owner Codex mode active</h3></header>
          <p>
            <code>CODEX_OWNER={codexOwner}</code> is set in the server <code>.env</code>, which restricts sign-in to that admin account only.
            To allow scoped users to sign in, clear <code>CODEX_OWNER</code> (and remove the Codex profile) before restarting the service.
          </p>
        </section>
      )}

      <section className="settings-card" aria-labelledby="users-heading">
        <div className="settings-card-toolbar">
          <header className="settings-card-heading"><Users size={17} /><h3 id="users-heading">Workspace accounts</h3></header>
          {!creating && (
            <button type="button" className="ui-button settings-secondary" onClick={() => { setCreating(true); setError(''); setNotice(''); }}>
              <UserPlus size={14} /> New account
            </button>
          )}
        </div>
        <p>Scoped users can only view and operate inside the project folders assigned to them.</p>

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
              <input
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                maxLength={256}
                disabled={busy}
              />
            </label>
            <label>
              Role
              <select value={role} onChange={(e) => setRole(e.target.value as 'viewer' | 'admin')} disabled={busy}>
                <option value="viewer">Scoped user (assigned folders only)</option>
                <option value="admin">Administrator (all folders & settings)</option>
              </select>
            </label>

            {role === 'viewer' && (
              <fieldset className="users-project-picker">
                <legend>Allowed project folders</legend>
                {projects.length === 0 ? (
                  <p className="explorer-empty">No projects registered yet. Add projects first.</p>
                ) : (
                  <div className="users-project-checks">
                    {projects.map((p) => (
                      <label key={p.id} className="users-project-check">
                        <input
                          type="checkbox"
                          checked={selectedProjects.includes(p.id)}
                          onChange={() => setSelectedProjects((prev) => toggleSelection(prev, p.id))}
                          disabled={busy}
                        />
                        <span>
                          <strong>{p.name}</strong>
                          <small>{p.root_path}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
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
              const isEditing = editingId === u.id;
              return (
                <li key={u.id}>
                  <div className="settings-card-toolbar">
                    <div>
                      <strong>{u.username}{isSelf ? ' (you)' : ''}</strong>
                      <div className="users-badges">
                        <span className="settings-status" data-tone={u.role === 'admin' ? 'positive' : undefined}>
                          {u.role === 'admin' ? 'Admin' : 'Scoped user'}
                        </span>
                        {!u.isActive && <span className="settings-status" data-tone="warning">Disabled</span>}
                      </div>
                    </div>
                    {!isEditing && (
                      <div className="users-row-actions">
                        <button type="button" className="ui-button settings-secondary" aria-label={`Edit ${u.username}`} onClick={() => startEdit(u)}>
                          <Pencil size={13} /> Edit
                        </button>
                        {!isSelf && (
                          <button type="button" className="ui-button settings-danger" aria-label={`Delete ${u.username}`} disabled={busy} onClick={() => void handleDelete(u)}>
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {!isEditing && (
                    <div className="users-assigned-summary">
                      {u.role === 'admin' ? (
                        <small>Full access to all projects and server settings.</small>
                      ) : u.projectIds.length === 0 ? (
                        <small>No project folders assigned yet.</small>
                      ) : (
                        <div className="users-project-tags">
                          {u.projectIds.map((pid) => {
                            const proj = projectMap.get(pid);
                            return (
                              <span key={pid} className="users-project-tag" title={proj?.root_path ?? pid}>
                                {proj?.name ?? pid}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {isEditing && (
                    <form className="settings-form users-form" onSubmit={(e) => void handleSaveEdit(e, u.id)}>
                      {!isSelf && (
                        <>
                          <label>
                            Role
                            <select value={editRole} onChange={(e) => setEditRole(e.target.value as 'viewer' | 'admin')} disabled={busy}>
                              <option value="viewer">Scoped user (assigned folders only)</option>
                              <option value="admin">Administrator (all folders & settings)</option>
                            </select>
                          </label>
                          <label className="users-project-check">
                            <input
                              type="checkbox"
                              checked={editActive}
                              onChange={(e) => setEditActive(e.target.checked)}
                              disabled={busy}
                            />
                            <span>Account active</span>
                          </label>
                        </>
                      )}
                      <label>
                        Reset password (optional, min 8 chars)
                        <input
                          type="password"
                          autoComplete="new-password"
                          placeholder="Leave blank to keep current password"
                          value={editPassword}
                          onChange={(e) => setEditPassword(e.target.value)}
                          minLength={8}
                          maxLength={256}
                          disabled={busy}
                        />
                      </label>

                      {editRole === 'viewer' && (
                        <fieldset className="users-project-picker">
                          <legend>Allowed project folders</legend>
                          {projects.length === 0 ? (
                            <p className="explorer-empty">No projects registered yet.</p>
                          ) : (
                            <div className="users-project-checks">
                              {projects.map((p) => (
                                <label key={p.id} className="users-project-check">
                                  <input
                                    type="checkbox"
                                    checked={editProjects.includes(p.id)}
                                    onChange={() => setEditProjects((prev) => toggleSelection(prev, p.id))}
                                    disabled={busy}
                                  />
                                  <span>
                                    <strong>{p.name}</strong>
                                    <small>{p.root_path}</small>
                                  </span>
                                </label>
                              ))}
                            </div>
                          )}
                        </fieldset>
                      )}

                      <div className="settings-actions">
                        <button type="submit" className="ui-button work-primary" disabled={busy}>
                          <Check size={14} /> {busy ? 'Saving…' : 'Save changes'}
                        </button>
                        <button type="button" className="ui-button settings-secondary" disabled={busy} onClick={() => setEditingId(null)}>
                          <X size={14} /> Cancel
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
