import type {BuildState} from '../state/buildController';
import {BUILD_NOTICE_COPY} from '../state/buildNoticeCopy';
/** B2 r2 (Design): the read error and the stale line for a Build view. The fixed 'Build updates aren't working' line
 * replaces the stale line; the two are never shown together. Any other read error keeps the stale line. */
/** CR LOW (f0bf4a8f): the location stale reason never shows together with the Admin line (the Admin line replaces it). */
export function shownDestinationReason(reason:string|null,error:string|null){return reason===BUILD_NOTICE_COPY.staleLocation&&error===BUILD_NOTICE_COPY.updates?null:reason;}
export function BuildReadLines({state,stale}:{state:Pick<BuildState,'error'|'stale'>;stale:string}){
 const admin=state.error===BUILD_NOTICE_COPY.updates;
 return <>{state.error&&<p className="zer0-read-error" role="alert">{state.error}</p>}{state.stale&&!admin&&<p role="status">{stale}</p>}</>;
}
