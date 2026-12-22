import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {access, realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const missing = 'Coding needs Apple’s developer tools. In ZER0, choose File > Open Project to install them.';
const unavailable = 'zeroOS couldn’t verify Apple’s developer tools. Coding is unavailable for now.';
const missingSelection = 'xcode-select: error: Unable to get active developer directory.';

export class CodingDeveloperToolsError extends Error {}

export async function verifiedCodingGit(signal?: AbortSignal): Promise<string> {
  const options = {env: {PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C'}, timeout: 5000,
    maxBuffer: 4096, encoding: 'buffer' as const, signal};
  signal?.throwIfAborted();
  const request = exec('/usr/bin/xcode-select', ['-p'], options);
  const closed = new Promise<void>(resolve => request.child.once('close', () => resolve()));
  let selection: string;
  try {
    selection = (await request).stdout.toString('utf8').replace(/\n$/, '');
  } catch (error) {
    signal?.throwIfAborted();
    const failure = error as {code?: unknown; killed?: unknown; stdout?: Buffer; stderr?: Buffer};
    const noSelection = failure.code === 2 && !failure.killed && failure.stdout?.length === 0 &&
      failure.stderr?.toString('utf8').split('\n', 1)[0]?.startsWith(missingSelection);
    throw new CodingDeveloperToolsError(noSelection ? missing : unavailable);
  } finally {
    await closed;
  }

  if (!path.isAbsolute(selection) || path.normalize(selection) !== selection || selection === '/' ||
      /[\x00-\x1f\x7f\ufffd]/u.test(selection)) throw new CodingDeveloperToolsError(unavailable);
  try {
    const directory = await realpath(selection);
    if (directory === '/') throw new CodingDeveloperToolsError(unavailable);
    const selected = path.join(directory, 'usr/bin/git');
    const resolved = await realpath(selected);
    if (resolved !== selected || !(await stat(selected)).isFile()) throw new CodingDeveloperToolsError(unavailable);
    await access(selected, constants.X_OK);
    signal?.throwIfAborted();
    return selected;
  } catch {
    signal?.throwIfAborted();
    throw new CodingDeveloperToolsError(unavailable);
  }
}
