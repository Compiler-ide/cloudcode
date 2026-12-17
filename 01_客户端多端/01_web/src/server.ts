// 服务器地址解析（v0.0.6 桌面端）：浏览器按同源；Tauri 桌面壳按本地保存的服务器地址。
//
// 背景：桌面端打包的是同一份 01_web/dist，页面 origin 是 tauri.localhost，
// 相对路径 /api/* 不会到达后端；因此桌面壳内需要显式配置云端/局域网服务器地址。
const SERVER_KEY = 'cloudcode_server_url';

export function isDesktopShell(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

export function getServerBase(): string {
  try {
    return (localStorage.getItem(SERVER_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setServerBase(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem(SERVER_KEY, clean);
  else localStorage.removeItem(SERVER_KEY);
}

export function normalizeServerBase(url: string): string {
  const raw = url.trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  return `http://${raw}`;
}

/** 把同源相对路径转成带服务器基址的绝对地址（浏览器端返回原路径）。 */
export function apiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  const base = isDesktopShell() ? getServerBase() : '';
  return base ? `${base}${path}` : path;
}

/** 把 /ws/... 转成 ws(s):// 地址（浏览器按 location，桌面端按服务器基址）。 */
export function wsUrl(path: string): string {
  const base = isDesktopShell() ? getServerBase() : '';
  if (base) {
    try {
      const u = new URL(base);
      const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${u.host}${path}`;
    } catch {
      /* fall through to location */
    }
  }
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}${path}`;
}
