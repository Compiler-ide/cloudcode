import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleDot,
  FileText,
  Loader2,
  Terminal,
  Trash,
  X,
} from 'lucide-react';
import type { AgentApproval, AgentEvent } from '../types';

type ToolEvent = Extract<AgentEvent, { type: 'tool_proposed' | 'tool_started' | 'tool_finished' | 'tool_approved' | 'tool_rejected' }>;

export type AgentStep = {
  key: string;
  callId: string;
  tool: string;
  label?: string;
  risk?: string;
  summary: string;
  status: 'proposed' | 'running' | 'ok' | 'error' | 'rejected' | 'approved';
  detail?: string;
  durationMs?: number;
};

function toolIcon(tool: string) {
  if (tool === 'run_command') return <Terminal size={12} />;
  if (tool === 'delete_file') return <Trash size={12} />;
  return <FileText size={12} />;
}

function statusIcon(status: AgentStep['status']) {
  if (status === 'running') return <Loader2 size={12} className="spin" />;
  if (status === 'ok' || status === 'approved') return <Check size={12} />;
  if (status === 'error') return <AlertTriangle size={12} />;
  if (status === 'rejected') return <X size={12} />;
  return <Circle size={10} />;
}

/** 把同类事件折叠成时间线步骤（供 AiPanel 维护）。 */
export function applyStepEvent(steps: AgentStep[], evt: AgentEvent): AgentStep[] | null {
  if (!('call_id' in evt) || !evt.call_id) return null;
  const e = evt as ToolEvent;
  const callId = e.call_id;
  const name = (e as { tool?: string }).tool || 'tool';
  const summary = (e as { summary?: string }).summary || name;
  const idx = steps.findIndex((s) => s.callId === callId);
  if (e.type === 'tool_proposed') {
    const step: AgentStep = {
      key: callId,
      callId,
      tool: name,
      label: (e as { label?: string }).label,
      risk: (e as { risk?: string }).risk,
      summary,
      status: 'proposed',
    };
    if (idx >= 0) return steps.map((s, i) => (i === idx ? { ...s, ...step } : s));
    return [...steps, step];
  }
  if (idx < 0) return steps;
  return steps.map((s, i) => {
    if (i !== idx) return s;
    if (e.type === 'tool_started') return { ...s, status: 'running' as const };
    if (e.type === 'tool_finished') {
      return {
        ...s,
        status: (e as { status?: string }).status === 'error' ? ('error' as const) : ('ok' as const),
        detail: (e as { summary?: string }).summary,
        durationMs: (e as { duration_ms?: number }).duration_ms,
      };
    }
    if (e.type === 'tool_approved') return { ...s, status: 'approved' as const };
    return { ...s, status: 'rejected' as const };
  });
}

export function AgentSteps({ steps }: { steps: AgentStep[] }) {
  if (!steps.length) return null;
  return (
    <div className="agent-steps">
      {steps.map((s) => (
        <div key={s.key} className={`agent-step ${s.status}`}>
          <span className="agent-step-ico">{statusIcon(s.status)}</span>
          <span className="agent-step-tool">{toolIcon(s.tool)}</span>
          <span className="agent-step-text ellipsis" title={s.detail || s.summary}>
            {s.summary}
          </span>
          {s.durationMs ? (
            <span className="agent-step-ms">{s.durationMs >= 1000 ? `${(s.durationMs / 1000).toFixed(1)}s` : `${s.durationMs}ms`}</span>
          ) : null}
          {s.detail && s.detail !== s.summary ? (
            <span className="agent-step-detail ellipsis" title={s.detail}>
              {s.detail}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function DiffBlock({ diff, truncated }: { diff: string; truncated?: boolean }) {
  const lines = diff.split('\n');
  return (
    <div className="agent-diff">
      {lines.slice(0, 80).map((line, i) => {
        const cls = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : '';
        return (
          <div key={i} className={`diff-line ${cls}`}>
            {line || ' '}
          </div>
        );
      })}
      {(truncated || lines.length > 80) && <div className="diff-line muted">… diff 已截断</div>}
    </div>
  );
}

export function ApprovalCard({
  approval,
  busy,
  onApprove,
  onReject,
}: {
  approval: AgentApproval;
  busy?: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  const [open, setOpen] = useState(true);
  const preview = (approval.preview || {}) as Record<string, unknown>;
  const diff = typeof preview.diff === 'string' ? preview.diff : '';
  const command = typeof preview.command === 'string' ? preview.command : '';
  return (
    <div className="approval-card">
      <div className="approval-head" onClick={() => setOpen((v) => !v)}>
        <span className="approval-badge">
          <ShieldIcon />
        </span>
        <div className="approval-title">
          <b>{approval.label || approval.tool || '操作'}</b>
          <span className="ellipsis" title={approval.summary}>
            {approval.summary}
          </span>
        </div>
        <button type="button" className="icon-btn xs" title={open ? '收起' : '展开'}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
      </div>
      {open && (
        <div className="approval-body">
          {diff ? <DiffBlock diff={diff} truncated={Boolean(preview.diff_truncated)} /> : null}
          {command ? <pre className="approval-cmd">{command}</pre> : null}
          {!diff && !command ? (
            <div className="approval-note muted">
              {approval.tool === 'delete_file'
                ? `将删除文件：${String(preview.path || '')}`
                : approval.tool === 'create_file'
                  ? `将创建文件：${String(preview.path || '')}`
                  : '确认后将执行该操作。'}
            </div>
          ) : null}
          <div className="approval-actions">
            <button type="button" className="btn btn-ghost btn-xs" onClick={onReject} disabled={busy}>
              <X size={13} /> 拒绝
            </button>
            <button type="button" className="btn btn-primary btn-xs" onClick={onApprove} disabled={busy}>
              {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} 允许执行
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ShieldIcon() {
  return <CircleDot size={14} />;
}

export default ApprovalCard;
