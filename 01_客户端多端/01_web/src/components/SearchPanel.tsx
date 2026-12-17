import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Loader2, Search, X } from 'lucide-react';
import { getTree, readFile, saveFile } from '../api';
import type { TreeNode } from '../types';

type Hit = { path: string; line: number; text: string };
type ReplaceInfo = { path: string; replaced: number; content: string };

type Props = {
  workspaceId: string;
  onOpenFile: (path: string) => void;
  onClose: () => void;
  pushToast: (text: string, kind?: 'info' | 'success' | 'error') => void;
};

const MAX_FILES = 400;
const MAX_BYTES = 200 * 1024;
const MAX_HITS = 200;

function flatten(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    if (!n.is_dir) out.push(n);
    if (n.children?.length) flatten(n.children, out);
  }
  return out;
}

export default function SearchPanel({ workspaceId, onOpenFile, onClose, pushToast }: Props) {
  const [query, setQuery] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [error, setError] = useState('');
  const runIdRef = useRef(0);

  const doSearch = useCallback(
    async (raw: string) => {
      const q = raw.trim();
      if (!q) {
        setHits([]);
        setScanned(0);
        setError('');
        return;
      }
      const myRun = ++runIdRef.current;
      setSearching(true);
      setError('');
      try {
        const tree = (await getTree(workspaceId)).entries;
        const files = flatten(tree).slice(0, MAX_FILES);
        const result: Hit[] = [];
        let scannedCount = 0;
        const needle = q.toLowerCase();
        for (const f of files) {
          if (myRun !== runIdRef.current) return;
          if (f.size > MAX_BYTES) continue;
          try {
            const res = await readFile(workspaceId, f.path);
            scannedCount += 1;
            const lines = res.content.split('\n');
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              if (line.toLowerCase().includes(needle)) {
                result.push({ path: f.path, line: i + 1, text: line.trim().slice(0, 160) });
                if (result.length >= MAX_HITS) break;
              }
            }
          } catch {
            /* 跳过二进制/超大/无权限文件 */
          }
          if (result.length >= MAX_HITS) break;
        }
        if (myRun !== runIdRef.current) return;
        setHits(result);
        setScanned(scannedCount);
        if (result.length >= MAX_HITS) setError(`结果过多，仅显示前 ${MAX_HITS} 条`);
      } catch (err: unknown) {
        if (myRun === runIdRef.current) {
          setError(err instanceof Error ? err.message : '搜索失败');
        }
      } finally {
        if (myRun === runIdRef.current) setSearching(false);
      }
    },
    [workspaceId],
  );

  // 输入防抖 350ms
  useEffect(() => {
    const t = window.setTimeout(() => void doSearch(query), 350);
    return () => window.clearTimeout(t);
  }, [query, doSearch]);

  const replaceAll = async () => {
    const q = query.trim();
    if (!q) return;
    const files = Array.from(new Set(hits.map((h) => h.path)));
    if (!files.length) {
      pushToast('没有匹配项可替换', 'info');
      return;
    }
    if (!window.confirm(`将在 ${files.length} 个文件中把「${q}」替换为「${replaceText}」，并保存（会同步到其他设备）。继续吗？`)) {
      return;
    }
    let total = 0;
    let done = 0;
    setSearching(true);
    try {
      for (const path of files) {
        try {
          const res = await readFile(workspaceId, path);
          const next = res.content.split(q).join(replaceText);
          if (next !== res.content) {
            const count = res.content.split(q).length - 1;
            await saveFile(workspaceId, path, next, res.version);
            total += count;
            done += 1;
          }
        } catch (err: unknown) {
          pushToast(`${path} 替换失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
        }
      }
      pushToast(`已替换 ${files.length} 个文件中的 ${done} 个（共 ${total} 处）`, 'success');
      void doSearch(query);
    } finally {
      setSearching(false);
    }
  };

  const replaceInfo: ReplaceInfo | null = null;
  void replaceInfo;

  // 按文件分组
  const grouped = new Map<string, Hit[]>();
  for (const h of hits) {
    if (!grouped.has(h.path)) grouped.set(h.path, []);
    grouped.get(h.path)!.push(h);
  }

  return (
    <div className="search-panel">
      <div className="side-head">
        <span>搜索</span>
        <button type="button" className="icon-btn xs" title="关闭搜索" onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      <div className="search-form">
        <div className="search-input-wrap">
          <Search size={13} />
          <input
            className="search-input"
            value={query}
            placeholder="搜索工作区内容…"
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter') void doSearch(query);
            }}
          />
          {searching && <Loader2 size={13} className="spin" />}
        </div>
        <button
          type="button"
          className="search-toggle"
          title="显示/隐藏替换"
          onClick={() => setShowReplace((v) => !v)}
        >
          {showReplace ? '收起替换' : '替换…'}
        </button>
        {showReplace && (
          <div className="search-replace">
            <input
              className="search-input"
              value={replaceText}
              placeholder="替换为…"
              onChange={(e) => setReplaceText(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-soft btn-xs"
              disabled={!query.trim() || !hits.length || searching}
              onClick={() => void replaceAll()}
            >
              全部替换
            </button>
          </div>
        )}
      </div>

      <div className="search-meta">
        {query.trim()
          ? searching
            ? '搜索中…'
            : `${hits.length} 个结果 · 扫描 ${scanned} 个文件`
          : '输入关键词开始全局搜索（支持替换）'}
      </div>
      {error && <div className="search-error">{error}</div>}

      <div className="search-results">
        {Array.from(grouped.entries()).map(([path, list]) => (
          <div key={path} className="search-group">
            <button type="button" className="search-file" onClick={() => onOpenFile(path)} title={path}>
              <FileText size={12} />
              <span className="ellipsis">{path}</span>
              <span className="search-count">{list.length}</span>
            </button>
            {list.slice(0, 30).map((h) => (
              <button
                key={`${h.path}-${h.line}`}
                type="button"
                className="search-hit"
                onClick={() => onOpenFile(path)}
              >
                <span className="search-line">{h.line}</span>
                <span className="ellipsis">{h.text}</span>
              </button>
            ))}
            {list.length > 30 && <div className="search-more">还有 {list.length - 30} 条…</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
