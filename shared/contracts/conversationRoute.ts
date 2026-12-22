import type {ManagedLimits} from './managedCoding';
export const CONVERSATION_PROPOSAL_TTL = 120_000;
export type CodingProposalV2={version:2;route:'chat'|'build'|'ask';reason:string};
export type RouteV2Result={version:2;proposal:CodingProposalV2;status?:'admitted'|'needs-build-confirmation'|'needs-area-consent'|'needs-target'|'needs-folder-consent'|'capacity'|'refused';targets?:{id:string;codingProjectId:string;label:string;path:string;allowedRoots:string[];approved:boolean;primary:boolean}[];task?:{id:string;projectId:string;status:string;submission:string};defaults?:{parentPath:string;limits:ManagedLimits};peRevision?:number;reason?:string;usage?:{bytes:number;locations:number;incomplete:string[];worktrees:{path:string;bytes:number}[];byLocation:{path:string;bytes:number}[]};canRaise?:boolean;areaId?:string;areaRevision?:number;limits?:ManagedLimits};
export function parseCodingProposalV2(value:unknown):CodingProposalV2{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Proposal unavailable.');const v=value as Record<string,unknown>;
 if(Object.keys(v).length!==3||v.version!==2||(v.route!=='chat'&&v.route!=='build'&&v.route!=='ask')||typeof v.reason!=='string'||[...v.reason].length>200)throw new Error('Proposal unavailable.');
 return {version:2,route:v.route,reason:v.reason};
}
