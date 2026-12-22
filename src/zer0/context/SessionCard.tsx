import type {NavigationState} from '../state/presentation';
import type {ActivityState} from '../state/activityController';
const time=(at:number|null|undefined)=>typeof at==='number'&&Number.isFinite(at)&&at>=0&&at<=8640000000000000?new Date(at).toISOString():null;
export function SessionCard({detail,activity,connection}:{detail?:NavigationState['detail'];activity?:ActivityState;connection?:NavigationState['connection']}) {
  const value=detail?.value, scoped=value&&activity?.executionId===value.executionId?activity:null;
  const started=time(scoped?.items.find(row=>row.event==='RUNNING')?.at),last=time(scoped?.items.at(-1)?.at);
  return <section className="zer0-context-card" aria-label="Session"><h3>Session</h3>
    <p>{connection?.status==='online'?'Local backend connected':connection?.status==='offline'?'Backend offline · last verified context':'Connection not verified'}</p>
    {value?<><p>{detail?.stale||detail?.loading?'Last verified task · stale':'Recorded task'} · {value.phase} · {value.outcome??'Outcome not recorded'}</p>
      <dl className="zer0-context-facts"><dt>Publication</dt><dd>{value.publicationAcknowledged?'Acknowledged':'Not acknowledged'}</dd><dt>Execution target</dt><dd>{value.live?'Live caller target observed':'No live caller target supplied'}</dd>
        <dt>Generations</dt><dd>{value.budget.generations}</dd><dt>Tool calls</dt><dd>{value.budget.tools}</dd><dt>CHECK calls</dt><dd>{value.budget.checks}</dd>
        {started&&<><dt>Known execution start</dt><dd><time dateTime={started}>{started}</time>{scoped?.stale?' · stale':''}</dd></>}{last&&<><dt>Last recorded event</dt><dd><time dateTime={last}>{last}</time>{scoped?.stale?' · stale':''}</dd></>}
      </dl><span>Counts are backend execution counters. CHECK calls are not passed test cases.</span>
      <details><summary>Scoped identifiers</summary><dl className="zer0-context-facts"><dt>Thread</dt><dd>{value.threadId}</dd><dt>Execution</dt><dd>{value.executionId}</dd></dl></details>
    </>:<span>No task selected. History and drafting are independent of model residency.</span>}
  </section>;
}
