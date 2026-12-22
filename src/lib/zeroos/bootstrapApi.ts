export type BootStageState =
  | "pending"
  | "running"
  | "ready"
  | "optional"
  | "waiting"
  | "failed";

export type BootstrapStage = {
  name: string;
  state: BootStageState;
  message: string;
};

export type BootstrapState =
  | "idle"
  | "starting"
  | "running"
  | "ready"
  | "failed";

export type BootstrapStatus = {
  state: BootstrapState;
  completedIndex: number;
  complete: boolean;
  stage?: string;
  message?: string;
  stages?: BootstrapStage[];
};

const API = "http://127.0.0.1:8787";

async function request<T>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...options,
    cache: "no-store",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options?.headers ?? {}),
    },
  });

  if (!response.ok) {
    throw new Error(`Local API returned ${response.status}`);
  }

  return (await response.json()) as T;
}

export function startBootstrap(): Promise<BootstrapStatus> {
  return request<BootstrapStatus>(`${API}/bootstrap/start`, {
    method: "POST",
  });
}

export function pollBootstrap(): Promise<BootstrapStatus> {
  return request<BootstrapStatus>(`${API}/bootstrap/status`);
}

export function tickBootstrap(): Promise<BootstrapStatus> {
  return request<BootstrapStatus>(`${API}/bootstrap/tick`, {
    method: "POST",
  });
}
