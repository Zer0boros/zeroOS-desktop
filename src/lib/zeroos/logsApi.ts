import { boundedJsonRead, type BoundedReadOptions } from "./boundedJsonRead";

export type SystemLogEntry = {
  id: string;
  at: string;
  source: string;
  level: "INFO" | "WARN" | "ERROR";
  message: string;
};

const API = "http://127.0.0.1:8787";

export async function getSystemLogs(options: BoundedReadOptions = {}): Promise<SystemLogEntry[]> {
  const { response, body } = await boundedJsonRead<{
    ok?: boolean;
    data?: SystemLogEntry[];
    error?: { message?: string };
  }>(`${API}/logs`, { cache: "no-store", credentials: "include" }, options, "System logs read");
  if (!response.ok || !Array.isArray(body.data)) {
    throw new Error(body.error?.message || `System logs unavailable (${response.status})`);
  }
  return body.data;
}
