/** Pure authority boundary using the configuration owner's actual path. No store. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { configFilePath } from './config.js';
const within = (a: string, b: string) => a === b || b.startsWith(a + path.sep);
export async function assertWorkspaceRootAllowed(dataRoot: string, folder: string) {
 const configRoot = path.dirname(configFilePath());
 const [physicalData, physicalConfig] = await Promise.all([fs.realpath(dataRoot), fs.realpath(configRoot)]);
 if (folder === '/' || folder === os.homedir() || [dataRoot, physicalData, configRoot, physicalConfig].some(protectedRoot => within(folder, protectedRoot) || within(protectedRoot, folder))) throw new Error('Workspace overlaps protected root/configuration.');
}
