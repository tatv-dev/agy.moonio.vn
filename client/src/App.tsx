import { lazy, Suspense, useEffect, useState } from 'react';
import { api } from './lib/api';
import type { AuthUser } from './lib/types';
import { LoginPage } from './pages/LoginPage';
import { WorkspacePage } from './pages/WorkspacePage';

const SshPage = lazy(() => import('./pages/SshPage').then((m) => ({ default: m.SshPage })));
const DbPage = lazy(() => import('./pages/DbPage').then((m) => ({ default: m.DbPage })));
const RestPage = lazy(() => import('./pages/RestPage').then((m) => ({ default: m.RestPage })));

export function App() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hasUsers, setHasUsers] = useState(true);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('agy_theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('agy_theme', theme);
  }, [theme]);

  useEffect(() => {
    const path = window.location.pathname;
    const isSshRoute = path === '/ssh' || path.startsWith('/ssh/');
    const isDbRoute = path === '/db' || path.startsWith('/db/');
    const isRestRoute = path === '/rest' || path.startsWith('/rest/');
    document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute(
      'href',
      isSshRoute ? '/favicon-ssh.svg' : isDbRoute ? '/favicon-db.svg' : isRestRoute ? '/favicon-rest.svg' : '/favicon.svg',
    );
    document.title = isSshRoute
      ? 'SSH · AGY Control'
      : isDbRoute
        ? 'DB · AGY Control'
        : isRestRoute
          ? 'API Client · AGY Control'
          : 'AGY Control';
  }, []);

  useEffect(() => {
    api<{ authenticated: boolean; hasUsers: boolean; user: AuthUser | null }>('/api/auth/me')
      .then((res) => {
        setHasUsers(res.hasUsers);
        setUser(res.authenticated ? res.user : null);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  async function handleLogout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore
    }
    setUser(null);
  }

  if (loading) {
    return (
      <div
        className="h-screen flex items-center justify-center text-xs font-mono"
        style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}
      >
        Initializing...
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        hasUsers={hasUsers}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onSuccess={(u) => setUser(u)}
      />
    );
  }

  const canChat = user.role === 'admin' || user.permissions?.chat !== false;
  const canSsh = user.role === 'admin' || Boolean(user.permissions?.ssh);
  const canDb = user.role === 'admin' || Boolean(user.permissions?.db);
  const canRest = user.role === 'admin' || Boolean(user.permissions?.rest);
  const fallbackRoute = canChat ? '/' : canRest ? '/rest' : canDb ? '/db' : canSsh ? '/ssh' : null;

  const isSshRoute = window.location.pathname === '/ssh' || window.location.pathname.startsWith('/ssh/');
  if (isSshRoute) {
    if (!canSsh) {
      return (
        <div
          className="h-screen flex flex-col items-center justify-center gap-3 text-sm"
          style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
        >
          <p>You do not have permission to access SSH Manager.</p>
          {fallbackRoute ? (
            <a href={fallbackRoute} className="ui-button settings-secondary">Open allowed workspace</a>
          ) : (
            <button type="button" className="ui-button settings-secondary" onClick={() => void handleLogout()}>Sign out</button>
          )}
        </div>
      );
    }
    return (
      <Suspense
        fallback={
          <div
            className="h-screen flex items-center justify-center text-xs font-mono"
            style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}
          >
            Loading SSH Manager…
          </div>
        }
      >
        <SshPage
          user={user}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  const isDbRoute = window.location.pathname === '/db' || window.location.pathname.startsWith('/db/');
  if (isDbRoute) {
    if (!canDb) {
      return (
        <div
          className="h-screen flex flex-col items-center justify-center gap-3 text-sm"
          style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
        >
          <p>You do not have permission to access Database Manager.</p>
          {fallbackRoute ? (
            <a href={fallbackRoute} className="ui-button settings-secondary">Open allowed workspace</a>
          ) : (
            <button type="button" className="ui-button settings-secondary" onClick={() => void handleLogout()}>Sign out</button>
          )}
        </div>
      );
    }
    return (
      <Suspense
        fallback={
          <div
            className="h-screen flex items-center justify-center text-xs font-mono"
            style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}
          >
            Loading Database Manager…
          </div>
        }
      >
        <DbPage
          user={user}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  const isRestRoute = window.location.pathname === '/rest' || window.location.pathname.startsWith('/rest/');
  if (isRestRoute) {
    if (!canRest) {
      return (
        <div
          className="h-screen flex flex-col items-center justify-center gap-3 text-sm"
          style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
        >
          <p>You do not have permission to access API Client.</p>
          {fallbackRoute ? (
            <a href={fallbackRoute} className="ui-button settings-secondary">Open allowed workspace</a>
          ) : (
            <button type="button" className="ui-button settings-secondary" onClick={() => void handleLogout()}>Sign out</button>
          )}
        </div>
      );
    }
    return (
      <Suspense
        fallback={
          <div
            className="h-screen flex items-center justify-center text-xs font-mono"
            style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}
          >
            Loading API Client…
          </div>
        }
      >
        <RestPage
          user={user}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  if (!canChat) {
    if (fallbackRoute && window.location.pathname !== fallbackRoute) {
      window.location.replace(fallbackRoute);
      return (
        <div
          className="h-screen flex items-center justify-center text-xs font-mono"
          style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}
        >
          Redirecting…
        </div>
      );
    }
    return (
      <div
        className="h-screen flex flex-col items-center justify-center gap-3 text-sm"
        style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
      >
        <p>No workspace modules are enabled for your account.</p>
        <button type="button" className="ui-button settings-secondary" onClick={() => void handleLogout()}>
          Sign out
        </button>
      </div>
    );
  }

  return (
    <WorkspacePage
      user={user}
      theme={theme}
      onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      onLogout={handleLogout}
    />
  );
}
