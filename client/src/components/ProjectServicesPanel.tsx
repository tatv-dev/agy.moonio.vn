import { useCallback, useEffect, useState } from 'react';
import { Activity, ChevronRight, Globe, Layers, RefreshCw, Server } from 'lucide-react';
import { api } from '../lib/api';
import type { Project } from '../lib/types';

interface MatchedLine {
  line: number;
  text: string;
}

interface NginxProjectConfig {
  file: string;
  enabled: boolean;
  matchReason?: string;
  serverNames: string[];
  listens: string[];
  roots: string[];
  proxyPasses: string[];
  matchedLines: MatchedLine[];
  content: string;
}

interface SystemdProjectUnit {
  unit: string;
  file: string;
  activeState: string;
  subState: string;
  enabledState: string;
  description: string;
  workingDirectory: string;
  execStart: string;
  user: string;
  readWritePaths: string;
  matchedLines: MatchedLine[];
  content: string;
}

interface SupervisorProgramInfo {
  name: string;
  directory: string;
  command: string;
  user: string;
  status: string;
}

interface SupervisorProjectConfig {
  file: string;
  programs: SupervisorProgramInfo[];
  matchedLines: MatchedLine[];
  content: string;
}

interface ProjectServicesReport {
  projectPath: string;
  platform: string;
  checkedAt: number;
  nginx: {
    serviceStatus: string;
    items: NginxProjectConfig[];
  };
  systemd: {
    items: SystemdProjectUnit[];
  };
  supervisor: {
    items: SupervisorProjectConfig[];
  };
}

function statusTone(state: string): 'positive' | 'warning' | undefined {
  const s = state.toLowerCase();
  if (s === 'active' || s === 'running' || s === 'enabled') return 'positive';
  if (s === 'failed' || s === 'inactive' || s === 'stopped' || s === 'fatal' || s === 'disabled') return 'warning';
  return undefined;
}

