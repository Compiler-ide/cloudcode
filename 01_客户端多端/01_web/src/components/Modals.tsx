import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, RefreshCw, Wifi, X, XCircle } from 'lucide-react';
import { getAiModels, getAiProviders, testAiConnection } from '../api';
import type { AiProvider, AiSettings, SystemStatus } from '../types';

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  wide,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function InputDialog({
  title,
  label,
  placeholder,
  initial = '',
  confirmText = '确定',
  onCancel,
  onSubmit,
}: {
  title: string;
  label: string;
  placeholder?: string;
  initial?: string;
  confirmText?: string;
  onCancel: () => void;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <Modal title={title} onClose={onCancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const v = value.trim();
          if (v) onSubmit(v);
        }}
      >
        <label className="field-label">{label}</label>
        <input
          ref={inputRef}
          className="text-input"
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!value.trim()}>
            {confirmText}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmText = '确认删除',
  danger = true,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: ReactNode;
  confirmText?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="confirm-msg">{message}</div>
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
          onClick={onConfirm}
        >
          {confirmText}
        </button>
      </div>
    </Modal>
  );
}

const FALLBACK_PROVIDERS: AiProvider[] = [
  { id: 'custom', label: '自定义（OpenAI 兼容）', short: '自定义', base_url: '', default_model: '', models: [] },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    short: 'DeepSeek',
    base_url: 'https://api.deepseek.com/v1',
    default_model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'qwen',
    label: '通义千问',
    short: '千问',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    default_model: 'qwen-plus',
    models: ['qwen-turbo', 'qwen-plus', 'qwen-max', 'qwen3-coder-plus', 'qwen-long'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    short: 'OpenRouter',
    base_url: 'https://openrouter.ai/api/v1',
    default_model: 'deepseek/deepseek-chat',
    models: ['deepseek/deepseek-chat', 'openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet'],
  },
  {
    id: 'opencodego',
    label: 'OpenCode Go',
    short: 'OpenCodeGo',
    base_url: 'https://opencode.ai/inference/go/openai/v1',
    default_model: 'deepseek-v4.1-flash',
    models: ['deepseek-v4.1-flash', 'gpt-5.6-luna', 'claude-haiku-5-5', 'kimi-k3', 'glm-5.3'],
  },
];

type Feedback = { kind: 'ok' | 'err' | 'info'; text: string };

