import type {RamPoliceStatus} from '@/lib/zeroos/ramPoliceApi';
import {performanceAge, readModelsPerformance} from '@/lib/zeroos/modelsPerformance';
import {Meta, Panel} from '../primitives';

/** t2079: two live tiles for the Models page. System power is the sensor's whole-system watts, not a wall meter.
 *  r2-copy (Design): no sensor sublabel; a stale value is muted and its line still says when it was updated. */
const VALUE='mt-2 text-2xl font-semibold tabular-nums';
const value=(stale:boolean|undefined,text:string)=><p className={stale?`${VALUE} text-muted`:VALUE} data-stale={stale?'true':undefined}>{text}</p>;
export function PerformanceTiles({ram, now}: {ram: Pick<RamPoliceStatus, 'history'> | null; now: number}) {
  const {gpu, power} = readModelsPerformance(ram, now);
  return <>
    <Panel><Meta>GPU activity</Meta>{value(gpu?.stale, gpu ? `${Math.round(gpu.value)}%` : '—')}<p className="mt-1 text-xs text-muted">{performanceAge(gpu, now)}</p></Panel>
    <Panel><Meta>System power</Meta>{value(power?.stale, power ? `${power.value.toFixed(1)} W` : '—')}<p className="mt-1 text-xs text-muted">{performanceAge(power, now)}</p></Panel>
  </>;
}
