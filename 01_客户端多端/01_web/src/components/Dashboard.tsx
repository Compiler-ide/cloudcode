import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Clock,
  Cloud,
  Code2,
  Cpu,
  Database,
  FileCode2,
  FileText,
  Globe,
  Loader2,
  LogOut,
  Plus,
  Server,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  createWorkspace,
  deleteWorkspace,
  listSyncProjects,
  listWorkspaces,
  systemStatus,
} from '../api';
import { startSync, type SyncEvent } from '../sync';
import { ConfirmDialog, Modal } from './Modals';
import type { SystemStatus, SyncProject, TemplateKey, User, Workspace } from '../types';

const TEMPLATE_INFO: Record<
  string,
  { label: string; desc: string; icon: typeof FileText }
> = {
  blank: {
    label: '空白工作区',
    desc: '从零开始，只带一个 README 说明文件。',
    icon: FileText,
  },
  python: {
    label: 'Python',
    desc: 'python main.py 直接运行，含斐波那契示例。',
    icon: FileCode2,
  },
  c: {
    label: 'C 语言',
    desc: 'main.c 示例，沙箱含 gcc 时可编译运行。',
    icon: Cpu,
  },
  web: {
    label: '网页 HTML',
    desc: 'index.html + CSS + JS，可起静态服务器预览。',
    icon: Globe,
  },
};

function relativeTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diff = Math.max(0, Date.now() - d.getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function NewWorkspaceModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string, template: TemplateKey) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<TemplateKey>('python');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError('请填写工作区名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onCreate(trimmed, template);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '创建失败，请重试');
      setBusy(false);
    }
  };

  return (
    <Modal
      title="新建工作区"
      subtitle="将自动创建文件目录；云端模式下会挂载到独立沙箱执行环境"
      onClose={onClose}
      wide
    >
      <form onSubmit={submit}>
        <label className="field-label">工作区名称</label>
        <input
          className="text-input"
          value={name}
          maxLength={60}
          placeholder="例如：Python 练习 / 个人主页"
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />

        <label className="field-label" style={{ marginTop: 16 }}>
          选择模板
        </label>
        <div className="template-grid">
          {(Object.keys(TEMPLATE_INFO) as TemplateKey[]).map((key) => {
            const info = TEMPLATE_INFO[key];
            const Icon = info.icon;
            const active = template === key;
            return (
              <button
                type="button"
                key={key}
                className={`template-card ${active ? 'active' : ''}`}
                onClick={() => setTemplate(key)}
              >
                <span className={`ws-icon sm tpl-${key}`}>
                  <Icon size={17} />
                </span>
                <b>{info.label}</b>
                <span>{info.desc}</span>
              </button>
            );
          })}
        </div>

        <div className="mode-note">
          <Cloud size={15} />
          <span>
            工作模式：<b>云端沙箱</b>（v0.0.1）。连接电脑本地文件夹的「本地模式」将在 v0.0.3
            随桌面端本地桥提供；当前可通过拖拽上传本地文件。
          </span>
        </div>

        {error && <div className="form-error">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
            {busy ? (
              <>
                <Loader2 size={15} className="spin" /> 创建中…
              </>
            ) : (
              <>
                <Plus size={15} /> 创建工作区
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function Dashboard({
  user,
  onOpen,
  onLogout,
}: {
  user: User;
  onOpen: (ws: Workspace) => void;
  onLogout: () => void;
}) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null);
  const [busyId, setBusyId] = useState('');
  const [syncProjects, setSyncProjects] = useState<SyncProject[]>([]);
  const [onlineDevices, setOnlineDevices] = useState(0);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [list, st] = await Promise.all([listWorkspaces(), systemStatus()]);
      setWorkspaces(list);
      setStatus(st);
      try {
        const sp = await listSyncProjects();
        setSyncProjects(sp);
        setOnlineDevices(
          sp.reduce((max, p) => Math.max(max, p.online_devices || 0), 0),
        );
      } catch {
        /* 同步概览失败不影响主列表 */
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '加载工作区失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  // 多端同步：工作台实时感知其他设备的创建/删除/改动（账号级 SSE）
  useEffect(() => {
    const stop = startSync({
      onDevices: (list) => setOnlineDevices(list.filter((d) => d.online).length),
      onEvent: (evt: SyncEvent) => {
        if (evt.type === 'workspace.created' || evt.type === 'workspace.deleted' || evt.type === 'workspace.renamed') {
          void load();
        }
      },
    });
    return stop;
  }, []);

  const handleCreate = async (name: string, template: TemplateKey) => {
    const ws = await createWorkspace(name, template);
    setModalOpen(false);
    onOpen(ws);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setBusyId(target.id);
    try {
      await deleteWorkspace(target.id);
      setWorkspaces((prev) => prev.filter((w) => w.id !== target.id));
      setDeleteTarget(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '删除失败');
      setDeleteTarget(null);
    } finally {
      setBusyId('');
    }
  };

  const initial = (user.name || user.email).slice(0, 1).toUpperCase();

  const runtimeTiles = status
    ? [
        {
          icon: Database,
          label: '数据库',
          value: status.database.engine === 'postgresql' ? 'PostgreSQL' : 'SQLite',
          hint: status.database.demo_fallback ? '本地演示降级' : '长存业务数据',
          demo: status.database.demo_fallback,
        },
        {
          icon: Server,
          label: '缓存 / 限流',
          value: status.cache.engine === 'redis' ? 'Redis' : '内存缓存',
          hint: status.cache.demo_fallback ? '本地演示降级' : '高频访问数据',
          demo: status.cache.demo_fallback,
        },
        {
          icon: Terminal,
          label: '代码沙箱',
          value: status.sandbox.provider === 'docker' ? 'Docker' : '本地进程',
          hint: status.sandbox.fallback ? '演示模式 · 无隔离' : '容器隔离 · 限额运行',
          demo: Boolean(status.sandbox.fallback),
        },
        {
          icon: Sparkles,
          label: 'AI 模型',
          value: status.ai.mode === 'live' ? '已配置' : '演示回复',
          hint: status.ai.mode === 'live' ? status.ai.model : '支持在 IDE 内 BYOK',
          demo: status.ai.mode !== 'live',
        },
      ]
    : [];

  return (
    <div className="dash-page">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <Code2 size={18} />
          </span>
          <span className="brand-name">CloudCode</span>
          <span className="brand-tag">v{status?.version || '0.0.3'} 预览版</span>
        </div>
        <div className="topbar-right">
          <span className={`env-pill ${status?.sandbox.fallback ? 'warn' : 'ok'}`}>
            <i />
            {status
              ? status.sandbox.fallback
                ? '本地演示环境'
                : '云端沙箱已就绪'
              : '连接中…'}
          </span>
          <span className="user-chip">
            <span className="avatar">{initial}</span>
            <span className="user-name">{user.name}</span>
            <span className="user-mail">{user.email}</span>
          </span>
          <span className="sync-pill" title="同账号在线设备（多端同步）">
            <i className="conn-dot on" /> {onlineDevices} 台设备在线
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onLogout}>
            <LogOut size={15} /> 退出
          </button>
        </div>
      </header>

      <main className="dash-main">
        <section className="dash-head">
          <div>
            <p className="eyebrow">WORKSPACES</p>
            <h1>你好，{user.name}</h1>
            <p className="sub">选择一个工作区继续编码，或者新建一个云端沙箱工作区。</p>
          </div>
          <button className="btn btn-primary btn-lg" onClick={() => setModalOpen(true)}>
            <Plus size={17} /> 新建工作区
          </button>
        </section>

        {error && (
          <div className="banner error">
            <span>{error}</span>
            <button className="btn btn-ghost btn-xs" onClick={() => void load()}>
              重试
            </button>
          </div>
        )}

        {loading ? (
          <section className="ws-grid">
            {[0, 1, 2].map((i) => (
              <div key={i} className="ws-card skeleton" />
            ))}
          </section>
        ) : workspaces.length === 0 ? (
          <section className="dash-empty">
            <span className="empty-icon">
              <FileCode2 size={26} />
            </span>
            <h3>还没有工作区</h3>
            <p>新建一个 Python / C / 网页模板工作区，或从空白开始。</p>
            <button className="btn btn-primary" onClick={() => setModalOpen(true)}>
              <Plus size={15} /> 新建第一个工作区
            </button>
          </section>
        ) : (
          <section className="ws-grid">
            {workspaces.map((ws) => {
              const info = TEMPLATE_INFO[ws.template] || TEMPLATE_INFO.blank;
              const Icon = info.icon;
              return (
                <article key={ws.id} className="ws-card" onDoubleClick={() => onOpen(ws)}>
                  <div className="ws-card-top">
                    <span className={`ws-icon tpl-${ws.template}`}>
                      <Icon size={20} />
                    </span>
                    <span className="status-dot">
                      <i /> 就绪
                    </span>
                  </div>
                  <h3 title={ws.name}>{ws.name}</h3>
                  <p className="ws-desc">{info.desc}</p>
                  <div className="ws-meta">
                    <span className="tag">{info.label}</span>
                    <span className="tag ghost">云端沙箱</span>
                    <span className="ws-time">
                      <Clock size={12} /> {relativeTime(ws.updated_at)}
                    </span>
                  </div>
                  {(() => {
                    const sp = syncProjects.find((p) => p.id === ws.id);
                    if (!sp) return null;
                    return (
                      <div className="ws-sync-meta">
                        <span title="文件数">
                          <FileText size={11} /> {sp.files} 文件
                        </span>
                        <span title="项目变更记录数">
                          <Clock size={11} /> {sp.event_count} 条变更
                        </span>
                        {sp.online_devices > 0 && (
                          <span className="online" title="正在此项目中的在线设备">
                            <i className="conn-dot on" /> {sp.online_devices} 端在线
                          </span>
                        )}
                        {sp.latest_event && (
                          <span className="latest ellipsis" title={sp.latest_event.summary}>
                            {sp.latest_event.summary}
                          </span>
                        )}
                      </div>
                    );
                  })()}
                  <div className="ws-actions">
                    <button className="btn btn-primary btn-sm" onClick={() => onOpen(ws)}>
                      打开工作区 <ArrowRight size={14} />
                    </button>
                    <button
                      className="icon-btn danger"
                      title="删除工作区"
                      disabled={busyId === ws.id}
                      onClick={() => setDeleteTarget(ws)}
                    >
                      {busyId === ws.id ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        <Trash2 size={15} />
                      )}
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {status && status.sandbox.fallback && (
          <div className="banner warn">
            <Terminal size={16} />
            <span>
              <b>本地演示沙箱：</b>
              {status.sandbox.warning ||
                '本机未检测到 Docker，终端命令以本机子进程运行，不做容器隔离。部署到 ECS 后自动切换为 Docker 沙箱。'}
            </span>
          </div>
        )}

        {runtimeTiles.length > 0 && (
          <section className="runtime-section">
            <div className="section-title">
              <span>运行环境</span>
              <em>实时来自 /api/v1/system/status</em>
            </div>
            <div className="runtime-grid">
              {runtimeTiles.map((t) => (
                <div key={t.label} className="runtime-tile">
                  <span className="rt-icon">
                    <t.icon size={17} />
                  </span>
                  <div>
                    <span className="rt-label">{t.label}</span>
                    <b>{t.value}</b>
                    <span className={`rt-hint ${t.demo ? 'warn' : 'ok'}`}>{t.hint}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <footer className="dash-foot">
          <span>CloudCode v{status?.version || '0.0.3'} · Preview</span>
          <span>高效 · 快速 · 完善 · 复用优先</span>
        </footer>
      </main>

      {modalOpen && (
        <NewWorkspaceModal onClose={() => setModalOpen(false)} onCreate={handleCreate} />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="删除工作区"
          message={
            <>
              确定删除工作区 <b>「{deleteTarget.name}」</b> 吗？工作区内的全部文件、对话记录与
              沙箱都会被清理，此操作不可恢复。
            </>
          }
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleDelete()}
        />
      )}
    </div>
  );
}
