import { useEffect, useState } from 'react';
import { api, when } from '../api.js';
import { ErrorNote, Header } from '../ui.jsx';

export default function Notifications({ refreshUnread }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api('/notifications').then(({ data }) => setData(data)).catch(setError);
  useEffect(() => { load(); }, []);

  async function readAll() { await api('/notifications/read-all', { method: 'POST' }); await load(); refreshUnread(); }

  return (
    <>
      <Header title="Notifications" sub={data ? (data.unread ? `${data.unread} unread` : 'All caught up') : undefined}>
        {data?.unread > 0 && <button className="btn" onClick={readAll}>Mark all as read</button>}
      </Header>
      <ErrorNote error={error} />
      <ul className="feed">
        {data?.items.map((n) => (
          <li key={n.id} className={n.readAt ? '' : 'unread'}>
            <div className="feed-main"><strong>{n.title}</strong><p>{n.message}</p></div>
            <time className="muted">{when(n.createdAt)}</time>
          </li>
        ))}
        {data?.items.length === 0 && <li className="empty-line">Nothing yet. You'll see sign-ins, deposits and transfers here.</li>}
      </ul>
    </>
  );
}
