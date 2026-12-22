import type {BuildState} from '../state/buildController';
import {CODEX_COPY} from './codexCopy';
import {archivedTestStep,testSummary,userBuildProse} from './runPresentation';
import {
  shouldShowPlanList,
  planItemSkippedLabel,
  planFinishedSummary,
  planEngineLine,
  type PlanObs,
  type TaskWithPlan,
} from './planListModel';
import {PLAN_LIST_COPY} from './planListCopy';

/**
 * B6 plan checklist (observation-only).
 * Solid ✓ only when checkPassed. No next-step buttons. No auto actions.
 * Prefer server engineSummary / finishedSummary / skipped reason when present.
 */
export function PlanList({
  plan,
  task,
  error = '',
  activity,
}: {
  plan?: PlanObs | null;
  task?: TaskWithPlan;
  error?: string;
  activity?: BuildState;
}) {
  const resolved = plan ?? (task ? (task.plan as PlanObs | null | undefined) : null);
  const show = plan !== undefined && plan !== null
    ? shouldShowPlanList({plan: resolved})
    : shouldShowPlanList(task ?? {plan: resolved});
  if (!show || !resolved?.items?.length) return null;

  if(activity)return <details className="zer0-timeline-group zer0-progress-plan" open={activity.task?.active||undefined}>
    <summary>{PLAN_LIST_COPY.heading}</summary>
    <ol className="zer0-plan-items">
      {resolved.items.map(item=>{
        const text=userBuildProse(item.text);
        if(!text)return null;
        const tests=item.testStatus;
        const completed=tests||archivedTestStep(item.text,item.check)?tests==='passed'&&testSummary(activity).state==='passed'
          :item.check?item.checkPassed:item.engine.edits>0||item.engine.runs>0;
        return <li key={item.n}>
          {completed&&<span className="zer0-plan-check" aria-label={PLAN_LIST_COPY.passed}>✓</span>}
          <span>{text}</span>
          {tests==='failed'&&<small>{CODEX_COPY.runTruth.commandFailed}</small>}
          {tests==='did-not-run'&&!activity.task?.active&&<small>{CODEX_COPY.runTruth.didNotRun}</small>}
        </li>;
      })}
    </ol>
  </details>;

  const finished = planFinishedSummary(resolved);

  return (
    <section className="zer0-plan-list" aria-label={PLAN_LIST_COPY.heading} role="region">
      <h3>{PLAN_LIST_COPY.heading}</h3>
      <ol className="zer0-plan-items">
        {resolved.items.map(item => (
          <li key={item.n} className={item.skipped ? 'is-skipped' : undefined} data-n={item.n}>
            <span className="zer0-plan-n" aria-hidden="true">
              {item.n}
            </span>
            {item.checkPassed ? (
              <span className="zer0-plan-check" aria-label={PLAN_LIST_COPY.passed}>
                ✓
              </span>
            ) : null}
            <span className="zer0-plan-model-text">{item.text}</span>
            <span className="zer0-plan-engine">{planEngineLine(item)}</span>
            {item.skipped ? (
              <span className="zer0-plan-skipped">{planItemSkippedLabel(item)}</span>
            ) : null}
          </li>
        ))}
      </ol>
      {finished ? (
        <p className="zer0-plan-finished" role="status" aria-label={finished}>
          {finished}
        </p>
      ) : null}
      {error ? (
        <p className="zer0-read-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
