import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../src/components/ui/dialog';
import { filterDateRange, dailyMeasurementSeries } from '../../src/components/zeroos/biovault/Charts';
import { BodyTab } from '../../src/components/zeroos/biovault/BodyTab';
import { calcBmi, formatDay } from '../../src/components/zeroos/biovault/bodyMath';
import type { BodyRange } from '../../src/components/zeroos/biovault/types';
import { Button } from '../../src/components/ui/button';
import { PageHeader, Panel } from '../../src/components/zeroos/primitives';
import { PersonalRequestError } from '../../client/personalClient';
import { isPartitionId } from '../../shared/contracts/registeredPrincipals';
import { PERSONAL_BIOVAULT_LIMITS as limits, type PersonalBioVaultView } from '../../shared/contracts/personalBioVault';
import { usePersonalTool, type PersonalToolProps } from './usePersonalTool';

const invalid=()=>new PersonalRequestError('malformed','BioVault could not be confirmed. Refresh to try again.');
const quantity=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0&&v<=limits.quantity;
const dateValid=(v:unknown):v is string=>{
  if(typeof v!=='string'||!/^\d{4}-\d\d-\d\d$/.test(v)||v.startsWith('0000'))return false;
  const n=Date.parse(v+'T00:00:00Z');
  return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v;
};
export function readPersonalBioVault(raw:unknown):PersonalBioVaultView {
  const v=raw as Partial<PersonalBioVaultView>|null;
  if(!v||typeof v.revision!=='number'||!Number.isSafeInteger(v.revision)||v.revision<0||
    (v.heightCm!==null&&!quantity(v.heightCm))||(v.weightKg!==null&&!quantity(v.weightKg))||
    !Array.isArray(v.measurements)||v.measurements.length>limits.measurements)throw invalid();
  const measurements=v.measurements.map(m=>{
    if(!m||!isPartitionId(m.id)||!quantity(m.kg)||!dateValid(m.date)||
      (m.time!==undefined&&(typeof m.time!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(m.time)))||
      !Number.isSafeInteger(m.createdAt)||m.createdAt<0)throw invalid();
    return {id:m.id,kg:m.kg,date:m.date,...(m.time?{time:m.time}:{}),createdAt:m.createdAt};
  });
  if(new Set(measurements.map(m=>m.id)).size!==measurements.length)throw invalid();
  return {revision:v.revision,heightCm:v.heightCm,weightKg:v.weightKg,measurements};
}
function today(){
  const d=new Date();
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
const field = 'zero-field block w-full rounded-md border border-border bg-panel p-2';

export function PersonalBioVault(props: PersonalToolProps) {
  const [view, setView] = useState<PersonalBioVaultView | null>(null);
  const [dialog, setDialog] = useState<'profile' | 'measurement' | null>(null);
  const [bodyRange, setBodyRange] = useState<BodyRange>('1y');
  const { status, setStatus, busy, run } = usePersonalTool(props, () => {
    setView(null);
    setDialog(null);
  });
  const refresh = () => run(async current => {
    const raw = await props.client.read('/biovault');
    if (current()) setView(readPersonalBioVault(raw));
  });
  useEffect(() => { void refresh(); }, []);

  function save(event: React.FormEvent<HTMLFormElement>, action: 'profile' | 'measurement') {
    event.preventDefault();
    if (!view || !props.admitted()) return;
    const data = new FormData(event.currentTarget);
    const expectedRevision = view.revision;
    const value = String(data.get(action === 'profile' ? 'height' : 'weight') ?? '').trim();
    const reading = value ? Number(value) : null;
    if ((reading !== null && !quantity(reading)) || (action === 'measurement' && reading === null)) {
      setStatus('Enter a value greater than zero and up to ' + limits.quantity + '.');
      return;
    }
    const date = String(data.get('date') ?? '');
    const time = String(data.get('time') ?? '');
    if (action === 'measurement' && !dateValid(date)) {
      setStatus('Choose a valid measurement date.');
      return;
    }
    const body = action === 'profile'
      ? { heightCm: reading, expectedRevision }
      : { kg: reading, date, ...(time ? { time } : {}), expectedRevision };
    void run(async current => {
      const next = readPersonalBioVault(await props.client.write('/biovault/' + action, body));
      if (!current()) return;
      const unchanged = action === 'profile' && view.heightCm === reading;
      if (
        next.revision !== expectedRevision + (unchanged ? 0 : 1) ||
        (action === 'profile' && next.heightCm !== reading)
      ) throw invalid();
      setView(next);
      setDialog(null);
      setStatus(action === 'profile' ? 'Height saved.' : 'Weight saved.');
    });
  }

  const ordered = view?.measurements.slice().sort((a, b) =>
    a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || a.createdAt - b.createdAt,
  ) ?? [];
  const latest = ordered.at(-1);
  const weights = dailyMeasurementSeries(filterDateRange(ordered, bodyRange, latest?.date), measurement => measurement.kg);
  const bmiHistory = view?.heightCm
    ? weights.map(point => ({ ...point, v: Number(calcBmi(point.v, view.heightCm)!.toFixed(1)) }))
    : [];
  const open = (value: 'profile' | 'measurement') => {
    if (!busy && view && props.admitted()) {
      setStatus('');
      setDialog(value);
    }
  };

  return (
    <section className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader
        kicker="Protected health"
        title="BioVault"
        hint="Your private body records. Observed trends are not diagnoses."
        actions={
          <>
            <Button variant="outline" size="sm" disabled={busy || !!dialog} onClick={() => void refresh()}>Refresh</Button>
            <Button size="sm" disabled={busy || !view} onClick={() => open('measurement')}>
              <Plus className="size-3.5" />Add record
            </Button>
          </>
        }
      />
      {status && <p className="mb-3 text-sm" role="status">{status}</p>}
      {!view && (
        <Panel>
          <p className="text-sm text-muted">{busy ? 'Loading BioVault…' : 'BioVault is unavailable. Refresh to try again.'}</p>
        </Panel>
      )}
      {view && (
        <>
          <div className="grid gap-3 border-b border-border pb-5 sm:grid-cols-2">
            <Panel>
              <p className="text-xs text-subtle">Body</p>
              <p className="mt-2 text-lg font-semibold">
                {view.weightKg === null ? 'No weight recorded' : view.weightKg + ' kg'}
                {view.heightCm ? ' · ' + view.heightCm + ' cm' : ''}
              </p>
              <p className="text-sm text-muted">Your manually entered measurements</p>
            </Panel>
            <Panel>
              <p className="text-xs text-subtle">Records</p>
              <p className="mt-2 text-lg font-semibold">{view.measurements.length} {view.measurements.length === 1 ? 'measurement' : 'measurements'}</p>
              <p className="text-sm text-muted">{latest ? 'Latest: ' + formatDay(latest.date) : 'No records yet'}</p>
            </Panel>
          </div>
          <BodyTab
            bmi={calcBmi(view.weightKg, view.heightCm)}
            currentWeightKg={view.weightKg}
            currentWeightDate={latest?.date ?? null}
            heightCm={view.heightCm}
            openProfile={() => open('profile')}
            bodyRange={bodyRange}
            setBodyRange={value => { if (props.admitted()) setBodyRange(value); }}
            bodyWeightChart={weights}
            bmiHist={bmiHistory}
          />
          <div className="mt-6">
            <h2 className="text-sm font-medium">Weight measurements</h2>
            {!ordered.length ? (
              <p className="mt-2 text-sm text-muted">No measurements yet. Add your first weight record.</p>
            ) : (
              <ul aria-label="Weight measurements" className="mt-2 divide-y divide-border">
                {ordered.slice().reverse().map(measurement => (
                  <li key={measurement.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
                    <span>{formatDay(measurement.date)}{measurement.time ? ' · ' + measurement.time : ''}</span>
                    <span className="tabular-nums">{measurement.kg} kg</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
      <Dialog open={!!dialog} onOpenChange={value => { if (!value && !busy) setDialog(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogTitle>{dialog === 'profile' ? 'Edit body profile' : 'Add weight record'}</DialogTitle>
          <DialogDescription>Saved privately to your account on this Mac.</DialogDescription>
          {view && dialog && (
            <form className="mt-5 space-y-4" onSubmit={event => save(event, dialog)}>
              {dialog === 'profile' ? (
                <label className="block">
                  Height (cm)
                  <input
                    autoFocus
                    name="height"
                    className={field}
                    type="number"
                    step="any"
                    min="0"
                    max={limits.quantity}
                    disabled={busy}
                    defaultValue={view.heightCm ?? ''}
                  />
                </label>
              ) : (
                <>
                  <label className="block">
                    Weight (kg)
                    <input autoFocus className={field} name="weight" type="number" step="any" min="0" max={limits.quantity} required disabled={busy} />
                  </label>
                  <label className="block">
                    Date
                    <input className={field} name="date" type="date" required disabled={busy} defaultValue={today()} />
                  </label>
                  <label className="block">
                    Time (optional)
                    <input className={field} name="time" type="time" disabled={busy} />
                  </label>
                </>
              )}
              {status && <p role="status" className="text-sm text-muted">{status}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
                <Button type="submit" disabled={busy}>
                  {busy ? 'Saving…' : dialog === 'profile' ? 'Save profile' : 'Save record'}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
