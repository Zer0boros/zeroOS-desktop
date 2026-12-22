"use client";

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Panel } from '../primitives';
import { DATA_LOCATION_PRESETS, type ConfiguredDataRoot, type DataRootCandidate } from '@/lib/zeroos/dataRoot';
import { dataRootApi } from '@/lib/zeroos/dataRootApi';
import { useZeroOS } from '@/lib/zeroos/store';

type Intent = 'create' | 'adopt' | 'move';
export function DataLocationPanel() {
  const lifecycle = useZeroOS(s => s.lifecycle);
  const applyLocation = useZeroOS(s => s.useDataLocation);
  const repair = useZeroOS(s => s.repairDataRoot);
  const [configured, setConfigured] = useState<ConfiguredDataRoot | null>(null);
  const [observing, setObserving] = useState(true);
  const [revision, setRevision] = useState(0);
  const [picker, setPicker] = useState(false);
  const [candidate, setCandidate] = useState('~/ZeroOS');
  const [preview, setPreview] = useState<{ input: string; data: DataRootCandidate } | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [selectionMessage, setSelectionMessage] = useState('');
  const [confirm, setConfirm] = useState<Intent | null>(null);
  const epoch = useRef(0);
  const busy = useRef(false);
  const configuredRef = useRef<ConfiguredDataRoot | null>(null);
  const dialogEpoch = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    let observation = 0;
    const observe = async () => {
      const request = ++observation;
      setObserving(true);
      const result = await dataRootApi.configured();
      if (cancelled || request !== observation) return;
      setObserving(false);
      if (!result.ok) {
        epoch.current++; setPreview(null); setConfirm(null); setInspecting(false);
        configuredRef.current = null; setConfigured(null); setError('Configured data location unavailable. Try again.'); return;
      }
      if (configuredRef.current?.identity !== result.data.identity) { epoch.current++; setPreview(null); setConfirm(null); setInspecting(false); }
      configuredRef.current = result.data; setConfigured(result.data); setError('');
      useZeroOS.setState({ dataRootPath: result.data.path, dataRootInfo: result.data.info });
    };
    void observe();
    const rejoin = () => { void observe(); };
    if (typeof window !== 'undefined') window.addEventListener('focus', rejoin);
    const invalidate = () => { epoch.current++; dialogEpoch.current++; };
    return () => { cancelled = true; alive.current = false; invalidate(); if (typeof window !== 'undefined') window.removeEventListener('focus', rejoin); };
  }, [revision]);

  async function inspect(input: string) {
    const request = ++epoch.current;
    setPreview(null); setConfirm(null); setError('');
    if (!configured || observing) return;
    setInspecting(true);
    const result = await dataRootApi.status(input);
    if (!alive.current || request !== epoch.current) return;
    setInspecting(false);
    if (!result.ok) { setError(result.error.message); return; }
    if (result.data.configuredIdentity !== configured.identity) {
      setConfigured(null); setError('Data location changed. Refresh and try again.'); return;
    }
    setPreview({ input, data: result.data });
  }
  function change(input: string, selected = false) {
    setCandidate(input);
    setSelectionMessage(selected ? `Selected folder: ${input}. No storage change yet.` : '');
    void inspect(input);
  }
  async function browse() {
    if (busy.current) return;
    busy.current = true; setBrowsing(true);
    const request = dialogEpoch.current;
    try {
      const result = await dataRootApi.browse();
      if (!alive.current || request !== dialogEpoch.current) return;
      if (!result.ok) { setError('Folder chooser unavailable. Enter a path manually.'); return; }
      if (!result.data.cancelled) change(result.data.path, true);
    } finally { busy.current = false; if (alive.current) setBrowsing(false); }
  }
  const data = preview?.input === candidate ? preview.data : null;
  const safe = !!configured && !!data && !observing && !inspecting && !browsing && !applying && lifecycle === 'off'
    && !data.current && data.relocationState !== 'incomplete' && (data.status === 'available' || data.status === 'missing')
    && (data.hasMarker || !data.hasForeignEntries);
  async function apply() {
    if (!safe || !confirm || !configured || busy.current) return;
    busy.current = true; setApplying(true);
    try {
      const result = await applyLocation(candidate, confirm, configured.identity);
      if (!alive.current) return;
      if (!result.ok) { setError(result.message ?? 'Could not use that folder.'); setConfirm(null); setPreview(null); return; }
      toast.message(result.message ?? 'Data location ready.');
      setConfirm(null); setPicker(false); setRevision(v => v + 1);
    } finally { busy.current = false; if (alive.current) setApplying(false); }
  }
  function close(open: boolean) {
    setPicker(open);
    if (!open) { dialogEpoch.current++; epoch.current++; setPreview(null); setConfirm(null); setInspecting(false); }
  }
  const requiresMove = data && !data.hasMarker && data.currentPopulated;
  return <Panel className="mb-4">
    <p className="font-medium">zeroOS data</p>
    <p className="mt-1 text-sm text-muted">Conversations, library, projects, BioVault, memory, assets, and models live inside this folder.</p>
    {configured ? <p className="mt-4 font-mono text-sm break-all">{configured.path}</p>
      : <p className="mt-4 text-sm">{observing ? 'Reading configured data location…' : 'Configured data location unavailable. Try again.'}</p>}
    <div className="mt-4 flex gap-2">
      <Button size="sm" variant="secondary" onClick={() => close(true)}>Change location</Button>
      <Button size="sm" variant="ghost" disabled={observing || applying} onClick={() => setRevision(v => v + 1)}>Refresh location</Button>
      {configured?.info.hasMarker && configured.info.status === 'available' && configured.info.missingDirs.length > 0 && configured.info.relocationState !== 'incomplete'
        ? <Button size="sm" disabled={lifecycle !== 'off' || applying} onClick={async () => {
          if(busy.current)return;busy.current=true;setApplying(true);
          try {const result = await repair(); toast.message(result.ok ? 'Structure repaired.' : result.message ?? 'Repair failed.'); setRevision(v => v + 1);}
          finally{busy.current=false;setApplying(false);}
        }}>Repair structure</Button> : null}
    </div>
    {applying ? <p role="status">When requested, bring the zeroOS controller forward, authenticate and Apply the exact data-root change.</p> : null}
    {!picker && error ? <p role="status" className="mt-3 text-sm">{error}</p> : null}
    <Dialog open={picker} onOpenChange={close}>
      <DialogContent>
        <DialogTitle>Change data location</DialogTitle>
        <p className="text-sm text-muted">Choose a candidate folder. Storage changes require a separate action while zeroOS is OFF.</p>
        <div className="mt-3 space-y-2">{DATA_LOCATION_PRESETS.map(p => <Button key={p.path} variant="secondary" disabled={browsing || applying} onClick={() => change(p.path)}>{p.label}</Button>)}</div>
        <label className="mt-4 block"><span className="mb-1 block text-sm">Folder path</span>
          <Input value={candidate} disabled={browsing || applying} onChange={e => change(e.target.value)} />
        </label>
        <div className="mt-2 flex gap-2">
          <Button disabled={browsing || applying} onClick={() => void browse()}>{browsing ? 'Choosing…' : 'Browse…'}</Button>
          <Button variant="secondary" disabled={!configured || observing || browsing || applying} onClick={() => void inspect(candidate)}>Check folder</Button>
        </div>
        {selectionMessage ? <p role="status" className="mt-3 text-sm break-all">{selectionMessage}</p> : null}
        {inspecting ? <p role="status">Checking folder…</p> : null}
        {error ? <p role="status" className="mt-3 text-sm">{error}</p> : null}
        {data ? <div className="mt-3 text-sm">
          <p className="font-mono break-all">{data.path}</p>
          <p>{data.current ? 'Already using this data root.' : data.relocationState === 'incomplete' ? 'This folder contains an unfinished data-root relocation.'
            : requiresMove ? 'Moving existing data requires the separate Move confirmation.'
            : data.hasMarker ? 'This folder is already a zeroOS root.' : data.hasForeignEntries ? 'Choose an empty folder or an existing zeroOS root.' : 'A new data root can be created here.'}</p>
          {data.status === 'not_writable' || data.status === 'not_mounted' ? <p>This folder is unavailable or cannot be written to.</p> : null}
        </div> : null}
        {lifecycle !== 'off' ? <p className="mt-3 text-sm">Storage changes are available only while zeroOS is OFF.</p> : null}
        <div className="mt-4 flex gap-2">
          {data && !data.current ? <Button disabled={!safe} onClick={() => setConfirm(data.hasMarker ? 'adopt' : requiresMove ? 'move' : 'create')}>
            {data.hasMarker ? 'Use existing zeroOS root' : requiresMove ? 'Move existing data…' : 'Create data root'}
          </Button> : null}
          <Button variant="ghost" disabled={applying} onClick={() => close(false)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={!!confirm} onOpenChange={open => { if (!open && !applying) setConfirm(null); }}>
      <DialogContent>
        <DialogTitle>{confirm === 'move' ? 'Move zeroOS data?' : confirm === 'adopt' ? 'Use this existing folder?' : 'Create data root?'}</DialogTitle>
        <p className="mt-2 text-sm break-all">{confirm === 'move'
          ? `Copy and validate ${configured?.path} at ${data?.path}. The previous copy will be retained. Destination must be empty with an existing parent folder.`
          : confirm === 'adopt' ? `Use ${data?.path}. Previous data remains at ${configured?.path}; no data will be moved.`
          : `Create a new zeroOS layout at ${data?.path}. No existing data will be moved.`}</p>
        <div className="mt-4 flex gap-2">
          <Button disabled={!safe} onClick={() => void apply()}>{applying ? 'Processing…' : confirm === 'move' ? 'Move' : confirm === 'adopt' ? 'Use this folder' : 'Create'}</Button>
          <Button variant="ghost" disabled={applying} onClick={() => setConfirm(null)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  </Panel>;
}
