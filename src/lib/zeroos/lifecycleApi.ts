import type { CodingEngineOverview } from '../../../shared/contracts/codingEngineOverview';
import { parseRuntimeAvailabilityV2, runtimeAvailabilityPresentation } from '../../../shared/contracts/runtimeAvailability';
import type { Lifecycle } from "./types";
import { boundedJsonRead, type BoundedReadOptions } from "./boundedJsonRead";
import { rememberLogLocations } from "./logLocation";

export type SupervisorStageState =
  | "pending"
  | "running"
  | "ready"
  | "optional"
  | "waiting"
  | "failed";

export type SupervisorStage = {
  name: string;
  state: SupervisorStageState;
  message: string;
};

export type AIRuntimeStatus = {
  state: "stopped" | "starting" | "ready" | "error";
  runtime: "mlx-lm";
  model: string;
  device?: string;
  loaded: boolean;
  reasoningAvailable?: boolean;
  visionAvailable?: boolean;
  visionLoaded?: boolean;
  visionModel?: string;
  imageAvailable?: boolean;
  imageLoaded?: boolean;
  previousImageLoaded?: boolean;
  imageModel?: string;
  /** When the last completed direct-MLX reply finished (epoch ms); the two figures below belong to that reply only. */
  lastReplyAt?: number;
  lastInferencePeakGb?: number;
  lastGenerationTps?: number;
  error?: string;
  diagnostic?: string;
};

export type RecoveryEvent = {
  at: string;
  message: string;
};

export type RecoveryStatus = {
  state: "idle" | "required" | "running" | "failed" | "complete";
  reason: string;
  progress: number;
  checks: SupervisorStage[];
  events: RecoveryEvent[];
};

import type { LifecycleAuditEvent } from "../../../shared/contracts/lifecycleAudit";
export type { LifecycleAuditEvent } from "../../../shared/contracts/lifecycleAudit";

export type SupervisorStatus = {
  lifecycle: Lifecycle;
  shutdownCompletedAt?: string | null;
  message: string;
  bootIndex: number;
  stopIndex: number;
  bootStages: SupervisorStage[];
  stopStages: SupervisorStage[];
  runtime: AIRuntimeStatus;
  codingInference?: CodingEngineOverview;
  acceptingAIRequests: boolean;
  recovery: RecoveryStatus;
  sessionMarkerPath: string;
  recoveryLogPath: string;
  lifecycleAuditPath: string;
  /** M5: present only with a phone link; 'ready' only after the link reports ready. */
  phoneLink?: 'configured' | 'starting' | 'ready' | 'failed';
};

const API = "http://127.0.0.1:8787";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    cache: "no-store",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  const body = (await response.json()) as T & { error?: { message?: string } | string };

  if (!response.ok) {
    const detail =
      typeof body.error === "string"
        ? body.error
        : body.error?.message ?? `Local API returned ${response.status}`;
    throw Object.assign(new Error(detail), { status: response.status });
  }

  return body;
}

/**
 * X review L-2: status reads are bounded (like the 3 s session check in sessionApi.ts), so a hung
 * /lifecycle/status still fails and the startup "Supervisor unavailable" deadline is reached.
 * Only reads get this; lifecycle commands (start/stop/restart/recover) keep their own wait.
 */
export const STATUS_READ_TIMEOUT_MS = 3_000;

export function getSupervisorStatus(timeoutMs = STATUS_READ_TIMEOUT_MS, view?: "overview") {
  const path = view === "overview" ? "/lifecycle/status?codingEngine=1" : "/lifecycle/status";
  return request<SupervisorStatus>(path, { signal: AbortSignal.timeout(timeoutMs) })
    .then((status) => { rememberLogLocations(status); return status; });
}

export function startSupervisor() {
  return request<SupervisorStatus>("/lifecycle/start", { method: "POST" });
}

export function stopSupervisor(identity?: import('../../../shared/contracts/chatShutdown').ChatShutdownIdentity | null) {
  return request<SupervisorStatus>("/lifecycle/stop?wait=terminal", { method: "POST",
    ...(identity === undefined ? {} : { body: JSON.stringify({ chatShutdown: identity }) }) });
}

export function restartSupervisor() {
  return request<{ ok: true; data: SupervisorStatus }>("/lifecycle/restart", { method: "POST" }).then((response) => response.data);
}

export function recoverSupervisor() {
  return request<SupervisorStatus>("/lifecycle/recover", { method: "POST" });
}

export async function getLifecycleAudit(options: BoundedReadOptions = {}) {
  const { response, body } = await boundedJsonRead<{
    ok?: boolean;
    data?: LifecycleAuditEvent[];
    error?: { message?: string } | string;
  }>(`${API}/lifecycle/audit`, {
    cache: "no-store",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
  }, options, "Lifecycle audit read");
  if (!response.ok || body.ok !== true || !Array.isArray(body.data)) {
    const detail = typeof body.error === "string"
      ? body.error
      : body.error?.message ?? `Lifecycle audit unavailable (${response.status})`;
    throw new Error(detail);
  }
  return { ok: true as const, data: body.data };
}

export async function getRuntimeAvailabilityFacts(timeoutMs = STATUS_READ_TIMEOUT_MS) {
  return parseRuntimeAvailabilityV2(await request<unknown>('/runtime/availability?schema=2', { signal: AbortSignal.timeout(timeoutMs) }));
}

export async function getRuntimeAvailability(timeoutMs = STATUS_READ_TIMEOUT_MS) {
  const view = await getRuntimeAvailabilityFacts(timeoutMs);
  return {
    lifecycle: view.service.lifecycle,
    chatSelection: view.chat.selection,
    runtime: {...runtimeAvailabilityPresentation(view), reasoningAvailable: view.reasoning === 'available'},
  };
}
