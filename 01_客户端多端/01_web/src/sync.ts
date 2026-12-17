// 账号级多端同步客户端（v0.0.5）：SSE 订阅 + 断线重连 + 心跳
import { getToken } from './api';
import { getDeviceId, getDeviceName, detectPlatform } from './device';
import { apiUrl } from './server';

export type SyncEvent = {
  type: string;
  seq?: number;
  ts?: number;
  origin?: string;
  payload?: Record<string, unknown>;
  devices?: SyncDevice[];
  device_id?: string;
  user_id?: string;
  latest_seq?: number;
  instance?: string;
  resumed_count?: number;
};

export type SyncDevice = {
  device_id: string;
  device_name: string;
  platform: string;
  online: boolean;
  workspace_id?: string | null;
  file?: string | null;
  last_seen?: number;
};

export type SyncListener = (evt: SyncEvent) => void;
export type DevicesListener = (devices: SyncDevice[], online: number) => void;

type Options = {
  workspaceId?: string | null;
  onEvent: SyncListener;
  onDevices?: DevicesListener;
  onStatus?: (status: 'connected' | 'reconnecting' | 'offline') => void;
  /** 断线重连成功（非首次连接）时触发：用于增量补齐遗漏事件（v0.0.6） */
  onReconnected?: () => void;
};

/**
 * 建一条 SSE 长连接（fetch + ReadableStream，支持 Authorization 头）。
 * 断线后指数退避重连（1s→2s→5s→10s 上限）；页面隐藏时不主动断开。
 */
export function startSync(options: Options): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let retry = 0;
  let retryTimer: number | undefined;
  let heartbeatTimer: number | undefined;
  // 断线续传游标（v0.0.7）：记录已处理的最大 seq，重连时回传 last_event_id
  let lastSeq = 0;
  let serverInstance = '';

  const deviceId = getDeviceId();
  const deviceName = getDeviceName();
  const platform = detectPlatform();

  const ping = () => {
    if (stopped) return;
    void fetch(apiUrl('/api/v1/sync/presence'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getToken() || ''}`,
      },
      body: JSON.stringify({
        device_id: deviceId,
        device_name: deviceName,
        platform,
        workspace_id: options.workspaceId || undefined,
      }),
    }).catch(() => undefined);
  };

  const connect = async () => {
    if (stopped) return;
    controller = new AbortController();
    const params = new URLSearchParams({
      device_id: deviceId,
      device_name: deviceName,
      platform,
    });
    if (options.workspaceId) params.set('workspace_id', options.workspaceId);
    if (lastSeq > 0) params.set('last_event_id', String(lastSeq));
    try {
      const resp = await fetch(apiUrl(`/api/v1/sync/stream?${params.toString()}`), {
        headers: { Authorization: `Bearer ${getToken() || ''}` },
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) throw new Error(`sync http ${resp.status}`);
      const wasRetry = retry > 0;
      options.onStatus?.('connected');
      retry = 0;
      if (wasRetry) options.onReconnected?.();
      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';
        for (const part of parts) {
          const data = part
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('');
          if (!data) continue;
          try {
            const evt = JSON.parse(data) as SyncEvent;
            if (evt.type === 'connected') {
              // 服务端实例变化（重启，seq 归零）时重置游标，避免新事件被误判为旧事件
              if (evt.instance && serverInstance && evt.instance !== serverInstance) lastSeq = 0;
              if (evt.instance) serverInstance = evt.instance;
              if (typeof evt.latest_seq === 'number' && evt.latest_seq < lastSeq) lastSeq = 0;
              if (evt.devices) options.onDevices?.(evt.devices, evt.devices.length);
            }
            if (typeof evt.seq === 'number') {
              // 断线续传会补发遗漏事件；重放与实时队列重叠时按 seq 去重
              if (evt.seq <= lastSeq) continue;
              lastSeq = evt.seq;
            }
            if (evt.type === 'device.online' || evt.type === 'device.offline') {
              void refreshDevices();
            }
            options.onEvent(evt);
          } catch {
            /* skip malformed */
          }
        }
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
    }
    if (stopped) return;
    options.onStatus?.('reconnecting');
    const delay = [1000, 2000, 5000, 10000][Math.min(retry, 3)];
    retry += 1;
    retryTimer = window.setTimeout(() => void connect(), delay);
  };

  const refreshDevices = async () => {
    try {
      const resp = await fetch(apiUrl('/api/v1/sync/devices'), {
        headers: { Authorization: `Bearer ${getToken() || ''}` },
      });
      if (!resp.ok) return;
      const list = (await resp.json()) as SyncDevice[];
      options.onDevices?.(list, list.filter((d) => d.online).length);
    } catch {
      /* ignore */
    }
  };

  ping();
  heartbeatTimer = window.setInterval(ping, 20000);
  void connect();

  return () => {
    stopped = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    if (heartbeatTimer) window.clearInterval(heartbeatTimer);
    controller?.abort();
    options.onStatus?.('offline');
  };
}
