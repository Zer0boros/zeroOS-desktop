import {randomUUID} from 'node:crypto';
import {isPartitionId,isRegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {PERSONAL_BIOVAULT_LIMITS as limits,type PersonalBioMeasurement,type PersonalBioVaultView} from '../shared/contracts/personalBioVault.js';
import {selectWeight,type WeightObservation} from '../shared/contracts/weight.js';
import {parseBioVaultStore} from './biovault.js';
import {conversationPartitionAccess,type ContentScope} from './contentPartition.js';
import {readPersonalJson,publishPersonalJson} from './personalJsonFile.js';
import {serializePersonalContent} from './personalContentQueue.js';

export class PersonalBioVaultConflictError extends Error {}
export class PersonalBioVaultCapacityError extends Error {}
type Store={schemaVersion:1;revision:number;heightCm:number|null;measurements:PersonalBioMeasurement[]};
const empty=():Store=>({schemaVersion:1,revision:0,heightCm:null,measurements:[]});
const refuse=():never=>{throw Error('Invalid Personal BioVault record or operation.');};
function exact(v:unknown,keys:string[]):v is Record<string,unknown>{
  return !!v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
}
const natural=(v:unknown):v is number=>typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const quantity=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v) && v>0 && v<=limits.quantity;
function calendar(v:unknown):v is string {
  if(typeof v!=='string' || v.length!==10 || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) || v.startsWith('0000'))return false;
  const instant=Date.parse(v+'T00:00:00Z');
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0,10)===v;
}
const clock=(v:unknown):v is string=>typeof v==='string' && v.length===5 && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(v);
function measurement(value:unknown):PersonalBioMeasurement {
  const hasTime=!!value && typeof value==='object' && Object.hasOwn(value,'time');
  if(!exact(value,['id','kg','date','createdAt',...(hasTime?['time']:[])]) || !isPartitionId(value.id) || !quantity(value.kg) ||
      !calendar(value.date) || !natural(value.createdAt) || (hasTime && !clock(value.time)))return refuse();
  return {id:value.id,kg:value.kg,date:value.date,createdAt:value.createdAt,...(hasTime?{time:value.time as string}:{})};
}
export function parsePersonalBioVaultStore(value:unknown):Store {
  if(!exact(value,['schemaVersion','revision','heightCm','measurements']) || value.schemaVersion!==1 || !natural(value.revision) ||
      value.revision<1 || (value.heightCm!==null && !quantity(value.heightCm)) || !Array.isArray(value.measurements) ||
      value.measurements.length>Math.min(limits.measurements,value.revision))return refuse();
  const measurements=value.measurements.map(measurement);
  // Apply the established vault owner’s validation of unique manual measurement identities, units and source.
  parseBioVaultStore({schemaVersion:1,updatedAt:null,body:{heightCm:value.heightCm,weightKg:null},documents:[],measurements:
    measurements.map(m=>({id:m.id,type:'weight',values:{kg:m.kg},unit:'kg',date:m.date,...(m.time?{time:m.time}:{}),
      source:'manual',origin:'entered',createdAt:m.createdAt}))});
  return {schemaVersion:1,revision:value.revision,heightCm:value.heightCm,measurements};
}
function view(store:Store):PersonalBioVaultView {
  const observations=store.measurements.map((m):WeightObservation=>({id:m.id,kg:m.kg,date:m.date,source:'manual',
    precision:m.time?'local-time':'date',...(m.time?{localTime:m.time}:{})}));
  return {revision:store.revision,heightCm:store.heightCm,weightKg:selectWeight(observations)?.kg??null,measurements:store.measurements};
}
type Change={expectedRevision:number;heightCm:number|null}|{expectedRevision:number;kg:number;date:string;time?:string};
export function createPersonalBioVault(scope:ContentScope,recheck:()=>void) {
  const binding=conversationPartitionAccess(scope);
  if(!isRegisteredPrincipal(scope.principal)||typeof recheck!=='function')return refuse();
  const check=()=>{binding.check();recheck();};
  const load=()=>readPersonalJson(binding.root,'biovault',empty,parsePersonalBioVaultStore);
  async function write(input:Change):Promise<PersonalBioVaultView>{
    return serializePersonalContent(scope,async()=>{
      check();const {stat,store}=await load();check();
      if(store.revision!==input.expectedRevision)throw new PersonalBioVaultConflictError('BioVault changed. Refresh and try again.');
      if(store.revision===Number.MAX_SAFE_INTEGER)throw new PersonalBioVaultCapacityError('Personal BioVault revision limit reached.');
      if('heightCm' in input) {
        if(input.heightCm===store.heightCm)return view(store);
        store.heightCm=input.heightCm;
      }else{
        if(store.measurements.length>=limits.measurements)throw new PersonalBioVaultCapacityError('Personal BioVault measurement limit reached.');
        store.measurements.unshift({id:randomUUID(),kg:input.kg,date:input.date,createdAt:Date.now(),...(input.time?{time:input.time}:{})});
      }
      store.revision++;
      parsePersonalBioVaultStore(store);
      const bytes=Buffer.from(JSON.stringify(store));
      if(bytes.length>limits.storeBytes)throw new PersonalBioVaultCapacityError('Personal BioVault storage limit reached.');
      check();publishPersonalJson(binding.root,'biovault',stat,bytes,check);check();
      return view(store);
    });
  }
  return Object.freeze({
    async read(){check();return serializePersonalContent(scope,async()=>{check();const {store}=await load();check();return view(store);});},
    async profile(input:unknown){
      check();
      if(!exact(input,['expectedRevision','heightCm']) || !natural(input.expectedRevision) ||
          (input.heightCm!==null && !quantity(input.heightCm)))return refuse();
      return write({expectedRevision:input.expectedRevision,heightCm:input.heightCm});
    },
    async measurement(input:unknown){
      check();
      const hasTime=!!input && typeof input==='object' && Object.hasOwn(input,'time');
      if(!exact(input,['expectedRevision','kg','date',...(hasTime?['time']:[])]) || !natural(input.expectedRevision) ||
          !quantity(input.kg) || !calendar(input.date) || (hasTime && !clock(input.time)))return refuse();
      return write({expectedRevision:input.expectedRevision,kg:input.kg,date:input.date,...(hasTime?{time:input.time as string}:{})});
    },
  });
}
