import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const CONTROL_LIMIT = 16 * 1024 * 1024;

export type BackupArtifactIdentity = {
  fingerprint: string;
  capturedAt: string | null;
};

type ControlSnapshot = {
  identity: string;
  digest: string | null;
  text: string | null;
};

type PathSnapshot = {
  identity: string;
  terminal: boolean;
};

export type BackupArtifactInspectionOptions = {
  beforePathLookup?: (relativePath: string) => void | Promise<void>;
  afterControlAdmission?: (name: string) => void | Promise<void>;
  onControlRead?: (name: string, requestedBytes: number, actualBytes: number) => void;
};

function statIdentity(item: Awaited<ReturnType<typeof fs.lstat>>): string {
  const type = item.isDirectory() ? "directory" : item.isFile() ? "file" : item.isSymbolicLink() ? "link" : "other";
  return [type, item.dev, item.ino, item.mode, item.nlink, item.size, item.mtimeMs, item.ctimeMs].join(":");
}

async function currentSnapshot(target: string): Promise<PathSnapshot> {
  try {
    const item = await fs.lstat(target);
    return { identity: statIdentity(item), terminal: !item.isDirectory() };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { identity: "missing", terminal: true };
    return { identity: `error:${code ?? "unknown"}`, terminal: true };
  }
}

async function readControl(root: string, name: string, options: BackupArtifactInspectionOptions): Promise<ControlSnapshot> {
  const target = path.join(root, name);
  let before;
  try {
    before = await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { identity: "missing", digest: null, text: null };
    throw error;
  }
  const beforeIdentity = statIdentity(before);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > CONTROL_LIMIT) {
    return { identity: beforeIdentity, digest: null, text: null };
  }
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (statIdentity(await handle.stat()) !== beforeIdentity) throw new Error(`Backup control changed while opening: ${name}.`);
    await options.afterControlAdmission?.(name);
    const content = Buffer.allocUnsafe(before.size + 1);
    let bytesRead = 0;
    while (bytesRead < content.length) {
      const result = await handle.read(content, bytesRead, content.length - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    options.onControlRead?.(name, content.length, bytesRead);
    if (bytesRead !== before.size) throw new Error(`Backup control changed while reading: ${name}.`);
    if (statIdentity(await handle.stat()) !== beforeIdentity) throw new Error(`Backup control changed while reading: ${name}.`);
    const stableContent = content.subarray(0, bytesRead);
    return {
      identity: beforeIdentity,
      digest: createHash("sha256").update(stableContent).digest("hex"),
      text: stableContent.toString("utf8"),
    };
  } finally {
    await handle.close();
  }
}

function manifestPaths(text: string | null): string[] | null {
  if (text === null || !text || text.length > CONTROL_LIMIT || !text.endsWith("\n") || text.includes("\r")) return null;
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const line of text.slice(0, -1).split("\n")) {
    if (!/^[0-9a-f]{64} {2}/.test(line)) return null;
    const relative = line.slice(66);
    if (!relative || relative.startsWith("/") || relative.includes("\\") || relative !== path.posix.normalize(relative)) return null;
    const parts = relative.split("/");
    if (parts.length < 2 || (parts[0] !== "ZeroOS" && parts[0] !== ".zeroos") || parts.some((part) => !part || part === "." || part === "..")) return null;
    if (seen.has(relative)) return null;
    seen.add(relative);
    paths.push(relative);
  }
  return paths;
}

function captureTime(text: string | null): string | null {
  if (text === null) return null;
  const values = text.split("\n").filter((line) => line.startsWith("createdAt="));
  if (values.length !== 1) return null;
  const value = values[0]!.slice("createdAt=".length);
  return Number.isFinite(Date.parse(value)) ? value : null;
}

/**
 * Build a cheap identity for one backup without hashing payload bytes. The
 * bounded control files are read, and every manifest-listed path component is
 * represented by filesystem identity and metadata.
 */
export async function inspectBackupArtifact(
  backupRoot: string,
  options: BackupArtifactInspectionOptions = {},
): Promise<BackupArtifactIdentity> {
  const rootBefore = await fs.lstat(backupRoot);
  if (!rootBefore.isDirectory() || rootBefore.isSymbolicLink()) throw new Error("Backup artifact is not a real directory.");
  const rootIdentity = statIdentity(rootBefore);
  const info = await readControl(backupRoot, "BACKUP-INFO.txt", options);
  const manifest = await readControl(backupRoot, "MANIFEST.sha256", options);
  const listed = manifestPaths(manifest.text);
  const entries = new Map<string, PathSnapshot>();
  if (listed !== null) {
    for (const relative of listed) {
      let prefix = "";
      for (const component of relative.split("/")) {
        prefix = prefix ? `${prefix}/${component}` : component;
        const cached = entries.get(prefix);
        if (cached) {
          if (cached.terminal) break;
          continue;
        }
        await options.beforePathLookup?.(prefix);
        const components = prefix.split("/");
        let ancestor = "";
        for (const ancestorComponent of components.slice(0, -1)) {
          ancestor = ancestor ? `${ancestor}/${ancestorComponent}` : ancestorComponent;
          const observed = entries.get(ancestor);
          if (!observed || observed.terminal) throw new Error(`Backup path has an unsafe cached ancestor: ${ancestor}.`);
          const current = await currentSnapshot(path.join(backupRoot, ...ancestor.split("/")));
          if (current.identity !== observed.identity || current.terminal) throw new Error(`Backup path ancestor changed during identity inspection: ${ancestor}.`);
        }
        const value = await currentSnapshot(path.join(backupRoot, ...components));
        entries.set(prefix, value);
        if (value.terminal) break;
      }
    }
  }

  for (const [relative, observed] of entries) {
    const current = await currentSnapshot(path.join(backupRoot, ...relative.split("/")));
    if (current.identity !== observed.identity || current.terminal !== observed.terminal) throw new Error(`Backup path changed during identity inspection: ${relative}.`);
  }
  if ((await currentSnapshot(backupRoot)).identity !== rootIdentity) throw new Error("Backup artifact changed during identity inspection.");
  if ((await currentSnapshot(path.join(backupRoot, "BACKUP-INFO.txt"))).identity !== info.identity) throw new Error("Backup metadata changed during identity inspection.");
  if ((await currentSnapshot(path.join(backupRoot, "MANIFEST.sha256"))).identity !== manifest.identity) throw new Error("Backup manifest changed during identity inspection.");

  const fingerprint = createHash("sha256").update(JSON.stringify({
    schemaVersion: 1,
    root: rootIdentity,
    info: { identity: info.identity, digest: info.digest },
    manifest: { identity: manifest.identity, digest: manifest.digest, parsed: listed !== null },
    entries: [...entries.entries()].map(([relative, item]) => [relative, item.identity]),
  })).digest("hex");
  return { fingerprint, capturedAt: captureTime(info.text) };
}
