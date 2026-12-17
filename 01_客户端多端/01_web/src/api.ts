import { getDeviceId, getDeviceName } from './device';
import { apiUrl } from './server';
import type {
  AiModelsResult,
  AiProvider,
  AiSettings,
  AiTestResult,
  SystemStatus,
  TreeNode,
  User,
  Workspace,
} from './types';

const TOKEN_KEY = 'cloudcode_token';
const AI_KEY = 'cloudcode_ai_settings';

export const TOKEN_STORAGE_KEY = TOKEN_KEY;

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function loadAiSettings(): AiSettings {
  try {
    const raw = localStorage.getItem(AI_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        provider: String(parsed.provider || ''),
        baseUrl: String(parsed.baseUrl || ''),
        apiKey: String(parsed.apiKey || ''),
        model: String(parsed.model || ''),
      };
    }
  } catch {
    /* ignore corrupted settings */
  }
  return { provider: '', baseUrl: '', apiKey: '', model: '' };
}

export function saveAiSettings(settings: AiSettings): void {
  localStorage.setItem(AI_KEY, JSON.stringify(settings));
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function parseError(resp: Response): Promise<string> {
  try {
    const data = await resp.json();
    if (typeof data?.detail === 'string') return data.detail;
    if (Array.isArray(data?.detail)) {
      return data.detail.map((d: { msg?: string }) => d.msg || '参数错误').join('；');
    }
    return `请求失败（${resp.status}）`;
  } catch {
    return `请求失败（${resp.status}）`;
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  headers.set('X-Device-Id', getDeviceId());
  headers.set('X-Device-Name', encodeURIComponent(getDeviceName()));
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(apiUrl(path), { ...init, headers });
  if (resp.status === 401) {
    window.dispatchEvent(new CustomEvent('cloudcode:unauthorized'));
    throw new ApiError(await parseError(resp), 401);
  }
  if (!resp.ok) throw new ApiError(await parseError(resp), resp.status);
  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}

// ---------- system ----------
export const systemStatus = () => apiFetch<SystemStatus>('/api/v1/system/status');

// ---------- auth ----------
export type AuthPayload = { token: string; user: User };

export const login = (email: string, password: string) =>
  apiFetch<AuthPayload>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });

export const register = (email: string, password: string, name: string) =>
  apiFetch<AuthPayload>('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password, name }),
  });

export const fetchMe = () => apiFetch<User>('/api/v1/auth/me');

// ---------- workspaces ----------
export const listWorkspaces = () => apiFetch<Workspace[]>('/api/v1/workspaces');

export const createWorkspace = (name: string, template: string) =>
  apiFetch<Workspace>('/api/v1/workspaces', {
    method: 'POST',
    body: JSON.stringify({ name, template, mode: 'cloud' }),
  });

export const deleteWorkspace = (id: string) =>
  apiFetch<{ ok: boolean }>(`/api/v1/workspaces/${id}`, { method: 'DELETE' });

// ---------- files ----------
export const getTree = (wsId: string) =>
  apiFetch<{ entries: TreeNode[] }>(`/api/v1/workspaces/${wsId}/files/tree`);

export const readFile = (wsId: string, path: string) =>
  apiFetch<{ path: string; content: string; version?: string }>(
    `/api/v1/workspaces/${wsId}/files/content?path=${encodeURIComponent(path)}`,
  );

export const saveFile = (
  wsId: string,
  path: string,
  content: string,
  expectedVersion?: string | null,
) =>
  apiFetch<{ path: string; size: number; version?: string }>(
    `/api/v1/workspaces/${wsId}/files/content`,
    {
      method: 'PUT',
      body: JSON.stringify({
        path,
        content,
        expected_version: expectedVersion || undefined,
      }),
    },
  );

export const createEntry = (wsId: string, path: string, isDir: boolean) =>
  apiFetch<{ path: string; is_dir: boolean }>(`/api/v1/workspaces/${wsId}/files/create`, {
    method: 'POST',
    body: JSON.stringify({ path, is_dir: isDir }),
  });

export const renameEntry = (wsId: string, path: string, newName: string) =>
  apiFetch<{ path: string }>(`/api/v1/workspaces/${wsId}/files/rename`, {
    method: 'POST',
    body: JSON.stringify({ path, new_name: newName }),
  });

