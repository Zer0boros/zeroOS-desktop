import type {NavigationState} from '../state/presentation';
export function SingleCallerCard({detail}:{detail?:NavigationState['detail']}) {
  const value=detail?.value;
  if(!value)return null;
  return <section className="zer0-context-card" aria-label="Single caller"><h3>Single caller</h3><p>Coding caller · {value.live?'live target observed':'recorded execution'}</p>
    <span>Recorded execution binding{detail?.stale||detail?.loading?' · stale':''}. Current runtime residency is shown separately.</span>
    <dl className="zer0-context-facts"><dt>Provider</dt><dd>{value.selection.provider}</dd><dt>Model</dt><dd>{value.selection.model}</dd><dt>Runtime</dt><dd>{value.selection.runtime}</dd><dt>Mode</dt><dd>{value.selection.mode}</dd></dl>
  </section>;
}
