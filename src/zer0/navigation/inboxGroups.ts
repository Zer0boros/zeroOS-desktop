import type {BuildStatus,BuildTaskRow} from '../../../shared/buildObservation';
import {INBOX_COPY,INBOX_SECTION_ORDER,type InboxSectionKey} from './inboxCopy';

/** Minimal row shape for grouping (BuildTaskRow or test doubles). */
export type InboxTaskRow = Pick<BuildTaskRow,'id'|'title'|'status'|'updatedAt'>;

export type InboxSection = {
  key: InboxSectionKey;
  label: string;
  tasks: InboxTaskRow[];
};

/** Map a Build catalog status onto one inbox bucket. No invented server fields. */
export function inboxBucket(status:BuildStatus):InboxSectionKey{
  switch(status){
    case 'needs_you': return 'needsYou';
    case 'queued': return 'queued';
    case 'preparing':
    case 'generating':
    case 'applying':
    case 'testing': return 'working';
    case 'review_ready':
    case 'approved': return 'ready';
    default: return 'recent'; // merged | cancelled | failed | discarded | rejected
  }
}

/**
 * Group catalog tasks into Design section order.
 * Empty sections are omitted. Within a section, newest updatedAt first.
 */
export function groupInboxTasks(rows:readonly InboxTaskRow[]):InboxSection[]{
  const buckets:Record<InboxSectionKey,InboxTaskRow[]>={
    needsYou:[],working:[],queued:[],ready:[],recent:[],
  };
  for(const row of rows){
    if(!row||typeof row.id!=='string'||typeof row.status!=='string')continue;
    buckets[inboxBucket(row.status as BuildStatus)].push(row);
  }
  const out:InboxSection[]=[];
  for(const key of INBOX_SECTION_ORDER){
    const tasks=[...buckets[key]].sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
    if(tasks.length===0)continue;
    out.push({key,label:INBOX_COPY.sections[key],tasks});
  }
  return out;
}
