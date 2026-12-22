import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { RefreshCw } from 'lucide-react';
import { PageHeader, Panel, Meta, Row } from '../../src/components/zeroos/primitives';
import { Button } from '../../src/components/ui/button';
import { Badge } from '../../src/components/ui/badge';
import type { PersonalClient } from '../../client/personalClient';
import type { PerformanceMetricId, PerformanceTelemetry, SuperTelemetry } from '../../shared/contracts/helper2Rb3';
import { createSystemMonitor, type SystemSnapshot } from './systemMonitor';

export type SystemPlace = 'telemetry' | 'models' | 'system-memory' | 'logs';
const titles: Record<SystemPlace, string> = { telemetry: 'System', models: 'Models', 'system-memory': 'Memory', logs: 'Logs' };
const metricNames: Record<PerformanceMetricId, string> = {
  cpuActivityPct: 'CPU activity', gpuActivityPct: 'GPU activity', cpuTemperatureC: 'CPU temperature', gpuTemperatureC: 'GPU temperature',
  ramTotalGiB: 'Total unified memory', ramUsedGiB: 'Unified memory used', ramUsedPct: 'Unified memory usage', systemPowerWatts: 'System power',
};
const time = (value: number | string) => { const d = new Date(value); return Number.isFinite(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Time unavailable'; };
const number = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 1 });
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
/** Only the MLX worker's own per-reply measurement is shown; zero or missing means not measured. */
const measuredPeak = (value: unknown): value is number => finite(value) && value > 0;

function Stat({ title, value, hint }: { title: string; value: React.ReactNode; hint?: string }) {
  return <Panel><Meta>{title}</Meta><p className="mt-2 break-words text-2xl font-semibold tabular-nums">{value}</p>{hint && <p className="mt-2 text-xs text-muted">{hint}</p>}</Panel>;
}

