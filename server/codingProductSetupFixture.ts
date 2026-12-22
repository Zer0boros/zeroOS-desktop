/** Disposable Owner provisioning fixture; no models, native effects or Owner data. */
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {mock} from 'node:test';
import {emptyWorkspaceFields} from './codingWorkspaceForms.js';import {emptyCallerFields} from './codingCallerForms.js';
export const home=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'nf-setup-')));
mock.module('node:os',{namedExports:{...os,homedir:()=>home},defaultExport:{...os,homedir:()=>home}});
export const lifecycle={ready:true};
mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>lifecycle.ready,status:()=>({lifecycle:lifecycle.ready?'ready':'off'})}});
mock.module(new URL('./modelProvider.ts',import.meta.url).href,{namedExports:{localMlxProvider:{chat:()=>{throw new Error('Model forbidden');}}}});
const {ordinaryOperations}=await import('./ordinaryOperations.js');ordinaryOperations.open('running');
export const config=await import('./config.js'),coding=await import('./codingAgent.js'),permissions=await import('./permissions.js'),workspace=await import('./codingWorkspace.js');
export async function setupFixture(){const root=await fs.mkdtemp(path.join(home,'data-')),folder=await fs.mkdtemp(path.join(home,'workspace-'));await config.writeConfig({dataRoot:root,layoutVersion:1});for(const d of ['coding','permissions'])await fs.mkdir(path.join(root,d));const code={schemaVersion:5,projects:[],tasks:[],savedAt:1,...emptyWorkspaceFields(),recoverySlots:[],resolutions:[],threadExpiry:null,caller:emptyCallerFields()},pe={schemaVersion:3,principal:'local-owner',grants:[],workspaceGrants:[],callerGrants:[],callerDecisions:[],revision:0,savedAt:1};await fs.writeFile(path.join(root,'coding/store.json'),JSON.stringify(code));await fs.writeFile(path.join(root,'permissions/store.json'),JSON.stringify(pe));return{root,folder,code,pe};}
export {fs,path};
