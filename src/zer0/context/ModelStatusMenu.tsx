import type { AdmissionReadiness } from '../api/connection';
import type { NavigationState } from '../state/presentation';
export interface ModelStatusProps { connection: NavigationState['connection']; readiness: AdmissionReadiness | null; loading: boolean }
export function modelStatusLabel({ connection, readiness, loading }: ModelStatusProps): string {
  const model = readiness?.observation?.model ?? readiness?.model;
  if (connection.status === 'offline') return model ? `${model} · connection unverified · stale` : 'Model unavailable · connection unverified';
  if (connection.status === 'loading') return model ? `${model} · reconnecting · stale` : 'Connecting…';
  if (loading) return model ? `${model} · Refreshing status` : 'Refreshing model status…';
  if (!model) return 'Model status unavailable';
  const o = readiness?.observation;
  return `${model} · ${o ? o.loaded ? 'Model loaded' : 'Model not loaded' : 'Residency unavailable'}`;
}
export function ModelStatusDetails(props: ModelStatusProps) {
  const {connection,readiness,loading}=props, o=readiness?.observation;
  const stale=connection.status!=='online'||loading;
  return <div className="zer0-model-details">
    <p>{modelStatusLabel(props)}</p>
    {o && <><p className="zer0-source-caption">{stale?'Last verified runtime observation · stale':'Runtime observation · not a qualification approval'}</p><dl className="zer0-record-facts">
      <dt>Model binding</dt><dd>{o.model}</dd><dt>Runtime</dt><dd>{o.runtime}</dd><dt>Provider</dt><dd>{o.provider ?? 'Not supplied by status API'}</dd>
      <dt>Runtime state</dt><dd>{o.state}</dd><dt>Residency</dt><dd>{o.loaded?'Loaded':'Not loaded'}</dd>
      <dt>Coding capability</dt><dd>{o.codingModel} · {o.codingLoaded?'loaded':'not loaded'}{o.codingLoaded&&o.loaded&&!o.codingMatchesModel?' · separate resident model':''}</dd>
    </dl></>}
    <dl className="zer0-record-facts"><dt>Effort</dt><dd>Not supplied by status API</dd></dl>
    <p>{readiness?.reason || 'ZER0 Coding qualification pending — this computer'}</p>
    <p className="zer0-source-caption">Connection, model residency and Coding qualification are separate. This panel shows status only.</p>
  </div>;
}
export function ModelStatusMenu(props: ModelStatusProps & {placement:'titlebar'|'composer'}) {
  return <details className={`zer0-model-menu is-${props.placement}`} onKeyDown={event=>{if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.stopPropagation();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}>
    <summary aria-label={`${props.placement==='titlebar'?'Titlebar':'Composer'} model status`} title="Read-only model status">{modelStatusLabel(props)}</summary>
    <div className="zer0-model-popover"><ModelStatusDetails {...props}/></div>
  </details>;
}
