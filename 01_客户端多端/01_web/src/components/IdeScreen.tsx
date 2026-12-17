import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import Editor from '@monaco-editor/react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Code2,
  Download,
  FileCode2,
  FilePlus2,
  Files,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Info,
  Loader2,
  LogOut,
  Play,
  RefreshCw,
  Save,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash,
  Upload,
  X,
} from 'lucide-react';
import {
  createEntry,
  deleteEntry,
  downloadEntry,
  getTree,
  loadAiSettings,
  readFile,
  renameEntry,
  runCopilot,
  saveAiSettings,
  saveFile,
  shareAiSettings,
  systemStatus,
  uploadFiles,
} from '../api';
import type {
  AiSettings,
  OpenTab,
  SystemStatus,
  ToastItem,
  TreeNode,
  User,
  Workspace,
} from '../types';
import { startSync, type SyncDevice, type SyncEvent } from '../sync';
import AiPanel from './AiPanel';
import FileTree from './FileTree';
import TerminalPanel, { type TerminalHandle } from './TerminalPanel';
import SyncRibbon from './SyncRibbon';
import SearchPanel from './SearchPanel';
import HistoryPanel from './HistoryPanel';
import { AiSettingsModal, ConfirmDialog, InputDialog } from './Modals';

const TEMPLATE_LABEL: Record<string, string> = {
  blank: '空白',
  python: 'Python',
  c: 'C 语言',
  web: '网页',
};

type DialogState = {
  kind: 'new-file' | 'new-folder' | 'rename';
  node?: TreeNode;
  targetDir: string;
};

function basename(path: string): string {
  return path.split('/').pop() || path;
}

function parentOf(path: string): string {
  return path.includes('/') ? path.split('/').slice(0, -1).join('/') : '';
}

function errorMsg(err: unknown, fallback = '操作失败'): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function languageForPath(path: string): string {
  const name = basename(path).toLowerCase();
  if (name === 'dockerfile') return 'dockerfile';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  const map: Record<string, string> = {
    py: 'python',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    cc: 'cpp',
    hpp: 'cpp',
    js: 'javascript',
    mjs: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    json: 'json',
    md: 'markdown',
    sh: 'shell',
    bash: 'shell',
    yml: 'yaml',
    yaml: 'yaml',
    xml: 'xml',
    sql: 'sql',
    go: 'go',
    rs: 'rust',
    java: 'java',
    php: 'php',
    rb: 'ruby',
    txt: 'plaintext',
  };
  return map[ext] || 'plaintext';
}

