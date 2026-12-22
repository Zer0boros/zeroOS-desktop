import type {
  DataRootInfo,
  ConfiguredDataRoot,
  DataRootCandidate,
  StorageFolderSelection,
  DataRootResult,
  ZeroOSDataRootOps,
} from "./dataRoot";

const API_BASE = "http://127.0.0.1:8787";

async function request<T>(
  endpoint: string,
  options?: RequestInit,
): Promise<DataRootResult<T>> {
  try {
    const response = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
    });

    const body = (await response.json()) as DataRootResult<T>;

    if (!response.ok) {
      return body;
    }

    return body;
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "PATH_MISSING",
        message:
          error instanceof Error
            ? error.message
            : "Unable to reach the zeroOS local API.",
      },
    };
  }
}

export const dataRootApi: Omit<ZeroOSDataRootOps, "status"> & {
  configured(): Promise<DataRootResult<ConfiguredDataRoot>>;
  browse(): Promise<DataRootResult<StorageFolderSelection>>;
  status(path: string): Promise<DataRootResult<DataRootCandidate>>;
} = {
  configured() { return request<ConfiguredDataRoot>("/data-root/configured"); },
  browse() { return request<StorageFolderSelection>("/data-root/browse", { method: "POST" }); },
  status(path) {
    return request<DataRootCandidate>(
      `/data-root/status?path=${encodeURIComponent(path)}`,
    );
  },

  create(path, expectedConfiguredIdentity) {
    return request<DataRootInfo>("/data-root/create", {
      method: "POST",
      body: JSON.stringify({ path, expectedConfiguredIdentity }),
    });
  },

  adopt(path, expectedConfiguredIdentity) {
    return request<DataRootInfo>("/data-root/adopt", {
      method: "POST",
      body: JSON.stringify({ path, expectedConfiguredIdentity }),
    });
  },

  repair(path) {
    return request<DataRootInfo>("/data-root/repair", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
  },

  move(fromPath, toPath) {
    return request<DataRootInfo>("/data-root/move", {
      method: "POST",
      body: JSON.stringify({ from: fromPath, to: toPath, confirm: true }),
    });
  },
};
