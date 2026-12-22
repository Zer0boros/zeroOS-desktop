export const LAYOUT_VERSION = 1;

export const ZEROOS_LAYOUT = [
  "conversations",
  "library",
  "projects",
  "biovault",
  "memory",
  "assets",
  "models",
] as const;

export type ZeroOSLayoutDir = (typeof ZEROOS_LAYOUT)[number];

export const MARKER_FILE = ".zeroos-root";
export const RELOCATION_INCOMPLETE_FILE = ".zeroos-relocation-incomplete.json";

export type DataRootStatus = "available" | "missing" | "not_writable" | "not_mounted";

export type DataRootErrorCode =
  | "UNSAFE_PATH"
  | "CONFIG_STALE"
  | "NOT_MOUNTED"
  | "NOT_WRITABLE"
  | "PATH_MISSING"
  | "MARKER_MISSING"
  | "UNRELATED_CONTENTS"
  | "ALREADY_A_ROOT"
  | "MOVE_SOURCE_INVALID"
  | "MOVE_DEST_NOT_EMPTY"
  | "MOVE_LIFECYCLE_UNSAFE"
  | "MOVE_CONFLICT"
  | "MOVE_SOURCE_NOT_CONFIGURED"
  | "MOVE_PATH_NESTED"
  | "MOVE_COPY_FAILED"
  | "MOVE_CONFIG_FAILED"
  | "MOVE_SOURCE_CLEANUP_FAILED"
  | "RELOCATION_INCOMPLETE";

export type DataRootError = { code: DataRootErrorCode; message: string };

export type DataRootResult<T> = { ok: true; data: T } | { ok: false; error: DataRootError };

export type DataRootInfo = {
  path: string;
  status: DataRootStatus;
  hasMarker: boolean;
  presentDirs: ZeroOSLayoutDir[];
  missingDirs: ZeroOSLayoutDir[];
  hasForeignEntries: boolean;
  usage: DataRootUsage | null;
  relocationState?: "incomplete";
  relocation?: { previousRoot: string; message: string; warning?: string };
};

export type DataRootUsage = {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
};

export type ConfiguredDataRoot = { path: string; identity: string; populated: boolean; info: DataRootInfo };
export type DataRootCandidate = DataRootInfo & { configuredIdentity: string; configuredPath: string; current: boolean; currentPopulated: boolean };
export type StorageFolderSelection = { cancelled: true } | { cancelled: false; path: string };

export interface ZeroOSDataRootOps {
  status(path: string): Promise<DataRootResult<DataRootInfo>>;
  create(path: string, expectedConfiguredIdentity?: string): Promise<DataRootResult<DataRootInfo>>;
  adopt(path: string, expectedConfiguredIdentity?: string): Promise<DataRootResult<DataRootInfo>>;
  repair(path: string): Promise<DataRootResult<DataRootInfo>>;
  move(fromPath: string, toPath: string): Promise<DataRootResult<DataRootInfo>>;
}

