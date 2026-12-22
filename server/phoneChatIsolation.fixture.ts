/** RB3 phone-chat isolation: a synthetic bound phone chat (temp dirs only). Call after HOME points at a temp dir. */
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import path from 'node:path';
import {RequiredRootBinding} from './identitySelection.js';
import {withPhoneChatAccount} from './phoneChatAccount.js';
import type {AIRuntimeMessage, AIRuntimeReply} from './mlxRuntime.js';
export const SYNTHETIC_PERSON = 'person_' + 'a'.repeat(32);
export const syntheticReply = (text: string): AIRuntimeReply => ({ok: true, text, model: 'synthetic', runtime: 'mlx-lm', mode: 'chat', thinkingHidden: false, completionReason: 'eos'});
/** A binding whose configuration directory is `<base>/.zeroos` and whose root is `<base>/<rootName>`; writes the bound config. */
export async function boundPhoneChat(base: string, rootName = 'ZeroOS') {
  base = await fs.realpath(base);
  const root = path.join(base, rootName), configurationDirectory = path.join(base, '.zeroos');
  await fs.mkdir(root, {recursive: true}); await fs.mkdir(configurationDirectory, {recursive: true, mode: 0o700});
  await fs.writeFile(path.join(configurationDirectory, 'config.json'), JSON.stringify({dataRoot: root, layoutVersion: 1}), {mode: 0o600});
  const binding = new RequiredRootBinding({mode: 'production-required', scope: 'preview', root, home: base, workspaceParent: base, configurationDirectory});
  const as = <T>(principal: string, run: () => T, overrides: {binding?: RequiredRootBinding | null; root?: string | null} = {}) =>
    withPhoneChatAccount({principal, binding: overrides.binding === undefined ? binding : overrides.binding, root: overrides.root === undefined ? root : overrides.root}, run);
  return {base, root, configurationDirectory, binding, as, owner: <T>(run: () => T) => as('studio', run), person: <T>(run: () => T) => as(SYNTHETIC_PERSON, run)};
}
export type BoundPhoneChat = Awaited<ReturnType<typeof boundPhoneChat>>;
export type ReplyFn = (m: AIRuntimeMessage[], s: AbortSignal, c: () => void) => Promise<AIRuntimeReply>;

/** Records every path the process asks node:fs (sync and promises) to touch while `run` executes. Test-only. */
const SPIED = ['readFile', 'readFileSync', 'lstat', 'lstatSync', 'stat', 'statSync', 'realpath', 'realpathSync', 'open', 'openSync',
  'readdir', 'readdirSync', 'access', 'accessSync', 'existsSync', 'opendir', 'writeFile', 'writeFileSync', 'mkdir', 'mkdirSync', 'rename', 'renameSync', 'unlink', 'unlinkSync', 'rm', 'rmSync', 'copyFile', 'cp'] as const;
export async function touchedPaths<T>(run: () => Promise<T>): Promise<{paths: string[]; result?: T; error?: unknown}> {
  const paths: string[] = [], restore: Array<() => void> = [];
  const note = (v: unknown) => { if (typeof v === 'string') paths.push(path.resolve(v)); else if (v instanceof URL) paths.push(v.pathname); else if (Buffer.isBuffer(v)) paths.push(path.resolve(v.toString())); };
  for (const target of [syncFs as unknown as Record<string, unknown>, syncFs.promises as unknown as Record<string, unknown>]) {
    for (const name of SPIED) {
      const original = target[name];
      if (typeof original !== 'function') continue;
      const wrapper = function (this: unknown, ...args: unknown[]) { note(args[0]); if (['rename', 'renameSync', 'copyFile', 'cp'].includes(name)) note(args[1]); return (original as (...a: unknown[]) => unknown).apply(this, args); };
      const native = (original as {native?: (...a: unknown[]) => unknown}).native;
      if (typeof native === 'function') (wrapper as {native?: unknown}).native = (...args: unknown[]) => { note(args[0]); return native(...args); };
      target[name] = wrapper;
      restore.push(() => { target[name] = original; });
    }
  }
  try { return {paths, result: await run()}; } catch (error) { return {paths, error}; } finally { for (const r of restore.reverse()) r(); }
}
export const under = (paths: readonly string[], dir: string) => paths.filter(p => p === dir || p.startsWith(dir + path.sep));
