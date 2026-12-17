import { useCallback, useEffect, useState } from 'react';
import { Clock, FileClock, RotateCcw, X } from 'lucide-react';
import { diffFileSnapshot, listFileHistory, restoreFileSnapshot, type FileSnapshot } from '../api';

type Props = {
  workspaceId: string;
  path: string | null;
  onClose: () => void;
  onRestored: (path: string) => void;
  pushToast: (text: string, kind?: 'info' | 'success' | 'error') => void;
};

function fmtTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} ${d.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })}`;
}

export default function HistoryPanel({ workspaceId, path, onClose, onRestored, pushToast }: Props) {
  const [snapshots, setSnapshots] = useState<FileSnapshot[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!path) {
      setSnapshots([]);
      setSelected(null);
      setDiff('');
      return;
    }
    setLoading(true);
    try {
      const res = await listFileHistory(workspaceId, path);
      setSnapshots(res.snapshots);
      if (res.snapshots.length) {
        setSelected(res.snapshots[0].id);
      } else {
        setSelected(null);
        setDiff('');
      }
    } catch (err: unknown) {
      pushToast(err instanceof Error ? err.message : '加载历史失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [workspaceId, path, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!path || !selected) {
        setDiff('');
        return;
      }
      try {
        const res = await diffFileSnapshot(workspaceId, path, selected);
        if (!cancelled) setDiff(res.diff);
      } catch {
        if (!cancelled) setDiff('');
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, path, selected]);

  const handleRestore = async () => {
    if (!path || !selected || busy) return;
    if (!window.confirm(`将「${path}」恢复到所选快照？当前内容会先存为一份新快照，其他设备会同步看到该改动。`)) {
      return;
    }
    setBusy(true);
    try {
      const res = await restoreFileSnapshot(workspaceId, path, selected);
      pushToast(`已恢复到快照（${res.size} 字节），已同步到其他设备`, 'success');
      onRestored(path);
      await load();
    } catch (err: unknown) {
      pushToast(err instanceof Error ? err.message : '恢复失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="history-panel">
      <div className="side-head">
        <span>
          <FileClock size={13} /> 文件历史
        </span>
        <button type="button" className="icon-btn xs" title="关闭" onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      {!path ? (
        <div className="history-empty">打开一个文件后，这里显示它的历史版本（每次保存自动留档）</div>
      ) : loading ? (
        <div className="history-empty">加载中…</div>
      ) : snapshots.length === 0 ? (
        <div className="history-empty">
          <b>{path}</b> 还没有历史快照。保存修改后会自动生成版本记录。
        </div>
      ) : (
        <>
          <div className="history-list">
            {snapshots.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`history-item ${selected === s.id ? 'on' : ''}`}
                onClick={() => setSelected(s.id)}
              >
                <Clock size={12} />
                <span className="history-time">{fmtTime(s.ts)}</span>
                <span className="history-bytes">{s.bytes} B</span>
              </button>
            ))}
          </div>
          <div className="history-actions">
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={!selected || busy}
              onClick={() => void handleRestore()}
            >
              <RotateCcw size={12} /> {busy ? '恢复中…' : '恢复到此版本'}
            </button>
          </div>
          <div className="history-diff">
            {diff ? (
              diff.split('\n').map((line, i) => (
                <div
                  key={i}
                  className={`diff-line ${
                    line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : ''
                  }`}
                >
                  {line || ' '}
                </div>
              ))
            ) : (
              <div className="history-empty">所选快照与当前内容一致</div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