export function ProjectServicesPanel({ project }: { project: Project }) {
  const [report, setReport] = useState<ProjectServicesReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api<ProjectServicesReport>(`/api/projects/${project.id}/services`, { cache: 'no-store' });
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not inspect server services.');
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="services-panel">
      <div className="services-header">
        <div>
          <strong className="services-path" title={report?.projectPath ?? project.root_path}>
            {report?.projectPath ?? project.root_path}
          </strong>
          {report && (
            <small>Checked {new Date(report.checkedAt).toLocaleTimeString()}</small>
          )}
        </div>
        <button
          type="button"
          className="ui-button quota-refresh"
          aria-label="Refresh services"
          title="Refresh services"
          disabled={loading}
          data-refreshing={loading}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </div>

      {error && <p className="chat-error" role="alert">{error}</p>}
      {loading && !report && <p className="work-loading" role="status">Scanning Nginx, Systemd, and Supervisor configs…</p>}

      {report && (
        <>
          <section className="services-section" aria-label="Nginx configs">
            <header className="services-section-heading">
              <span><Globe size={14} /> Nginx</span>
              <span className="settings-status" data-tone={statusTone(report.nginx.serviceStatus)}>
                {report.nginx.serviceStatus}
              </span>
            </header>
            {report.nginx.items.length === 0 ? (
              <p className="services-empty">No Nginx config matching this project folder.</p>
            ) : (
              report.nginx.items.map((item) => (
                <article className="services-card" key={item.file}>
                  <div className="services-card-top">
                    <strong title={item.file}>
                      {item.serverNames.length ? item.serverNames.join(', ') : item.file.split('/').pop()}
                    </strong>
                    <span className="settings-status" data-tone={item.enabled ? 'positive' : 'warning'}>
                      {item.enabled ? 'enabled' : 'available'}
                    </span>
                  </div>
                  <code className="services-file">{item.file}</code>
                  <dl className="services-meta">
                    {item.matchReason && <div><dt>Matched by</dt><dd>{item.matchReason}</dd></div>}
                    {item.listens.length > 0 && <div><dt>Listen</dt><dd>{item.listens.join(', ')}</dd></div>}
                    {item.roots.length > 0 && <div><dt>Root / alias</dt><dd>{item.roots.join(', ')}</dd></div>}
                    {item.proxyPasses.length > 0 && <div><dt>Proxy</dt><dd>{item.proxyPasses.join(', ')}</dd></div>}
                  </dl>
                  <details className="chat-detail services-config">
                    <summary>
                      <ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" />
                      <span>
                        {item.matchedLines.length > 0
                          ? `View config (${item.matchedLines.length} matched lines)`
                          : 'View config'}
                      </span>
                    </summary>
                    <pre>{item.content}</pre>
                  </details>
                </article>
              ))
            )}
          </section>

          <section className="services-section" aria-label="Systemd units">
            <header className="services-section-heading">
              <span><Server size={14} /> Systemd (systemctl)</span>
              <span className="settings-status">{report.systemd.items.length}</span>
            </header>
            {report.systemd.items.length === 0 ? (
              <p className="services-empty">No systemd unit matching this project folder.</p>
            ) : (
              report.systemd.items.map((unit) => (
                <article className="services-card" key={`${unit.unit}-${unit.file}`}>
                  <div className="services-card-top">
                    <strong>{unit.unit}</strong>
                    <span className="settings-status" data-tone={statusTone(unit.activeState)}>
                      {unit.activeState}{unit.subState ? ` (${unit.subState})` : ''}
                    </span>
                  </div>
                  <code className="services-file">{unit.file}</code>
                  <dl className="services-meta">
                    {unit.workingDirectory && <div><dt>WorkingDir</dt><dd>{unit.workingDirectory}</dd></div>}
                    {unit.execStart && <div><dt>ExecStart</dt><dd>{unit.execStart}</dd></div>}
                    {unit.readWritePaths && <div><dt>ReadWritePaths</dt><dd>{unit.readWritePaths}</dd></div>}
                    {unit.enabledState && <div><dt>Boot</dt><dd>{unit.enabledState}</dd></div>}
                  </dl>
                  <details className="chat-detail services-config">
                    <summary>
                      <ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" />
                      <span>View unit file</span>
                    </summary>
                    <pre>{unit.content}</pre>
                  </details>
                </article>
              ))
            )}
          </section>

          <section className="services-section" aria-label="Supervisor programs">
            <header className="services-section-heading">
              <span><Layers size={14} /> Supervisor (supervisorctl)</span>
              <span className="settings-status">{report.supervisor.items.length}</span>
            </header>
            {report.supervisor.items.length === 0 ? (
              <p className="services-empty">No Supervisor config matching this project folder.</p>
            ) : (
              report.supervisor.items.map((item) => (
                <article className="services-card" key={item.file}>
                  <div className="services-card-top">
                    <strong>
                      {item.programs.length
                        ? item.programs.map((p) => p.name).join(', ')
                        : item.file.split('/').pop()}
                    </strong>
                    {item.programs.some((p) => p.status) && (
                      <span className="settings-status" data-tone={statusTone(item.programs[0]?.status ?? '')}>
                        {item.programs.map((p) => p.status || 'unknown').join(', ')}
                      </span>
                    )}
                  </div>
                  <code className="services-file">{item.file}</code>
                  {item.programs.map((prog) => (
                    <dl className="services-meta" key={prog.name}>
                      <div><dt>Program</dt><dd>{prog.name}{prog.status ? ` · ${prog.status}` : ''}</dd></div>
                      {prog.directory && <div><dt>Directory</dt><dd>{prog.directory}</dd></div>}
                      {prog.command && <div><dt>Command</dt><dd>{prog.command}</dd></div>}
                    </dl>
                  ))}
                  <details className="chat-detail services-config">
                    <summary>
                      <ChevronRight size={13} className="chat-disclosure-arrow" aria-hidden="true" />
                      <span>View config</span>
                    </summary>
                    <pre>{item.content}</pre>
                  </details>
                </article>
              ))
            )}
          </section>
        </>
      )}

      {report && report.platform === 'win32' && (
        <p className="services-note"><Activity size={13} /> Running on Windows; Linux service directories are checked on the VPS.</p>
      )}
    </div>
  );
}
