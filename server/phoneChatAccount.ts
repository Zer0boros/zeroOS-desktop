/** RB3 phone-chat isolation: who is asking, and which bound data root the request belongs to.
 *  Set only by runPersonalChatRequest (chatRequests.ts) around the reply provider, from the resolved content scope.
 *  No store means the call did not come through a bound phone chat request, and the phone reply path refuses. */
import {AsyncLocalStorage} from 'node:async_hooks';
import type {RequiredRootBinding} from './identitySelection.js';
export type PhoneChatAccount=Readonly<{principal:string;binding:RequiredRootBinding|null;root:string|null}>;
const current=new AsyncLocalStorage<PhoneChatAccount>();
export function withPhoneChatAccount<T>(account:PhoneChatAccount,run:()=>T):T{return current.run(Object.freeze({...account}),run);}
export function currentPhoneChatAccount():PhoneChatAccount|undefined{return current.getStore();}
