import {isRegisteredPrincipal,type RegisteredPrincipal} from '../../../shared/contracts/registeredPrincipals';
/** Presentation binding only, never server authority. The trusted context adapter
 * supplies validity; no browser principal or namespace is sent as authorization. */
export type BrowserContentIdentity=Readonly<{
 principal:RegisteredPrincipal;storeId:string;partitionId:string;epoch:number;accountRevision:number;sessionId:string;
}>;
export type ContentBrowserScope=Readonly<{key:string;check():void}>;
const known=new WeakSet<ContentBrowserScope>();
export function createContentBrowserScope(identity:BrowserContentIdentity,current:()=>boolean):ContentBrowserScope {
 if(!isRegisteredPrincipal(identity.principal)||[identity.storeId,identity.partitionId,identity.sessionId].some(v=>typeof v!=='string'||!v||v.length>200)
  ||!Number.isSafeInteger(identity.epoch)||identity.epoch<0||!Number.isSafeInteger(identity.accountRevision)||identity.accountRevision<0)throw Error('Personal browser context unavailable.');
 const key='zeroos-personal-v1:'+encodeURIComponent(JSON.stringify([identity.storeId,identity.partitionId,identity.epoch,identity.accountRevision,identity.sessionId]));
 const scope=Object.freeze({key,check:()=>{if(!current())throw Error('Personal browser context ended; discard its projections.');}});known.add(scope);scope.check();return scope;
}
export function checkContentBrowserScope(scope:ContentBrowserScope) {
 if(!known.has(scope))throw Error('Personal browser context unavailable.');scope.check();
}
