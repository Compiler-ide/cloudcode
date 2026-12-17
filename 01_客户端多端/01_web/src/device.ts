// 设备身份与平台识别（v0.0.5）
const DEVICE_ID_KEY = 'cloudcode_device_id';

export type Platform = 'web' | 'desktop' | 'mobile';

export function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
        : `d${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

export function detectPlatform(): Platform {
  try {
    if ((window as unknown as { __TAURI__?: unknown }).__TAURI__) return 'desktop';
  } catch {
    /* ignore */
  }
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua)) return 'mobile';
  return 'web';
}

export function defaultDeviceName(): string {
  const platform = detectPlatform();
  const ua = navigator.userAgent || '';
  if (platform === 'mobile') {
    return /iPhone|iPad|iPod/i.test(ua) ? 'iPhone' : /HarmonyOS/i.test(ua) ? '鸿蒙手机' : 'Android 手机';
  }
  if (platform === 'desktop') return '桌面客户端';
  if (/Macintosh/i.test(ua)) return 'Mac 浏览器';
  if (/Windows/i.test(ua)) return 'Windows 浏览器';
  return '浏览器';
}

export function getDeviceName(): string {
  const saved = localStorage.getItem('cloudcode_device_name');
  return (saved || '').trim() || defaultDeviceName();
}

export function setDeviceName(name: string): void {
  localStorage.setItem('cloudcode_device_name', name.trim().slice(0, 40));
}