export const deleteEntry = (wsId: string, path: string) =>
  apiFetch<{ ok: boolean }>(
    `/api/v1/workspaces/${wsId}/files?path=${encodeURIComponent(path)}`,
    { method: 'DELETE' },
  );

export const uploadFiles = (wsId: string, files: File[], dir: string) => {
  const form = new FormData();
  files.forEach((f) => form.append('files', f, f.name));
  form.append('dir', dir);
  return apiFetch<{ saved: string[] }>(`/api/v1/workspaces/${wsId}/files/upload`, {
    method: 'POST',
    body: form,
  });
};

export async function downloadEntry(wsId: string, path: string): Promise<void> {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const resp = await fetch(
    apiUrl(`/api/v1/workspaces/${wsId}/files/download?path=${encodeURIComponent(path)}`),
    { headers },
  );
  if (!resp.ok) throw new ApiError(await parseError(resp), resp.status);
  const blob = await resp.blob();
  const disposition = resp.headers.get('Content-Disposition') || '';
  let filename = path.split('/').pop() || 'download';
  if (disposition.includes('filename*=UTF-8')) {
    try {
      const encoded = disposition.split("filename*=UTF-8''")[1].trim();
      filename = decodeURIComponent(encoded);
    } catch {
      /* keep fallback */
    }
  } else if (path.includes('/') || !filename.includes('.')) {
    filename = `${filename || 'workspace'}.zip`;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---------- AI providers / diagnostics ----------
export const getAiProviders = () => apiFetch<AiProvider[]>('/api/v1/ai/providers');

/** 把 BYOK 设置上报到账号级内存缓存，供同账号其他端（手机）复用；不落库。 */
export const shareAiSettings = (settings: AiSettings) =>
  apiFetch<{ ok: boolean }>('/api/v1/sync/ai-settings', {
    method: 'POST',
    body: JSON.stringify({
      device_id: getDeviceId(),
      base_url: settings.baseUrl.trim(),
      model: settings.model.trim(),
      api_key: settings.apiKey.trim(),
    }),
  }).catch(() => undefined);

export const fetchSharedAiSettings = () =>
  apiFetch<{ available: boolean; base_url: string; model: string }>('/api/v1/sync/ai-settings').catch(
    () => ({ available: false, base_url: '', model: '' }),
  );

function byokHeaders(settings: AiSettings): Record<string, string> {
  const headers: Record<string, string> = {};
  // BYOK：只随请求头透传，后端不落库
  if (settings.apiKey.trim()) headers['X-AI-Api-Key'] = settings.apiKey.trim();
  if (settings.baseUrl.trim()) headers['X-AI-Base-Url'] = settings.baseUrl.trim();
  if (settings.model.trim()) headers['X-AI-Model'] = settings.model.trim();
  return headers;
}

export const getAiModels = (settings: AiSettings) =>
  apiFetch<AiModelsResult>('/api/v1/ai/models', { headers: byokHeaders(settings) });

export const testAiConnection = (settings: AiSettings) =>
  apiFetch<AiTestResult>('/api/v1/ai/test', {
    method: 'POST',
    headers: byokHeaders(settings),
    body: JSON.stringify({
      model: settings.model.trim() || undefined,
      nonce: Math.random().toString(36).slice(2, 10),
    }),
  });

// ---------- AI SSE ----------
export type StreamEvent =
  | { type: 'meta'; conversation_id: string; mode: string; model: string; provider?: string }
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string };

export async function streamChat(
  payload: {
    workspace_id: string;
    message: string;
    conversation_id?: string | null;
    context_path?: string | null;
    context_content?: string | null;
  },
  aiSettings: AiSettings,
  onEvent: (evt: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  Object.assign(headers, byokHeaders(aiSettings));

  const resp = await fetch(apiUrl('/api/v1/ai/chat'), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  if (resp.status === 401) {
    window.dispatchEvent(new CustomEvent('cloudcode:unauthorized'));
    throw new Error('登录已过期');
  }
  if (!resp.ok || !resp.body) {
    throw new Error(await parseError(resp));
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const line = part
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
      if (!line) continue;
      try {
        onEvent(JSON.parse(line) as StreamEvent);
      } catch {
        /* skip malformed event */
      }
    }
  }
}

// ---------- Agent SSE (v0.0.2) ----------
export type AgentStreamPayload = {
  workspace_id: string;
  message: string;
  context_path?: string | null;
  context_content?: string | null;
};

async function readSse(
  resp: Response,
  onEvent: (evt: import('./types').AgentEvent) => void,
): Promise<void> {
  if (resp.status === 401) {
    window.dispatchEvent(new CustomEvent('cloudcode:unauthorized'));
    throw new Error('登录已过期');
  }
  if (!resp.ok || !resp.body) {
    throw new Error(await parseError(resp));
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const line = part
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
      if (!line) continue;
      try {
        onEvent(JSON.parse(line) as import('./types').AgentEvent);
      } catch {
        /* skip malformed event */
      }
    }
  }
}

export async function streamAgentRun(
  payload: AgentStreamPayload,
  aiSettings: AiSettings,
  onEvent: (evt: import('./types').AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  Object.assign(headers, byokHeaders(aiSettings));
  const resp = await fetch(apiUrl('/api/v1/agent/runs'), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  await readSse(resp, onEvent);
}

export async function streamAgentResume(
  runId: string,
  approve: boolean,
  callId: string | undefined,
  onEvent: (evt: import('./types').AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(apiUrl(`/api/v1/agent/runs/${encodeURIComponent(runId)}/resume`), {
    method: 'POST',
    headers,
    body: JSON.stringify({ approve, call_id: callId || undefined }),
    signal,
  });
  await readSse(resp, onEvent);
}

// ---------- 多端同步（v0.0.5） ----------
export const listSyncProjects = () => apiFetch<import('./types').SyncProject[]>('/api/v1/sync/projects');

export const listProjectChanges = (wsId: string, since?: string) =>
  apiFetch<{
    workspace_id: string;
    name: string;
    events: import('./types').ProjectEventItem[];
    conversations: number;
    online_devices: number;
  }>(
    `/api/v1/sync/projects/${encodeURIComponent(wsId)}/changes${since ? `?since=${encodeURIComponent(since)}` : ''}`,
  );

// ---------- 文件历史 / 回滚（v0.0.6，Git 面板底座） ----------
export type FileSnapshot = { id: string; ts: number; bytes: number };

export const listFileHistory = (wsId: string, path: string) =>
  apiFetch<{ path: string; exists: boolean; version: string; snapshots: FileSnapshot[] }>(
    `/api/v1/workspaces/${wsId}/files/history?path=${encodeURIComponent(path)}`,
  );

export const readFileSnapshot = (wsId: string, path: string, snapId: string) =>
  apiFetch<{ path: string; id: string; content: string }>(
    `/api/v1/workspaces/${wsId}/files/history/${encodeURIComponent(snapId)}?path=${encodeURIComponent(path)}`,
  );

export const diffFileSnapshot = (wsId: string, path: string, snapId: string) =>
  apiFetch<{ path: string; id: string; diff: string; truncated: boolean }>(
    `/api/v1/workspaces/${wsId}/files/history/${encodeURIComponent(snapId)}/diff?path=${encodeURIComponent(path)}`,
  );

export const restoreFileSnapshot = (wsId: string, path: string, snapId: string) =>
  apiFetch<{ ok: boolean; path: string; size: number; version: string }>(
    `/api/v1/workspaces/${wsId}/files/restore`,
    {
      method: 'POST',
      body: JSON.stringify({
        path,
        snapshot_id: snapId,
        device_id: getDeviceId(),
        device_name: encodeURIComponent(getDeviceName()),
      }),
    },
  );

// ---------- 副驾驶（v0.0.6）：本地工具优先，模型兜底 ----------
export type CopilotResult = {
  ok: boolean;
  mode: 'local' | 'live' | 'offline';
  action: string;
  text: string | null;
  result: Record<string, unknown> | null;
  warning?: string;
};

export const runCopilot = (
  payload: { action: string; text: string; path?: string | null; workspace_id?: string },
  aiSettings: AiSettings,
) =>
  apiFetch<CopilotResult>('/api/v1/ai/copilot', {
    method: 'POST',
    headers: byokHeaders(aiSettings),
    body: JSON.stringify(payload),
  });


/** v0.0.6：读取 Agent 运行的事件历史（刷新/断线后恢复时间线）。 */
export const getRunEvents = (runId: string) =>
  apiFetch<{ run_id: string; status: string; events: import('./types').AgentEvent[] }>(
    `/api/v1/agent/runs/${encodeURIComponent(runId)}/events`,
  );