function Measurements({ performance, ids, now }: { performance?: PerformanceTelemetry; ids: PerformanceMetricId[]; now: number }) {
  if (!performance) return null;
  const metrics = ids.flatMap(id => {
    const metric = performance.metrics[id];
    return metric && [metric.value, metric.minimum, metric.peak, metric.observedAt, metric.from, metric.samples].every(finite) ? [{ id, metric }] : [];
  });
  if (!metrics.length) return null;
  return <section className="space-y-3" aria-label="Server measurements"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{metrics.map(({ id, metric }) => {
    const stale = metric.stale || now - metric.observedAt > performance.staleAfterMs;
    return <Panel key={id}><div className="flex flex-wrap items-center justify-between gap-2"><Meta>{metricNames[id]}</Meta>{stale && <Badge>Stale sample</Badge>}</div>
      <p className="mt-2 text-3xl font-semibold tabular-nums">{number(metric.value)} <span className="text-lg text-muted">{metric.unit}</span></p>
      {metric.unit === '%' && <div className="my-3 h-1.5 overflow-hidden rounded-full bg-surface" aria-hidden="true"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(0, Math.min(100, metric.value))}%` }}/></div>}
      <p className="mt-3 text-sm text-muted">Min {number(metric.minimum)} {metric.unit} · Peak {number(metric.peak)} {metric.unit}</p>
      <p className="mt-2 text-xs text-subtle">Observed {time(metric.observedAt)} · {metric.samples} samples since {time(metric.from)}</p>
    </Panel>;
  })}</div><p className="text-xs text-muted">Source: {performance.source}. Sampled approximately every {performance.nominalIntervalMs / 1000} seconds. Minima and peaks cover up to {performance.window.maxAgeMs / 60000} minutes and {performance.window.maxSamples} samples in this server process; they reset when it restarts.</p>
  {metrics.some(({ id }) => id === 'cpuActivityPct' || id === 'gpuActivityPct') && <p className="text-xs text-muted">CPU and GPU percentages measure active residency.</p>}
  {metrics.some(({ id }) => id === 'systemPowerWatts') && <p className="text-xs text-muted">System power is the sensor reading, not wall-outlet consumption.</p>}</section>;
}

function ModelDetails({ data, compact = false }: { data: SuperTelemetry; compact?: boolean }) {
  const model = data.model;
  const models = data.workloads?.models ?? (model ? [{ capability: 'chat' as const, model: model.model, loaded: model.loaded }] : []);
  const labels = { chat: 'Main Assistant', vision: 'Vision', image: 'Image Generation' };
  if (!model && !data.workloads) return <Panel><p className="text-sm text-muted">Model status is currently unavailable.</p></Panel>;
  return <div className="space-y-4">{!compact && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
    {model && <Stat title="Runtime" value={model.state} hint={model.loaded ? 'Main model loaded' : 'Main model not loaded'}/>}
    {data.workloads && <Stat title="Current workload" value={data.workloads.activeMode ?? 'Not reported'} hint={`Observed ${time(data.workloads.at)}`}/>}
    {finite(model?.lastGenerationTps) && <Stat title="Last throughput" value={`${number(model.lastGenerationTps)} tok/s`} hint="Last measured generation"/>}
    {measuredPeak(model?.lastInferencePeakGb) && <Stat title="Last MLX reply peak" value={`${number(model.lastInferencePeakGb)} GiB`} hint="MLX worker during its last reply, not this Mac's total memory"/>}
  </div>}{models.length > 0 && <Panel><h2 className="mb-4 text-base font-semibold">Model residency</h2>{compact && data.workloads && <div className="mb-3"><Row label="Current workload" value={data.workloads.activeMode ?? 'Not reported'}/></div>}<div className="divide-y divide-border">{models.map(item => <div key={item.capability} className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0"><div className="min-w-0"><p className="font-medium">{labels[item.capability]}</p><p className="mt-1 break-words text-sm text-muted">{item.model ?? (item.loaded ? 'Loaded model name not reported' : 'No model loaded')}</p></div><Badge>{item.loaded ? 'Loaded' : 'Not loaded'}</Badge></div>)}</div>{finite(model?.contextWindowTokens) && <div className="mt-4 border-t border-border pt-2"><Row label="Main model context window" value={`${model.contextWindowTokens.toLocaleString()} tokens`}/></div>}</Panel>}</div>;
}

function MemoryDetails({ data, now }: { data: SuperTelemetry; now: number }) {
  const ram = data.system.ram;
  return <div className="space-y-4">{ram && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"><Stat title="Unified memory" value={`${number(ram.usedGb)} / ${number(ram.totalGb)} GiB`} hint="System-wide macOS memory"/><Stat title="Memory pressure" value={ram.pressureLevel}/><Stat title="Memory headroom" value={`${number(ram.headroomPct)}%`}/></div>}
    <Measurements performance={data.system.performance} now={now} ids={['ramUsedPct', 'ramUsedGiB', 'ramTotalGiB']}/>
    {measuredPeak(data.model?.lastInferencePeakGb) && <Panel><Row label="Last MLX reply peak" value={`${number(data.model.lastInferencePeakGb)} GiB`}/><p className="mt-2 text-xs text-muted">Measured by the MLX worker during its last completed reply. It is not this Mac's total memory use. Parallel replies and oMLX Coding replies do not report one.</p></Panel>}
  </div>;
}

function LogDetails({ data }: { data: SuperTelemetry }) {
  return <div className="space-y-4"><Panel><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold">Runtime logs</h2><Badge>Sanitized</Badge></div><p className="mb-4 text-sm text-muted">Recent server log entries shared with Supervisors. Private content and sensitive details are withheld.</p>
    {data.logsWithheld ? <p role="status" className="text-sm text-muted">Logs are currently withheld by the server.</p> : data.logs.length ? <div className="divide-y divide-border">{data.logs.map(log => <div key={log.id} className="py-3 first:pt-0 last:pb-0"><div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted"><Badge>{log.level}</Badge><span>{log.source}</span><time>{time(log.at)}</time></div><p className="break-words text-sm whitespace-pre-wrap">{log.message}</p></div>)}</div> : <p className="text-sm text-muted">No shared log entries.</p>}
  </Panel><Panel><h2 className="mb-2 text-base font-semibold">Access activity</h2><p className="mb-4 text-sm text-muted">Registered-account access events shared by the server.</p>{data.activity.length ? <div className="divide-y divide-border">{data.activity.map(item => <div key={item.id} className="py-3 first:pt-0 last:pb-0"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">{item.title}</p><Badge>{item.result}</Badge></div><p className="mt-1 break-words text-sm text-muted">{item.detail}</p><time className="mt-2 block text-xs text-subtle">{time(item.at)}</time></div>)}</div> : <p className="text-sm text-muted">No shared access activity.</p>}</Panel></div>;
}

/** Pure rendering of the existing sanitized remote contract; no host hooks or mutation controls. */
export function SystemPresentation({ place, snapshot, refresh }: { place: SystemPlace; snapshot: SystemSnapshot; refresh: () => void }) {
  const { data, busy, error, now } = snapshot;
  return <div className="mx-auto w-full max-w-7xl space-y-4 p-4 sm:p-6"><PageHeader kicker="Server monitoring" title={titles[place]} hint="Read-only information from the Mac running zeroOS." actions={<Button variant="outline" disabled={busy} onClick={refresh}><RefreshCw className="size-4"/>Refresh</Button>}/>
    <p role="status" className="text-sm text-muted">{error || (busy ? 'Refreshing server status…' : data ? `Observed ${time(data.at)} · refreshes every 5 seconds while this view is open` : 'Waiting for server status…')}</p>
    {data && <>{place === 'models' && <ModelDetails data={data}/>}{place === 'system-memory' && <MemoryDetails data={data} now={now}/>}{place === 'logs' && <LogDetails data={data}/>}{place === 'telemetry' && <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Stat title="Lifecycle" value={data.status.lifecycle} hint={`Health: ${data.status.health}`}/><Stat title="AI requests" value={data.status.acceptingAIRequests ? 'Accepting' : 'Paused'}/>{data.system.ram && <Stat title="Unified memory" value={`${number(data.system.ram.usedGb)} GiB`} hint={`${number(data.system.ram.totalGb)} GiB total · ${data.system.ram.pressureLevel} pressure`}/>}{finite(data.model?.lastGenerationTps) && <Stat title="Last throughput" value={`${number(data.model.lastGenerationTps)} tok/s`}/>}</div>
      <Measurements performance={data.system.performance} now={now} ids={['cpuActivityPct', 'gpuActivityPct', 'cpuTemperatureC', 'gpuTemperatureC', 'ramUsedPct', 'systemPowerWatts']}/>
      <ModelDetails data={data} compact/>{data.system.storage && <Panel><h2 className="mb-2 text-base font-semibold">Storage summary</h2><Row label="Devices reported" value={data.system.storage.devices}/><Row label="Telemetry coverage" value={data.system.storage.health.join(', ')}/>{finite(data.system.storage.peakTemperatureC) && <Row label="Highest reported storage temperature" value={`${number(data.system.storage.peakTemperatureC)} °C`}/>}</Panel>}
    </>}</>}
  </div>;
}

export function PersonalSystem({ place, client, onError, admitted }: { place: SystemPlace; client: Pick<PersonalClient, 'read'>; onError: (error: unknown) => void; admitted: () => boolean }) {
  const [monitor] = useState(() => createSystemMonitor({ read: async () => {
    const data = await client.read('/status/telemetry') as SuperTelemetry;
    if (!data || data.version !== 1 || !finite(data.at) || !data.status || !data.system || !Array.isArray(data.logs) || !Array.isArray(data.activity)) throw Error('Server status could not be read.');
    return data;
  }, admitted, onError }));
  const snapshot = useSyncExternalStore(monitor.subscribe, monitor.snapshot, monitor.snapshot);
  useEffect(() => {
    const visibility = () => monitor.visibility(!document.hidden);
    visibility(); monitor.start(); document.addEventListener('visibilitychange', visibility);
    return () => { document.removeEventListener('visibilitychange', visibility); monitor.stop(); };
  }, [monitor]);
  return <SystemPresentation place={place} snapshot={snapshot} refresh={() => { void monitor.refresh(); }}/>;
}
