import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bot,
  FileCode2,
  MessageSquarePlus,
  Send,
  Settings,
  Sparkles,
  Square,
} from 'lucide-react';
import { streamChat } from '../api';
import type { AiMessage, AiSettings } from '../types';

type Props = {
  workspaceId: string;
  activePath: string | null;
  activeContent: string | null;
  aiSettings: AiSettings;
  serverAiMode: string;
  serverModel: string;
  onOpenSettings: () => void;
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
          return (
            <pre key={index} className="code-block">
              {lang && <span className="code-lang">{lang}</span>}
              <code>{lines.join('\n').replace(/\n$/, '')}</code>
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

const SUGGESTIONS = ['解释当前文件', '找出潜在的 Bug', '为当前文件生成测试', '给出重构建议'];

export default function AiPanel({
  workspaceId,
  activePath,
  activeContent,
  aiSettings,
  serverAiMode,
  serverModel,
  onOpenSettings,
}: Props) {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const streamingRef = useRef(false);
  streamingRef.current = streaming;

  // 切换工作区时重置会话
  useEffect(() => {
    abortRef.current?.abort();
    setMessages([]);
    setInput('');
    setConversationId(null);
    setStreaming(false);
  }, [workspaceId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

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
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: m.content + evt.text } : m,
              ),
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
              ? {
                  ...m,
                  content: m.content ? m.content + '\n\n> 已停止生成。' : '> 已停止生成。',
                  pending: false,
                }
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

  const newChat = () => {
    abortRef.current?.abort();
    setMessages([]);
    setConversationId(null);
    setInput('');
    setStreaming(false);
  };

  const liveMode = Boolean(aiSettings.apiKey.trim()) || serverAiMode === 'live';
  const modeLabel = aiSettings.apiKey.trim()
    ? `BYOK · ${aiSettings.model.trim() || serverModel || '自定义模型'}`
    : serverAiMode === 'live'
      ? `服务端模型 · ${serverModel}`
      : '演示模式（未配置 Key）';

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
              我会自动读取当前打开的文件作为上下文。v0.0.1 仅支持对话建议；Agent
              自动改文件与执行命令将在 v0.0.2 提供（带人工确认）。
            </p>
            <div className="ai-suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="suggestion-chip" onClick={() => void sendMessage(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className="msg-row user">
                <div className="msg-bubble user">{m.content}</div>
              </div>
            ) : (
              <div key={m.id} className={`msg-row assistant ${m.error ? 'error' : ''}`}>
                <span className="msg-avatar">
                  <Bot size={15} />
                </span>
                <div className="msg-bubble assistant">
                  {m.content ? <MarkdownLite text={m.content} /> : null}
                  {m.pending && !m.content && (
                    <div className="typing-dots">
                      <span />
                      <span />
                      <span />
                    </div>
                  )}
                  {m.pending && m.content && <span className="stream-caret" />}
                </div>
              </div>
            ),
          )
        )}
        <div ref={endRef} />
      </div>

      <div className="ai-composer">
        <div className="ai-context">
          <FileCode2 size={13} />
          {activePath ? (
            <span className="ellipsis" title={activePath}>
              上下文：{activePath}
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
            placeholder="向 AI 提问，例如：解释当前文件的逻辑…"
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
        <div className="ai-hint">Enter 发送 · Shift+Enter 换行 · Key 仅存本机浏览器</div>
      </div>
    </div>
  );
}
