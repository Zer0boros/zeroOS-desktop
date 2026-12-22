import fs from 'node:fs/promises';
import path from 'node:path';
import type { Stats } from 'node:fs';
import { parseBioVaultStore } from './biovault.js';
import { parseImportIntent, readImportFile } from './biovaultImports.js';
import type { BioVaultLegacyInventory, LegacyCategory } from '../shared/contracts/bioVaultLegacy.js';

const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const documentName = new RegExp(`^${UUID}$`);
const metadataName = new RegExp(`^vault\\.json\\.${UUID}\\.tmp$`);
const healthNames = new Set(['series', 'imports', 'health-generations', '.health-staging', 'health-current.json']);
const safeName = (name: string) => name.replace(/[^A-Za-z0-9._-]/g, '?').slice(0, 120);
const owned = (s: Stats) => process.getuid === undefined || s.uid === process.getuid();
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
async function stat(file: string) { try { return await fs.lstat(file); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } }
async function names(dir: string, limit: number) {
  const result: string[] = [];
  for await (const entry of await fs.opendir(dir)) { if (result.length === limit) throw new Error('BioVault inventory entry limit exceeded. Manual review required.'); result.push(entry.name); }
  return result.sort();
}
function directory(s: Stats | null) { return s?.isDirectory() && !s.isSymbolicLink() && owned(s); }
/** Read-only observation, never a source of disposal permission. Called on the BioVault queue. */
export async function inspectLegacyBioVault(root: string): Promise<BioVaultLegacyInventory> {
  const rootBefore = await stat(root);
  if (!directory(rootBefore)) throw new Error('BioVault inventory refused an unsafe canonical root.');
  const vault = path.join(root, 'biovault'), before = await stat(vault);
  if (!before) return { canonical: 'absent', items: [] };
  if (!directory(before)) throw new Error('BioVault inventory refused an unsafe directory.');
  const checkParent = async () => {
    const r = await stat(root), v = await stat(vault);
    if (!r || !v || !same(rootBefore!, r) || !same(before, v)) throw new Error('BioVault inventory changed during inspection. Refresh inventory.');
  };
  const entries = await names(vault, 512);
  const canonicalFile = path.join(vault, 'vault.json'), canonicalBefore = await stat(canonicalFile);
  const active = new Set<string>();
  let canonical: BioVaultLegacyInventory['canonical'] = canonicalBefore ? 'unavailable' : 'absent';
  if (canonicalBefore) {
    try {
      await checkParent();
      const store = parseBioVaultStore(JSON.parse((await readImportFile(canonicalFile, 8 * 1024 * 1024)).toString('utf8')));
      for (const doc of store.documents) active.add(doc.id);
      canonical = 'available';
    } catch { canonical = 'unavailable'; }
  }
  const pending = new Set<string>(), pendingPath = path.join(vault, '.document-imports');
  const pendingBefore = await stat(pendingPath);
  let pendingReason = 'Phase-1 import custody. Only the existing recovery path may resolve it.';
  if (pendingBefore && directory(pendingBefore)) {
    // Only bounded known control records are read; payloads and Health trees are never opened.
    try {
      for (const id of await names(pendingPath, 128)) {
        if (!documentName.test(id)) { pendingReason = 'Unrecognized Phase-1 state requires recovery/manual review.'; continue; }
        pending.add(id); // Potential custody is sufficient to withhold any legacy inference.
        const dir = path.join(pendingPath, id), ds = await stat(dir);
        if (!directory(ds)) { pendingReason = 'Unsafe Phase-1 state requires recovery/manual review.'; continue; }
        try {
          parseImportIntent(JSON.parse((await readImportFile(path.join(dir, 'intent.json'), 8192)).toString('utf8')), id);
          const after = await stat(dir); if (!after || !same(ds!, after)) throw new Error('changed');
        } catch { pendingReason = 'Incomplete or invalid Phase-1 state requires recovery/manual review.'; }
      }
    } catch { pendingReason = 'Phase-1 state could not be fully inspected; recovery/manual review required.'; }
  }
  const items: BioVaultLegacyInventory['items'] = [];
  for (const name of entries) {
    if (name === 'vault.json' || healthNames.has(name) || /^\.health-current-.*\.tmp$/.test(name)) continue;
    await checkParent();
    const file = path.join(vault, name), s = await stat(file);
    if (!s) throw new Error('BioVault inventory changed during inspection. Refresh inventory.');
    let category: LegacyCategory = 'manual', reason = 'Unknown entry; no trustworthy disposal authority. Preserved for manual review.';
    if (name === '.document-imports' && directory(s)) { category = 'pending'; reason = pendingReason; }
    else if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || !owned(s)) { category = 'unsafe'; reason = 'Unsafe or nonregular entry. Not followed, opened or eligible for deletion.'; }
    else if (active.has(name)) { category = 'active'; reason = 'Referenced by the current canonical vault. This inventory does not requalify document bytes.'; }
    else if (pending.has(name)) { category = 'pending'; reason = 'Identity reserved by Phase-1 custody; recovery/manual review required.'; }
    else if (metadataName.test(name)) {
      reason = 'Legacy metadata snapshot; publication outcome and disposal authority are unknown.';
      try { parseBioVaultStore(JSON.parse((await readImportFile(file, 8 * 1024 * 1024)).toString('utf8'))); }
      catch { reason = 'Unreadable, invalid or oversized legacy metadata snapshot. Preserved for manual review.'; }
    } else if (documentName.test(name)) reason = 'Unlisted legacy document identity. Absence from the vault does not prove disposal authority.';
    const after = await stat(file);
    if (!after || !same(s, after)) throw new Error('BioVault inventory changed during inspection. Refresh inventory.');
    items.push({ name: safeName(name), bytes: s.isFile() && !s.isSymbolicLink() ? s.size : null, category, reason, deletionAvailable: false });
  }
  await checkParent();
  const canonicalAfter = await stat(canonicalFile), pendingAfter = await stat(pendingPath);
  if ((canonicalBefore ? !canonicalAfter || !same(canonicalBefore, canonicalAfter) : canonicalAfter)
    || (pendingBefore ? !pendingAfter || !same(pendingBefore, pendingAfter) : pendingAfter)) throw new Error('BioVault authority changed during inspection. Refresh inventory.');
  return { canonical, items };
}
