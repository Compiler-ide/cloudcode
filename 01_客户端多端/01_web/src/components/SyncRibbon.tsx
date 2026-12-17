import { Laptop, RefreshCw, Smartphone, Wifi, WifiOff } from 'lucide-react';
import type { SyncDevice } from '../types';
import { getDeviceId } from '../device';

type Props = {
  devices: SyncDevice[];
  status: 'connected' | 'reconnecting' | 'offline';
  remoteUpdate: { path: string; device: string; version?: string } | null;
  conflict: { path: string; currentVersion?: string } | null;
  onReloadRemote: () => void;
  onForceSave: () => void;
  onDismissConflict: () => void;
};

function deviceIcon(platform: string) {
  if (platform === 'mobile') return <Smartphone size={12} />;
  return <Laptop size={12} />;
}

function platformLabel(platform: string): string {
  if (platform === 'mobile') return '手机';
  if (platform === 'desktop') return '桌面端';
  return '浏览器';
}

export default function SyncRibbon({
  devices,
  status,
  remoteUpdate,
  conflict,
  onReloadRemote,
  onForceSave,
  onDismissConflict,
}: Props) {
  const me = getDeviceId();
  const online = devices.filter((d) => d.online);
  if (!online.length && !remoteUpdate && !conflict) return null;

  return (
    <div className="sync-ribbon">
      <span className={`sync-dot ${status}`} title={`同步通道：${status}`}>
        {status === 'connected' ? <Wifi size={11} /> : <WifiOff size={11} />}
      </span>
      <span className="sync-label">
        <b>{online.length}</b> 台设备在线
      </span>
      <span className="sync-devices">
        {online.slice(0, 4).map((d) => (
          <span
            key={d.device_id}
            className={`sync-device ${d.device_id === me ? 'me' : ''}`}
            title={`${platformLabel(d.platform)}${d.device_id === me ? '（本机）' : ''}${d.workspace_id ? ` · ${d.workspace_id.slice(0, 6)}` : ''}`}
          >
            {deviceIcon(d.platform)}
            <span className="ellipsis">{d.device_name}</span>
            {d.device_id === me && <i className="me-tag">本机</i>}
          </span>
        ))}
        {online.length > 4 && <span className="sync-more">+{online.length - 4}</span>}
      </span>

      {conflict && (
        <div className="sync-banner conflict">
          <span>
            <b>{conflict.path}</b> 已被其他设备修改，你的未保存内容基于旧版本
          </span>
          <button type="button" className="btn btn-ghost btn-xs" onClick={onDismissConflict}>
            暂不处理
          </button>
          <button type="button" className="btn btn-soft btn-xs" onClick={onReloadRemote}>
            <RefreshCw size={12} /> 载入最新
          </button>
          <button type="button" className="btn btn-primary btn-xs" onClick={onForceSave}>
            覆盖保存
          </button>
        </div>
      )}

      {!conflict && remoteUpdate && (
        <div className="sync-banner">
          <span>
            <b>{remoteUpdate.device || '其他设备'}</b> 刚更新了 <b>{remoteUpdate.path}</b>
          </span>
          <button type="button" className="btn btn-ghost btn-xs" onClick={onDismissConflict}>
            知道了
          </button>
          <button type="button" className="btn btn-soft btn-xs" onClick={onReloadRemote}>
            <RefreshCw size={12} /> 载入最新
          </button>
        </div>
      )}
    </div>
  );
}
