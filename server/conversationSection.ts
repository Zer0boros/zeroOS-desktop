import {AsyncLocalStorage} from 'node:async_hooks';
import type {ConversationExperience} from '../shared/contracts/conversationExperience.js';
const section=new AsyncLocalStorage<ConversationExperience>();
export const currentConversationSection=()=>section.getStore()??'zeroos';
export const explicitConversationSection=()=>section.getStore();
export function withConversationSection<T>(value:ConversationExperience,work:()=>T):T{return section.run(value,work);}
export const projectIndexName=()=>currentConversationSection()==='zer0'?'coding-index.json':'index.json';
export const projectIntentName=()=>currentConversationSection()==='zer0'?'projects/coding-archive-transition.json':'projects/archive-transition.json';
export const projectTransitionFiles=()=>['user','advanced','admin'].map(access=>`conversations/${currentConversationSection()==='zer0'?'coding-':''}${access}.json`).concat(`projects/${projectIndexName()}`);
