import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  CloudUpload,
  Code2,
  Database,
  Loader2,
  Lock,
  Mail,
  Server,
  Sparkles,
  Terminal,
  User as UserIcon,
} from 'lucide-react';
import { login, register, systemStatus, type AuthPayload } from '../api';
import type { SystemStatus } from '../types';

export default function AuthScreen({
  onAuth,
  onChangeServer,
}: {
  onAuth: (p: AuthPayload) => void;
  onChangeServer?: () => void;
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'' | 'form' | 'demo'>('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState<SystemStatus | null>(null);

  useEffect(() => {
    let active = true;
    systemStatus()
      .then((s) => {
        if (!active) return;
        setStatus(s);
        if (s.demo_account) {
          setEmail((prev) => prev || s.demo_account!.email);
          setPassword((prev) => prev || s.demo_account!.password);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    const mail = email.trim();
    if (!mail || !password) {
      setError('请输入邮箱和密码');
      return;
    }
    if (mode === 'register' && password.length < 6) {
      setError('密码至少 6 位');
      return;
    }
    setBusy('form');
    try {
      const res =
        mode === 'login'
          ? await login(mail, password)
          : await register(mail, password, name.trim());
      onAuth(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后重试');
    } finally {
      setBusy('');
    }
  };

  const demoLogin = async () => {
    if (busy || !status?.demo_account) return;
    setError('');
    setBusy('demo');
    try {
      const res = await login(status.demo_account.email, status.demo_account.password);
      onAuth(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '演示登录失败');
    } finally {
      setBusy('');
    }
  };

  const dbLabel = status ? (status.database.engine === 'postgresql' ? 'PostgreSQL' : 'SQLite · 演示') : '检测中';
  const cacheLabel = status ? (status.cache.engine === 'redis' ? 'Redis' : '内存缓存 · 演示') : '检测中';
  const sandboxLabel = status
    ? status.sandbox.provider === 'docker'
      ? 'Docker 沙箱'
      : '本地进程 · 演示'
    : '检测中';
  const aiLabel = status ? (status.ai.mode === 'live' ? '模型已连接' : '演示回复') : '检测中';

  return (
    <div className="auth-page">
      <div className="auth-shell">
        <section className="auth-hero">
          <div className="brand">
            <span className="brand-mark">
              <Code2 size={19} />
            </span>
            <span className="brand-name">CloudCode</span>
            <span className="brand-tag">v{status?.version || '0.0.3'} 预览版</span>
          </div>

          <div className="hero-copy">
            <h1>
              把 VS Code 装进浏览器，
              <br />
              让 <span>AI 副驾驶</span> 坐在你旁边。
            </h1>
            <p>
              面向个人与小团队的云端 IDE：浏览器秒开工作区、文件与沙箱终端实时同步，
              把本地文件直接拖进来，和 AI 一起写代码。
            </p>
          </div>

          <div className="hero-features">
            <div className="hero-feature">
              <span className="hf-icon">
                <Sparkles size={15} />
              </span>
              <div>
                <b>AI 副驾驶</b>
                <span>流式对话 · 自动带入当前文件 · 支持 BYOK</span>
              </div>
            </div>
            <div className="hero-feature">
              <span className="hf-icon">
                <Terminal size={15} />
              </span>
              <div>
                <b>云端终端</b>
                <span>WebSocket 命令流 · Python / C / Node / Web 模板</span>
              </div>
            </div>
            <div className="hero-feature">
              <span className="hf-icon">
                <CloudUpload size={15} />
              </span>
              <div>
                <b>拖拽上传</b>
                <span>本地文件直接拖入窗口 · 一键导出工作区 ZIP</span>
              </div>
            </div>
          </div>

          <div className="hero-peek">
            <div className="peek-bar">
              <span />
              <span />
              <span />
              <em>workspace / main.py</em>
            </div>
            <pre className="peek-code">
              <span className="tok-c"># CloudCode workspace</span>
              {'\n'}
              <span className="tok-k">def</span> <span className="tok-f">fib</span>(n:{' '}
              <span className="tok-t">int</span>) -&gt; <span className="tok-t">list</span>[
              <span className="tok-t">int</span>]:{'\n'}
              {'    '}seq = [<span className="tok-n">0</span>, <span className="tok-n">1</span>]
              {'\n'}
              {'    '}<span className="tok-k">while</span> len(seq) &lt; n:{'\n'}
              {'        '}seq.append(seq[-<span className="tok-n">1</span>] + seq[-
              <span className="tok-n">2</span>]){'\n'}
              {'    '}<span className="tok-k">return</span> seq[:n]{'\n'}
              <span className="tok-f">print</span>(<span className="tok-s">"Hello, CloudCode!"</span>)
            </pre>
            <div className="peek-term">
              <span className="peek-prompt">➜</span> python main.py
              <br />
              <span className="peek-out">Hello, CloudCode!</span>
              <span className="peek-cursor" />
            </div>
          </div>

          <div className="hero-runtime">
            <span className="runtime-pill" title="长存业务数据">
              <Database size={12} /> {dbLabel}
            </span>
            <span className="runtime-pill" title="高频缓存与限流">
              <Server size={12} /> {cacheLabel}
            </span>
            <span className="runtime-pill" title="代码执行环境">
              <Terminal size={12} /> {sandboxLabel}
            </span>
            <span className="runtime-pill" title="AI 模型网关">
              <Sparkles size={12} /> {aiLabel}
            </span>
          </div>
        </section>

        <section className="auth-panel">
          <div className="auth-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'active' : ''}
              onClick={() => {
                setMode('login');
                setError('');
              }}
            >
              登录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'active' : ''}
              onClick={() => {
                setMode('register');
                setError('');
              }}
            >
              注册新账号
            </button>
          </div>

          <div className="auth-panel-head">
            <h2>{mode === 'login' ? '欢迎回来' : '创建你的账号'}</h2>
            <p>
              {mode === 'login'
                ? '登录后继续你的云端工作区，或者直接体验演示空间。'
                : '注册后会赠送一个 Python 起步工作区，马上开始编码。'}
            </p>
          </div>

          <form className="auth-form" onSubmit={submit}>
            {mode === 'register' && (
              <div className="auth-field">
                <label htmlFor="auth-name">昵称（可选）</label>
                <div className="auth-input">
                  <UserIcon size={15} />
                  <input
                    id="auth-name"
                    type="text"
                    value={name}
                    placeholder="比如：小明"
                    maxLength={60}
                    autoComplete="nickname"
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              </div>
            )}
            <div className="auth-field">
              <label htmlFor="auth-email">邮箱</label>
              <div className="auth-input">
                <Mail size={15} />
                <input
                  id="auth-email"
                  type="email"
                  value={email}
                  placeholder="demo@cloudcode.dev"
                  autoComplete="email"
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>
            <div className="auth-field">
              <label htmlFor="auth-password">密码</label>
              <div className="auth-input">
                <Lock size={15} />
                <input
                  id="auth-password"
                  type="password"
                  value={password}
                  placeholder={mode === 'register' ? '至少 6 位' : '请输入密码'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            </div>

            {error && (
              <div className="auth-error" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="btn btn-primary auth-submit" disabled={Boolean(busy)}>
              {busy === 'form' ? (
                <>
                  <Loader2 size={16} className="spin" /> 正在处理…
                </>
              ) : (
                <>
                  {mode === 'login' ? '登录并进入工作台' : '注册并开始使用'}
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </form>

          {status?.demo_account && (
            <div className="demo-box">
              <div>
                <b>无需注册，体验演示空间</b>
                <p>
                  预置演示账号 <code>{status.demo_account.email}</code> 与 Python / Web
                  示例工作区。
                </p>
              </div>
              <button type="button" className="btn btn-soft" onClick={() => void demoLogin()} disabled={Boolean(busy)}>
                {busy === 'demo' ? (
                  <>
                    <Loader2 size={15} className="spin" /> 进入中…
                  </>
                ) : (
                  <>
                    一键进入 <ArrowRight size={14} />
                  </>
                )}
              </button>
            </div>
          )}

          {status?.sandbox.fallback && (
            <div className="auth-note">
              <b>当前为本地演示环境：</b>
              {status.sandbox.warning ||
                '本机未检测到 Docker，沙箱降级为本机进程，仅适合本地预览；生产部署将切换为 Docker / PostgreSQL / Redis。'}
            </div>
          )}

          <div className="auth-foot">
            <span>CloudCode v{status?.version || '0.0.6'} · Preview</span>
            <span>{status?.env === 'production' ? '生产环境' : '本地演示环境'}</span>
            {onChangeServer && (
              <button type="button" className="auth-server-link" onClick={onChangeServer}>
                切换服务器
              </button>
            )}
          </div>
        </section>
      </div>

      <div className="auth-copyright">CloudCode · 云端 VS Code 工作台 · v{status?.version || '0.0.6'} 预览版</div>
    </div>
  );
}
