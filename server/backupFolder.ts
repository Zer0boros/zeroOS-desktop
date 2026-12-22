import fs from "node:fs/promises";
import { constants, lstatSync } from "node:fs";
import path from "node:path";
import { durableWriteChecked } from "./lifecycleStoreIO.js";

const preferenceName = "backup-folder.json";
const invalidFolder = "Backup folder is unavailable. Reconnect its disk or choose another folder.";
const invalidPreference = "The saved backup folder could not be read. Choose a folder again.";

export type BackupFolder = { path: string; saved: boolean; error: string | null };
export type BackupFolderSelection = { path: string; device: string; inode: string };

function validPath(value: unknown): value is string {
  return typeof value === "string" && path.isAbsolute(value) && path.normalize(value) === value
    && value !== path.parse(value).root && Buffer.byteLength(value) <= 1024 && !/[\x00-\x1f\x7f]/.test(value);
}

function contains(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

export async function inspectBackupFolder(value: string): Promise<BackupFolderSelection> {
  if (!validPath(value)) throw new Error(invalidFolder);
  try {
    const before = await fs.lstat(value, { bigint: true });
    if (!before.isDirectory() || await fs.realpath(value) !== value) throw new Error(invalidFolder);
    await fs.access(value, constants.R_OK | constants.W_OK | constants.X_OK);
    const after = await fs.lstat(value, { bigint: true });
    if (!after.isDirectory() || after.dev !== before.dev || after.ino !== before.ino) throw new Error(invalidFolder);
    return { path: value, device: String(after.dev), inode: String(after.ino) };
  } catch {
    throw new Error(invalidFolder);
  }
}

export async function assertBackupFolder(captured: BackupFolderSelection): Promise<void> {
  const current = await inspectBackupFolder(captured.path);
  if (current.device !== captured.device || current.inode !== captured.inode) {
    throw new Error("Backup folder changed. Choose the folder again.");
  }
}

async function preferenceBytes(directory: string): Promise<string | null> {
  try {
    const parent = await fs.lstat(directory);
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o022) !== 0 || await fs.realpath(directory) !== directory) {
      throw new Error(invalidPreference);
    }
    const handle = await fs.open(path.join(directory, preferenceName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid?.() || (before.mode & 0o022) !== 0 || before.size > 8192) {
        throw new Error(invalidPreference);
      }
      const bytes = Buffer.alloc(8193);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      const after = await handle.stat();
      if (bytesRead !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error(invalidPreference);
      return bytes.subarray(0, bytesRead).toString("utf8");
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(invalidPreference);
  }
}

export function createBackupFolderPreference(directory: () => string, desktop: string, protectedPaths: (dataRoot?: string) => Promise<string[]>) {
  async function readSelection(): Promise<{ path: string; captured?: BackupFolderSelection }> {
    const bytes = await preferenceBytes(directory());
    if (bytes === null) return { path: desktop };
    try {
      const record = JSON.parse(bytes);
      if (!record || Object.keys(record).sort().join() !== "device,inode,path,version" || record.version !== 1
        || !validPath(record.path) || typeof record.device !== "string" || !/^\d+$/.test(record.device)
        || typeof record.inode !== "string" || !/^\d+$/.test(record.inode)) throw new Error();
      return { path: record.path, captured: { path: record.path, device: record.device, inode: record.inode } };
    } catch { throw new Error(invalidPreference); }
  }
  async function observe(): Promise<BackupFolder> {
    let selected;
    try { selected = await readSelection(); }
    catch { return { path: "", saved: false, error: invalidPreference }; }
    try {
      if (selected.captured) await assertBackupFolder(selected.captured);
      else await inspectBackupFolder(selected.path);
      return { path: selected.path, saved: !!selected.captured, error: null };
    } catch (error) { return { path: selected.path, saved: !!selected.captured, error: (error as Error).message }; }
  }
  async function catalog(): Promise<BackupFolderSelection> {
    const { path, captured } = await readSelection();
    const folder = await inspectBackupFolder(path);
    if (captured && (folder.device !== captured.device || folder.inode !== captured.inode)) {
      throw new Error("Backup folder changed. Choose the folder again.");
    }
    return folder;
  }
  async function assertDestination(folder: BackupFolderSelection, dataRoot?: string): Promise<void> {
    for (const protectedPath of await protectedPaths(dataRoot)) {
      const canonical = await fs.realpath(protectedPath);
      if (contains(canonical, folder.path)) throw new Error("Choose a backup folder outside zeroOS data, configuration and program files.");
    }
    await assertBackupFolder(folder);
  }
  async function select(value: string): Promise<BackupFolderSelection> {
    const folder = await inspectBackupFolder(value);
    await assertDestination(folder);
    return folder;
  }
  async function remember(folder: BackupFolderSelection, valid: () => boolean): Promise<void> {
    const parent = directory();
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    const before = await preferenceBytes(parent);
    await assertBackupFolder(folder);
    const check = () => {
      if (!valid()) throw new Error("Backup folder selection ended.");
      const current = lstatSync(folder.path, { bigint: true });
      if (!current.isDirectory() || String(current.dev) !== folder.device || String(current.ino) !== folder.inode) {
        throw new Error("Backup folder changed. Choose the folder again.");
      }
    };
    await durableWriteChecked(parent, preferenceName, JSON.stringify({ version: 1, ...folder }) + "\n", before, check);
  }
  return { observe, catalog, select, remember, assertDestination };
}
