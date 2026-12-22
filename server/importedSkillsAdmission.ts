import fs from 'node:fs';
import path from 'node:path';
import type { RequiredRootBinding } from './identitySelection.js';

/** Bind the Admin operation to the exact selected configuration as well as the existing root. */
export function importedSkillsConfigurationGuard(binding: RequiredRootBinding) {
  const { configurationDirectory, root } = binding.selection;
  const file = path.join(configurationDirectory, 'config.json');
  const inspect = () => {
    binding.assertRoot(root);
    const info = fs.lstatSync(file, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.size > 4096n || fs.realpathSync.native(file) !== file) throw new Error('Skill settings changed.');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let raw: string;
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (opened.dev !== info.dev || opened.ino !== info.ino || opened.ctimeNs !== info.ctimeNs) throw new Error('Skill settings changed.');
      const buffer = Buffer.alloc(Number(info.size) + 1);
      let count = 0;
      while (count < buffer.length) {
        const read = fs.readSync(fd, buffer, count, buffer.length - count, count);
        if (!read) break;
        count += read;
      }
      const current = fs.lstatSync(file, { bigint: true });
      if (BigInt(count) !== info.size || current.dev !== info.dev || current.ino !== info.ino || current.ctimeNs !== info.ctimeNs) throw new Error('Skill settings changed.');
      raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count));
    } finally { fs.closeSync(fd); }
    if (JSON.parse(raw).dataRoot !== root) throw new Error('Skill settings changed.');
    binding.assertConfigurationFile(file, raw);
    return { dev: info.dev, ino: info.ino, raw };
  };
  let expected: ReturnType<typeof inspect> | undefined;
  return () => {
    const current = inspect();
    if (expected && (current.dev !== expected.dev || current.ino !== expected.ino || current.raw !== expected.raw)) throw new Error('Skill settings changed.');
    expected ??= current;
  };
}
