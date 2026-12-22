import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { loadLegacyInventory } from '@/lib/zeroos/bioVaultApi';
import type { BioVaultLegacyInventory, LegacyCategory } from '../../../../shared/contracts/bioVaultLegacy';
const labels: Record<LegacyCategory, string> = { active: 'Active / canonical', pending: 'Phase-1 pending / recovery', manual: 'Ambiguous / manual review', unsafe: 'Unsafe / nonregular' };
export function LegacyInventoryResults({ result }: { result: BioVaultLegacyInventory }) {
  return <div className="mt-3 text-sm">
    {result.canonical !== 'available' && <p role="status">Canonical document metadata is {result.canonical === 'absent' ? 'absent' : 'unavailable'}. This does not establish that files are disposable.</p>}
    {result.items.length === 0 ? <p>No entries to display in this bounded document inventory.</p> : <ul className="divide-y divide-border">
      {result.items.map((item, index) => <li key={index} className="py-3">
        <p className="break-all font-medium">{item.name}</p>
        <p>{labels[item.category]} · {item.bytes === null ? 'Size unavailable' : `${item.bytes.toLocaleString()} bytes`}</p>
        <p className="text-muted">{item.reason}</p>
        <p className="text-xs text-subtle">Deletion unavailable</p>
      </li>)}
    </ul>}
  </div>;
}
export function LegacyInventory() {
  const [result, setResult] = useState<BioVaultLegacyInventory | null>(null);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const active = useRef(true), pending = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  async function refresh() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setFailed(false); setResult(null);
    try { const next = await loadLegacyInventory(); if (active.current) setResult(next); }
    catch { if (active.current) setFailed(true); }
    finally { pending.current = false; if (active.current) setBusy(false); }
  }
  return <section aria-label="Legacy BioVault file review" className="mt-6 rounded-xl border border-border p-4">
    <h3 className="text-sm font-medium">Legacy file review</h3>
    <p className="my-2 text-sm text-muted">Inspect document file identities without changing them. Unproven files require manual review and cannot be deleted here. Apple Health storage is outside this inventory.</p>
    <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>{busy ? 'Inspecting…' : 'Review legacy files'}</Button>
    {failed && <p role="alert" className="mt-2 text-sm">Inventory unavailable or changed during inspection. Try again after resolving recovery state.</p>}
    {result && <LegacyInventoryResults result={result} />}
  </section>;
}
