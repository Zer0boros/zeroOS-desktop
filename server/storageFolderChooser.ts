import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execute = promisify(execFile);
const CANCELLED = '__ZEROOS_CANCELLED__';
const TIMED_OUT = '__ZEROOS_PICKER_TIMED_OUT__';
const SCRIPT = [
  'try',
  'set chosenFolder to choose folder with prompt "Choose a zeroOS data folder (no storage change yet)"',
  'POSIX path of chosenFolder',
  'on error number -128',
  `return "${CANCELLED}"`,
  'end try',
].join('\n');
const UNAVAILABLE = 'Folder chooser unavailable. Enter a path manually.';
export class FolderPickerTimedOut extends Error {
  constructor() { super(UNAVAILABLE); }
}

function hitProcessTimeout(error: unknown) {
  // execFile owns this child. Its timeout kills with SIGTERM and no exit code.
  // An external signal leaves killed false; an output limit carries a string code.
  return error instanceof Error && 'killed' in error && error.killed === true
    && 'signal' in error && error.signal === 'SIGTERM' && 'code' in error && error.code === null;
}
type Runner = (file: string, args: string[], options: { timeout: number; maxBuffer: number; encoding: 'utf8' }) => Promise<{ stdout: string }>;

const folderPrompts = {
  storage: 'choose folder with prompt "Choose a zeroOS data folder (no storage change yet)"',
  build: 'choose folder with prompt "Choose a Build project parent folder (no project created yet)" default location (path to home folder)',
  zer0: 'choose folder with prompt "Choose a folder for ZER0"',
  models: 'choose folder with prompt "Choose a folder for local models"',
} as const;

export function createStorageFolderChooser(run: Runner = execute, platform = process.platform, context: keyof typeof folderPrompts = 'storage') {
  if (!Object.hasOwn(folderPrompts, context)) throw new Error(UNAVAILABLE);
  const picker = SCRIPT.replace(folderPrompts.storage, folderPrompts[context]);
  const reportTimeout = context === 'zer0' || context === 'models';
  const script = reportTimeout
    ? ['try', picker, 'on error number -1712', `return "${TIMED_OUT}"`, 'end try'].join('\n')
    : picker;
  let busy = false;
  return async (): Promise<{ cancelled: true } | { cancelled: false; path: string }> => {
    if (busy || platform !== 'darwin') throw new Error(UNAVAILABLE);
    busy = true;
    try {
      let stdout: string;
      try {
        ({ stdout } = await run('/usr/bin/osascript', ['-e', script], { timeout: 120_000, maxBuffer: 8192, encoding: 'utf8' }));
      } catch (error) {
        if (reportTimeout && hitProcessTimeout(error)) throw new FolderPickerTimedOut();
        throw new Error(UNAVAILABLE);
      }
      const selected = stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout;
      if (selected === CANCELLED) return { cancelled: true };
      if (reportTimeout && selected === TIMED_OUT) throw new FolderPickerTimedOut();
      if (!selected || Buffer.byteLength(stdout) > 8192 || /[\0\r\n]/.test(selected) || !path.posix.isAbsolute(selected) || selected.startsWith('//')) throw new Error(UNAVAILABLE);
      // macOS POSIX folder paths end in '/'. Remove only that harmless suffix;
      // admission still rejects aliases, traversal and noncanonical identities.
      return { cancelled: false, path: selected.replace(/\/+$/, '') || '/' };
    } finally { busy = false; }
  };
}
export const browseStorageFolder = createStorageFolderChooser();
export const browseZER0Folder = createStorageFolderChooser(undefined,process.platform,'zer0');
export const browseModelFolder = createStorageFolderChooser(undefined, process.platform, 'models');
