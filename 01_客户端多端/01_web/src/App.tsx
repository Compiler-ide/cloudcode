import { useEffect, useState } from 'react';
import { Code2, Loader2 } from 'lucide-react';
import { fetchMe, getToken, setToken, type AuthPayload } from './api';
import type { User, Workspace } from './types';
import AuthScreen from './components/AuthScreen';
import Dashboard from './components/Dashboard';
import IdeScreen from './components/IdeScreen';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);

  useEffect(() => {
    const onUnauthorized = () => {
      setToken(null);
      setUser(null);
      setWorkspace(null);
    };
    window.addEventListener('cloudcode:unauthorized', onUnauthorized);

    if (!getToken()) {
      setBooting(false);
    } else {
      fetchMe()
        .then((u) => setUser(u))
        .catch(() => {
          setToken(null);
          setUser(null);
        })
        .finally(() => setBooting(false));
    }
    return () => window.removeEventListener('cloudcode:unauthorized', onUnauthorized);
  }, []);

  const handleAuth = (payload: AuthPayload) => {
    setToken(payload.token);
    setUser(payload.user);
    setWorkspace(null);
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setWorkspace(null);
  };

  if (booting) {
    return (
      <div className="splash">
        <span className="splash-mark">
          <Code2 size={26} />
        </span>
        <p>
          <Loader2 size={15} className="spin" /> <span>正在连接 CloudCode…</span>
        </p>
      </div>
    );
  }

  if (!user) return <AuthScreen onAuth={handleAuth} />;

  if (workspace) {
    return (
      <IdeScreen
        key={workspace.id}
        user={user}
        workspace={workspace}
        onBack={() => setWorkspace(null)}
        onLogout={handleLogout}
      />
    );
  }

  return <Dashboard user={user} onOpen={setWorkspace} onLogout={handleLogout} />;
}
