import { PasswordForm } from './SecuritySettings';
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Bot, Check, ChevronDown, Database, Eye, EyeOff, FolderOpen, KeyRound, Pencil, Plus, Send, Server, Trash2, Users, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { AuthUser, Project, ToolPermissions } from '../lib/types';
import { UiButton, UiSwitch } from './ui';

interface ManagedUser {
  id: string;
  username: string;
  role: 'admin' | 'viewer';
  isActive: boolean;
  agyProfileId: string | null;
  permissions: ToolPermissions;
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
  codexUserIds: string[];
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
    <div className="users-section-box">
      <div className="users-section-head">
        <span className="users-section-title">Allowed project folders (paths)</span>
        {paths.length > 0 && <span className="users-section-count">{paths.length}</span>}
      </div>
      <div className="users-path-add">
        <input
          type="text"
          list={suggestions.length ? listId : undefined}
          placeholder="Enter folder path"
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
          className="ui-button settings-secondary settings-compact-btn"
          disabled={disabled || !draft.trim()}
          onClick={addPath}
        >
          <Plus size={14} aria-hidden="true" />
          <span>Add</span>
        </button>
      </div>
      {suggestions.length > 0 && (
        <datalist id={listId}>
          {suggestions.map((s) => <option key={s} value={s} />)}
        </datalist>
      )}
      {paths.length === 0 ? (
        <p className="users-section-empty">No folder paths added yet. Enter an absolute folder path and click Add.</p>
      ) : (
        <ul className="users-path-list">
          {paths.map((p) => (
            <li key={p} className="users-path-item">
              <FolderOpen size={13} className="users-path-icon" aria-hidden="true" />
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
    </div>
  );
}

const TOOL_PERMISSION_ITEMS: Array<{
  key: keyof ToolPermissions;
  label: string;
  desc: string;
  icon: typeof Bot;
}> = [
  { key: 'chat', label: 'CHAT', desc: 'AGY Workspace', icon: Bot },
  { key: 'rest', label: 'REST', desc: 'API Client', icon: Send },
  { key: 'chatRest', label: 'CHAT_REST', desc: 'REST AI & Scripts', icon: Bot },
  { key: 'db', label: 'DB', desc: 'Database Manager', icon: Database },
  { key: 'ssh', label: 'SSH', desc: 'SSH & SFTP', icon: Server },
];

function ToolPermissionsEditor({
  permissions,
  onChange,
  disabled,
}: {
  permissions: ToolPermissions;
  onChange: (next: ToolPermissions) => void;
  disabled?: boolean;
}) {
  return (
    <div className="users-section-box">
      <div className="users-section-head">
        <span className="users-section-title">Tool access permissions</span>
      </div>
      <div className="users-perm-grid">
        {TOOL_PERMISSION_ITEMS.map(({ key, label, desc, icon: Icon }) => {
          const active = permissions[key];
          return (
            <button
              key={key}
              type="button"
              role="switch"
              aria-checked={active}
              className={`users-perm-tile${active ? ' is-active' : ''}`}
              disabled={disabled}
              onClick={() => onChange({ ...permissions, [key]: !active })}
            >
              <span className="users-perm-icon" aria-hidden="true">
                <Icon size={14} />
              </span>
              <span className="users-perm-text">
                <strong>{label}</strong>
                <span>{desc}</span>
              </span>
              <span className="users-perm-check" aria-hidden="true">
                {active && <Check size={12} />}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function UsersSettings({ currentUser, projects }: { currentUser: AuthUser; projects: Project[] }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [agyProfiles, setAgyProfiles] = useState<AgyProfileOption[]>([]);
  const [codexUserIds, setCodexUserIds] = useState<string[]>([]);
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
  const [createPermissions, setCreatePermissions] = useState<ToolPermissions>({ chat: true, chatRest: false, rest: false, db: false, ssh: false });
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [createPathDraft, setCreatePathDraft] = useState('');
  const [busy, setBusy] = useState(false);

  // Edit form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<'viewer' | 'admin'>('viewer');
  const [passwordId, setPasswordId] = useState<string | null>(null);
  const [editAgyProfileId, setEditAgyProfileId] = useState('');
  const [editPermissions, setEditPermissions] = useState<ToolPermissions>({ chat: true, chatRest: false, rest: false, db: false, ssh: false });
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
      setCodexUserIds(data.codexUserIds ?? []);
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
          permissions: role === 'admin' ? { chat: true, chatRest: true, rest: true, db: true, ssh: true } : createPermissions,
          allowedPaths: finalPaths,
        }),
      });
      setUsers((prev) => [...prev, res.user]);
      setUsername('');
      setPassword('');
      setRole('viewer');
      setCreateAgyProfileId('');
      setCreatePermissions({ chat: true, chatRest: false, rest: false, db: false, ssh: false });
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
    setPasswordId(null);
    setEditAgyProfileId(u.agyProfileId ?? '');
    setEditPermissions(u.permissions ?? { chat: true, chatRest: false, rest: false, db: false, ssh: false });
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
          permissions: editRole === 'admin' ? { chat: true, chatRest: true, rest: true, db: true, ssh: true } : editPermissions,
          projectIds: [],
          allowedPaths: finalPaths,
        }),
      });
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      setEditingId(null);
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
      <section className="settings-card" aria-labelledby="users-heading">
        <div className="settings-card-toolbar">
          <header className="settings-card-heading"><Users size={17} /><h3 id="users-heading">Workspace accounts</h3></header>
          {!creating && (
            <UiButton variant="secondary" size="sm" aria-label="Add account" title="Add account" onClick={() => { setCreating(true); setError(''); setNotice(''); }}>
              <Plus size={14} aria-hidden="true" />
              <span>Add</span>
            </UiButton>
          )}
        </div>

        {error && <p className="chat-error" role="alert">{error}</p>}
        {notice && <p className="sr-only" role="status">{notice}</p>}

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
              <>
                <ToolPermissionsEditor
                  permissions={createPermissions}
                  onChange={setCreatePermissions}
                  disabled={busy}
                />
                {createPermissions.chat && (
                  <AllowedPathsEditor
                    paths={selectedPaths}
                    draft={createPathDraft}
                    onDraftChange={setCreatePathDraft}
                    onChange={setSelectedPaths}
                    suggestions={pathSuggestions}
                    disabled={busy}
                  />
                )}
              </>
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
                    <div className="users-account-info">
                      <strong>{u.username}{isSelf ? ' (you)' : ''}</strong>
                      <div className="users-badges">
                        <span className="settings-status" data-tone={u.role === 'admin' ? 'positive' : undefined}>
                          {u.role === 'admin' ? 'Admin' : 'Scoped user'}
                        </span>
                        {u.isActive && <>
                          {((u.role === 'admin' && u.username === codexOwner) || codexUserIds.includes(u.id)) && <span className="settings-status">Codex</span>}
                          <span className="settings-status">Local</span>
                          {(u.role === 'admin' || u.permissions?.chat !== false) && <span className="settings-status" title={agyProfiles.find(p => p.id === u.agyProfileId)?.name ?? 'Workspace default'}>CHAT</span>}
                          {(u.role === 'admin' || u.permissions?.rest) && <span className="settings-status">REST</span>}
                          {(u.role === 'admin' || u.permissions?.chatRest) && <span className="settings-status">CHAT_REST</span>}
                          {(u.role === 'admin' || u.permissions?.db) && <span className="settings-status">DB</span>}
                          {(u.role === 'admin' || u.permissions?.ssh) && <span className="settings-status">SSH</span>}
                        </>}
                        {!u.isActive && <span className="settings-status" data-tone="warning">Disabled</span>}
                      </div>
                    </div>
                    <div className="users-row-actions">
                      <UiSwitch
                        checked={u.isActive}
                        label={`Active account: ${u.username}`}
                        title={isSelf ? 'You cannot deactivate your own account' : u.isActive ? 'Disable account' : 'Enable account'}
                        disabled={busy || isSelf}
                        onChange={() => void handleToggleActive(u)}
                      />
                      {(isSelf || canEdit) && (
                        <UiButton
                          variant="secondary"
                          size="sm"
                          iconOnly
                          disabled={busy}
                          aria-expanded={passwordId === u.id}
                          title={isSelf ? 'Change password' : 'Reset password'}
                          aria-label={(isSelf ? 'Change password for ' : 'Reset password for ') + u.username}
                          onClick={() => { setEditingId(null); setPasswordId(passwordId === u.id ? null : u.id); }}
                        >
                          <KeyRound size={13} aria-hidden="true" />
                        </UiButton>
                      )}
                      {!isEditing && (
                        <>
                          <UiButton
                            variant="secondary"
                            size="sm"
                            iconOnly
                            aria-label={`Edit ${u.username}`}
                            title={canEdit ? `Edit ${u.username}` : 'Administrator accounts cannot be edited'}
                            disabled={busy || !canEdit}
                            onClick={() => startEdit(u)}
                          >
                            <Pencil size={13} aria-hidden="true" />
                          </UiButton>
                          <UiButton
                            variant="danger"
                            size="sm"
                            iconOnly
                            aria-label={`Delete ${u.username}`}
                            title={u.role === 'admin' ? 'Administrator accounts cannot be deleted' : `Delete ${u.username}`}
                            disabled={busy || isSelf || u.role === 'admin'}
                            onClick={() => void handleDelete(u)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </UiButton>
                        </>
                      )}
                    </div>
                  </div>

                  {passwordId === u.id && (isSelf || canEdit) && (
                    <PasswordForm user={u} reset={!isSelf} onCancel={() => setPasswordId(null)} />
                  )}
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
                        <>
                          <ToolPermissionsEditor
                            permissions={editPermissions}
                            onChange={setEditPermissions}
                            disabled={busy}
                          />
                          {editPermissions.chat && (
                            <AllowedPathsEditor
                              paths={editPaths}
                              draft={editPathDraft}
                              onDraftChange={setEditPathDraft}
                              onChange={setEditPaths}
                              suggestions={pathSuggestions}
                              disabled={busy}
                            />
                          )}
                        </>
                      )}

                      <div className="users-row-actions">
                        <button type="submit" className="ui-button settings-save users-icon-action" aria-label={busy ? 'Saving…' : 'Save changes'} title="Save changes" disabled={busy}>
                          <Check size={13} aria-hidden="true" />
                        </button>
                        <button type="button" className="ui-button settings-secondary users-icon-action" aria-label="Cancel" title="Cancel" disabled={busy} onClick={() => setEditingId(null)}>
                          <X size={13} aria-hidden="true" />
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
