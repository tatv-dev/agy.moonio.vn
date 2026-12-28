import '../styles/ssh-mobile.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Home, LogOut, Moon, Server, Sun, X } from 'lucide-react';
import { SshHomeView } from '../components/ssh/SshHomeView';
import { SshServerDetailView } from '../components/ssh/SshServerDetailView';
import type { SshServer } from '../components/ssh/types';
import { api } from '../lib/api';
import type { AuthUser } from '../lib/types';

interface SshPageProps {
  user: AuthUser;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onLogout: () => void;
}

export function SshPage({ user, theme, onToggleTheme, onLogout }: SshPageProps) {
  const [servers, setServers] = useState<SshServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [openTabs, setOpenTabs] = useState<SshServer[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('home');

  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  const loadServers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<{ servers: SshServer[] }>('/api/ssh/servers', { cache: 'no-store' });
      setServers(res.servers);
      setOpenTabs((prev) =>
        prev.map((tab) => res.servers.find((s) => s.id === tab.id) ?? tab),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  useEffect(() => {
    const activeServer = openTabs.find((t) => t.id === activeTabId);
    document.title = activeServer ? `${activeServer.name} · SSH` : 'SSH · AGY Control';
  }, [activeTabId, openTabs]);

  function openServer(server: SshServer) {
    setOpenTabs((prev) => (prev.some((t) => t.id === server.id) ? prev : [...prev, server]));
    setActiveTabId(server.id);
  }

  function closeServerTab(id: string) {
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
    <div className="ssh-app">
      <header className="ssh-tabstrip">
        <div ref={tabsRef} className="ssh-tabs-scroll" role="tablist" aria-label="SSH connections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTabId === 'home'}
            className="ssh-top-tab"
            data-active={activeTabId === 'home'}
            onClick={() => setActiveTabId('home')}
          >
            <Server size={14} />
            <span>Servers</span>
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
                  <span
                    className="ssh-tab-dot"
                    style={{ backgroundColor: `var(--ssh-${tab.colorToken || 'c1'})` }}
                  />
                  <span>{tab.name}</span>
                </button>
                <button
                  type="button"
                  className="ssh-subtab-close"
                  aria-label={`Close ${tab.name}`}
                  onClick={() => closeServerTab(tab.id)}
                >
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
          <SshHomeView
            servers={servers}
            loading={loading}
            onRefresh={() => void loadServers()}
            onOpenServer={openServer}
          />
        )}
        {openTabs.map((server) => (
          <SshServerDetailView
            key={server.id}
            server={server}
            theme={theme}
            active={activeTabId === server.id}
          />
        ))}
      </main>
    </div>
  );
}
