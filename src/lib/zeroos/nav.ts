import type { AccessLevel, Capability, NavId } from "./types";
import {
  Box,
  Brain,
  Cpu,
  Eye,
  FileText,
  FolderKanban,
  HeartPulse,
  ImageIcon,
  LayoutGrid,
  MessageSquare,
  Network,
  Power,
  ScrollText,
  Settings2,
  Shield,
  ShieldCheck,
  Sparkles,
  Users,
  MemoryStick,
} from "lucide-react";

export type NavItem = {
  id: NavId;
  label: string;
  icon: typeof MessageSquare;
  capability?: Capability;
};

export const CAPABILITY_NAV: NavItem[] = [
  { id: "chat", label: "Chat", icon: MessageSquare, capability: "chat" },
  { id: "chat", label: "Reasoning", icon: Brain, capability: "reasoning" },
  { id: "chat", label: "Vision", icon: Eye, capability: "vision" },
  { id: "chat", label: "Image", icon: ImageIcon, capability: "image" },
];

export const USER_WORKSPACE: NavItem[] = [
  { id: "files", label: "Library", icon: FileText },
  { id: "projects", label: "Projects", icon: FolderKanban },
  { id: "memory", label: "Memory", icon: Sparkles },
  { id: "biovault", label: "BioVault", icon: HeartPulse },
];

export const ADVANCED_WORKSPACE: NavItem[] = [
  { id: "files", label: "Library", icon: FileText },
  { id: "projects", label: "Projects", icon: FolderKanban },
  { id: "knowledge", label: "Knowledge", icon: Box },
  { id: "memory", label: "Memory", icon: Sparkles },
  { id: "biovault", label: "BioVault", icon: HeartPulse },
];

// Fix 19 (the lead's call (AppArchitect) 09:07 CET; inventory O4): Activity was a "Not available yet" placeholder,
// so it is hidden from navigation and no longer an allowed route. ActivityView stays unreferenced by navigation.
export const ADVANCED_SYSTEM: NavItem[] = [
  { id: "models", label: "Models", icon: Cpu },
  { id: "system", label: "System", icon: Settings2 },
  { id: "permissions", label: "Permissions", icon: ShieldCheck },
];

export const ADMIN_NAV: NavItem[] = [
  { id: "users", label: "Users & Access", icon: Users },
  { id: "permissions", label: "Permissions", icon: Shield },
  { id: "models", label: "Models", icon: Cpu },
  { id: "ram", label: "Memory", icon: MemoryStick },
  { id: "system", label: "System", icon: LayoutGrid },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "logs", label: "Logs", icon: ScrollText },
  { id: "network", label: "Network", icon: Network },
  { id: "power", label: "Power", icon: Power },
  { id: "recovery", label: "Recovery", icon: Sparkles },
];

export const DEFAULT_NAV: Record<AccessLevel, NavId> = {
  user: "chat",
  advanced: "chat",
  admin: "system",
};

export function allowedNav(level: AccessLevel, imageAvailable: boolean): Set<NavId> {
  // Memory is a full page for every level (Fix B2, the Owner t1060u), so User Workspace Memory is a valid route.
  const set = new Set<NavId>(["chat", "imagine", "history", "files", "projects", "memory", "settings", "biovault"]);
  if (level === "advanced" || level === "admin") {
    // Keep the old route valid for existing sessions; Library is the browsing entry.
    set.add("assets");
    ADVANCED_WORKSPACE.forEach((n) => set.add(n.id));
    ADVANCED_SYSTEM.forEach((n) => set.add(n.id));
  }
  if (level === "admin") {
    ADMIN_NAV.forEach((n) => set.add(n.id));
    (["overview", "diagnostics", "storage", "backup"] as NavId[]).forEach((id) => set.add(id));
  }
  void imageAvailable;
  return set;
}

/**
 * Presentation level for navigation and administration surfaces. The persisted
 * `access` value is the saved conversation partition; on the local Mac seat it follows the chat
 * opened from Recents (every saved set is listed there), and administration surfaces open there.
 * `localSeat` is a viewport heuristic (useLocalMacSeat) and is `null` until known, so the
 * stored value alone applies. Presentation only: every host command still needs the
 * server's current host-Admin ticket.
 */
export function presentationAccess(access: AccessLevel, localSeat: boolean | null | undefined): AccessLevel {
  return localSeat === true ? "admin" : access;
}

export const ACCESS_COPY: Record<AccessLevel, { title: string; subtitle: string }> = {
  user: { title: "User", subtitle: "Everyday access" },
  advanced: { title: "Advanced", subtitle: "Workspace and settings" },
  admin: { title: "Administrator", subtitle: "Full system access" },
};
