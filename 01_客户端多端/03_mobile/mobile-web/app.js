/**
 * CloudCode 手机端（mobile-web）：零依赖 ES Module，直连同一套后端 API。
 * 功能：登录/注册 → 项目列表（跨端实时同步）→ 项目详情（文件/变更/在线设备）→ 文件编辑/运行/上传/新建。
 * 与桌面/浏览器端共享：同一账号、同一后端、同一设备同步通道（/api/v1/sync/stream）。
 *
 * 配置：接口默认同源（由后端 /mobile 托管）；如单独部署，可在 window.CLOUDCODE_API_BASE 指定后端地址。
 */
const API_BASE = (window.CLOUDCODE_API_BASE || '').replace(/\/$/, '');
const TOKEN_KEY = 'cloudcode_token';
const DEVICE_ID_KEY = 'cloudcode_device_id';
const DEVICE_NAME_KEY = 'cloudcode_device_name';

// ---------------- 基础工具 ----------------
const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}
function setToken(t) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}
function deviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random())).replace(/-/g, '').slice(0, 12);
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}
function deviceName() {
  const saved = (localStorage.getItem(DEVICE_NAME_KEY) || '').trim();
  if (saved) return saved;
  return /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'iPhone' : 'Android 手机';
}

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

async function api(path, opts = {}) {
  const { method = 'GET', body, form, raw } = opts;
  const headers = {};
  if (getToken()) headers.Authorization = `Bearer ${getToken()}`;
  headers['X-Device-Id'] = deviceId();
  headers['X-Device-Name'] = encodeURIComponent(deviceName());
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const resp = await fetch(API_BASE + path, { method, headers, body: payload });
  if (resp.status === 401) {
    setToken('');
    state.screen = 'auth';
    render();
    throw new Error('登录已过期，请重新登录');
  }
  if (raw) {
    if (!resp.ok) throw new Error(`请求失败（${resp.status}）`);
    return resp;
  }
  if (!resp.ok) {
    let detail = `请求失败（${resp.status}）`;
    try {
      const data = await resp.json();
      detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail || data);
    } catch { /* ignore */ }
    const err = new Error(detail);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

const state = {
  screen: 'boot', // boot | auth | projects | project | editor
  user: null,
  workspaces: [],
  projects: [],
  projectId: null,
  project: null,
  tab: 'files', // files | changes | devices
  events: [],
  devices: [],
  online: 0,
  tree: [],
  dir: '',
  filePath: null,
  fileContent: '',
  fileSaved: '',
  fileVersion: null,
  conflict: null,
  aiAvailable: false,
  aiModel: '',
  aiOpen: false,
  aiMessages: [], // {id, role, content}
  aiInput: '',
  aiStreaming: false,
  aiConvLoadId: null,
  changeCursor: null, // 增量拉取游标（ISO 时间）
  aiStreamAbort: null,
  terminalOut: '',
  sheet: null, // new-file | new-dir | rename | confirm-delete | upload
  authMode: 'login',
  busy: false,
};

// ---------------- 同步（SSE，账号级） ----------------
let syncStop = null;
let syncLastSeq = 0; // 断线续传游标（v0.0.7）
let syncInstance = '';
function startSync() {
  if (syncStop) syncStop();
  let stopped = false;
  let controller = null;
  let retry = 0;
  let timer;
  const connect = async () => {
    if (stopped) return;
    controller = new AbortController();
    const params = new URLSearchParams({
      device_id: deviceId(),
      device_name: deviceName(),
      platform: 'mobile',
    });
    if (state.projectId) params.set('workspace_id', state.projectId);
    if (syncLastSeq > 0) params.set('last_event_id', String(syncLastSeq));
    try {
      const resp = await fetch(`${API_BASE}/api/v1/sync/stream?${params}`, {
        headers: { Authorization: `Bearer ${getToken()}` },
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) throw new Error('sync ' + resp.status);
      retry = 0;
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const part of parts) {
          const data = part.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
          if (!data) continue;
          try {
            const evt = JSON.parse(data);
            if (evt.type === 'connected') {
              if (evt.instance && syncInstance && evt.instance !== syncInstance) syncLastSeq = 0;
              if (evt.instance) syncInstance = evt.instance;
              if (typeof evt.latest_seq === 'number' && evt.latest_seq < syncLastSeq) syncLastSeq = 0;
            }
            if (typeof evt.seq === 'number') {
              if (evt.seq <= syncLastSeq) continue;
              syncLastSeq = evt.seq;
            }
            onSyncEvent(evt);
          } catch { /* ignore */ }
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
    if (stopped) return;
    timer = setTimeout(connect, [1000, 2000, 5000, 10000][Math.min(retry++, 3)]);
  };
  void connect(); // 首次直连；事件循环在下方 heartbeat 之外用独立 interval
  const heartbeat = setInterval(async () => {
    try {
      await api('/api/v1/sync/presence', {
        method: 'POST',
        body: { device_id: deviceId(), device_name: deviceName(), platform: 'mobile', workspace_id: state.projectId || undefined },
      });
    } catch { /* ignore */ }
  }, 20000);
  syncStop = () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(heartbeat);
    controller?.abort();
    syncStop = null;
  };
}

async function onSyncEvent(evt) {
  const p = evt.payload || {};
  if (evt.type === 'connected' && evt.devices) {
    state.devices = evt.devices;
    state.online = evt.devices.filter((d) => d.online).length;
    if (state.projectId) void syncCatchUp(); // 首连/重连：增量补齐变更
    if (state.screen === 'project' || state.screen === 'projects') render();
    return;
  }
  if (evt.type === 'device.online' || evt.type === 'device.offline') {
    await refreshDevices();
    return;
  }
  if (evt.type === 'workspace.created' || evt.type === 'workspace.deleted') {
    await loadProjects();
    render();
    return;
  }
  if (p.workspace_id && state.projectId && p.workspace_id !== state.projectId) return;
  if (evt.type === 'file.updated') {
    if (state.screen === 'editor' && state.filePath === p.path) {
      const dirty = state.fileContent !== state.fileSaved;
      if (!dirty) {
        await openFile(p.path, { silent: true });
        toast(`${p.device_name || '其他设备'} 更新了 ${p.path}，已载入最新`);
      } else {
        state.conflict = { path: p.path, version: p.version };
        render();
      }
    }
    return;
  }
  if (['file.created', 'file.deleted', 'file.renamed', 'file.uploaded'].includes(evt.type)) {
    await refreshTree();
    if (evt.type === 'file.deleted' && state.filePath === p.path) {
      state.screen = 'project';
      state.filePath = null;
      render();
    }
    if (evt.type === 'file.renamed' && state.filePath === p.old_path) {
      state.filePath = p.path;
      render();
    }
  }
}

async function refreshDevices() {
  try {
    const list = await api('/api/v1/sync/devices');
    state.devices = list;
    state.online = list.filter((d) => d.online).length;
    if (state.screen === 'project' || state.screen === 'projects') render();
  } catch { /* ignore */ }
}

// ---------------- 数据加载 ----------------
async function loadWorkspaces() {
  state.workspaces = await api('/api/v1/workspaces');
}
async function loadProjects() {
  try {
    state.projects = await api('/api/v1/sync/projects');
  } catch {
    state.projects = [];
  }
  await loadWorkspaces();
}
async function loadProject(id, opts = {}) {
  const since = opts.incremental ? state.changeCursor : null;
  const [tree, changes, proj] = await Promise.all([
    api(`/api/v1/workspaces/${id}/files/tree`),
    api(`/api/v1/sync/projects/${id}/changes${since ? `?since=${encodeURIComponent(since)}` : ''}`),
    api(`/api/v1/workspaces/${id}`),
  ]);
  state.tree = tree.entries || [];
  const events = changes.events || [];
  if (opts.incremental && state.events.length) {
    // 增量合并（按 id 去重，保持倒序）
    const seen = new Set(state.events.map((e) => e.id));
    const fresh = events.filter((e) => !seen.has(e.id));
    state.events = [...fresh, ...state.events];
  } else {
    state.events = events;
  }
  if (events.length) state.changeCursor = events[0].created_at;
  state.project = proj;
}

/** 断线重连后补齐遗漏：增量拉取变更 + 刷新文件树（v0.0.6）。 */
async function syncCatchUp() {
  if (!state.projectId) return;
  try {
    await loadProject(state.projectId, { incremental: true });
    if (state.screen === 'project') render();
    if (state.screen === 'editor' && state.filePath) {
      await refreshCurrentFile();
    }
  } catch { /* ignore */ }
}

async function refreshCurrentFile() {
  if (!state.filePath || !state.projectId) return;
  try {
    const res = await api(`/api/v1/workspaces/${state.projectId}/files/content?path=${encodeURIComponent(state.filePath)}`);
    if (res.version && state.fileVersion && res.version !== state.fileVersion) {
      if (state.fileContent === state.fileSaved) {
        state.fileContent = res.content;
        state.fileSaved = res.content;
        state.fileVersion = res.version;
        state.conflict = null;
      } else {
        state.conflict = { path: state.filePath, version: res.version };
      }
      if (state.screen === 'editor') render();
    }
  } catch { /* ignore */ }
}
async function refreshTree() {
  if (!state.projectId) return;
  const tree = await api(`/api/v1/workspaces/${state.projectId}/files/tree`);
  state.tree = tree.entries || [];
  if (state.screen === 'project') render();
}

function flattenTree(nodes, prefix = '', out = []) {
  for (const n of nodes) {
    const p = prefix ? `${prefix}/${n.name}` : n.name;
    out.push({ path: p, name: n.name, is_dir: n.is_dir, size: n.size });
    if (n.is_dir && n.children) flattenTree(n.children, p, out);
  }
  return out;
}

// ---------------- 导航 ----------------
async function openProject(id) {
  state.projectId = id;
  state.screen = 'project';
  state.tab = 'files';
  state.dir = '';
  state.filePath = null;
  render();
  try {
    await loadProject(id);
    await refreshDevices();
  } catch (e) {
    toast(e.message, 'error');
  }
  startSync();
  render();
}

async function openFile(path, opts = {}) {
  try {
    const res = await api(`/api/v1/workspaces/${state.projectId}/files/content?path=${encodeURIComponent(path)}`);
    state.filePath = path;
    state.fileContent = res.content;
    state.fileSaved = res.content;
    state.fileVersion = res.version || null;
    state.conflict = null;
    state.terminalOut = '';
    state.screen = 'editor';
    render();
    if (!opts.silent) history.pushState({ mobile: 'editor' }, '');
  } catch (e) {
    toast(e.message, 'error');
  }
}

function goBack() {
  if (state.screen === 'editor') {
    state.screen = 'project';
    state.filePath = null;
    render();
  } else if (state.screen === 'project') {
    state.screen = 'projects';
    state.projectId = null;
    void loadProjects().then(render);
    startSync();
  }
}
window.addEventListener('popstate', () => {
  if (state.screen === 'editor' || state.screen === 'project') goBack();
});

// ---------------- 操作 ----------------
async function saveFile(force = false) {
  if (!state.filePath) return;
  if (state.fileContent === state.fileSaved && !force) return;
  state.busy = true;
  render();
  try {
    const res = await api(`/api/v1/workspaces/${state.projectId}/files/content`, {
      method: 'PUT',
      body: {
        path: state.filePath,
        content: state.fileContent,
        expected_version: force ? undefined : state.fileVersion || undefined,
      },
    });
    state.fileSaved = state.fileContent;
    state.fileVersion = res.version || state.fileVersion;
    state.conflict = null;
    toast('已保存并同步到其他设备', 'success');
  } catch (e) {
    if (e.status === 409) {
      state.conflict = { path: state.filePath, version: null };
      toast('文件已被其他设备修改，请选择"载入最新"或"覆盖保存"', 'error');
    } else {
      toast(e.message || '保存失败', 'error');
    }
  } finally {
    state.busy = false;
    render();
  }
}

async function reloadFile() {
  if (!state.filePath) return;
  await openFile(state.filePath, { silent: true });
  toast('已载入最新版本', 'success');
}

async function runFile() {
  if (!state.filePath) return;
  const name = state.filePath.split('/').pop().toLowerCase();
  let cmd;
  if (name.endsWith('.py')) cmd = `python "${state.filePath}"`;
  else if (name.endsWith('.js') || name.endsWith('.mjs')) cmd = `node "${state.filePath}"`;
  else if (name.endsWith('.c')) cmd = `gcc "${state.filePath}" -o main && ./main`;
  else if (name.endsWith('.sh')) cmd = `bash "${state.filePath}"`;
  else {
    toast('该文件类型暂不支持一键运行，可到网页端终端执行', 'error');
    return;
  }
  await saveFile();
  state.terminalOut = `$ ${cmd}\n`;
  render();
  try {
    const resp = await api(`/api/v1/workspaces/${state.projectId}/files/tree`); // 存在性校验（同时也会刷新）
    void resp;
    // 使用非流式终端消息通道：后端 terminal 为 WS，这里用一次性 fetch 探活替代（如果不可用则提示）
    const out = await runCommandOnce(cmd);
    state.terminalOut += out;
  } catch (e) {
    state.terminalOut += `\n[执行失败] ${e.message}\n`;
  }
  render();
}

/**
 * 终端为 WebSocket 协议（/ws/terminal/{id}）：手机端直接复用同一协议，
 * 这里做一次"执行一条命令 → 收集输出 → 退出"的封装。
 */
function runCommandOnce(command) {
  return new Promise((resolve, reject) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const base = API_BASE ? new URL(API_BASE).host : location.host;
    const sock = new WebSocket(`${proto}://${base}/ws/terminal/${state.projectId}?token=${encodeURIComponent(getToken())}`);
    let out = '';
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      try { sock.close(); } catch { /* ignore */ }
      fn(arg);
    };
    sock.onopen = () => {
      sock.send(JSON.stringify({ type: 'command', command }));
    };
    sock.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'output') {
          out += msg.data;
          state.terminalOut += msg.data;
          renderSoon();
        } else if (msg.type === 'exit') {
          out += `\n[退出码 ${msg.code}]\n`;
          state.terminalOut += `\n[退出码 ${msg.code}]\n`;
          finish(resolve, out);
        }
      } catch { /* ignore */ }
    };
    sock.onerror = () => finish(reject, new Error('终端连接失败'));
    sock.onclose = () => finish(resolve, out);
    setTimeout(() => finish(reject, new Error('执行超时（60s）')), 65000);
  });
}

