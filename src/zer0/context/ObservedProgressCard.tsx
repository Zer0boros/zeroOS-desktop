import { Activity } from 'lucide-react';
import type { ActivityState } from '../state/activityController';
import { activityLabel } from '../stage/TrustedActivityTimeline';
export function ObservedProgressCard({ state }: { state: ActivityState }) {
  const last = state.items.at(-1);
  return <section className="zer0-context-card" aria-label="Observed Progress"><h3><Activity size={15} aria-hidden="true" />Observed Progress</h3>
    <p>{last ? activityLabel(last) : 'No activity observed yet.'}</p>
    <span>{state.items.length} recorded events{state.stale ? ' · last verified, stale' : ''}</span>
    {state.loading && <span>Reading activity…</span>}{state.error && <span>{state.error}</span>}
    <span>Observed operations; task publication is separate.</span>
  </section>;
}
