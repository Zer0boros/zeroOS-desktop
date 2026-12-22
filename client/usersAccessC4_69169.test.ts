/** 69169 C4 (FIX-LIST E): a clear per-entry presentation for old test names. Presentation only, never a rewrite. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {devicePresentation,deviceLabel,KIND_WORDS,toBoardPerson,type PersonDevice} from '../src/lib/zeroos/usersAccessClient';

const dev=(id:string,name:string,kind:PersonDevice['kind'],client=''):PersonDevice=>({id,name,kind,client,online:false,lastSeenAt:null,signedInAt:null});

test('C4 an old "Native phone test" name on a desktop sign-in leads with its own kind and app and keeps the saved name',()=>{
 const d=dev('a','Native phone test','desktop','Edge');
 assert.deepEqual(devicePresentation(d),{label:'Desktop · Edge',savedName:'Native phone test'});
 assert.equal(d.name,'Native phone test','the record is not rewritten');
 assert.deepEqual(devicePresentation(dev('b','Native phone test','phone','zeroOS app')),{label:'Native phone test',savedName:null},'a matching name is shown as saved');
 assert.deepEqual(devicePresentation(dev('c','Native phone test','unknown')),{label:'Native phone test',savedName:null},'unknown kind: no guess');
 assert.deepEqual(devicePresentation(dev('d','Ada','laptop','Safari')),{label:'Ada',savedName:null},'a neutral name is kept');
 assert.deepEqual(devicePresentation(dev('e','Windows PC','phone')),{label:'Phone',savedName:'Windows PC'});
 assert.deepEqual(devicePresentation(dev('f','iPad phone','tablet')),{label:'iPad phone',savedName:null},'any hint matching its own kind keeps the name');
 assert.deepEqual(Object.keys(KIND_WORDS),['phone','tablet','laptop','desktop','unknown']);
});

test('C4 numbering follows what is shown; ownership and the account stay as reported',()=>{
 const list=[dev('a','Native phone test','desktop','Edge'),dev('b','Native phone test','desktop','Edge'),dev('c','Native phone test','phone')];
 assert.deepEqual(list.map(d=>deviceLabel(list,d)),['Desktop · Edge (1 of 2)','Desktop · Edge (2 of 2)','Native phone test']);
 const p=toBoardPerson({id:'person_'+'a'.repeat(32),name:'Native phone test',accountRevision:1,remoteRevision:1,status:'approved',signedIn:false,devices:list} as never);
 assert.equal(p.name,'Native phone test','the account name is never changed');assert.deepEqual(p.devices.map(d=>[d.id,d.name]),list.map(d=>[d.id,d.name]));
});