export function AiSettingsModal({
  settings,
  status,
  onClose,
  onSave,
}: {
  settings: AiSettings;
  status: SystemStatus | null;
  onClose: () => void;
  onSave: (s: AiSettings) => void;
}) {
  const [providerId, setProviderId] = useState(settings.provider || '');
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || status?.ai.base_url || '');
  const [apiKey, setApiKey] = useState(settings.apiKey || '');
  const [model, setModel] = useState(settings.model || status?.ai.model || '');
  const [showKey, setShowKey] = useState(false);
  const [providers, setProviders] = useState<AiProvider[]>(FALLBACK_PROVIDERS);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    let alive = true;
    getAiProviders()
      .then((list) => {
        if (alive && Array.isArray(list) && list.length) setProviders(list);
      })
      .catch(() => {
        /* keep fallback presets */
      });
    return () => {
      alive = false;
    };
  }, []);

  // Infer provider from the current Base URL (e.g. server default from /system/status)
  useEffect(() => {
    if (providerId) return;
    const norm = (u: string) => u.trim().replace(/\/+$/, '');
    const match = providers.find((p) => p.base_url && norm(p.base_url) === norm(baseUrl));
    if (match) setProviderId(match.id);
    else if (baseUrl.trim()) setProviderId('custom');
  }, [providers, baseUrl, providerId]);

  const active = providers.find((p) => p.id === providerId) || providers[0];
  const current = (): AiSettings => ({
    provider: providerId || 'custom',
    baseUrl: baseUrl.trim(),
    apiKey: apiKey.trim(),
    model: model.trim(),
  });
  const suggestions = Array.from(new Set([...(active?.models || []), ...models]));

  const pickProvider = (p: AiProvider) => {
    setProviderId(p.id);
    setBaseUrl(p.base_url);
    setModel(p.default_model);
    setModels([]);
    setFeedback(null);
  };

  const handleModels = async () => {
    if (loadingModels) return;
    setLoadingModels(true);
    setFeedback({ kind: 'info', text: '正在获取模型列表…' });
    try {
      const r = await getAiModels(current());
      setModels(r.models);
      if (!model.trim() && r.models.length) setModel(r.models[0]);
      setFeedback({
        kind: 'ok',
        text: r.count ? `已获取 ${r.count} 个模型（${r.provider}）` : '该服务商未返回模型列表，可手动填写模型名',
      });
    } catch (e) {
      setFeedback({ kind: 'err', text: e instanceof Error ? e.message : '获取模型列表失败' });
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setFeedback({ kind: 'info', text: '正在连接上游并发送测试请求…' });
    try {
      const r = await testAiConnection(current());
      setFeedback({
        kind: 'ok',
        text: `连接成功 · 模型 ${r.model} · ${r.latency_ms} ms${r.reply ? ` · 回复：${r.reply.slice(0, 48)}` : ''}`,
      });
    } catch (e) {
      setFeedback({ kind: 'err', text: e instanceof Error ? e.message : '连接失败' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal
      title="AI 模型设置（BYOK）"
      subtitle="选择预设或自定义任意 OpenAI 兼容接口；Key 只保存在本机浏览器，随请求头透传后端，不落库、不写日志"
      onClose={onClose}
      wide
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave(current());
        }}
      >
        <div className="settings-banner">
          <KeyRound size={15} />
          <div>
            当前服务端状态：
            <b>
              {status?.ai.mode === 'live'
                ? `已配置模型（${status.ai.provider || 'custom'} · ${status.ai.model}）`
                : '演示模式（未配置服务端 Key）'}
            </b>
            。下方可配置预设或任意 OpenAI 兼容服务，Key 仅驻留当前浏览器 localStorage 与内存，不写入数据库或仓库；留空则使用服务端配置 / 演示回复。
          </div>
        </div>

        <label className="field-label">模型服务商</label>
        <div className="provider-grid" role="group" aria-label="模型服务商">
          {providers.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`provider-chip ${active?.id === p.id ? 'active' : ''}`}
              title={p.note || p.label}
              onClick={() => pickProvider(p)}
            >
              {p.short || p.label}
            </button>
          ))}
        </div>
        {active?.note && <p className="field-hint provider-note">{active.note}</p>}

        <label className="field-label">Base URL</label>
        <input
          className="text-input"
          value={baseUrl}
          placeholder="https://api.deepseek.com/v1"
          onChange={(e) => {
            setBaseUrl(e.target.value);
            setFeedback(null);
          }}
        />
        <p className="field-hint">
          实际请求地址为 {'{Base URL}'}/chat/completions；预设会自动填入官方地址，可再修改。
        </p>

        <label className="field-label">API Key</label>
        <div className="input-with-icon">
          <input
            className="text-input"
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            placeholder="sk-... / oc_sk_...（留空使用服务端配置或演示模式）"
            autoComplete="off"
            onChange={(e) => {
              setApiKey(e.target.value);
              setFeedback(null);
            }}
          />
          <button
            type="button"
            className="icon-btn input-inline-btn"
            title={showKey ? '隐藏' : '显示'}
            onClick={() => setShowKey((v) => !v)}
          >
            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>

        <label className="field-label">模型名称</label>
        <div className="ai-model-row">
          <input
            className="text-input"
            value={model}
            list="ai-model-datalist"
            placeholder="deepseek-chat"
            onChange={(e) => {
              setModel(e.target.value);
              setFeedback(null);
            }}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleModels()}
            disabled={loadingModels}
          >
            <RefreshCw size={14} /> {loadingModels ? '获取中…' : '获取模型列表'}
          </button>
        </div>
        <datalist id="ai-model-datalist">
          {suggestions.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>

        <div className="ai-test-row">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleTest()}
            disabled={testing}
          >
            <Wifi size={14} /> {testing ? '测试中…' : '测试连接'}
          </button>
          {feedback && (
            <span className={`ai-test-result ${feedback.kind}`} title={feedback.text}>
              {feedback.kind === 'ok' && <CheckCircle2 size={14} />}
              {feedback.kind === 'err' && <XCircle size={14} />}
              {feedback.text}
            </span>
          )}
        </div>

        <div className="modal-actions spread">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setProviderId('custom');
              setApiKey('');
              setBaseUrl('');
              setModel('');
              setModels([]);
              setFeedback(null);
            }}
          >
            清空表单
          </button>
          <div className="row-gap">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary">
              保存设置
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