function normalize(path: string): string {
  const trimmed = path.trim();
  return trimmed.length > 1 && trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

function err(code: DataRootErrorCode, message: string): DataRootResult<never> {
  return { ok: false, error: { code, message } };
}

export class InMemoryDataRootOps implements ZeroOSDataRootOps {
  private tree = new Map<string, Set<string>>();
  private readOnly = new Set<string>();
  private unmounted = new Set<string>();

  simulateUnmount(prefix: string) {
    this.unmounted.add(normalize(prefix));
  }
  simulateRemount(prefix: string) {
    this.unmounted.delete(normalize(prefix));
  }
  simulateReadOnly(path: string, ro = true) {
    const p = normalize(path);
    ro ? this.readOnly.add(p) : this.readOnly.delete(p);
  }
  seedUnrelatedEntry(path: string, name: string) {
    this.makeDir(path);
    this.tree.get(normalize(path))!.add(name);
  }
  isPrefixUnmounted(prefix: string) {
    return this.unmounted.has(normalize(prefix));
  }

  private exists(path: string) {
    return this.tree.has(normalize(path));
  }
  private makeDir(path: string) {
    const p = normalize(path);
    if (!this.tree.has(p)) this.tree.set(p, new Set());
  }
  private addChild(parentPath: string, name: string) {
    this.makeDir(parentPath);
    this.tree.get(normalize(parentPath))!.add(name);
  }
  private isMounted(path: string) {
    const p = normalize(path);
    for (const prefix of this.unmounted) {
      if (p === prefix || p.startsWith(`${prefix}/`)) return false;
    }
    return true;
  }
  private isWritable(path: string) {
    return !this.readOnly.has(normalize(path));
  }

  private inspect(path: string): DataRootInfo {
    const p = normalize(path);
    const mounted = this.isMounted(p);
    const exists = this.exists(p);
    const writable = this.isWritable(p);
    const children = this.tree.get(p) ?? new Set<string>();
    const hasMarker = children.has(MARKER_FILE);
    const presentDirs = ZEROOS_LAYOUT.filter((d) => children.has(d));
    const missingDirs = ZEROOS_LAYOUT.filter((d) => !children.has(d));
    const known = new Set<string>([MARKER_FILE, RELOCATION_INCOMPLETE_FILE, ...ZEROOS_LAYOUT]);
    const hasForeignEntries = [...children].some((c) => !known.has(c));
    const relocationState = children.has(RELOCATION_INCOMPLETE_FILE) ? "incomplete" as const : undefined;
    let status: DataRootStatus;
    if (!mounted) status = "not_mounted";
    else if (!exists) status = "missing";
    else if (!writable) status = "not_writable";
    else status = "available";
    return { path: p, status, hasMarker, presentDirs, missingDirs, hasForeignEntries, usage: null, ...(relocationState ? { relocationState } : {}) };
  }

  async status(path: string): Promise<DataRootResult<DataRootInfo>> {
    return { ok: true, data: this.inspect(path) };
  }

  async create(path: string): Promise<DataRootResult<DataRootInfo>> {
    const info = this.inspect(path);
    if (info.relocationState === "incomplete") return err("RELOCATION_INCOMPLETE", `${info.path} contains an unfinished data-root relocation.`);
    if (info.status === "not_mounted") {
      return err("NOT_MOUNTED", `${info.path} is on a volume that isn't currently attached.`);
    }
    if (info.status === "not_writable") {
      return err("NOT_WRITABLE", `${info.path} exists but can't be written to.`);
    }
    if (this.exists(info.path)) {
      if (info.hasMarker) {
        return err("ALREADY_A_ROOT", `${info.path} is already a zeroOS root. Use adopt or repair instead.`);
      }
      const children = this.tree.get(info.path)!;
      if (children.size > 0) {
        return err(
          "UNRELATED_CONTENTS",
          `${info.path} already has files zeroOS doesn't recognize. Choose an empty folder, or use adopt if this is meant to be an existing root.`,
        );
      }
    }
    this.makeDir(info.path);
    this.addChild(info.path, MARKER_FILE);
    for (const dir of ZEROOS_LAYOUT) {
      this.makeDir(`${info.path}/${dir}`);
      this.addChild(info.path, dir);
    }
    return { ok: true, data: this.inspect(info.path) };
  }

  async adopt(path: string): Promise<DataRootResult<DataRootInfo>> {
    const info = this.inspect(path);
    if (info.relocationState === "incomplete") return err("RELOCATION_INCOMPLETE", `${info.path} contains an unfinished data-root relocation and cannot be adopted.`);
    if (info.status === "not_mounted") {
      return err("NOT_MOUNTED", `${info.path} is on a volume that isn't currently attached.`);
    }
    if (info.status === "missing") {
      return err("PATH_MISSING", `Nothing exists at ${info.path} yet. Use create instead.`);
    }
    if (info.status === "not_writable") {
      return err("NOT_WRITABLE", `${info.path} exists but can't be written to.`);
    }
    if (info.hasMarker) return { ok: true, data: info };
    const children = this.tree.get(info.path) ?? new Set<string>();
    if (children.size === 0) {
      return err("MARKER_MISSING", `${info.path} is empty — there's nothing to adopt. Use create instead.`);
    }
    return err(
      "UNRELATED_CONTENTS",
      `${info.path} has files zeroOS doesn't recognize and no zeroOS marker. Confirm with the user before adopting it — zeroOS won't do this silently.`,
    );
  }

  async repair(path: string): Promise<DataRootResult<DataRootInfo>> {
    const info = this.inspect(path);
    if (info.relocationState === "incomplete") return err("RELOCATION_INCOMPLETE", `${info.path} contains an unfinished data-root relocation and cannot be repaired.`);
    if (info.status === "not_mounted") {
      return err("NOT_MOUNTED", `${info.path} is on a volume that isn't currently attached.`);
    }
    if (info.status === "missing") {
      return err("PATH_MISSING", `Nothing exists at ${info.path}. Use create or adopt first.`);
    }
    if (info.status === "not_writable") {
      return err("NOT_WRITABLE", `${info.path} exists but can't be written to.`);
    }
    if (!info.hasMarker && info.presentDirs.length === 0) {
      return err("MARKER_MISSING", `${info.path} isn't a recognized zeroOS root. Use adopt or create instead.`);
    }
    if (!info.hasMarker) this.addChild(info.path, MARKER_FILE);
    for (const dir of info.missingDirs) {
      this.makeDir(`${info.path}/${dir}`);
      this.addChild(info.path, dir);
    }
    return { ok: true, data: this.inspect(info.path) };
  }

  async move(fromPath: string, toPath: string): Promise<DataRootResult<DataRootInfo>> {
    const from = this.inspect(fromPath);
    const to = this.inspect(toPath);
    if (from.status === "not_mounted") {
      return err("NOT_MOUNTED", `${from.path} is on a volume that isn't currently attached.`);
    }
    if (from.status === "missing" || !from.hasMarker) {
      return err("MOVE_SOURCE_INVALID", `${from.path} isn't a recognized zeroOS root.`);
    }
    if (from.status === "not_writable") {
      return err("NOT_WRITABLE", `${from.path} is read-only — can't move from here.`);
    }
    if (to.status === "not_mounted") {
      return err("NOT_MOUNTED", `${to.path} is on a volume that isn't currently attached.`);
    }
    if (to.hasMarker) {
      return err("ALREADY_A_ROOT", `${to.path} is already a zeroOS root. Adopt it instead of moving into it.`);
    }
    if (this.exists(to.path) && (this.tree.get(to.path)?.size ?? 0) > 0) {
      return err("MOVE_DEST_NOT_EMPTY", `${to.path} isn't empty. Choose an empty folder for the move.`);
    }
    if (to.status === "not_writable") {
      return err("NOT_WRITABLE", `${to.path} exists but can't be written to.`);
    }
    const fromChildren = this.tree.get(from.path) ?? new Set<string>();
    this.tree.set(to.path, new Set(fromChildren));
    for (const dir of ZEROOS_LAYOUT) {
      const fromDir = `${from.path}/${dir}`;
      const toDir = `${to.path}/${dir}`;
      if (this.tree.has(fromDir)) {
        this.tree.set(toDir, new Set(this.tree.get(fromDir)));

      }
    }

    return { ok: true, data: this.inspect(to.path) };
  }
}

export const DATA_LOCATION_PRESETS = [
  { path: "~/ZeroOS", label: "This Mac", hint: "Internal disk — use this on a MacBook" },
  { path: "/Volumes/ZeroOS/ZeroOS", label: "External volume", hint: "When the external SSD is attached" },
] as const;
