import '../styles/db-mobile.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Database, Home, LogOut, Moon, Sun, X } from 'lucide-react';
import { DbHomeView } from '../components/db/DbHomeView';
import { DbWorkspaceView } from '../components/db/DbWorkspaceView';
import type { DbConnection } from '../components/db/types';
import { api } from '../lib/api';
import type { AuthUser } from '../lib/types';

interface DbPageProps {
  user: AuthUser;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onLogout: () => void;
}

export function DbPage({ user, theme, onToggleTheme, onLogout }: DbPageProps) {
  const [connections, setConnections] = useState<DbConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [openTabs, setOpenTabs] = useState<DbConnection[]>([]);
  const [activeTabId, setActiveTabId] = useState('home');

  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  const loadConnections = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<{ connections: DbConnection[] }>('/api/db/connections', { cache: 'no-store' });
      setConnections(res.connections);
      setOpenTabs((prev) => prev.map((t) => res.connections.find((c) => c.id === t.id) ?? t));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  useEffect(() => {
    const active = openTabs.find((t) => t.id === activeTabId);
    document.title = active ? `${active.name} · DB` : 'DB · AGY Control';
  }, [activeTabId, openTabs]);

  function openConnection(conn: DbConnection) {
    setOpenTabs((prev) => (prev.some((t) => t.id === conn.id) ? prev : [...prev, conn]));
    setActiveTabId(conn.id);
  }

  function closeTab(id: string) {
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      if (idx === -1) return prev;
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        const fallback = next[idx] ?? next[idx - 1];
        setActiveTabId(fallback?.id ?? 'home');
      }
      return next;
    });
  }

  return (
    <div className="ssh-app db-app">
      <header className="ssh-tabstrip">
        <div ref={tabsRef} className="ssh-tabs-scroll" role="tablist" aria-label="Database connections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTabId === 'home'}
            className="ssh-top-tab"
            data-active={activeTabId === 'home'}
            onClick={() => setActiveTabId('home')}
          >
            <Database size={14} />
            <span>Databases</span>
          </button>

          {openTabs.map((tab) => {
            const isActive = activeTabId === tab.id;
            return (
              <div key={tab.id} className="ssh-top-tab-wrap" data-active={isActive}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="ssh-top-tab"
                  data-active={isActive}
                  onClick={() => setActiveTabId(tab.id)}
                >
                  <span className="ssh-tab-dot" style={{ backgroundColor: `var(--ssh-${tab.colorToken || 'c3'})` }} />
                  <span>{tab.name}</span>
                </button>
                <button type="button" className="ssh-subtab-close" aria-label={`Close ${tab.name}`} onClick={() => closeTab(tab.id)}>
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="ssh-top-actions">
          <a href="/" className="ui-button settings-secondary ssh-icon-btn" title="Home" aria-label="Home">
            <Home size={15} />
          </a>
          <button type="button" className="ui-button theme-button" aria-label="Toggle theme" title="Toggle theme" onClick={onToggleTheme}>
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button type="button" className="ui-button" aria-label={`Sign out ${user.username}`} title="Sign out" onClick={onLogout}>
            <LogOut size={16} />
          </button>
        </div>
      </header>

      <main className="ssh-main">
        {activeTabId === 'home' && (
          <DbHomeView
            connections={connections}
            loading={loading}
            onRefresh={() => void loadConnections()}
            onOpenConnection={openConnection}
          />
        )}
        {openTabs.map((conn) => (
          <DbWorkspaceView
            key={conn.id}
            connection={conn}
            active={activeTabId === conn.id}
          />
        ))}
      </main>
    </div>
  );
}
