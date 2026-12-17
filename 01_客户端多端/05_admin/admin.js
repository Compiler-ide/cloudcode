/* CloudCode 管理后台（v0.0.6 最小实现）：登录 → 统计卡片 + 最近项目事件。
 * 复用同一套后端 API（/api/v1/admin/stats、/api/v1/auth/*）；零依赖。 */
(function () {
  const TOKEN_KEY = 'cloudcode_admin_token';
  const app = document.getElementById('app');
  const envEl = document.getElementById('env');
  const logoutBtn = document.getElementById('logout');

  const api = async (path, opts) => {
    const headers = { ...(opts?.headers || {}) };
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) headers.Authorization = 'Bearer ' + token;
    if (opts?.body) headers['Content-Type'] = 'application/json';
    const resp = await fetch(path, { ...(opts || {}), headers });
    if (resp.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      renderLogin();
      throw new Error('登录已过期');
    }
    if (!resp.ok) {
      let detail = '请求失败（' + resp.status + '）';
      try {
        const data = await resp.json();
        detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail || data);
      } catch (e) { /* ignore */ }
      throw new Error(detail);
    }
    return resp.json();
  };

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmt = (iso) => (iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '');

  function renderLogin() {
    logoutBtn.style.display = 'none';
    app.innerHTML = `
      <div class="login">
        <h2>管理员登录</h2>
        <p>使用 CloudCode 账号登录后查看运营统计（需服务端配置 ADMIN_EMAILS 才允许访问）。</p>
        <div class="err" id="err"></div>
        <input id="email" type="email" placeholder="邮箱" autocomplete="username" />
        <input id="password" type="password" placeholder="密码" autocomplete="current-password" />
        <button class="block" id="go">登录</button>
      </div>`;
    document.getElementById('go').onclick = async () => {
      const err = document.getElementById('err');
      err.textContent = '';
      const email = document.getElementById('email').value.trim();
      const password = document.getElementById('password').value;
      if (!email || !password) { err.textContent = '请填写邮箱与密码'; return; }
      try {
        const res = await api('/api/v1/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
        localStorage.setItem(TOKEN_KEY, res.token);
        await renderDashboard();
      } catch (e) { err.textContent = e.message || '登录失败'; }
    };
  }

  async function loadStats() {
    try {
      return await api('/api/v1/admin/stats');
    } catch (e) {
      if (String(e.message || '').includes('登录已过期')) return null;
      throw e;
    }
  }

  async function renderDashboard() {
    logoutBtn.style.display = '';
    const [status, stats] = await Promise.all([api('/api/v1/system/status'), loadStats()]);
    if (!stats) return;
    envEl.textContent = 'v' + (status.version || '') + ' · ' + (status.env || 'local');
    const cards = [
      ['用户', stats.users],
      ['工作区', stats.workspaces],
      ['文件', stats.files],
      ['AI 对话', stats.conversations],
      ['项目事件', stats.project_events],
      ['在线设备', stats.online_devices],
    ]
      .map((c) => `<div class="card"><div class="num">${c[1]}</div><div class="lbl">${c[0]}</div></div>`)
      .join('');
    const rows = (stats.recent_events || [])
      .map(
        (e) => `<tr>
          <td><span class="tag">${esc(e.type)}</span></td>
          <td>${esc(e.summary)}</td>
          <td class="muted">${esc(e.path || '')}</td>
          <td class="muted">${esc(e.device_name || '')}</td>
          <td class="muted">${fmt(e.created_at)}</td>
        </tr>`,
      )
      .join('');
    app.innerHTML = `
      <main>
        <div class="row" style="margin-bottom:14px">
          <div class="flex1"></div>
          <button class="ghost" id="refresh">刷新</button>
        </div>
        <div class="cards">${cards}</div>
        <div class="panel">
          <h3>最近项目事件</h3>
          ${rows ? `<table><thead><tr><th>类型</th><th>摘要</th><th>路径</th><th>设备</th><th>时间</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="muted">暂无事件</div>'}
        </div>
      </main>`;
    document.getElementById('refresh').onclick = () => void renderDashboard();
  }

  logoutBtn.onclick = () => {
    localStorage.removeItem(TOKEN_KEY);
    renderLogin();
  };

  if (localStorage.getItem(TOKEN_KEY)) {
    renderDashboard().catch(() => renderLogin());
  } else {
    renderLogin();
  }
})();