let renderTimer;
function renderSoon() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    const el = $('.term-out');
    if (el) {
      el.textContent = state.terminalOut;
      el.scrollTop = el.scrollHeight;
    }
    if (state.screen === 'ai') {
      const sc = $('#ai-scroll', app);
      if (sc) {
        sc.innerHTML = state.aiMessages
          .map((m) => `<div class="ai-msg ${m.role}"><div class="ai-bubble">${esc(m.content)}</div></div>`)
          .join('');
        sc.scrollTop = sc.scrollHeight;
      }
    }
  }, 80);
}

async function createEntry(path, isDir) {
  try {
    await api(`/api/v1/workspaces/${state.projectId}/files/create`, {
      method: 'POST',
      body: { path, is_dir: isDir },
    });
    await refreshTree();
    toast(isDir ? '目录已创建' : '文件已创建', 'success');
    if (!isDir) await openFile(path);
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function deleteEntry(path) {
  try {
    await api(`/api/v1/workspaces/${state.projectId}/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
    if (state.filePath === path) {
      state.screen = 'project';
      state.filePath = null;
    }
    await refreshTree();
    toast('已删除', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function uploadFile(file) {
  const form = new FormData();
  form.append('files', file, file.name);
  form.append('dir', state.dir || '');
  try {
    const res = await api(`/api/v1/workspaces/${state.projectId}/files/upload`, { method: 'POST', form });
    await refreshTree();
    toast(`已上传 ${res.saved.length} 个文件`, 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function createWorkspace(name, template) {
  try {
    const ws = await api('/api/v1/workspaces', {
      method: 'POST',
      body: { name, template, mode: 'cloud' },
    });
    await loadProjects();
    await openProject(ws.id);
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------------- AI 对话（复用 /api/v1/ai/chat SSE；BYOK 由账号级共享缓存提供） ----------------
async function initAi() {
  try {
    const res = await api('/api/v1/sync/ai-settings');
    state.aiAvailable = Boolean(res.available);
    state.aiModel = res.model || '';
  } catch {
    state.aiAvailable = false;
  }
}

async function streamAiChat(text) {
  const conv = state.aiConvId || null;
  state.aiMessages.push({ id: `u-${Date.now()}`, role: 'user', content: text });
  const assistant = { id: `a-${Date.now()}`, role: 'assistant', content: '' };
  state.aiMessages.push(assistant);
  state.aiStreaming = true;
  const controller = new AbortController();
  state.aiStreamAbort = controller;
  render();
  try {
    const resp = await fetch(`${API_BASE}/api/v1/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getToken()}`,
        'X-Device-Id': deviceId(),
      },
      body: JSON.stringify({
        workspace_id: state.projectId,
        message: text,
        conversation_id: conv,
        context_path: state.filePath || undefined,
        context_content: state.filePath && state.fileContent ? state.fileContent.slice(0, 8000) : undefined,
      }),
      signal: controller.signal,
    });
    if (resp.status === 401) throw new Error('登录已过期');
    if (!resp.ok || !resp.body) throw new Error(`请求失败（${resp.status}）`);
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop() || '';
      for (const part of parts) {
        const data = part.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
        if (!data) continue;
        let evt;
        try { evt = JSON.parse(data); } catch { continue; }
        if (evt.type === 'meta' && evt.conversation_id) state.aiConvId = evt.conversation_id;
        if (evt.type === 'delta') {
          assistant.content += evt.text || '';
          state.aiMessages = state.aiMessages.map((m) => (m.id === assistant.id ? assistant : m));
          renderSoon();
        }
        if (evt.type === 'error') {
          assistant.content += (assistant.content ? '\n\n' : '') + `> ⚠️ ${evt.message}`;
          state.aiMessages = state.aiMessages.map((m) => (m.id === assistant.id ? assistant : m));
        }
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      assistant.content += (assistant.content ? '\n\n' : '') + '（已停止生成）';
    } else {
      assistant.content += (assistant.content ? '\n\n' : '') + `> ⚠️ ${e.message || '发送失败'}`;
    }
  } finally {
    state.aiStreaming = false;
    state.aiStreamAbort = null;
    state.aiMessages = state.aiMessages.map((m) => (m.id === assistant.id ? assistant : m));
    render();
  }
}

// ---------------- 视图 ----------------
function timeAgo(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = Math.max(0, Date.now() - d.getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function viewAuth() {
  const mode = state.authMode;
  app.innerHTML = `
    <div class="auth">
      <div class="splash-mark" style="margin-bottom:16px">CC</div>
      <h1>CloudCode 手机端</h1>
      <p class="sub">登录同一账号，实时接续电脑上的项目</p>
      <div class="auth-tabs">
        <button class="auth-tab ${mode === 'login' ? 'on' : ''}" data-auth="login">登录</button>
        <button class="auth-tab ${mode === 'register' ? 'on' : ''}" data-auth="register">注册</button>
      </div>
      ${mode === 'register' ? '<div class="field"><label>昵称</label><input class="input" id="f-name" placeholder="你的名字" autocomplete="nickname" /></div>' : ''}
      <div class="field"><label>邮箱</label><input class="input" id="f-email" type="email" placeholder="you@example.com" autocomplete="username" /></div>
      <div class="field"><label>密码</label><input class="input" id="f-pass" type="password" placeholder="至少 6 位" autocomplete="current-password" /></div>
      <div id="auth-err" class="error-text"></div>
      <button class="btn block" id="auth-submit" style="margin-top:8px">${mode === 'login' ? '登录' : '注册并登录'}</button>
      <button class="link-btn" id="auth-demo" style="align-self:center;margin-top:6px">使用演示账号登录</button>
    </div>`;
  $('[data-auth="login"]', app).onclick = () => { state.authMode = 'login'; render(); };
  $('[data-auth="register"]', app).onclick = () => { state.authMode = 'register'; render(); };
  $('#auth-demo', app).onclick = () => { $('#f-email').value = 'demo@cloudcode.dev'; $('#f-pass').value = 'cloudcode123'; };
  $('#auth-submit', app).onclick = async () => {
    const email = $('#f-email').value.trim();
    const password = $('#f-pass').value;
    const name = ($('#f-name')?.value || '').trim();
    const errEl = $('#auth-err');
    errEl.textContent = '';
    if (!email || !password) { errEl.textContent = '请填写邮箱与密码'; return; }
    try {
      const res = await api(mode === 'login' ? '/api/v1/auth/login' : '/api/v1/auth/register', {
        method: 'POST',
        body: mode === 'login' ? { email, password } : { email, password, name },
      });
      setToken(res.token);
      state.user = res.user;
      state.screen = 'projects';
      await loadProjects();
      startSync();
      render();
    } catch (e) {
      errEl.textContent = e.message || '登录失败';
    }
  };
}

function viewProjects() {
  const cards = state.projects.length
    ? state.projects
        .map((p) => {
          const ws = state.workspaces.find((w) => w.id === p.id);
          return `
        <div class="card" data-open="${esc(p.id)}">
          <div class="row">
            <div class="grow"><h3>${esc(p.name)}</h3></div>
            ${p.online_devices > 0 ? `<span class="badge online">● ${p.online_devices} 端在线</span>` : ''}
          </div>
          <div class="meta">
            <span>${esc(ws?.template || p.template || 'blank')}</span>
            <span>${p.files} 文件</span>
            <span>${p.event_count} 条变更</span>
            <span>${timeAgo(p.updated_at)}</span>
          </div>
          ${p.latest_event ? `<div class="latest">最近：${esc(p.latest_event.summary)}</div>` : ''}
        </div>`;
        })
        .join('')
    : '<div class="empty">还没有项目<br/>点击右下角 + 新建，或在电脑端创建后自动同步过来</div>';

  const devices = state.devices
    .filter((d) => d.online)
    .map((d) => `<span class="pill">${esc(d.device_name)}${d.device_id === deviceId() ? '（本机）' : ''}</span>`)
    .join('');

  app.innerHTML = `
    <div class="page">
      <div class="topbar">
        <div class="splash-mark" style="width:30px;height:30px;border-radius:9px;font-size:12px">CC</div>
        <h2>${esc(state.user?.name || '我的项目')}</h2>
        <span class="badge ${state.online ? 'online' : ''}">● ${state.online} 端在线</span>
        <button class="icon-btn" id="logout" title="退出">⎋</button>
      </div>
      <div class="sync-strip">同账号多端同步中 · 电脑上的改动会实时出现在这里</div>
      <div class="content">
        ${devices ? `<div class="pill-row" style="padding:0 0 10px">${devices}</div>` : ''}
        ${cards}
      </div>
      <button class="fab" id="new-project" title="新建项目">＋</button>
    </div>`;

  $('.content', app).addEventListener('click', (e) => {
    const el = e.target.closest('[data-open]');
    if (el) void openProject(el.dataset.open);
  });
  $('#logout', app).onclick = () => {
    setToken('');
    state.user = null;
    state.screen = 'auth';
    syncStop?.();
    render();
  };
  $('#new-project', app).onclick = () => {
    state.sheet = 'new-project';
    renderSheet();
  };
}

function viewProject() {
  const flat = flattenTree(state.tree);
  const inDir = flat.filter((f) => {
    const parent = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    return parent === state.dir;
  });
  const filesHtml = inDir.length
    ? inDir
        .map(
          (f) => `
      <div class="list-item" data-${f.is_dir ? 'dir' : 'file'}="${esc(f.path)}">
        <span class="ico">${f.is_dir ? '📁' : '📄'}</span>
        <span class="name">${esc(f.name)}</span>
        <span class="size">${f.is_dir ? '' : `${f.size} B`}</span>
        ${!f.is_dir ? `<button class="icon-btn" data-del="${esc(f.path)}" title="删除">🗑</button>` : ''}
      </div>`,
        )
        .join('')
    : '<div class="empty">这个目录是空的</div>';

  const eventsHtml = state.events.length
    ? state.events
        .map(
          (e) => `
      <div class="event">
        <span class="dot"></span>
        <div class="body">
          <b>${esc(e.summary)}</b>
          <span>${timeAgo(e.created_at)}${e.device_name ? ` · ${esc(e.device_name)}` : ''}</span>
        </div>
      </div>`,
        )
        .join('')
    : '<div class="empty">暂无变更记录</div>';

  const devicesHtml = state.devices.length
    ? state.devices
        .map(
          (d) => `
      <div class="list-item">
        <span class="ico">${d.platform === 'mobile' ? '📱' : d.platform === 'desktop' ? '💻' : '🖥'}</span>
        <span class="name">${esc(d.device_name)}${d.device_id === deviceId() ? '（本机）' : ''}</span>
        <span class="badge ${d.online ? 'online' : 'warn'}">${d.online ? '在线' : '离线'}</span>
      </div>`,
        )
        .join('')
    : '<div class="empty">暂无其他设备</div>';

  const dirCrumb = state.dir ? `<button class="link-btn" id="up-dir">← 返回上级</button>` : '';

  app.innerHTML = `
    <div class="page">
      <div class="topbar">
        <button class="icon-btn" id="back" title="返回">←</button>
        <h2>${esc(state.project?.name || '项目')}</h2>
        <span class="badge ${state.online ? 'online' : ''}">● ${state.online} 端</span>
        <button class="icon-btn" id="refresh" title="刷新">⟳</button>
      </div>
      <div class="sync-strip">项目记录实时同步 · 其他设备的修改会自动刷新</div>
      <div class="pill-row">
        <button class="pill ${state.tab === 'files' ? 'on' : ''}" data-tab="files">文件</button>
        <button class="pill ${state.tab === 'changes' ? 'on' : ''}" data-tab="changes">变更记录 ${state.events.length}</button>
        <button class="pill ${state.tab === 'devices' ? 'on' : ''}" data-tab="devices">设备 ${state.devices.filter((d) => d.online).length}</button>
      </div>
      <div class="content">
        ${state.tab === 'files' ? `${dirCrumb}<div>${filesHtml}</div>` : ''}
        ${state.tab === 'changes' ? eventsHtml : ''}
        ${state.tab === 'devices' ? devicesHtml : ''}
      </div>
      ${state.tab === 'files' ? `
      <div class="term-input-row">
        <button class="btn soft xs" id="ai-open">🤖 AI</button>
        <button class="btn soft xs" id="new-file">＋ 文件</button>
        <button class="btn soft xs" id="new-dir">＋ 目录</button>
        <button class="btn soft xs" id="upload-btn">上传</button>
      </div>` : ''}
    </div>
    <input type="file" id="file-input" style="display:none" multiple />`;

  $('#back', app).onclick = goBack;
  $('#refresh', app).onclick = async () => {
    await loadProject(state.projectId);
    await refreshDevices();
    render();
    toast('已刷新', 'success');
  };
  app.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { state.tab = b.dataset.tab; render(); }));
  $('#up-dir', app)?.addEventListener('click', () => {
    state.dir = state.dir.includes('/') ? state.dir.slice(0, state.dir.lastIndexOf('/')) : '';
    render();
  });
  app.querySelectorAll('[data-file]').forEach((el) => (el.onclick = (e) => {
    if (e.target.closest('[data-del]')) return;
    void openFile(el.dataset.file);
  }));
  app.querySelectorAll('[data-dir]').forEach((el) => (el.onclick = () => { state.dir = el.dataset.dir; render(); }));
  app.querySelectorAll('[data-del]').forEach((el) => (el.onclick = (e) => {
    e.stopPropagation();
    state.sheet = { kind: 'delete', path: el.dataset.del };
    renderSheet();
  }));
  $('#new-file', app)?.addEventListener('click', () => { state.sheet = { kind: 'new', isDir: false }; renderSheet(); });
  $('#ai-open', app)?.addEventListener('click', () => { void openAi(); });
  $('#new-dir', app)?.addEventListener('click', () => { state.sheet = { kind: 'new', isDir: true }; renderSheet(); });
  $('#upload-btn', app)?.addEventListener('click', () => $('#file-input').click());
  $('#file-input', app)?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) await uploadFile(f);
  });
}

function viewEditor() {
  const dirty = state.fileContent !== state.fileSaved;
  app.innerHTML = `
    <div class="page">
      <div class="topbar">
        <button class="icon-btn" id="back" title="返回">←</button>
        <h2>${esc(state.filePath?.split('/').pop() || '')}</h2>
        ${dirty ? '<span class="badge warn">未保存</span>' : '<span class="badge online">已同步</span>'}
      </div>
      <div class="editor-wrap">
        <div class="editor-toolbar">
          <span class="path" title="${esc(state.filePath)}">${esc(state.filePath)}</span>
          <button class="btn xs ${dirty ? '' : 'ghost'}" id="save" ${dirty ? '' : 'disabled'}>保存</button>
          <button class="btn xs soft" id="run">▶ 运行</button>
          <button class="btn xs ghost" id="ai-open-file">🤖</button>
        </div>
        ${state.conflict ? `
        <div class="sync-strip" style="background:rgba(227,179,65,.12);color:#f2d99a;flex-wrap:wrap">
          ⚠ 其他设备已修改此文件
          <button class="btn xs ghost" id="reload-file">载入最新</button>
          <button class="btn xs soft" id="force-save">覆盖保存</button>
        </div>` : ''}
        <textarea class="code" id="code" spellcheck="false" autocomplete="off" autocapitalize="off">${esc(state.fileContent)}</textarea>
        <div class="term-out" id="term">${esc(state.terminalOut)}</div>
      </div>
    </div>`;

  $('#back', app).onclick = goBack;
  $('#code', app).addEventListener('input', (e) => {
    state.fileContent = e.target.value;
    const saveBtn = $('#save', app);
    const dirty2 = state.fileContent !== state.fileSaved;
    saveBtn.disabled = !dirty2;
    saveBtn.className = `btn xs ${dirty2 ? '' : 'ghost'}`;
  });
  $('#save', app).onclick = () => void saveFile();
  $('#run', app).onclick = () => void runFile();
  $('#ai-open-file', app)?.addEventListener('click', () => { void openAi(); });
  $('#reload-file', app)?.addEventListener('click', () => void reloadFile());
  $('#force-save', app)?.addEventListener('click', () => void saveFile(true));
}

function viewAi() {
  const canUse = state.aiAvailable;
  const msgs = state.aiMessages.length
    ? state.aiMessages
        .map(
          (m) => `<div class="ai-msg ${m.role}"><div class="ai-bubble">${esc(m.content)}</div></div>`,
        )
        .join('')
    : `<div class="empty">${canUse ? '向 AI 提问当前项目：解释代码、找 Bug、给出修改建议…' : 'AI 尚未配置：请在电脑/网页端「AI 设置」填写模型 Key（同账号手机端自动复用）'}</div>`;
  return `
    <div class="page">
      <div class="topbar">
        <button class="icon-btn" id="ai-back" title="返回">←</button>
        <h2>AI 副驾驶</h2>
        <span class="badge ${canUse ? 'online' : 'warn'}">${canUse ? `● ${esc(state.aiModel || '已配置')}` : '未配置 Key'}</span>
        <button class="icon-btn" id="ai-new" title="新对话">＋</button>
      </div>
      <div class="content" id="ai-scroll" style="flex:1">${msgs}</div>
      <div class="term-input-row">
        <input class="input" id="ai-input" placeholder="${canUse ? '问 AI：解释当前文件…' : '请先在网页端配置模型 API Key'}" ${canUse && !state.aiStreaming ? '' : 'disabled'} />
        <button class="btn ${state.aiStreaming ? 'danger' : ''}" id="ai-stop" style="${state.aiStreaming ? '' : 'display:none'}">停止</button>
        <button class="btn" id="ai-send" style="${state.aiStreaming ? 'display:none' : ''}" ${canUse ? '' : 'disabled'}>发送</button>
      </div>
    </div>`;
}

function viewBoot() {
  app.innerHTML = `<div class="splash"><div class="splash-mark">CC</div><p>正在连接 CloudCode…</p></div>`;
}

function render() {
  if (state.sheet) { renderSheet(); return; }
  if (state.screen === 'ai') {
    // 保存输入框内容
    const el = $('.sheet-mask');
    if (el) el.remove();
    viewAi();
    bindAiView();
    const sc = $('#ai-scroll', app);
    if (sc) sc.scrollTop = sc.scrollHeight;
    const inp = $('#ai-input', app);
    if (inp && document.activeElement !== inp) inp.focus();
    return;
  }
  if (state.screen === 'boot') return viewBoot();
  if (state.screen === 'auth') return viewAuth();
  if (state.screen === 'projects') return viewProjects();
  if (state.screen === 'project') return viewProject();
  if (state.screen === 'editor') return viewEditor();
  if (state.screen === 'ai') return viewAi();
}

function renderSheet() {
  const sheet = state.sheet;
  if (!sheet) return;
  const mask = document.createElement('div');
  mask.className = 'sheet-mask';
  const isNew = sheet.kind === 'new';
  const isDelete = sheet.kind === 'delete' || sheet.kind === 'delete-project';
  mask.innerHTML = `
    <div class="sheet">
      ${isNew ? `<h3>${sheet.isDir ? '新建目录' : '新建文件'}</h3>
        <input class="input" id="sheet-input" placeholder="${sheet.isDir ? '例如：utils' : '例如：utils/helper.py'}" autofocus />
        <div class="actions"><button class="btn ghost" data-cancel>取消</button><button class="btn" data-ok>创建</button></div>` : ''}
      ${sheet.kind === 'delete' ? `<h3>删除文件</h3>
        <p class="sub" style="color:var(--text-1)">确定删除 <b>${esc(sheet.path)}</b> 吗？此操作会同步到所有设备。</p>
        <div class="actions"><button class="btn ghost" data-cancel>取消</button><button class="btn danger" data-ok>删除</button></div>` : ''}
      ${sheet.kind === 'new-project' ? `<h3>新建项目</h3>
        <input class="input" id="sheet-input" placeholder="项目名称" autofocus />
        <div class="actions" style="margin-top:10px">
          ${['python', 'blank', 'c', 'web'].map((t) => `<button class="btn ghost" data-tpl="${t}">${t}</button>`).join('')}
        </div>
        <div class="actions"><button class="btn ghost" data-cancel>取消</button><button class="btn" data-ok>创建</button></div>` : ''}
      ${sheet.kind === 'rename' ? `<h3>重命名</h3>
        <input class="input" id="sheet-input" value="${esc(sheet.name)}" autofocus />
        <div class="actions"><button class="btn ghost" data-cancel>取消</button><button class="btn" data-ok>保存</button></div>` : ''}
    </div>`;
  mask.onclick = (e) => {
    if (e.target === mask || e.target.closest('[data-cancel]')) {
      state.sheet = null;
      render();
    }
  };
  const ok = mask.querySelector('[data-ok]');
  if (ok) {
    ok.onclick = async () => {
      const val = sheet.kind === 'new' ? mask.querySelector('#sheet-input')?.value.trim() : '';
      state.sheet = null;
      if (sheet.kind === 'new') {
        const full = state.dir ? `${state.dir}/${val}` : val;
        if (val) await createEntry(full, sheet.isDir);
      } else if (sheet.kind === 'delete') {
        await deleteEntry(sheet.path);
      } else if (sheet.kind === 'new-project') {
        const name = mask.querySelector('#sheet-input')?.value.trim();
        const tpl = sheet.template || 'python';
        if (name) await createWorkspace(name, tpl);
      }
      render();
    };
  }
  if (sheet.kind === 'new-project') {
    mask.querySelectorAll('[data-tpl]').forEach((b) => (b.onclick = () => {
      sheet.template = b.dataset.tpl;
      mask.querySelectorAll('[data-tpl]').forEach((x) => x.classList.add('ghost'));
      b.classList.remove('ghost');
    }));
  }
  app.appendChild(mask);
  mask.querySelector('#sheet-input')?.focus();
}

async function openAi() {
  await initAi();
  // 加载最近一次会话历史（同账号跨端共享对话记录）
  if (!state.aiMessages.length) {
    try {
      const convs = await api(`/api/v1/ai/conversations?workspace_id=${encodeURIComponent(state.projectId)}`);
      if (convs.length) {
        state.aiConvId = convs[0].id;
        const msgs = await api(`/api/v1/ai/conversations/${convs[0].id}/messages`);
        state.aiMessages = msgs.map((m) => ({ id: m.id, role: m.role, content: m.content }));
      }
    } catch { /* ignore */ }
  }
  state.screen = 'ai';
  render();
}

function stopAi() {
  if (state.aiStreamAbort) {
    try { state.aiStreamAbort.abort(); } catch { /* ignore */ }
  }
}

function bindAiView() {
  const back = $('#ai-back', app);
  if (back) back.onclick = () => { state.screen = state.filePath ? 'editor' : 'project'; render(); };
  const nw = $('#ai-new', app);
  if (nw) nw.onclick = () => { state.aiMessages = []; state.aiConvId = null; render(); };
  const input = $('#ai-input', app);
  const send = $('#ai-send', app);
  const stopBtn = $('#ai-stop', app);
  if (stopBtn) stopBtn.onclick = () => stopAi();
  const submit = () => {
    const text = (input?.value || '').trim();
    if (!text || state.aiStreaming) return;
    void streamAiChat(text);
  };
  if (send) send.onclick = submit;
  if (input) {
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
    };
  }
}

// ---------------- 启动 ----------------
async function boot() {
  viewBoot();
  if (!getToken()) {
    state.screen = 'auth';
    render();
    return;
  }
  try {
    state.user = await api('/api/v1/auth/me');
    state.screen = 'projects';
    await loadProjects();
    startSync();
    render();
  } catch {
    setToken('');
    state.screen = 'auth';
    render();
  }
}

boot();

// 跨端回传：与桌面端共享同一套 token 键（Web/桌面用 cloudcode_token）
window.addEventListener('storage', (e) => {
  if (e.key === TOKEN_KEY && !e.newValue) boot();
});
