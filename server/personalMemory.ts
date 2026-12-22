import {readPersonalJson,publishPersonalJson} from './personalJsonFile.js';
import {randomUUID} from 'node:crypto';
import {isPartitionId, isRegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {PERSONAL_MEMORY_LIMITS as limits, type PersonalMemoryNote, type PersonalMemoryChange, type PersonalMemoryView} from '../shared/contracts/personalMemory.js';
import {conversationPartitionAccess, type ContentScope} from './contentPartition.js';
import {parseMemoryStore} from './memory.js';
import {serializePersonalContent} from './personalContentQueue.js';

export class PersonalMemoryConflictError extends Error {}
export class PersonalMemoryCapacityError extends Error {}
const refuse = (): never => { throw Error('Invalid Personal Memory record or operation.'); };
const number = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const recordKeys = ['id','title','body','status','createdAt','updatedAt','class','kind','scope','tags','provenance'];
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k));
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || /\p{Cs}/u.test(value)) return refuse();
  const result = value.trim();
  if (!result.length || result.length > max) return refuse();
  return result;
}
const fromNote = (note: PersonalMemoryNote) => ({...note, class:'E', kind:'fact', scope:'personal', tags:[], provenance:{sourceType:'manual',createdBy:'user'}});
type Store = {revision:number; savedAt:number; memories:PersonalMemoryNote[]};

/** The Studio parser validates common Memory semantics. Personal permits only manual notes. */
export function parsePersonalMemoryStore(input: unknown): Store {
  if (!exact(input,['schemaVersion','revision','savedAt','memories']) || input.schemaVersion !== 1 ||
      !number(input.revision) || !number(input.savedAt) || !Array.isArray(input.memories) ||
      !input.memories.length || input.memories.length > limits.notes || input.revision < input.memories.length) return refuse();
  const savedAt = input.savedAt;
  parseMemoryStore(input);
  const memories = input.memories.map((v: unknown): PersonalMemoryNote => {
    if (!exact(v,recordKeys) || !isPartitionId(v.id) || v.title !== text(v.title,limits.title) || v.body !== text(v.body,limits.body) ||
        v.class !== 'E' || v.kind !== 'fact' || v.scope !== 'personal' || !Array.isArray(v.tags) || v.tags.length ||
        !exact(v.provenance,['sourceType','createdBy']) || v.provenance.sourceType !== 'manual' || v.provenance.createdBy !== 'user' ||
        (v.status !== 'active' && v.status !== 'archived') || !number(v.createdAt) || !number(v.updatedAt) ||
        v.createdAt > v.updatedAt || v.updatedAt > savedAt) return refuse();
    return {id:v.id,title:v.title,body:v.body,status:v.status,createdAt:v.createdAt,updatedAt:v.updatedAt};
  });
  return {revision:input.revision,savedAt,memories};
}
export function createPersonalMemory(scope:ContentScope,recheck:()=>void) {
  const binding=conversationPartitionAccess(scope);
  if (!isRegisteredPrincipal(scope.principal) || typeof recheck!=='function') return refuse();
  const read=()=>readPersonalJson(binding.root,'memory',():Store=>({revision:0,savedAt:0,memories:[]}),parsePersonalMemoryStore);
  const check=()=>{binding.check();recheck();};
  async function mutate(action:'create'|'update'|'archive',input:unknown):Promise<PersonalMemoryChange> {
    check();
    const keys=action==='create'?['title','body','expectedRevision']:action==='update'?['id','title','body','expectedRevision']:['id','expectedRevision'];
    if (!exact(input,keys) || !number(input.expectedRevision)) return refuse();
    const id=action==='create'?randomUUID():input.id;
    if (!isPartitionId(id)) return refuse();
    const revision=input.expectedRevision;
    const fields=action==='archive'?null:{title:text(input.title,limits.title),body:text(input.body,limits.body)};
    return serializePersonalContent(scope,async()=>{
      check(); const {store,stat}=await read(); check();
      if (revision!==store.revision) throw new PersonalMemoryConflictError('Memory changed. Refresh and try again.');
      if (revision===Number.MAX_SAFE_INTEGER) throw new PersonalMemoryCapacityError('Personal Memory revision limit reached.');
      const now=Math.max(Date.now(),store.savedAt);
      let memory:PersonalMemoryNote;
      if (action==='create') {
        if (store.memories.length>=limits.notes) throw new PersonalMemoryCapacityError('Personal Memory storage limit reached.');
        memory={id,...fields!,status:'active',createdAt:now,updatedAt:now};
        store.memories.unshift(memory);
      } else {
        const existing=store.memories.find(n=>n.id===id);
        if (!existing || existing.status!=='active') return refuse();
        if (fields) {existing.title=fields.title;existing.body=fields.body;} else existing.status='archived';
        existing.updatedAt=now;memory=existing;
      }
      const next={schemaVersion:1,revision:revision+1,savedAt:now,memories:store.memories.map(fromNote)};
      parsePersonalMemoryStore(next);
      const bytes=Buffer.from(JSON.stringify(next));
      if (bytes.length>limits.storeBytes) throw new PersonalMemoryCapacityError('Personal Memory storage limit reached.');
      check();publishPersonalJson(binding.root,'memory',stat,bytes,check);check();
      return {revision:next.revision,memory};
    });
  }
  return Object.freeze({
    async list():Promise<PersonalMemoryView> {
      check();return serializePersonalContent(scope,async()=>{check();const {store}=await read();check();return {revision:store.revision,memories:store.memories};});
    },
    create:(input:unknown)=>mutate('create',input),
    update:(input:unknown)=>mutate('update',input),
    archive:(input:unknown)=>mutate('archive',input),
  });
}
