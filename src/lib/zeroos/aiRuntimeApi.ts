import type { ImageDimensions } from './types';

export type ImagineSizeChoice = ImageDimensions & { label: string; fitsHost: boolean };
export type AIRuntimeStatus = {
  state: 'stopped' | 'starting' | 'ready' | 'error';
  runtime: 'mlx-lm';
  model: string;
  device?: string;
  loaded: boolean;
  reasoningAvailable: boolean;
  visionAvailable: boolean;
  visionLoaded?: boolean;
  visionModel?: string;
  imageAvailable: boolean;
  imageLoaded?: boolean;
  imageModel?: string;
  activeMode?: 'chat' | 'reasoning' | 'coding' | 'vision' | 'image';
  error?: string;
};

export type AIRuntimeReply = {
  ok: true;
  text: string;
  model: string;
  runtime: 'mlx-lm';
  mode: 'chat' | 'reasoning' | 'vision' | 'image';
  thinkingHidden: boolean;
  imageUrl?: string;
  asset?: {
    id: string;
    name: string;
    type: string;
    purpose: string;
    version: string;
    status: 'draft' | 'approved' | 'archived';
  };
  promptTokens?: number;
  generationTokens?: number;
  promptTps?: number;
  generationTps?: number;
  peakMemoryGb?: number;
  finishReason?: string;
};

const API = 'http://127.0.0.1:8787';

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${url}`, { ...init, credentials: "include" });
  if (!res.ok) {
    const raw = await res.text();
    let detail = "";
    try {
      const body = JSON.parse(raw) as { error?: { message?: string } | string };
      detail = typeof body.error === 'string' ? body.error : body.error?.message || "";
    } catch {
      // Keep the raw response when the local API did not return JSON.
    }
    throw new Error(detail || raw || `Local API returned ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const aiRuntimeApi = {
  status: () => json<AIRuntimeStatus>('/ai-runtime/status'),
  start: () => json<AIRuntimeStatus>('/ai-runtime/start', { method: 'POST' }),
  load: () => json<AIRuntimeStatus & { loadSeconds?: number }>('/ai-runtime/load', { method: 'POST' }),
  capabilities: () => json<{
    ok: true;
    data: {
      reasoning: { model: string; loaded: boolean; sharedWith: string };
      coding: { model: string; loaded: boolean; sharedWith: string };
      vision: { model: string | null; available: boolean; loaded: boolean };
      image: { model: string | null; available: boolean; loaded: boolean; modelLabel: string | null; defaultSize: ImageDimensions | null; sizes: ImagineSizeChoice[] };
    };
  }>('/ai-runtime/capabilities'),
  control: (capability: 'reasoning' | 'coding' | 'vision' | 'image', action: 'load' | 'unload') =>
    json<AIRuntimeStatus & { capability: string; action: string; drainedMs: number }>(
      `/ai-runtime/capabilities/${capability}/${action}`,
      { method: 'POST' },
    ),
  chat: (messages: Array<{ role: string; content: string }>, maxTokens = 768) =>
    json<AIRuntimeReply>('/ai-runtime/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, maxTokens }),
    }),
  reason: (messages: Array<{ role: string; content: string }>, maxTokens = 2048) =>
    json<AIRuntimeReply>('/ai-runtime/reason', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, maxTokens }),
    }),
  vision: (
    messages: Array<{ role: string; content: string }>,
    images: Array<{ name: string; dataUrl: string }>,
    maxTokens = 768,
  ) =>
    json<AIRuntimeReply>('/ai-runtime/vision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, images, maxTokens }),
    }),
  image: (prompt: string, options: { width?: number; height?: number; steps?: number; seed?: number } = {}) =>
    json<AIRuntimeReply>('/ai-runtime/image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, ...options }),
    }),
  cancel: () => json<{ ok: true; cancelled: boolean; mode?: 'chat' | 'reasoning'; reason?: string }>('/ai-runtime/cancel', { method: 'POST' }),
};
