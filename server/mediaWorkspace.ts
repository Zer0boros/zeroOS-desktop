import {lstatSync, realpathSync} from 'node:fs';
import {requiredIdentityBinding} from './identitySelection.js';

let active: readonly string[] | null = null;

/** Called by the private host handshake only. Closing the host lane retires every captured check. */
export function setMediaWorkspace(scope: readonly string[] | null) {
  active = scope;
}

export function captureMediaWorkspace(config: string): (() => void) | null {
  const scope = active;
  const binding = requiredIdentityBinding();
  if (!binding || !scope || binding.selection.scope !== 'production' || binding.selection.configurationDirectory !== config) return null;
  const {root} = binding.selection;
  const check = () => {
    if (active !== scope || requiredIdentityBinding() !== binding) throw Error('The active zeroOS installation changed.');
    binding.assertRoot(root);
    for (const [index,dir] of [root,config].entries()) {
      const row = lstatSync(dir,{bigint:true});
      if (!row.isDirectory() || realpathSync(dir)!==dir || String(row.dev)!==scope[2*index] || String(row.ino)!==scope[2*index+1]) {
        throw Error('The selected workspace changed.');
      }
    }
  };
  try { check(); return check; } catch { return null; }
}
