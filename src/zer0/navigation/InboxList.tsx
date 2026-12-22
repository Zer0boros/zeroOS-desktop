import type {InboxTaskRow} from './inboxGroups';
import {groupInboxTasks} from './inboxGroups';
import {INBOX_COPY} from './inboxCopy';
import {buildReturnContextView,isReadySurfaceStatus} from '../review/returnContext';

type Props={
  tasks:readonly InboxTaskRow[];
  /** When set, show Design one-liner only — never raw server text. */
  error?:string|null;
  selectedId?:string|null;
  disabled?:boolean;
  onSelect?:(id:string)=>void;
};

/** B12 left-list: Needs you · Working · Queued · Ready · Recent. Empty sections hidden. No badge counts. */
export function InboxList({tasks,error,selectedId,disabled,onSelect}:Props){
  const sections=groupInboxTasks(tasks);
  const showError=!!error;
  if(!showError&&sections.length===0)return null;
  return (
    <section className="zer0-recents zer0-inbox" aria-label={INBOX_COPY.listLabel}>
      {showError&&<p className="zer0-inbox-error" role="alert">{INBOX_COPY.error}</p>}
      {sections.map(section=>(
        <div key={section.key} className="zer0-inbox-section" data-inbox-section={section.key}>
          <div className="zer0-section-label" role="heading" aria-level={3}>{section.label}</div>
          <div className="zer0-sidebar-group" aria-label={section.label}>
            {section.tasks.map(task=>(
              <button
                key={task.id}
                type="button"
                className="zer0-inbox-row"
                data-task-id={task.id}
                data-inbox-status={task.status}
                disabled={disabled}
                aria-current={task.id===selectedId?'page':undefined}
                onClick={()=>onSelect?.(task.id)}
              >
                <span className="zer0-inbox-row-title">{task.title}</span>
                {isReadySurfaceStatus(task.status)&&(()=>{
                  const rc=buildReturnContextView({task:{id:task.id,status:task.status,updatedAt:task.updatedAt},suppressAway:true});
                  if(rc.error)return <span className="zer0-inbox-row-detail" data-return-context="error">{rc.error}</span>;
                  return rc.readySince?<span className="zer0-inbox-row-detail" data-return-context="ready-since">{rc.readySince}</span>:null;
                })()}
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
