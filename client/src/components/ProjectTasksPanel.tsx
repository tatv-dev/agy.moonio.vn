import { useCallback, useEffect, useState } from 'react';
import { Activity, Bot, Cpu, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import type { Project } from '../lib/types';

interface ProjectBackgroundProcess {
  pid: number;
  name: string;
  command: string;
  cwd: string;
  matchedBy: 'cwd' | 'cmdline';
}

interface ProjectRunningSession {
  id: string;
  title: string;
  mode: string;
  updatedAt: number;
}

interface ProjectTasksReport {
  projectPath: string;
  platform: string;
  checkedAt: number;
  count: number;
  processes: ProjectBackgroundProcess[];
  sessions: ProjectRunningSession[];
}

export function ProjectTasksPanel({
  project,
  onCountChange,
}: {
  project: Project;
  onCountChange?: (count: number) => void;
}) {
  const [report, setReport] = useState<ProjectTasksReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const data = await api<ProjectTasksReport>(`/api/projects/${project.id}/tasks`, { cache: 'no-store' });
      setReport(data);
      onCountChange?.(data.count);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not inspect background tasks.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [project.id, onCountChange]);

  useEffect(() => {
    void refresh(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return (
    <div className="services-panel">
      <div className="services-header">
        <div>
          <strong className="services-path" title={report?.projectPath ?? project.root_path}>
            {report?.projectPath ?? project.root_path}
          </strong>
          {report && <small>Checked {new Date(report.checkedAt).toLocaleTimeString()}</small>}
        </div>
        <button
          type="button"
          className="ui-button quota-refresh"
          aria-label="Refresh background tasks"
          title="Refresh background tasks"
          disabled={loading}
          data-refreshing={loading}
          onClick={() => void refresh(false)}
        >
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </div>

      {error && <p className="chat-error" role="alert">{error}</p>}
      {loading && !report && <p className="work-loading" role="status">Scanning background tasks…</p>}

      {report && (
        <>
          <section className="services-section" aria-label="Background processes">
            <header className="services-section-heading">
              <span><Cpu size={14} /> Background processes</span>
              <span className="settings-status" data-tone={report.processes.length > 0 ? 'positive' : undefined}>
                {report.processes.length}
              </span>
            </header>
            {report.processes.length === 0 ? (
              <p className="services-empty">No OS background processes running in this project folder.</p>
            ) : (
              report.processes.map((proc) => (
                <article className="services-card" key={proc.pid}>
                  <div className="services-card-top">
                    <strong>{proc.name}</strong>
                    <span className="settings-status" data-tone="positive">PID {proc.pid}</span>
                  </div>
                  <dl className="services-meta">
                    <div><dt>Matched by</dt><dd>{proc.matchedBy}</dd></div>
                    {proc.cwd && <div><dt>CWD</dt><dd>{proc.cwd}</dd></div>}
                    <div><dt>Command</dt><dd>{proc.command}</dd></div>
                  </dl>
                </article>
              ))
            )}
          </section>

          <section className="services-section" aria-label="Running agent sessions">
            <header className="services-section-heading">
              <span><Bot size={14} /> Running agent sessions</span>
              <span className="settings-status" data-tone={report.sessions.length > 0 ? 'positive' : undefined}>
                {report.sessions.length}
              </span>
            </header>
            {report.sessions.length === 0 ? (
              <p className="services-empty">No agent sessions currently running.</p>
            ) : (
              report.sessions.map((sess) => (
                <article className="services-card" key={sess.id}>
                  <div className="services-card-top">
                    <strong title={sess.title}>{sess.title}</strong>
                    <span className="settings-status" data-tone="positive">{sess.mode}</span>
                  </div>
                  <small className="services-empty">Updated {new Date(sess.updatedAt).toLocaleTimeString()}</small>
                </article>
              ))
            )}
          </section>
        </>
      )}

      {report && report.platform === 'win32' && (
        <p className="services-note"><Activity size={13} /> Running on Windows; Linux /proc processes are inspected on the VPS.</p>
      )}
    </div>
  );
}
