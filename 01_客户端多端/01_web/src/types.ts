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
    model: string;
    base_url: string;
    byok: boolean;
    tool_calling: boolean;
  };
  limits: { max_upload_mb: number; max_editable_mb: number };
  demo_account: { email: string; password: string } | null;
};

export type OpenTab = {
  path: string;
  content: string;
  savedContent: string;
  language: string;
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
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type ToastItem = {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
};

export type TemplateKey = 'blank' | 'python' | 'c' | 'web';
