import { useEffect, useState, type FormEvent } from 'react';
import { Code2, Loader2, Server } from 'lucide-react';
import { fetchMe, getToken, setToken, type AuthPayload } from './api';
import {
  getServerBase,
  isDesktopShell,
  normalizeServerBase,
  setServerBase,
} from './server';
import type { User, Workspace } from './types';
import AuthScreen from './components/AuthScreen';
import Dashboard from './components/Dashboard';
import IdeScreen from './components/IdeScreen';

export default function App() {
  const desktop = isDesktopShell();
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  // 桌面端：未配置服务器地址时先进入连接页（Tauri 壳内相对 /api 不会到后端）
  const [needServer, setNeedServer] = useState(desktop && !getServerBase());
  const [serverInput, setServerInput] = useState(getServerBase() || 'http://127.0.0.1:8000');
  const [serverBusy, setServerBusy] = useState(false);
  const [serverError, setServerError] = useState('');

  useEffect(() => {
    const onUnauthorized = () => {
      setToken(null);
      setUser(null);
      setWorkspace(null);
    };
    window.addEventListener('cloudcode:unauthorized', onUnauthorized);

    if (isDesktopShell() && !getServerBase()) {
      setBooting(false);
    } else if (!getToken()) {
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

  const changeServer = () => {
    setToken(null);
    setUser(null);
    setWorkspace(null);
    setServerError('');
    setServerInput(getServerBase() || serverInput);
    setNeedServer(true);
  };

  const submitServer = async (e: FormEvent) => {
    e.preventDefault();
    const base = normalizeServerBase(serverInput);
    if (!base) {
      setServerError('请输入服务器地址，例如 http://192.168.1.10:8000');
      return;
    }
    setServerBusy(true);
    setServerError('');
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6000);
    try {
      const resp = await fetch(`${base}/api/v1/health`, { signal: ctrl.signal });
      if (!resp.ok) throw new Error(`http ${resp.status}`);
      const data = (await resp.json()) as { status?: string; version?: string };
      if (data?.status !== 'ok') throw new Error('bad health');
      setServerBase(base);
      setToken(null);
      setUser(null);
      setWorkspace(null);
      setNeedServer(false);
      window.location.reload();
    } catch {
      setServerError(`无法连接该地址（请确认服务已启动、地址/端口正确且网络可达）`);
    } finally {
      window.clearTimeout(timer);
      setServerBusy(false);
    }
  };

  if (needServer) {
    return (
      <div className="server-gate">
        <div className="server-card">
          <span className="server-mark">
            <Server size={24} />
          </span>
          <h1>连接 CloudCode 服务器</h1>
          <p>
            桌面端与网页端、手机端使用同一账号与同一项目。请输入 CloudCode 服务地址
            （本机默认 <code>http://127.0.0.1:8000</code>，局域网/云端填写对应地址）。
          </p>
          <form className="server-form" onSubmit={submitServer}>
            <input
              className="server-input"
              value={serverInput}
              onChange={(e) => setServerInput(e.target.value)}
              placeholder="http://127.0.0.1:8000"
              spellCheck={false}
              autoFocus
            />
            {serverError && <div className="server-error">{serverError}</div>}
            <button type="submit" className="btn btn-primary server-submit" disabled={serverBusy}>
              {serverBusy ? (
                <>
                  <Loader2 size={14} className="spin" /> 正在检测连接…
                </>
              ) : (
                '连接并继续'
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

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

  if (!user) return <AuthScreen onAuth={handleAuth} onChangeServer={desktop ? changeServer : undefined} />;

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
