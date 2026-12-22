import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {parseStoredWorkspace} from '../server/conversations.ts';
import {parseMemoryStore} from '../server/memory.ts';
import {create} from '../server/dataRoot.ts';
import {captureDataRoot} from '../server/backupCapture.ts';
import {captureBackupConfiguration} from '../server/backupConfiguration.ts';

// The preparer has already verified this release and exclusively claimed namespace.
// No CLI or startup path calls this module. No Identity or lifecycle state is written.
export async function prepareEmptyWorkspace(namespace, expectedDevice, expectedInode) {
  const scripts = path.dirname(fileURLToPath(import.meta.url));
  const root = path.join(namespace, 'data');
  const pending = path.join(namespace, 'pending-config');
  const checkpoint = path.join(namespace, 'first-use-checkpoint');
  const fenced = async () => {
    const info = await fs.lstat(namespace, {bigint: true});
    if (await fs.realpath(namespace) !== namespace || !info.isDirectory() || Number(info.uid) !== process.getuid()
        || (info.mode & 0o077n) !== 0n || String(info.dev) !== expectedDevice || String(info.ino) !== expectedInode) {
      throw Error('Disposable workspace identity changed.');
    }
  };
  await fenced();
  if ((await fs.readdir(namespace)).length) throw Error('An empty, newly claimed namespace is required.');
  await fs.mkdir(root, {mode: 0o700});
  const created = await create(root);
  if (!created.ok) throw Error(created.error.message);
  for (const name of ['coding', 'continuity', 'deployment', 'knowledge', 'permissions']) {
    await fs.mkdir(path.join(root, name), {mode: 0o700});
  }
  // The layout-1 Backup reader requires these stores even at zero records.
  // Resolve only their pure owner parsers, never the account's selected workspace.
  const emptyStores = [
    ['conversations/admin.json', parseStoredWorkspace('admin', {schemaVersion: 1, access: 'admin', currentId: '', conversations: [], savedAt: 0})],
    ['memory/memories.json', parseMemoryStore({schemaVersion: 1, memories: [], savedAt: 0})],
  ];
  for (const [name, value] of emptyStores) {
    await fs.writeFile(path.join(root, name), JSON.stringify(value)+'\n', {flag: 'wx', mode: 0o600});
  }
  await fs.mkdir(pending, {mode: 0o700});
  const config = path.join(pending, 'config.json');
  await fs.writeFile(config, JSON.stringify({dataRoot: root, layoutVersion: 1})+'\n', {flag: 'wx', mode: 0o600});
  const configuration = await captureBackupConfiguration(config, root, 1, namespace);
  const capture = await captureDataRoot(root, {temporaryRoot: namespace});
  try {
    const stagedConfig = path.join(capture.stagingRoot, '.zeroos', 'config.json');
    await fs.mkdir(path.dirname(stagedConfig), {mode: 0o700});
    await fs.writeFile(stagedConfig, configuration.bytes, {flag: 'wx', mode: 0o600});
    const env = {PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.tmpdir(), TMPDIR: os.tmpdir(),
      ZEROOS_DATA_ROOT: capture.dataRoot, ZEROOS_BACKUP_STAGING_ROOT: capture.stagingRoot,
      ZEROOS_BACKUP_ORIGINAL_ROOT: root, ZEROOS_BACKUP_CAPTURED_AT: capture.capturedAt,
      ZEROOS_BACKUP_CONFIG_DIR: pending, ZEROOS_BACKUP_CONFIG_SNAPSHOT: stagedConfig};
    await fenced();
    for (const [script, args] of [
      ['backup-zeroos-data.sh', ['--include-configuration', '--output', checkpoint]],
      ['verify-zeroos-data-backup.sh', [checkpoint]],
    ]) {
      execFileSync('/bin/bash', [path.join(scripts, script), ...args], {env, cwd: scripts, stdio: ['ignore','pipe','pipe']});
    }
    await configuration.assertCurrent();
    if (!(await fs.readFile(path.join(checkpoint, '.zeroos', 'config.json'))).equals(configuration.bytes)) {
      throw Error('Checkpoint configuration changed.');
    }
  } finally {
    await capture.cleanup();
  }
}
