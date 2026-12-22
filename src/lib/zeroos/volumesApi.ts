export type VolumeInfo = {
  id: string;
  name: string;
  mountPoint: string | null;
  totalBytes: number | null;
  usedBytes: number | null;
  freeBytes: number | null;
  fileSystem: string | null;
  kind: "internal" | "external" | "unknown";
  state: "mounted" | "connected-unmounted";
};

export type VolumeInventory = {
  available: boolean;
  source: "diskutil" | "unavailable";
  volumes: VolumeInfo[];
  message: string | null;
};

export type VolumeEjectOutcome = {
  message: string;
  volume: VolumeInfo;
  inventory: VolumeInventory;
};

export function isAttachedUserVolume(volume: VolumeInfo): boolean {
  return volume.kind === "external"
    && volume.state === "mounted"
    && typeof volume.mountPoint === "string"
    && volume.mountPoint.startsWith("/Volumes/")
    && Boolean(volume.fileSystem);
}

const API = "http://127.0.0.1:8787";

export async function getVolumeInventory(): Promise<VolumeInventory> {
  const response = await fetch(`${API}/storage/volumes`, { cache: "no-store", credentials: "include" });
  const body = await response.json() as { ok?: boolean; data?: VolumeInventory; error?: { message?: string } | string };
  if (!response.ok) {
    const detail = typeof body.error === "string" ? body.error : body.error?.message ?? `Local API returned ${response.status}`;
    throw new Error(detail);
  }
  return body.data ?? { available: false, source: "unavailable", volumes: [], message: "Volume inventory unavailable." };
}

export async function ejectVolume(volumeId: string): Promise<VolumeEjectOutcome> {
  const response = await fetch(`${API}/storage/volumes/eject`, {
    method: "POST",
    cache: "no-store",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ volumeId }),
  });
  const body = await response.json() as { ok?: boolean; data?: VolumeEjectOutcome; error?: { message?: string } | string };
  if (!response.ok) {
    const detail = typeof body.error === "string" ? body.error : body.error?.message ?? `Local API returned ${response.status}`;
    throw new Error(detail);
  }
  if (!body.data) throw new Error("The Supervisor did not return an eject result.");
  return body.data;
}
