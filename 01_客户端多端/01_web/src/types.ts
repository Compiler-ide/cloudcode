export type User = {
  id: string;
  email: string;
  name: string;
};

export type Workspace = {
  id: string;
  name: string;
  template: 'blank' | 'python' | 'c' | 'web' | string;
  mode: string;
  status: string;
  sandbox: string;
  created_at: string;
  updated_at: string;
};

export type TreeNode = {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  children: TreeNode[];
};

export type SystemStatus = {
  name: string;
  version: string;
  env: string;
  database: { engine: string; demo_fallback: boolean };
  cache: { engine: string; demo_fallback: boolean };
  sandbox: {
    provider: string;
    fallback?: boolean;
    warning?: string;
    image?: string;
    limits?: string;
  };
  ai: {
    mode: 'live' | 'demo' | string;
    provider?: string;
    model: string;
    base_url: string;
    byok: boolean;
    tool_calling: boolean;
  };
  shared_ai?: { available: boolean; model: string; base_url: string } | null;
  limits: { max_upload_mb: number; max_editable_mb: number };
  demo_account: { email: string; password: string } | null;
};

export type OpenTab = {
  path: string;
  content: string;
  savedContent: string;
  language: string;
  version?: string;
};

export type AiMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  pending?: boolean;
  error?: boolean;
  mode?: string;
  model?: string;
};

export type AiSettings = {
  provider?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type AiProvider = {
  id: string;
  label: string;
  short?: string;
  base_url: string;
  default_model: string;
  models: string[];
  doc_url?: string;
  note?: string;
};

export type AiModelsResult = {
  provider: string;
  base_url: string;
  count: number;
  models: string[];
};

export type AiTestResult = {
  ok: boolean;
  provider: string;
  base_url: string;
  model: string;
  latency_ms: number;
  reply: string;
};

export type ToastItem = {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
};

export type TemplateKey = 'blank' | 'python' | 'c' | 'web';

// ---------- Agent 工具调用（v0.0.2） ----------
export type AgentApproval = {
  call_id: string;
  tool: string;
  label?: string;
  risk?: string;
  summary?: string;
  args?: Record<string, unknown>;
  preview?: Record<string, unknown>;
};

export type AgentEvent =
  | { type: 'meta'; run_id: string; mode: string; model: string; provider?: string; workspace_id?: string }
  | { type: 'run_started'; run_id?: string }
  | {
      type: 'tool_proposed';
      call_id: string;
      tool: string;
      label?: string;
      risk?: string;
      summary?: string;
      args?: Record<string, unknown>;
    }
  | { type: 'tool_started'; call_id: string; tool: string; label?: string; summary?: string }
  | { type: 'tool_finished'; call_id: string; tool: string; status: 'ok' | 'error' | string; summary?: string; duration_ms?: number }
  | { type: 'tool_approved' | 'tool_rejected'; call_id: string; tool: string; summary?: string }
  | { type: 'approval_required'; run_id?: string; call_id: string; tool: string; label?: string; risk?: string; summary?: string; args?: Record<string, unknown>; preview?: Record<string, unknown> }
  | { type: 'resuming'; run_id: string; approve: boolean }
  | { type: 'delta'; text: string }
  | { type: 'done'; run_id?: string; text?: string }
  | { type: 'error'; message: string };

export type SyncDevice = {
  device_id: string;
  device_name: string;
  platform: string;
  online: boolean;
  workspace_id?: string | null;
  file?: string | null;
  last_seen?: number;
};

export type ProjectEventItem = {
  id: string;
  type: string;
  summary: string;
  path: string;
  device_name: string;
  origin?: string;
  created_at: string;
};

export type SyncProject = {
  id: string;
  name: string;
  template: string;
  mode: string;
  files: number;
  dirs: number;
  event_count: number;
  latest_event: ProjectEventItem | null;
  online_devices: number;
  created_at: string;
  updated_at: string;
};
