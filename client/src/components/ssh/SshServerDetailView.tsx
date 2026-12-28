import { useEffect, useRef, useState } from 'react';
import { FolderTree, Plus, Terminal, X } from 'lucide-react';
import { SshSftpView } from './SshSftpView';
import { SshTerminalView } from './SshTerminalView';
import type { SshServer } from './types';

interface SshServerDetailViewProps {
  server: SshServer;
  theme: 'dark' | 'light';
  active: boolean;
}

type SessionTab = {
  id: string;
  type: 'terminal' | 'sftp';
  name: string;
};

export function SshServerDetailView({ server, theme, active }: SshServerDetailViewProps) {
  const [sessions, setSessions] = useState<SessionTab[]>([
    { id: 'term-1', type: 'terminal', name: 'Terminal 1' },
    { id: 'sftp-1', type: 'sftp', name: 'SFTP 1' },
  ]);
  const [activeId, setActiveId] = useState('term-1');

  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) tabsRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, activeId]);

  function addSession(type: 'terminal' | 'sftp') {
    const count = sessions.filter((s) => s.type === type).length + 1;
    const id = `${type}-${Date.now().toString(36)}`;
    const name = type === 'terminal' ? `Terminal ${count}` : `SFTP ${count}`;
    setSessions((prev) => [...prev, { id, type, name }]);
    setActiveId(id);
  }

  function closeSession(id: string) {
    setSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === id);
      if (idx === -1) return prev;
      const next = prev.filter((s) => s.id !== id);
      if (activeId === id) {
        const fallback = next[idx] ?? next[idx - 1];
        setActiveId(fallback?.id ?? '');
      }
      return next;
    });
  }

  return (
    <div className="ssh-detail" hidden={!active}>
      <div className="ssh-subtabs">
        <div ref={tabsRef} className="ssh-subtabs-list" role="tablist">
          {sessions.map((tab) => {
            const isActive = tab.id === activeId;
            return (
              <div key={tab.id} className="ssh-subtab" data-active={isActive}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="ssh-subtab-btn"
                  onClick={() => setActiveId(tab.id)}
                >
                  {tab.type === 'terminal' ? <Terminal size={13} /> : <FolderTree size={13} />}
                  <span>{tab.name}</span>
                </button>
                <button
                  type="button"
                  className="ssh-subtab-close"
                  aria-label={`Close ${tab.name}`}
                  onClick={() => closeSession(tab.id)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="ssh-subtabs-add">
          <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => addSession('terminal')} title="New terminal" aria-label="New terminal">
            <Plus size={12} /><Terminal size={13} />
          </button>
          <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => addSession('sftp')} title="New SFTP" aria-label="New SFTP">
            <Plus size={12} /><FolderTree size={13} />
          </button>
        </div>
      </div>

      <div className="ssh-detail-body">
        {sessions.length === 0 ? (
          <div className="ssh-empty">No active sessions. Use + Terminal or + SFTP above.</div>
        ) : (
          sessions.map((tab) =>
            tab.type === 'terminal' ? (
              <SshTerminalView
                key={tab.id}
                serverId={server.id}
                serverName={server.name}
                theme={theme}
                active={active && tab.id === activeId}
              />
            ) : (
              <SshSftpView
                key={tab.id}
                serverId={server.id}
                active={active && tab.id === activeId}
              />
            ),
          )
        )}
      </div>
    </div>
  );
}
