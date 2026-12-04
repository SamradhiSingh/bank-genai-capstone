import { useCallback, useEffect, useState } from 'react';
import { api, session } from './api.js';
import { Logo } from './ui.jsx';

const ICONS = {
  home: 'M3 7.5 12 3l9 4.5M5 10v8m4.67-8v8m4.66-8v8M19 10v8M3 21h18',
  move: 'M4 8h14m0 0-4-4m4 4-4 4M20 16H6m0 0 4-4m-4 4 4 4',
  statement: 'M7 3h7l5 5v13H7zM14 3v5h5M10 12h6M10 16h6',
  assistant: 'M4 5h16v11H9l-5 4zM9 10h.01M12 10h.01M15 10h.01',
  notifications: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  documents: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  audit: 'M4 20V10m5 10V4m5 16v-7m5 7V8',
  system: 'M3 12h4l3-7 4 14 3-7h4',
};
const Icon = ({ name }) => (
  <svg className="nav-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import MoveMoney from './pages/MoveMoney.jsx';
import Statement from './pages/Statement.jsx';
import Profile from './pages/Profile.jsx';
import Notifications from './pages/Notifications.jsx';
import Assistant from './pages/Assistant.jsx';
import AdminDocuments from './pages/AdminDocuments.jsx';
import AdminAudit from './pages/AdminAudit.jsx';
import AdminSystem from './pages/AdminSystem.jsx';

const CUSTOMER_NAV = [
  ['home', 'Accounts'],
  ['move', 'Move money'],
  ['statement', 'Statements'],
  ['assistant', 'Ask Kosha'],
  ['notifications', 'Notifications'],
  ['profile', 'Profile & KYC'],
];
const ADMIN_NAV = [
  ['documents', 'Policy documents'],
  ['audit', 'AI audit & cost'],
  ['system', 'System health'],
  ['assistant', 'Ask Kosha'],
];

const route = () => window.location.hash.replace(/^#\/?/, '').split('?')[0] || '';

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(!!session.token);
  const [page, setPage] = useState(route());
  const [unread, setUnread] = useState(0);

  const logout = useCallback(() => { session.set(null); setUser(null); window.location.hash = ''; }, []);
  useEffect(() => { session.onUnauthorized(logout); }, [logout]);
  useEffect(() => {
    const on = () => setPage(route());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (!session.token) return;
    api('/auth/me').then(({ data }) => setUser(data)).catch(() => session.set(null)).finally(() => setChecking(false));
  }, []);
  const refreshUnread = useCallback(() => {
    if (user?.role === 'CUSTOMER') api('/notifications').then(({ data }) => setUnread(data.unread)).catch(() => {});
  }, [user]);
  useEffect(() => { refreshUnread(); const t = setInterval(refreshUnread, 15000); return () => clearInterval(t); }, [refreshUnread]);

  if (checking) return <div className="boot"><Logo /></div>;
  if (!user) return <Login onSignedIn={(u) => { setUser(u); window.location.hash = u.role === 'ADMIN' ? '#/documents' : '#/home'; }} />;

  const nav = user.role === 'ADMIN' ? ADMIN_NAV : CUSTOMER_NAV;
  const current = nav.some(([k]) => k === page) ? page : nav[0][0];
  const go = (p) => { window.location.hash = `#/${p}`; };
  const props = { user, go, refreshUnread };
  const views = {
    home: <Dashboard {...props} />, move: <MoveMoney {...props} />, statement: <Statement {...props} />,
    assistant: <Assistant {...props} />, notifications: <Notifications {...props} />, profile: <Profile {...props} />,
    documents: <AdminDocuments {...props} />, audit: <AdminAudit {...props} />, system: <AdminSystem {...props} />,
  };

  return (
    <div className="shell">
      <aside className="side">
        <Logo light />
        <nav>
          {nav.map(([k, label]) => (
            <a key={k} href={`#/${k}`} className={k === current ? 'on' : ''} aria-current={k === current ? 'page' : undefined}>
              <Icon name={k} />
              <span>{label}</span>
              {k === 'notifications' && unread > 0 && <b className="count">{unread}</b>}
            </a>
          ))}
        </nav>
        <div className="who">
          <span className="who-email">{user.email}</span>
          <span className="who-role">{user.role === 'ADMIN' ? 'Bank administrator' : 'Customer'}</span>
          <button className="link light" onClick={logout}>Sign out</button>
        </div>
      </aside>
      <main className="main" key={current}>{views[current]}</main>
    </div>
  );
}
