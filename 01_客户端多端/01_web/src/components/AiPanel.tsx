import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bot,
  FileCode2,
  MessageSquarePlus,
  Send,
  Settings,
  Sparkles,
  Square,
  Wrench,
} from 'lucide-react';
import { getRunEvents, streamAgentResume, streamAgentRun, streamChat } from '../api';
import { highlightCode } from '../hljs';
import type { AgentApproval, AgentEvent, AiMessage, AiSettings } from '../types';
import { AgentSteps, ApprovalCard, applyStepEvent, type AgentStep } from './AgentCard';

type Props = {
  workspaceId: string;
  activePath: string | null;
  activeContent: string | null;
  aiSettings: AiSettings;
  serverAiMode: string;
  serverModel: string;
  onOpenSettings: () => void;
  onFilesChanged?: () => void;
  onRunCommand?: (command: string) => void;
  sharedAi?: { available: boolean; model: string; base_url: string } | null;
};

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.length >= 4 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    return <span key={i}>{part}</span>;
  });
}

function MarkdownLite({ text }: { text: string }) {
  const segments = text.split('```');
  return (
    <div className="md">
      {segments.map((segment, index) => {
        if (index % 2 === 1) {
          const lines = segment.replace(/^\n/, '').split('\n');
          let lang = '';
          if (lines.length > 1 && lines[0] && /^[a-zA-Z0-9_+#.-]+$/.test(lines[0].trim())) {
            lang = lines.shift()!.trim();
          }
          const code = lines.join('\n').replace(/\n$/, '');
          const hlLang = lang === 'ts' || lang === 'tsx' ? 'javascript' : lang;
          const html = highlightCode(code, hlLang);
          return (
            <pre key={index} className="code-block">
              {lang && <span className="code-lang">{lang}</span>}
              <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
            </pre>
          );
        }
        const blocks = segment.split(/\n{2,}/);
        return blocks.map((block, bi) => {
          const trimmed = block.trim();
          if (!trimmed) return null;
          const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/s);
          if (headingMatch) {
            const level = headingMatch[1].length;
            const content = headingMatch[2].replace(/\n/g, ' ');
            return level <= 2 ? (
              <h4 key={`${index}-${bi}`}>{renderInline(content)}</h4>
            ) : (
              <h5 key={`${index}-${bi}`}>{renderInline(content)}</h5>
            );
          }
          if (trimmed.startsWith('> ')) {
            const quote = trimmed
              .split('\n')
              .map((l) => l.replace(/^>\s?/, ''))
              .join('\n');
            return <blockquote key={`${index}-${bi}`}>{renderInline(quote)}</blockquote>;
          }
          const lines = trimmed.split('\n');
          if (lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l))) {
            return (
              <ul key={`${index}-${bi}`}>
                {lines.map((l, li) => (
                  <li key={li}>{renderInline(l.replace(/^\s*([-*]|\d+\.)\s+/, ''))}</li>
                ))}
              </ul>
            );
          }
          return (
            <p key={`${index}-${bi}`}>
              {lines.map((l, li) => (
                <span key={li}>
                  {renderInline(l)}
                  {li < lines.length - 1 && <br />}
                </span>
              ))}
            </p>
          );
        });
      })}
    </div>
  );
}

type AssistantMeta = {
  runId?: string | null;
  steps?: AgentStep[];
  approval?: AgentApproval | null;
  approvalBusy?: boolean;
  resolved?: boolean;
};

const SUGGESTIONS = ['解释当前文件', '找出潜在的 Bug', '为当前文件生成测试', '给出重构建议'];
const AGENT_SUGGESTIONS = [
  '分析工作区结构并说明入口文件',
  '给 README 补充使用说明',
  '运行 main.py 并检查输出',
  '新建 utils.py 并写一个示例函数',
];

