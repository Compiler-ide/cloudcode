import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Eye, EyeOff, KeyRound, X } from 'lucide-react';
import type { AiSettings, SystemStatus } from '../types';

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
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || status?.ai.base_url || '');
  const [apiKey, setApiKey] = useState(settings.apiKey || '');
  const [model, setModel] = useState(settings.model || status?.ai.model || '');
  const [showKey, setShowKey] = useState(false);

  return (
    <Modal
      title="AI 模型设置（BYOK）"
      subtitle="兼容 OpenAI Chat Completions 接口的服务均可，例如 DeepSeek、通义千问、OpenAI、自建网关"
      onClose={onClose}
      wide
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), model: model.trim() });
        }}
      >
        <div className="settings-banner">
          <KeyRound size={15} />
          <div>
            当前服务端状态：
            <b>{status?.ai.mode === 'live' ? '已配置模型 Key' : '演示模式（未配置 Key）'}</b>
            。这里填写的 Key 只保存在当前浏览器 localStorage，并随请求头透传给后端转发，
            <b>不会写入数据库或仓库</b>；留空则使用服务端配置 / 演示回复。
          </div>
        </div>

        <label className="field-label">Base URL</label>
        <input
          className="text-input"
          value={baseUrl}
          placeholder="https://api.deepseek.com/v1"
          onChange={(e) => setBaseUrl(e.target.value)}
        />
        <p className="field-hint">通常以 /v1 结尾；实际请求地址为 {'{Base URL}'}/chat/completions</p>

        <label className="field-label">API Key</label>
        <div className="input-with-icon">
          <input
            className="text-input"
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            placeholder="sk-...（留空使用服务端配置或演示模式）"
            autoComplete="off"
            onChange={(e) => setApiKey(e.target.value)}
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
        <input
          className="text-input"
          value={model}
          placeholder="deepseek-chat"
          onChange={(e) => setModel(e.target.value)}
        />

        <div className="modal-actions spread">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setApiKey('');
              setBaseUrl('');
              setModel('');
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
