import type { AccountKind, GrantId, OsUser } from "./types";

export const STANDARD_GRANTS: GrantId[] = ["chat", "image", "files", "biovault"];

export const GRANT_META: Record<
  GrantId,
  { label: string; allows: string[]; denies: string[]; group: "default" | "extra" | "admin" }
> = {
  chat: { label: "Chat", allows: ["Talk with the Main Assistant"], denies: [], group: "default" },
  image: { label: "Limited image generation", allows: ["Request still images when that capability is ready"], denies: [], group: "default" },
  files: { label: "File analysis", allows: ["Upload and submit files for analysis in your workspace"], denies: [], group: "default" },
  biovault: { label: "Own BioVault", allows: ["Health-related records inside your own workspace"], denies: ["Anyone else’s health data"], group: "default" },
  system_view: {
    label: "System View",
    allows: ["CPU", "GPU", "RAM", "System status", "Resource information"],
    denies: ["Change permissions", "Manage users", "Install models", "Change security", "Destructive actions"],
    group: "extra",
  },
  resource_view: {
    label: "Resource & Performance",
    allows: ["View CPU, GPU and RAM pressure over time"],
    denies: ["Change residency or unload models"],
    group: "extra",
  },
  active_models: {
    label: "Active Models",
    allows: ["See which capabilities are resident"],
    denies: ["Load or unload models"],
    group: "extra",
  },
  ram_police: {
    label: "RAM Police",
    allows: ["Read memory residency and pressure"],
    denies: ["Force-unload without a permitted operation"],
    group: "extra",
  },
  job_management: {
    label: "Job Management",
    allows: ["Queue jobs", "Cancel jobs", "Pause or resume permitted agents"],
    denies: ["Approve models", "Change security"],
    group: "extra",
  },
  approved_model_control: {
    label: "Approved Model Control",
    allows: ["Load or unload already-approved models"],
    denies: ["Install new models", "Change the allow-list"],
    group: "extra",
  },
  storage_status: {
    label: "Storage Status",
    allows: ["View volume connection and free space"],
    denies: ["Disconnect or format volumes"],
    group: "extra",
  },
  service_lock: {
    label: "zeroOS Lock / Service Restart",
    allows: ["Lock the session", "Restart zeroOS services"],
    denies: ["Shut down the Mac", "Wipe data"],
    group: "extra",
  },
  delegation: {
    label: "Delegation",
    allows: ["Grant only the permissions Admin marked as delegable"],
    denies: ["Admin", "User administration", "Model approval", "Security configuration"],
    group: "extra",
  },
};

export function kindLabel(kind: AccountKind) {
  if (kind === "personal") return "Personal";
  if (kind === "admin") return "Admin";
  return "Standard user";
}

export function statusLabel(status: OsUser["status"]) {
  switch (status) {
    case "active":
      return "Active";
    case "pending":
      return "Pending approval";
    case "disabled":
      return "Disabled";
    case "rejected":
      return "Rejected";
    case "not_configured":
      return "Not configured";
  }
}

export function accessSummary(user: OsUser) {
  if (user.status === "not_configured") return "—";
  // A grant id this build does not know (an old record) is never named.
  const extra = user.grants.filter((g) => Object.hasOwn(GRANT_META, g) && !STANDARD_GRANTS.includes(g));
  if (!extra.length) return "Baseline";
  return extra.map((g) => `+ ${GRANT_META[g].label}`).join(" · ");
}

export function formatSignInShort(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  const now = new Date();
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  if (d.toDateString() === yest.toDateString()) return `Yesterday ${time}`;
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatSignInFull(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatSessionLength(minutes?: number, open?: boolean) {
  if (minutes == null) return "—";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const body = h > 0 ? `${h} h ${String(m).padStart(2, "0")} m` : `${m} min`;
  return open ? `${body} · still open` : body;
}

export function formatSignedOut(iso?: string, open?: boolean) {
  if (open) return "Still signed in";
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