export default function AiPanel({
  workspaceId,
  activePath,
  activeContent,
  aiSettings,
  serverAiMode,
  serverModel,
  onOpenSettings,
  onFilesChanged,
  onRunCommand,
  sharedAi,
}: Props) {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [agentMode, setAgentMode] = useState(true);
  const [meta, setMeta] = useState<Record<string, AssistantMeta>>({});
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const streamingRef = useRef(false);
  streamingRef.current = streaming;

  useEffect(() => {
    abortRef.current?.abort();
    setMessages([]);
    setMeta({});
    setInput('');
    setConversationId(null);
    setStreaming(false);
  }, [workspaceId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const applyChunk = (assistantId: string, evt: AgentEvent) => {
    // 先更新步骤时间线（tool_* 事件），保证同帧内顺序一致
    if (evt.type.startsWith('tool_') || evt.type === 'approval_required') {
      if ('call_id' in evt && evt.call_id) {
        setMeta((prev) => {
          const cur = prev[assistantId] || {};
          const steps = applyStepEvent(cur.steps || [], evt);
          if (!steps) return prev;
          return { ...prev, [assistantId]: { ...cur, steps } };
        });
      }
      if (evt.type === 'tool_finished' && evt.tool === 'write_file' && evt.status === 'ok') {
        onFilesChanged?.();
      }
    }
    if (evt.type === 'meta') {
      const convId = (evt as { conversation_id?: string }).conversation_id;
      if (convId) setConversationId(convId);
      if (evt.run_id) {
        void getRunEvents(evt.run_id)
          .then((res) => {
            if (!res?.events?.length) return;
            setMeta((prev) => {
              const cur = prev[assistantId] || {};
              let steps = cur.steps || [];
              for (const e of res.events) {
                if (e.type.startsWith('tool_') || e.type === 'approval_required') {
                  const next = applyStepEvent(steps, e);
                  if (next) steps = next;
                }
              }
              return { ...prev, [assistantId]: { ...cur, steps } };
            });
          })
          .catch(() => undefined);
        const runId = evt.run_id;
        setMeta((prev) => ({
          ...prev,
          [assistantId]: { ...(prev[assistantId] || {}), runId },
        }));
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, mode: evt.mode, model: evt.model } : m,
        ),
      );
    } else if (evt.type === 'delta') {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + evt.text } : m)),
      );
    } else if (evt.type === 'approval_required') {
      setMeta((prev) => ({
        ...prev,
        [assistantId]: {
          ...(prev[assistantId] || {}),
          runId: evt.run_id || prev[assistantId]?.runId || null,
          approval: {
            call_id: evt.call_id,
            tool: evt.tool,
            label: evt.label,
            risk: evt.risk,
            summary: evt.summary,
            args: evt.args,
            preview: evt.preview,
          },
        },
      }));
    } else if (evt.type === 'error') {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: (m.content ? m.content + '\n\n' : '') + `> ⚠️ ${evt.message}`,
                pending: false,
                error: true,
              }
            : m,
        ),
      );
    }
  };

  const runAgent = async (text: string, assistantId: string) => {
    const controller = new AbortController();
    abortRef.current = controller;
    let gotError = false;
    try {
      await streamAgentRun(
        {
          workspace_id: workspaceId,
          message: text,
          context_path: activePath,
          context_content: activeContent,
        },
        aiSettings,
        (evt) => {
          if (evt.type === 'error') gotError = true;
          applyChunk(assistantId, evt);
        },
        controller.signal,
      );
    } catch (err: unknown) {
      const error = err as Error;
      if (error?.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: m.content ? m.content + '\n\n> 已停止生成。' : '> 已停止生成。', pending: false }
              : m,
          ),
        );
      } else if (!gotError) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content:
                    (m.content ? m.content + '\n\n' : '') +
                    `> ⚠️ ${error?.message || 'Agent 运行失败，请重试'}`,
                  pending: false,
                  error: true,
                }
              : m,
          ),
        );
      }
    } finally {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, pending: false } : m)));
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const runChat = async (text: string, assistantId: string) => {
    const controller = new AbortController();
    abortRef.current = controller;
    let gotError = false;
    try {
      await streamChat(
        {
          workspace_id: workspaceId,
          message: text,
          conversation_id: conversationId,
          context_path: activePath,
          context_content: activeContent,
        },
        aiSettings,
        (evt) => {
          if (evt.type === 'meta') {
            setConversationId(evt.conversation_id);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, mode: evt.mode, model: evt.model } : m,
              ),
            );
          } else if (evt.type === 'delta') {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + evt.text } : m)),
            );
          } else if (evt.type === 'error') {
            gotError = true;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: (m.content ? m.content + '\n\n' : '') + `> ⚠️ ${evt.message}`,
                      pending: false,
                      error: true,
                    }
                  : m,
              ),
            );
          }
        },
        controller.signal,
      );
    } catch (err: unknown) {
      const error = err as Error;
      if (error?.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: m.content ? m.content + '\n\n> 已停止生成。' : '> 已停止生成。', pending: false }
              : m,
          ),
        );
      } else if (!gotError) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content:
                    (m.content ? m.content + '\n\n' : '') +
                    `> ⚠️ ${error?.message || '发送失败，请重试'}`,
                  pending: false,
                  error: true,
                }
              : m,
          ),
        );
      }
    } finally {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, pending: false } : m)));
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const sendMessage = async (override?: string) => {
    const text = (override ?? input).trim();
    if (!text || streamingRef.current) return;
    if (!override) setInput('');

    const now = Date.now();
    const userMsg: AiMessage = { id: `u-${now}`, role: 'user', content: text };
    const assistantId = `a-${now}`;
    const assistantMsg: AiMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      pending: true,
    };
    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setStreaming(true);
    if (agentMode) {
      await runAgent(text, assistantId);
    } else {
      await runChat(text, assistantId);
    }
  };

  const resumeRun = async (assistantId: string, approve: boolean) => {
    const info = meta[assistantId];
    if (!info?.runId || !info.approval || info.approvalBusy) return;
    setMeta((prev) => ({
      ...prev,
      [assistantId]: { ...prev[assistantId], approvalBusy: true },
    }));
    setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, pending: true } : m)));
    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let gotError = false;
    try {
      await streamAgentResume(
        info.runId,
        approve,
        info.approval.call_id,
        (evt) => {
          if (evt.type === 'error') gotError = true;
          if (evt.type === 'approval_required') {
            // 新的确认请求：替换当前卡片
            setMeta((prev) => ({
              ...prev,
              [assistantId]: {
                ...prev[assistantId],
                approval: {
                  call_id: evt.call_id,
                  tool: evt.tool,
                  label: evt.label,
                  risk: evt.risk,
                  summary: evt.summary,
                  args: evt.args,
                  preview: evt.preview,
                },
                approvalBusy: false,
              },
            }));
          } else if (evt.type === 'done' || evt.type === 'error') {
            setMeta((prev) => ({
              ...prev,
              [assistantId]: { ...prev[assistantId], approval: null, approvalBusy: false },
            }));
          }
          applyChunk(assistantId, evt);
        },
        controller.signal,
      );
    } catch (err: unknown) {
      const error = err as Error;
      if (!gotError) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content:
                    (m.content ? m.content + '\n\n' : '') +
                    `> ⚠️ ${error?.message || '确认失败，请重试'}`,
                  pending: false,
                  error: true,
                }
              : m,
          ),
        );
      }
    } finally {
      setMeta((prev) => ({
        ...prev,
        [assistantId]: { ...(prev[assistantId] || {}), approvalBusy: false },
      }));
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, pending: false } : m)));
      setStreaming(false);
      abortRef.current = null;
      onFilesChanged?.();
    }
  };

  const newChat = () => {
    abortRef.current?.abort();
    setMessages([]);
    setMeta({});
    setConversationId(null);
    setInput('');
    setStreaming(false);
  };

  const liveMode =
    Boolean(aiSettings.apiKey.trim()) || serverAiMode === 'live' || Boolean(sharedAi?.available);
  const modeLabel = aiSettings.apiKey.trim()
    ? `BYOK · ${aiSettings.model.trim() || serverModel || '自定义模型'}`
    : serverAiMode === 'live'
      ? `服务端模型 · ${serverModel}`
      : sharedAi?.available
        ? `账号共享 · ${sharedAi.model || '已配置'}`
        : '演示模式（未配置 Key）';
  const agentEnabled = agentMode && liveMode;
  const suggestions = agentEnabled ? AGENT_SUGGESTIONS : SUGGESTIONS;

  return (
    <div className="ai-inner">
      <div className="ai-head">
        <div className="ai-title">
          <span className="ai-logo">
            <Sparkles size={15} />
          </span>
          <div>
            <b>AI 副驾驶</b>
            <span className={`ai-mode ${liveMode ? 'live' : 'demo'}`} title={modeLabel}>
              <i />
              {modeLabel}
            </span>
          </div>
        </div>
        <div className="ai-head-actions">
          <button
            className={`mode-toggle ${agentEnabled ? 'on' : ''}`}
            title={
              liveMode
                ? agentEnabled
                  ? 'Agent 模式：可读写文件（写操作需你确认）· 点击切换为纯对话'
                  : '对话模式：只回复建议 · 点击切换为 Agent'
                : 'Agent 需要先配置模型 API Key'
            }
            onClick={() => setAgentMode((v) => !v)}
          >
            <Wrench size={12} />
            {agentMode ? 'Agent' : '对话'}
          </button>
          <button className="icon-btn" title="新对话" onClick={newChat}>
            <MessageSquarePlus size={16} />
          </button>
          <button className="icon-btn" title="AI 设置（BYOK）" onClick={onOpenSettings}>
            <Settings size={16} />
          </button>
        </div>
      </div>

      <div className="ai-messages">
        {messages.length === 0 ? (
          <div className="ai-welcome">
            <span className="ai-welcome-icon">
              <Bot size={24} />
            </span>
            <h4>有什么可以帮你？</h4>
            <p>
              {agentEnabled
                ? 'Agent 模式：我会先读取文件再动手改，写文件、删除文件、执行命令前都会请你确认。'
                : '对话模式：我只给出建议，不会改动文件。切换到 Agent 后可自动读取/修改工作区。'}
            </p>
            <div className="ai-suggestions">
              {suggestions.map((s) => (
                <button key={s} className="suggestion-chip" onClick={() => void sendMessage(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => {
            const info = meta[m.id];
            return m.role === 'user' ? (
              <div key={m.id} className="msg-row user">
                <div className="msg-bubble user">{m.content}</div>
              </div>
            ) : (
              <div key={m.id} className={`msg-row assistant ${m.error ? 'error' : ''}`}>
                <span className="msg-avatar">
                  <Bot size={15} />
                </span>
                <div className="msg-bubble assistant">
                  {info?.steps && info.steps.length > 0 && <AgentSteps steps={info.steps} />}
                  {m.content ? <MarkdownLite text={m.content} /> : null}
                  {info?.approval && (
                    <ApprovalCard
                      approval={info.approval}
                      busy={info.approvalBusy}
                      onApprove={() => void resumeRun(m.id, true)}
                      onReject={() => void resumeRun(m.id, false)}
                    />
                  )}
                  {m.pending && !m.content && !info?.approval && (
                    <div className="typing-dots">
                      <span />
                      <span />
                      <span />
                    </div>
                  )}
                  {m.pending && m.content && <span className="stream-caret" />}
                </div>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <div className="ai-composer">
        <div className="ai-context">
          <FileCode2 size={13} />
          {activePath ? (
            <span className="ellipsis" title={activePath}>
              {agentEnabled ? '上下文：' : '上下文：'}
              {activePath}
            </span>
          ) : (
            <span className="muted">未打开文件（可直接提问）</span>
          )}
        </div>
        <div className="ai-input-wrap">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={
              agentEnabled
                ? '让 Agent 分析或修改工作区，例如：给 main.py 补一个参数并运行…'
                : '向 AI 提问，例如：解释当前文件的逻辑…'
            }
            rows={2}
            maxLength={8000}
          />
          {streaming ? (
            <button
              className="ai-send stop"
              title="停止生成"
              onClick={() => abortRef.current?.abort()}
            >
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              className="ai-send"
              title="发送（Enter）"
              disabled={!input.trim()}
              onClick={() => void sendMessage()}
            >
              <Send size={15} />
            </button>
          )}
        </div>
        <div className="ai-hint">
          {agentEnabled ? 'Agent 会调用工具；写文件/跑命令前需你确认 · ' : ''}Enter 发送 · Shift+Enter
          换行 · Key 仅存本机浏览器
        </div>
      </div>
    </div>
  );
}
