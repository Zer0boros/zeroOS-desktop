import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createStorageFolderChooser} from './storageFolderChooser.js';

/** Presentation suggestion only: no creation, registration or permission effect. */
export async function suggestBuildDestination(): Promise<{path: string; scope: 'app'}> {
  const home = await fs.realpath(os.homedir());
  if (!(await fs.lstat(home)).isDirectory()) throw new Error('Build destination unavailable.');
  const documents = path.join(home, 'Documents');
  const info = await fs.lstat(documents).catch(() => null);
  const canonical = info?.isDirectory() && !info.isSymbolicLink() && await fs.realpath(documents) === documents;
  return {path: canonical ? documents : home, scope: 'app'};
}

export const browseBuildDestination = createStorageFolderChooser(undefined, process.platform, 'build');
