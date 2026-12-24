import { useState } from 'react';
import { Folder, FolderOpen, FolderPlus, Trash2 } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { ProjectImport } from './ProjectImport';
import type { RequestConfirm } from './WorkspaceConfirm';
import type { Project } from '../lib/types';

interface ProjectPickerPanelProps {
  projects: Project[];
  activeProject: Project | null;
  isAdmin: boolean;
  onSelectProject: (project: Project) => void;
  onProjectsChanged: () => void;
  onClose: () => void;
  requestConfirm: RequestConfirm;
}

export function ProjectPickerPanel({
  projects,
  activeProject,
  isAdmin,
  onSelectProject,
  onProjectsChanged,
  onClose,
  requestConfirm,
}: ProjectPickerPanelProps) {
  const [query, setQuery] = useState('');
  const [addMode, setAddMode] = useState<'open' | 'new' | null>(null);
  const [actionError, setActionError] = useState('');

  async function handleDeleteProject(proj: Project) {
    setActionError('');
    try {
      await api(`/api/projects/${proj.id}`, { method: 'DELETE' });
      onProjectsChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to remove project');
    }
  }

  const matching = projects.filter((project) =>
    `${project.name} ${project.root_path}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div className="projects-panel">
      {actionError && <p className="ide-inline-error" role="alert">{actionError}</p>}
      {addMode && isAdmin ? (
        <ProjectImport
          mode={addMode}
          onCancel={() => setAddMode(null)}
          onAdded={(project) => {
            setAddMode(null);
            setQuery('');
            onSelectProject(project);
            onProjectsChanged();
            onClose();
          }}
        />
      ) : (
        <>
          {isAdmin && (
            <div className="projects-panel-actions">
              <button type="button" className="ui-button settings-secondary settings-icon-btn" onClick={() => setAddMode('new')} title="New project" aria-label="New project">
                <FolderPlus size={16} aria-hidden="true" />
              </button>
              <button type="button" className="ui-button settings-secondary settings-icon-btn" onClick={() => setAddMode('open')} title="Open a folder" aria-label="Open a folder">
                <FolderOpen size={16} aria-hidden="true" />
              </button>
            </div>
          )}
          {projects.length > 4 && (
            <label className="explorer-field">
              <span className="sr-only">Search projects</span>
              <input
                type="search"
                placeholder="Search projects…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          )}
          <p className="explorer-label">Your projects</p>
          {!matching.length && (
            <p className="explorer-empty">
              {projects.length
                ? 'No matching projects.'
                : isAdmin
                  ? 'Open an existing folder on this server to get started.'
                  : 'No project folders have been assigned to your account yet. Contact an administrator.'}
            </p>
          )}
          <div className="projects-panel-list">
            {matching.map((project) => (
              <div
                className="explorer-project-row workspace-row"
                key={project.id}
                data-selected={activeProject?.id === project.id || undefined}
              >
                <button
                  type="button"
                  className="explorer-project-entry workspace-row-main"
                  aria-current={activeProject?.id === project.id || undefined}
                  title={project.root_path}
                  onClick={() => {
                    setQuery('');
                    onSelectProject(project);
                    onClose();
                  }}
                >
                  <Folder size={15} />
                  <span>
                    <strong>{project.name}</strong>
                    <small>{project.root_path}</small>
                  </span>
                </button>
                {isAdmin && (
                  <button
                    className="workspace-row-action"
                    data-danger
                    type="button"
                    aria-label={`Remove ${project.name} from workspace`}
                    title="Remove from workspace"
                    onClick={() =>
                      requestConfirm({
                        message: `Remove ${project.name} from the workspace? Files on disk will be kept.`,
                        label: 'Remove project',
                        run: () => void handleDeleteProject(project),
                      })
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