export default function IdeScreen({
  user,
  workspace,
  onBack,
  onLogout,
}: {
  user: User;
  workspace: Workspace;
  onBack: () => void;
  onLogout: () => void;
}) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(true);
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [selectedDir, setSelectedDir] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [aiOpen, setAiOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copilotBusy, setCopilotBusy] = useState(false);
  const [copilotResult, setCopilotResult] = useState<{ title: string; text: string; mode: string } | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => loadAiSettings());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TreeNode | null>(null);
  const [dragging, setDragging] = useState(false);
  const [termConnected, setTermConnected] = useState(false);
  // ---- 多端同步（v0.0.5） ----
  const [devices, setDevices] = useState<SyncDevice[]>([]);
  const [syncStatus, setSyncStatus] = useState<'connected' | 'reconnecting' | 'offline'>('offline');
  const [remoteUpdate, setRemoteUpdate] = useState<{ path: string; device: string; version?: string } | null>(null);
  const [conflict, setConflict] = useState<{ path: string; currentVersion?: string } | null>(null);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activePathRef = useRef<string | null>(null);
  activePathRef.current = activePath;
  const activeTab = tabs.find((t) => t.path === activePath) || null;
  const activeTabRef = useRef<OpenTab | null>(activeTab);
  activeTabRef.current = activeTab;
  const dirty = Boolean(activeTab && activeTab.content !== activeTab.savedContent);

  const termRef = useRef<TerminalHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounter = useRef(0);

  const pushToast = useCallback((text: string, kind: ToastItem['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, kind }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  useEffect(() => {
    systemStatus()
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  const refreshTree = useCallback(async () => {
    try {
      const res = await getTree(workspace.id);
      setTree(res.entries);
    } catch (err: unknown) {
      pushToast(errorMsg(err, '加载文件列表失败'), 'error');
    } finally {
      setTreeLoading(false);
    }
  }, [workspace.id, pushToast]);

  useEffect(() => {
    setTreeLoading(true);
    setTabs([]);
    setActivePath(null);
    setSelectedDir('');
    setTree([]);
    void refreshTree();
  }, [refreshTree]);

  const openFile = useCallback(
    async (path: string) => {
      setSelectedDir(parentOf(path));
      if (tabsRef.current.some((t) => t.path === path)) {
        setActivePath(path);
        return;
      }
      try {
        const res = await readFile(workspace.id, path);
        const newTab: OpenTab = {
          path,
          content: res.content,
          savedContent: res.content,
          language: languageForPath(path),
          version: res.version,
        };
        setTabs((prev) => (prev.some((t) => t.path === path) ? prev : [...prev, newTab]));
        setActivePath(path);
      } catch (err: unknown) {
        pushToast(errorMsg(err, '打开文件失败'), 'error');
      }
    },
    [workspace.id, pushToast],
  );

  /** 保存当前标签；force=true 时不带版本号（冲突后用户选择覆盖）。 */
  const saveActive = useCallback(
    async (opts?: { force?: boolean }) => {
      const tab = activeTabRef.current;
      if (!tab) return;
      if (tab.content === tab.savedContent && !opts?.force) return;
      setSaving(true);
      try {
        const res = await saveFile(workspace.id, tab.path, tab.content, opts?.force ? null : tab.version);
        setTabs((prev) =>
          prev.map((t) =>
            t.path === tab.path
              ? { ...t, savedContent: tab.content, version: res.version }
              : t,
          ),
        );
        setConflict(null);
        pushToast('文件已保存（已同步到其他设备）', 'success');
      } catch (err: unknown) {
        const e = err as { status?: number; message?: string; detail?: unknown };
        if (e?.status === 409) {
          // 版本冲突：提示用户选择"载入最新"或"覆盖保存"
          let currentVersion: string | undefined;
          try {
            const d = typeof e.message === 'string' ? JSON.parse(e.message) : null;
            currentVersion = d?.current_version;
          } catch {
            /* ignore */
          }
          setConflict({ path: tab.path, currentVersion });
          pushToast('该文件已被其他设备修改，请处理版本冲突', 'error');
        } else {
          pushToast(errorMsg(err, '保存失败'), 'error');
        }
      } finally {
        setSaving(false);
      }
    },
    [workspace.id, pushToast],
  );

  const saveActiveRef = useRef(saveActive);
  saveActiveRef.current = saveActive;

  // Ctrl/Cmd + S 保存（捕获阶段，优先于 Monaco）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        void saveActiveRef.current();
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // ---- 多端同步：订阅账号级 SSE ----
  const refreshTreeRef = useRef<() => Promise<void>>(async () => undefined);
  refreshTreeRef.current = refreshTree;

  const applyRemoteFile = useCallback(async (path: string) => {
    try {
      const res = await readFile(workspace.id, path);
      setTabs((prev) =>
        prev.map((t) =>
          t.path === path
            ? { ...t, content: res.content, savedContent: res.content, version: res.version }
            : t,
        ),
      );
      setRemoteUpdate(null);
      setConflict(null);
      pushToast(`已载入其他设备的最新版本：${path}`, 'success');
    } catch (err: unknown) {
      pushToast(errorMsg(err, '载入失败'), 'error');
    }
  }, [workspace.id, pushToast]);

  useEffect(() => {
    const stop = startSync({
      workspaceId: workspace.id,
      onDevices: (list) => setDevices(list),
      onStatus: (s) => setSyncStatus(s),
      onReconnected: () => {
        // 断线重连后补齐：刷新文件树 + 重载当前文件（若本地干净）
        void refreshTreeRef.current();
        const tab = tabsRef.current.find((t) => t.path === activePathRef.current || t.path === activeTabRef.current?.path);
        if (tab && tab.content === tab.savedContent) {
          void readFile(workspace.id, tab.path)
            .then((res) => {
              if (res.content !== tab.savedContent) {
                setTabs((prev) =>
                  prev.map((t) =>
                    t.path === tab.path
                      ? { ...t, content: res.content, savedContent: res.content, version: res.version }
                      : t,
                  ),
                );
                pushToast(`已同步 offline 期间的改动：${tab.path}`, 'info');
              }
            })
            .catch(() => undefined);
        }
      },
      onEvent: (evt: SyncEvent) => {
        const payload = (evt.payload || {}) as Record<string, unknown>;
        // 事件按 "workspace_id" 过滤：只处理当前工作区（workspace.* 除外）
        const wsId = String(payload.workspace_id || '');
        if (evt.type.startsWith('device.')) return; // 在线设备由 onDevices 刷新
        if (evt.type === 'workspace.created' || evt.type === 'workspace.deleted') return;
        if (wsId && wsId !== workspace.id) return;
        if (evt.type === 'file.updated') {
          const path = String(payload.path || '');
          if (!path) return;
          // 本机保存的 echo：忽略（origin 与版本一致）
          const tab = tabsRef.current.find((t) => t.path === path);
          if (!tab) {
            setRemoteUpdate({ path, device: String(payload.device_name || '其他设备') });
            return;
          }
          if (tab.version && tab.version === payload.version) return;
          if (tab.content !== tab.savedContent) {
            // 本地有未保存修改：提示冲突，让用户决定
            setRemoteUpdate({ path, device: String(payload.device_name || '其他设备'), version: String(payload.version || '') });
            setConflict({ path, currentVersion: String(payload.version || '') });
            return;
          }
          // 本地干净：静默刷新标签内容
          void applyRemoteFile(path);
          return;
        }
        if (evt.type === 'file.created' || evt.type === 'file.uploaded' || evt.type === 'file.deleted' || evt.type === 'file.renamed') {
          void refreshTreeRef.current();
          if (evt.type === 'file.deleted' || evt.type === 'file.renamed') {
            const paths = evt.type === 'file.deleted' ? [String(payload.path || '')] : [String(payload.old_path || '')];
            setTabs((prev) => prev.filter((t) => !paths.includes(t.path)));
          }
        }
      },
    });
    return stop;
  }, [workspace.id, applyRemoteFile]);

  // 打开/切换文件时上报 presence（让其他设备看到"正在看哪个文件"）
  useEffect(() => {
    if (syncStatus !== 'connected') return;
    const timer = window.setTimeout(() => {
      void fetch('/api/v1/sync/presence', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('cloudcode_token') || ''}`,
        },
        body: JSON.stringify({
          device_id: localStorage.getItem('cloudcode_device_id') || '',
          workspace_id: workspace.id,
          file: activePath || undefined,
        }),
      }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [activePath, workspace.id, syncStatus]);

  // 有未保存修改时离开提醒
  const hasDirty = tabs.some((t) => t.content !== t.savedContent);
  useEffect(() => {
    if (!hasDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasDirty]);

  const closeTab = (path: string) => {
    const current = tabsRef.current;
    const target = current.find((t) => t.path === path);
    if (
      target &&
      target.content !== target.savedContent &&
      !window.confirm(`「${basename(path)}」有未保存的修改，确定关闭吗？`)
    ) {
      return;
    }
    const idx = current.findIndex((t) => t.path === path);
    const next = current.filter((t) => t.path !== path);
    setTabs(next);
    if (activePath === path) {
      const fallback = next[idx] || next[idx - 1] || null;
      setActivePath(fallback ? fallback.path : null);
    }
  };

  const handleEditorChange = (value: string | undefined) => {
    const path = activeTabRef.current?.path;
    if (!path) return;
    setTabs((prev) =>
      prev.map((t) => (t.path === path ? { ...t, content: value ?? '' } : t)),
    );
  };

  const submitDialog = async (value: string) => {
    if (!dialog) return;
    const name = value.trim();
    if (!name) return;
    try {
      if (dialog.kind === 'new-file' || dialog.kind === 'new-folder') {
        const full = dialog.targetDir ? `${dialog.targetDir}/${name}` : name;
        const kind = dialog.kind;
        await createEntry(workspace.id, full, kind === 'new-folder');
        setDialog(null);
        await refreshTree();
        if (kind === 'new-file') await openFile(full);
        pushToast(kind === 'new-folder' ? '文件夹已创建' : '文件已创建', 'success');
      } else if (dialog.kind === 'rename' && dialog.node) {
        const node = dialog.node;
        if (name === node.name) {
          setDialog(null);
          return;
        }
        const newPath = (await renameEntry(workspace.id, node.path, name)).path;
        const prefix = `${node.path}/`;
        const rewrite = (p: string) => {
          if (p === node.path) return newPath;
          if (p.startsWith(prefix)) return newPath + p.slice(node.path.length);
          return p;
        };
        setTabs((prev) =>
          prev.map((t) => (t.path === node.path || t.path.startsWith(prefix) ? { ...t, path: rewrite(t.path), language: languageForPath(rewrite(t.path)) } : t)),
        );
        if (activePath) {
          const np = rewrite(activePath);
          if (np !== activePath) setActivePath(np);
        }
        if (selectedDir) {
          const nd = rewrite(selectedDir);
          if (nd !== selectedDir) setSelectedDir(nd);
        }
        setDialog(null);
        await refreshTree();
        pushToast('已重命名', 'success');
      }
    } catch (err: unknown) {
      pushToast(errorMsg(err), 'error');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const node = deleteTarget;
    setDeleteTarget(null);
    try {
      await deleteEntry(workspace.id, node.path);
      const prefix = `${node.path}/`;
      const current = tabsRef.current;
      const remaining = current.filter((t) => t.path !== node.path && !t.path.startsWith(prefix));
      setTabs(remaining);
      if (activePath && (activePath === node.path || activePath.startsWith(prefix))) {
        const nextActive = remaining[remaining.length - 1];
        setActivePath(nextActive ? nextActive.path : null);
      }
      if (selectedDir === node.path || selectedDir.startsWith(prefix)) setSelectedDir('');
      await refreshTree();
      pushToast('已删除', 'success');
    } catch (err: unknown) {
      pushToast(errorMsg(err, '删除失败'), 'error');
    }
  };

  const handleDownload = async (path: string) => {
    try {
      await downloadEntry(workspace.id, path);
    } catch (err: unknown) {
      pushToast(errorMsg(err, '下载失败'), 'error');
    }
  };

  const doUpload = useCallback(
    async (files: File[], dir: string) => {
      if (!files.length) return;
      try {
        const res = await uploadFiles(workspace.id, files, dir);
        await refreshTree();
        pushToast(
          `已上传 ${res.saved.length} 个文件${dir ? ` 到 ${dir}` : ''}`,
          'success',
        );
      } catch (err: unknown) {
        pushToast(errorMsg(err, '上传失败'), 'error');
      }
    },
    [workspace.id, refreshTree, pushToast],
  );

  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragCounter.current += 1;
    setDragging(true);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (Array.from(e.dataTransfer.types || []).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragCounter.current = Math.max(0, dragCounter.current - 1);
    if (dragCounter.current === 0) setDragging(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragCounter.current = 0;
    setDragging(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) void doUpload(files, selectedDir);
  };

  /** 副驾驶快捷操作（v0.0.6）：本地工具（统计/润色）优先，模型动作走 /ai/copilot。 */
  const runCopilotAction = async (action: string, label: string) => {
    const tab = activeTabRef.current;
    if (!tab) {
      pushToast('先打开一个文件', 'info');
      return;
    }
    if (copilotBusy) return;
    setCopilotBusy(true);
    try {
      const res = await runCopilot(
        { action, text: tab.content, path: tab.path, workspace_id: workspace.id },
        aiSettings,
      );
      if (action === 'polish_text' && res.result && typeof res.result.text === 'string') {
        setCopilotResult({ title: label, text: String(res.result.text), mode: res.mode });
      } else if (action === 'code_stats' && res.result) {
        const r = res.result as Record<string, number>;
        setCopilotResult({
          title: label,
          text: `行数 ${r.lines} · 非空行 ${r.non_empty_lines} · 代码行 ${r.code_lines} · 注释行 ${r.comment_lines} · 字符 ${r.chars}`,
          mode: res.mode,
        });
      } else if (action === 'count_words' && res.result) {
        const r = res.result as Record<string, number>;
        setCopilotResult({ title: label, text: `词数 ${r.words} · 字符 ${r.chars}`, mode: res.mode });
      } else {
        setCopilotResult({ title: label, text: res.text || '（无结果）', mode: res.mode });
      }
    } catch (err: unknown) {
      pushToast(err instanceof Error ? err.message : '副驾驶执行失败', 'error');
    } finally {
      setCopilotBusy(false);
    }
  };

  const runActive = async () => {
    const tab = activeTabRef.current;
    let cmd = '';
    if (tab) {
      const name = basename(tab.path).toLowerCase();
      const ext = name.includes('.') ? name.split('.').pop()! : '';
      if (ext === 'py') cmd = `python "${tab.path}"`;
      else if (ext === 'js' || ext === 'mjs') cmd = `node "${tab.path}"`;
      else if (ext === 'c') cmd = `gcc "${tab.path}" -o main && ./main`;
      else if (ext === 'sh') cmd = `bash "${tab.path}"`;
      else if (ext === 'html' || ext === 'htm') {
        setTerminalOpen(true);
        pushToast('网页预览：在终端执行 python -m http.server 8080 后访问 8080 端口', 'info');
        return;
      }
    }
    if (!cmd) {
      if (workspace.template === 'python') cmd = 'python main.py';
      else if (workspace.template === 'c') cmd = 'gcc main.c -o main && ./main';
      else if (workspace.template === 'web') {
        setTerminalOpen(true);
        pushToast('网页预览：在终端执行 python -m http.server 8080 后访问 8080 端口', 'info');
        return;
      }
    }
    if (!cmd) {
      pushToast('打开一个 .py / .js / .c / .sh 文件后即可运行', 'info');
      return;
    }
    if (tab && tab.content !== tab.savedContent) await saveActive();
    setTerminalOpen(true);
    if (/\b(gcc|g\+\+|clang|cc)\b/.test(cmd)) {
      const probed = await probeCompiler(cmd);
      if (!probed) return;
      if (probed !== cmd) {
        cmd = probed;
        pushToast('已检测到 clang（未找到 gcc），改用 clang 运行', 'info');
      }
    }
    window.setTimeout(() => {
      const ok = termRef.current?.run(cmd);
      if (!ok) pushToast('终端尚未连接，请稍候再试', 'error');
    }, 200);
  };

  /** 编译器探测（v0.0.6）：优先 gcc，其次 clang；都没有则提示。 */
  const probeCompiler = async (cmd: string): Promise<string | null> => {
    try {
      const wsId = workspace.id;
      const probe = await new Promise<string>((resolve) => {
        const proto = location.protocol === 'https:' ? 'wss' : 'ws';
        const token = localStorage.getItem('cloudcode_token') || '';
        const sock = new WebSocket(`${proto}://${location.host}/ws/terminal/${wsId}?token=${encodeURIComponent(token)}`);
        let out = '';
        const timer = window.setTimeout(() => { try { sock.close(); } catch { /* ignore */ } resolve(''); }, 4000);
        sock.onopen = () => sock.send(JSON.stringify({ type: 'command', command: 'command -v gcc || command -v clang || echo NO_COMPILER' }));
        sock.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'output') out += msg.data || '';
            if (msg.type === 'exit') {
              window.clearTimeout(timer);
              try { sock.close(); } catch { /* ignore */ }
              resolve(out.trim());
            }
          } catch { /* ignore */ }
        };
        sock.onerror = () => { window.clearTimeout(timer); resolve(''); };
      });
      if (!probe || probe.includes('NO_COMPILER')) {
        pushToast('未检测到 C 编译器（gcc/clang）。可安装 gcc 后重试，或切换到 Python 运行', 'error');
        return null;
      }
      return probe.includes('clang') && !probe.includes('gcc') ? cmd.replace(/\bgcc\b/g, 'clang') : cmd;
    } catch {
      return cmd; /* 探测失败不阻断，按原命令执行 */
    }
  };

  const initial = (user.name || user.email).slice(0, 1).toUpperCase();
  const sandboxFallback = Boolean(status?.sandbox.fallback);

  return (
    <div
      className="ide"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          void doUpload(files, selectedDir);
        }}
      />

      <header className="ide-top">
        <div className="ide-top-left">
          <button className="icon-btn" title="返回工作区列表" onClick={onBack}>
            <ArrowLeft size={17} />
          </button>
          <div className="brand small">
            <span className="brand-mark">
              <Code2 size={16} />
            </span>
            <span className="brand-name">CloudCode</span>
          </div>
          <span className="top-divider" />
          <span className="ws-title" title={workspace.name}>
            {workspace.name}
          </span>
          <span className={`badge tpl-${workspace.template}`}>
            {TEMPLATE_LABEL[workspace.template] || workspace.template}
          </span>
        </div>
        <div className="ide-top-right">
          <button
            className="btn btn-ghost btn-sm hide-sm"
            title="导出整个工作区为 ZIP"
            onClick={() => void handleDownload('')}
          >
            <Download size={14} /> 导出 ZIP
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal size={14} /> AI 设置
          </button>
          <span className="user-chip small">
            <span className="avatar sm">{initial}</span>
            <span className="user-name">{user.name}</span>
          </span>
          <button className="icon-btn" title="退出登录" onClick={onLogout}>
            <LogOut size={16} />
          </button>
        </div>
      </header>

      <div className="ide-body">
        <SyncRibbon
          devices={devices}
          status={syncStatus}
          remoteUpdate={remoteUpdate}
          conflict={conflict}
          onReloadRemote={() => {
            const target = conflict?.path || remoteUpdate?.path;
            if (target) void applyRemoteFile(target);
          }}
          onForceSave={() => {
            setConflict(null);
            setRemoteUpdate(null);
            void saveActiveRef.current({ force: true });
          }}
          onDismissConflict={() => {
            setConflict(null);
            setRemoteUpdate(null);
          }}
        />
        <nav className="activity-bar" aria-label="活动栏">
          <button
            className={`activity-btn ${sidebarOpen ? 'active' : ''}`}
            title="资源管理器"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <Files size={20} />
          </button>
          <button
            className={`activity-btn ${searchOpen ? 'active' : ''}`}
            title="全局搜索（Ctrl+Shift+F）"
            onClick={() => setSearchOpen((v) => !v)}
          >
            <Search size={20} />
          </button>
          <button
            className={`activity-btn ${historyOpen ? 'active' : ''}`}
            title="文件历史 / 版本回滚"
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <GitBranch size={20} />
          </button>
          <div className="activity-spacer" />
          <button
            className={`activity-btn ${aiOpen ? 'active' : ''}`}
            title="AI 副驾驶"
            onClick={() => setAiOpen((v) => !v)}
          >
            <Sparkles size={20} />
          </button>
          <button
            className="activity-btn"
            title="AI 设置（BYOK）"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={20} />
          </button>
        </nav>

        <aside className="sidebar" style={{ display: sidebarOpen || searchOpen || historyOpen ? 'flex' : 'none' }}>
          {historyOpen && (
            <HistoryPanel
              workspaceId={workspace.id}
              path={activePath}
              onClose={() => setHistoryOpen(false)}
              onRestored={(path) => void openFile(path)}
              pushToast={pushToast}
            />
          )}
          {!historyOpen && searchOpen && (
            <SearchPanel
              workspaceId={workspace.id}
              onOpenFile={(path) => void openFile(path)}
              onClose={() => setSearchOpen(false)}
              pushToast={pushToast}
            />
          )}
          {!searchOpen && !historyOpen && (
          <>
          <div className="side-head">
            <span>资源管理器</span>
            <button
              className="icon-btn xs"
              title="刷新文件列表"
              onClick={() => void refreshTree()}
            >
              <RefreshCw size={14} />
            </button>
          </div>
          <div className="side-ws" title={workspace.name}>
            <FolderOpen size={14} />
            <span className="ellipsis">{workspace.name}</span>
          </div>
          <div className="side-toolbar">
            <button
              type="button"
              title="新建文件"
              onClick={() => setDialog({ kind: 'new-file', targetDir: selectedDir })}
            >
              <FilePlus2 size={15} />
            </button>
            <button
              type="button"
              title="新建文件夹"
              onClick={() => setDialog({ kind: 'new-folder', targetDir: selectedDir })}
            >
              <FolderPlus size={15} />
            </button>
            <button
              type="button"
              title="上传文件（也可以直接把文件拖进窗口）"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={15} />
            </button>
            <button type="button" title="刷新" onClick={() => void refreshTree()}>
              <RefreshCw size={15} />
            </button>
            <span className="side-target ellipsis" title={`新建/上传位置：${selectedDir || '根目录'}`}>
              {selectedDir ? selectedDir : '根目录'}
            </span>
          </div>
          <div
            className="file-tree"
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelectedDir('');
            }}
          >
            {treeLoading ? (
              <div className="tree-empty">加载中…</div>
            ) : tree.length === 0 ? (
              <div className="tree-empty">
                工作区为空
                <br />
                点击上方按钮新建，或把文件拖进窗口
              </div>
            ) : (
              <FileTree
                nodes={tree}
                activePath={activePath}
                selectedDir={selectedDir}
                onOpenFile={(p) => void openFile(p)}
                onSelectDir={setSelectedDir}
                onDownload={(n) => void handleDownload(n.path)}
                onRename={(n) => setDialog({ kind: 'rename', node: n, targetDir: '' })}
                onDelete={(n) => setDeleteTarget(n)}
              />
            )}
          </div>
          </>
          )}
        </aside>

        <main className="editor-area">
          <div className="editor-tabs">
            {tabs.map((tab) => {
              const tabDirty = tab.content !== tab.savedContent;
              return (
                <div
                  key={tab.path}
                  className={`tab ${activePath === tab.path ? 'active' : ''}`}
                  title={tab.path}
                  onClick={() => setActivePath(tab.path)}
                >
                  <FileCode2 size={13} className="tab-ico" />
                  <span className="tab-name">{basename(tab.path)}</span>
                  {tabDirty && <span className="dirty-dot" title="未保存" />}
                  <button
                    type="button"
                    className="tab-close"
                    title="关闭"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.path);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>

          {activeTab ? (
            <>
              <div className="editor-crumb">
                <span className="crumb-path" title={activeTab.path}>
                  {activeTab.path}
                </span>
                {dirty && <span className="unsaved-pill">未保存</span>}
                <span className="flex1" />
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  title="查看该文件的历史版本"
                  onClick={() => setHistoryOpen((v) => !v)}
                >
                  <GitBranch size={13} /> 历史
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  title="统计代码行数（本地，无需模型）"
                  disabled={copilotBusy}
                  onClick={() => void runCopilotAction('code_stats', '代码统计')}
                >
                  统计
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  title="本地润色当前文件（去多余空白）"
                  disabled={copilotBusy}
                  onClick={() => void runCopilotAction('polish_text', '本地润色')}
                >
                  润色
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  disabled={!dirty || saving}
                  onClick={() => void saveActive()}
                >
                  {saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                  {saving ? '保存中…' : dirty ? '保存 (Ctrl+S)' : '已保存'}
                </button>
              </div>
              {copilotResult && (
                <div className="copilot-result">
                  <div className="copilot-result-head">
                    <b>{copilotResult.title}</b>
                    <span className="copilot-mode">{copilotResult.mode === 'local' ? '本地' : copilotResult.mode === 'live' ? '模型' : '离线建议'}</span>
                    <span className="flex1" />
                    {copilotResult.title === '本地润色' && (
                      <button
                        type="button"
                        className="btn btn-soft btn-xs"
                        onClick={() => {
                          const tab = activeTabRef.current;
                          if (!tab) return;
                          setTabs((prev) =>
                            prev.map((t) => (t.path === tab.path ? { ...t, content: copilotResult.text } : t)),
                          );
                          setCopilotResult(null);
                          pushToast('已应用润色结果（请保存以同步到其他设备）', 'success');
                        }}
                      >
                        应用到编辑器
                      </button>
                    )}
                    <button type="button" className="icon-btn xs" title="关闭" onClick={() => setCopilotResult(null)}>
                      <X size={13} />
                    </button>
                  </div>
                  <pre className="copilot-result-body">{copilotResult.text}</pre>
                </div>
              )}
              <div className="editor-main">
                <Editor
                  theme="cloudcode-dark"
                  path={activeTab.path}
                  language={activeTab.language}
                  value={activeTab.content}
                  onChange={handleEditorChange}
                  loading={<div className="editor-loading">编辑器加载中…</div>}
                  options={{
                    fontSize: 13,
                    fontFamily:
                      '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace',
                    fontLigatures: true,
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    smoothScrolling: true,
                    automaticLayout: true,
                    tabSize: 4,
                    wordWrap: 'on',
                    padding: { top: 14, bottom: 20 },
                    renderLineHighlight: 'line',
                    cursorBlinking: 'smooth',
                    cursorSmoothCaretAnimation: 'on',
                    bracketPairColorization: { enabled: true },
                    guides: { bracketPairs: true, indentation: true },
                    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
                    overviewRulerLanes: 0,
                    hideCursorInOverviewRuler: true,
                  }}
                />
              </div>
            </>
          ) : (
            <div className="editor-empty">
              <div className="welcome-card">
                <span className="welcome-logo">
                  <Code2 size={30} />
                </span>
                <h2>开始编码</h2>
                <p>从左侧选择文件打开，或者把本地文件直接拖进窗口上传到当前工作区。</p>
                <div className="welcome-actions">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => setDialog({ kind: 'new-file', targetDir: selectedDir })}
                  >
                    <FilePlus2 size={14} /> 新建文件
                  </button>
                  <button
                    className="btn btn-soft btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} /> 上传文件
                  </button>
                  {tree.some((n) => !n.is_dir && n.name === 'README.md') && (
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => void openFile('README.md')}
                    >
                      <FileCode2 size={14} /> 打开 README
                    </button>
                  )}
                </div>
                <div className="welcome-tips">
                  <div>
                    <b>工作区</b>
                    <span>{workspace.name}</span>
                  </div>
                  <div>
                    <b>模板</b>
                    <span>{TEMPLATE_LABEL[workspace.template] || workspace.template}</span>
                  </div>
                  <div>
                    <b>执行环境</b>
                    <span>{sandboxFallback ? '本地进程（演示）' : 'Docker 沙箱'}</span>
                  </div>
                  <div>
                    <b>AI 模式</b>
                    <span>
                      {status?.ai.mode === 'live' || aiSettings.apiKey.trim()
                        ? `已配置模型${(aiSettings.model || status?.ai.model || '').trim() ? ` · ${(aiSettings.model || status?.ai.model || '').trim()}` : ''}`
                        : '演示回复（可在 AI 设置中填 Key）'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          <section
            className="terminal-panel"
            style={{ display: terminalOpen ? 'flex' : 'none' }}
          >
            <div className="terminal-head">
              <div className="panel-tabs">
                <span className="panel-tab active">
                  <Terminal size={13} /> 终端
                </span>
                <span
                  className="panel-tab muted"
                  onClick={() => pushToast('输出面板将在 v0.0.2 提供', 'info')}
                >
                  输出
                </span>
              </div>
              <div className="panel-actions">
                <span className="term-provider">
                  {sandboxFallback ? '本地演示沙箱' : 'Docker 沙箱'}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  title="运行当前文件或模板入口"
                  onClick={() => void runActive()}
                >
                  <Play size={13} /> 运行
                </button>
                <button
                  type="button"
                  className="icon-btn xs"
                  title="清空终端"
                  onClick={() => termRef.current?.clear()}
                >
                  <Trash size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn xs"
                  title="收起终端（点击底部状态栏「终端」可重新打开）"
                  onClick={() => setTerminalOpen(false)}
                >
                  <ChevronDown size={15} />
                </button>
              </div>
            </div>
            <div className="terminal-body">
              <TerminalPanel
                ref={termRef}
                workspaceId={workspace.id}
                visible={terminalOpen}
                onConnection={setTermConnected}
              />
            </div>
          </section>
        </main>

        <aside className="ai-panel" style={{ display: aiOpen ? 'flex' : 'none' }}>
          <AiPanel
            workspaceId={workspace.id}
            activePath={activeTab?.path ?? null}
            activeContent={activeTab?.content ?? null}
            aiSettings={aiSettings}
            serverAiMode={status?.ai.mode || 'demo'}
            serverModel={status?.ai.model || ''}
            sharedAi={status?.shared_ai || null}
            onOpenSettings={() => setSettingsOpen(true)}
            onFilesChanged={() => void refreshTree()}
          />
        </aside>

        {dragging && (
          <div className="drop-overlay">
            <div className="drop-box">
              <Upload size={30} />
              <b>松开鼠标，上传到 {selectedDir ? `「${selectedDir}」` : '工作区根目录'}</b>
              <span>支持一次拖入多个文件（每个 ≤ 10MB）</span>
            </div>
          </div>
        )}
      </div>

      <footer className="statusbar">
        <div className="sb-left">
          <span className="sb-item">
            <GitBranch size={12} /> main
          </span>
          <button
            type="button"
            className="sb-item clickable"
            title="显示 / 隐藏终端"
            onClick={() => setTerminalOpen((v) => !v)}
          >
            <Terminal size={12} /> 终端
          </button>
          <span className={`sb-item ${sandboxFallback ? 'warn' : ''}`}>
            <Cloud size={12} /> {sandboxFallback ? '本地演示沙箱' : 'Docker 沙箱'}
          </span>
          <span className="sb-item" title={termConnected ? '终端 WebSocket 已连接' : '终端连接中'}>
            <i className={`conn-dot ${termConnected ? 'on' : ''}`} />
            {termConnected ? '已连接' : '连接中'}
          </span>
          {activeTab && <span className="sb-item">{activeTab.language}</span>}
          <span
            className={`sb-item ${syncStatus === 'connected' ? 'ok' : 'warn'}`}
            title="同账号多端同步通道"
          >
            <i className={`conn-dot ${syncStatus === 'connected' ? 'on' : ''}`} />
            {syncStatus === 'connected'
              ? `多端同步 · ${devices.filter((d) => d.online).length} 台在线`
              : syncStatus === 'reconnecting'
                ? '多端同步重连中…'
                : '多端同步离线'}
          </span>
        </div>
        <div className="sb-right">
          {activeTab && (
            <span className="sb-item">
              {saving ? '保存中…' : dirty ? '未保存' : '已保存'}
            </span>
          )}
          <span className="sb-item">UTF-8</span>
          <span className="sb-item">CloudCode v{status?.version || '0.0.3'}</span>
        </div>
      </footer>

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <span className="toast-ico">
              {t.kind === 'success' ? (
                <CheckCircle2 size={15} />
              ) : t.kind === 'error' ? (
                <AlertTriangle size={15} />
              ) : (
                <Info size={15} />
              )}
            </span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>

      {dialog && (
        <InputDialog
          title={
            dialog.kind === 'rename'
              ? '重命名'
              : dialog.kind === 'new-folder'
                ? '新建文件夹'
                : '新建文件'
          }
          label={
            dialog.kind === 'rename'
              ? `为「${dialog.node?.name || ''}」输入新名称`
              : dialog.targetDir
                ? `将创建在 ${dialog.targetDir}/`
                : '将创建在工作区根目录'
          }
          placeholder={
            dialog.kind === 'rename'
              ? '新名称'
              : dialog.kind === 'new-folder'
                ? '例如：utils'
                : '例如：utils/helper.py'
          }
          initial={dialog.kind === 'rename' ? dialog.node?.name || '' : ''}
          confirmText={dialog.kind === 'rename' ? '重命名' : '创建'}
          onCancel={() => setDialog(null)}
          onSubmit={(v) => void submitDialog(v)}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title={deleteTarget.is_dir ? '删除文件夹' : '删除文件'}
          message={
            <>
              确定删除{deleteTarget.is_dir ? '文件夹' : '文件'}{' '}
              <b>「{deleteTarget.path}」</b> 吗？
              {deleteTarget.is_dir && ' 文件夹内的全部内容会一并删除。'}此操作不可恢复。
            </>
          }
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
        />
      )}
      {settingsOpen && (
        <AiSettingsModal
          settings={aiSettings}
          status={status}
          onClose={() => setSettingsOpen(false)}
          onSave={(s) => {
            saveAiSettings(s);
            setAiSettings(s);
            setSettingsOpen(false);
            if (s.apiKey.trim() && s.baseUrl.trim() && s.model.trim()) {
              void shareAiSettings(s);
            }
            pushToast(
              s.apiKey ? '已保存 AI 设置（本机保存；同账号其他端可复用该配置）' : '已保存 AI 设置',
              'success',
            );
          }}
        />
      )}
    </div>
  );
}
