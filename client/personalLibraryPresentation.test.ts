import test from 'node:test';
import assert from 'node:assert/strict';
import React, {type ReactNode} from 'react';
import {PageHeader} from '../src/components/zeroos/primitives';
import {deriveCapabilities, parseContext} from '../personal/ui/capabilityView';
import {clientForToolGrant,personalPlaces} from '../personal/ui/sharedPresentation';
import {PersonalLibrary, readLibraryFile, uploadLibraryFile, libraryRasterType} from '../personal/ui/personalLibrary';
import {LIBRARY_LIMITS} from '../shared/contracts/personalLibrary';
import {PersonalRequestError} from './personalClient';
import {deferred, elements, harness, settle, words} from './phase2dUiHarness';

const item = {id:'3df865ee-3a93-4da8-aeeb-8ad5bbcf01fc', name:'Budget.txt', sizeBytes:3};
const toggles = {chat:true, projects:true, library:true, memory:false, imagine:false, biovault:false};
const base = {principal:'person_'+'a'.repeat(32), sessionId:'s_abcdefghijkl', label:'User', repliesAvailable:true, features:toggles};
test('Library composes own permitted generated images with uploads without copying or generating',async()=>{
  const image={id:item.id,prompt:'Synthetic blue bird',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33};
  const calls:string[]=[];
  const panel=harness(()=>PersonalLibrary({client:{read:async path=>{calls.push(path);return {documents:[item]};},write:async()=>assert.fail('browsing must not write')},
    imagine:{client:{read:async path=>{calls.push(path);return {images:[image],canGenerate:true};},write:async()=>assert.fail('browsing must not generate')},admitted:()=>true},
    admitted:()=>true,onError:error=>assert.fail(String(error))}));
  try{panel.render();panel.flush();await settle();const view=panel.render();assert.match(words(view),/Budget.txt/);assert.match(words(view),/Synthetic blue bird/);
    assert.deepEqual(calls.sort(),['/imagine','/library']);assert.equal(elements(view).filter(e=>e.props['aria-label']?.startsWith('Download ')).length,2);
  }finally{panel.restore();}
});

test('Library generated-image grid has a preview frame rather than only a file icon',async()=>{
 const info={id:item.id,prompt:'Synthetic thumbnail',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33};
 const bytes=Buffer.alloc(33);for(const [offset,value] of [[0,0x89504e47],[4,0x0d0a1a0a],[8,13],[12,0x49484452],[16,512],[20,512]])bytes.writeUInt32BE(value,offset);
 const panel=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[]}),write:async()=>assert.fail('no writes')},admitted:()=>true,onError:e=>assert.fail(String(e)),imagine:{admitted:()=>true,client:{read:async path=>path==='/imagine'?{images:[info],canGenerate:true}:{...info,mediaType:'image/png',contentBase64:bytes.toString('base64')},write:async()=>assert.fail('no writes')}}}));
 try{panel.render();panel.flush();await settle();panel.render();panel.flush();await settle();assert.ok(elements(panel.render()).some(e=>e.type==='img'),'generated thumbnail displayed');assert.match(words(panel.render()),/uploaded files/);}finally{panel.restore();}
});

test('Library thumbnail and Preview share one verified read; failed bitmap and remount stay recoverable',async t=>{
 const info={id:item.id,prompt:'Previous image requests (oldest first):\n1. Synthetic\n\nCurrent image request:\nBlue',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33};
 const png=Buffer.alloc(33);for(const [offset,value] of [[0,0x89504e47],[4,0x0d0a1a0a],[8,13],[12,0x49484452],[16,512],[20,512]])png.writeUInt32BE(value,offset);
 let reads=0,created=0;const revoked:string[]=[];
 t.mock.method(URL,'createObjectURL',()=>`blob:library-${++created}`);
 t.mock.method(URL,'revokeObjectURL',(url:string)=>revoked.push(url));
 const panel=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[]}),write:async()=>assert.fail('no writes')},admitted:()=>true,onError:e=>assert.fail(String(e)),imagine:{admitted:()=>true,client:{read:async path=>path==='/imagine'?{images:[info],canGenerate:true}:(reads++,{...info,mediaType:'image/png',contentBase64:png.toString('base64')}),write:async()=>assert.fail('no writes')}}}));
 try{
  panel.render();panel.flush();await settle();panel.render();panel.flush();await settle();
  let view=panel.render();assert.equal(reads,1);assert.doesNotMatch(words(view),/Previous image requests/);assert.match(words(view),/Generated image/);
  const bitmap=elements(view).find(e=>e.type==='img')!;assert.ok(bitmap);
  (bitmap.props as {onError:()=>void}).onError();assert.match(words(panel.render()),/Preview unavailable/);
  elements(panel.render()).find(e=>e.props['aria-label']==='Preview Generated image')!.props.onClick!();await settle();
  assert.equal(reads,1,'dialog uses already validated thumbnail bytes');
  panel.unmount();assert.equal(revoked.length,created,'all object URLs retire');
  panel.render();panel.flush();await settle();panel.render();panel.flush();await settle();
  view=panel.render();assert.ok(elements(view).find(e=>e.type==='img'),'effect remount has a usable cache');assert.ok(reads>1,'retirement discards old bytes');
 }finally{panel.restore();}
});

test('Library thumbnail failures end loading, and late thumbnails cannot publish after unmount',async t=>{
 const info={id:item.id,prompt:'Synthetic thumbnail',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33};
 const errors:unknown[]=[],wait=deferred<never>();let late=false,created=0;
 t.mock.method(URL,'createObjectURL',()=>`blob:unexpected-${++created}`);
 const props={client:{read:async()=>({documents:[]}),write:async()=>assert.fail('no writes')},admitted:()=>true,onError:(e:unknown)=>errors.push(e),imagine:{admitted:()=>true,client:{read:async(path:string)=>path==='/imagine'?{images:[info],canGenerate:true}:late?wait.promise:Promise.reject(new PersonalRequestError('operation','Synthetic read failure')),write:async()=>assert.fail('no writes')}}};
 const panel=harness(()=>PersonalLibrary(props));
 try{panel.render();panel.flush();await settle();panel.render();panel.flush();await settle();assert.match(words(panel.render()),/Preview unavailable/);assert.doesNotMatch(words(panel.render()),/Loading image/);assert.equal(errors.length,1);}finally{panel.restore();}
 late=true;const retired=harness(()=>PersonalLibrary(props));
 try{retired.render();retired.flush();await settle();retired.render();retired.flush();await settle();retired.unmount();const updates=retired.updates();wait.resolve(undefined as never);await settle();assert.equal(retired.updates(),updates);assert.equal(created,0);assert.equal(errors.length,1);}finally{retired.restore();}
});

test('a denied thumbnail immediately retires other protected previews while access reconciliation waits',async t=>{
 const png=Buffer.alloc(33);for(const [offset,value] of [[0,0x89504e47],[4,0x0d0a1a0a],[8,13],[12,0x49484452],[16,512],[20,512]])png.writeUInt32BE(value,offset);
 const first={id:item.id,prompt:'First protected image',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33};
 const second={...first,id:'5c2708e8-a311-402d-8ab7-74d3ed830773',prompt:'Second protected image'};
 const third={...first,id:'00000000-0000-4000-8000-000000000004',prompt:'Late protected image'};
 const refusal=deferred<void>(),late=deferred<void>(),header=deferred<ArrayBuffer>();const revoked:string[]=[],errors:unknown[]=[];let reads=0,created=0,headerPaused=false;
 const arrayBuffer=Blob.prototype.arrayBuffer;
 t.mock.method(Blob.prototype,'arrayBuffer',function(this:Blob){if(this.size===12){headerPaused=true;return header.promise;}return arrayBuffer.call(this);});
 t.mock.method(URL,'createObjectURL',()=>`blob:denial-${++created}`);t.mock.method(URL,'revokeObjectURL',(url:string)=>revoked.push(url));
 const panel=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[item]}),write:async()=>{}},admitted:()=>true,onError:error=>errors.push(error),imagine:{admitted:()=>true,client:{read:async path=>{
  if(path==='/imagine')return {images:[first,second,third],canGenerate:true};
  if(path.endsWith(second.id)){await refusal.promise;throw new PersonalRequestError('forbidden','Access changed');}
  if(path.endsWith(third.id)){await late.promise;return {...third,mediaType:'image/png',contentBase64:png.toString('base64')};}
  reads++;return {...first,mediaType:'image/png',contentBase64:png.toString('base64')};
 },write:async()=>{}}}}));
 try{
  panel.render();panel.flush();await settle();panel.render();panel.flush();await settle();
  assert.equal(created,1);assert.equal(reads,1);assert.match(words(panel.render()),/First protected image/);
  elements(panel.render()).find(e=>e.props['aria-label']==='Preview '+first.prompt)!.props.onClick!();await settle();assert.equal(headerPaused,true);
  refusal.resolve();await settle();
  assert.ok(revoked.includes('blob:denial-1'),'validated thumbnail URL retires before asynchronous context refresh');
  header.resolve(Uint8Array.from(png.subarray(0,12)).buffer);late.resolve();await settle();assert.equal(created,1,'neither a late preview nor another in-flight image can publish after the refusal');
  assert.equal(errors.length,1);const view=panel.render();assert.doesNotMatch(words(view),/First protected image|Second protected image|Late protected image/);assert.match(words(view),/Budget.txt/);
 }finally{refusal.resolve();late.resolve();header.resolve(new ArrayBuffer(0));panel.restore();}
});

test('generated Library downloads preserve signed PNG bytes and revoked Imagine cannot expose a late image',async t=>{
 const bytes=Buffer.alloc(33);bytes.writeUInt32BE(0x89504e47,0);bytes.writeUInt32BE(0x0d0a1a0a,4);bytes.writeUInt32BE(13,8);bytes.write('IHDR',12);bytes.writeUInt32BE(512,16);bytes.writeUInt32BE(512,20);
 const image={id:item.id,prompt:'Own generated image',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33};
 const payload={...image,mediaType:'image/png',contentBase64:bytes.toString('base64')};
 const downloads:Array<{href:string;download:string}>=[];
 const originalDocument=globalThis.document;
 globalThis.document={createElement:()=>({href:'',download:'',click(){downloads.push({href:this.href,download:this.download});},remove(){}}),body:{append(){}}} as unknown as Document;
 t.after(()=>{globalThis.document=originalDocument;});
 let allowed=true,late=false;const pending=deferred<typeof payload>(),blobs:Blob[]=[],revoked:string[]=[];
 t.mock.method(URL,'createObjectURL',(blob:Blob)=>{blobs.push(blob);return 'blob:checked-'+blobs.length;});
 t.mock.method(URL,'revokeObjectURL',(url:string)=>revoked.push(url));
 const panel=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[item]}),write:async()=>assert.fail('no write')},
  imagine:{client:{read:async target=>target==='/imagine'?{images:[image],canGenerate:true}:late?pending.promise:payload,write:async()=>assert.fail('no generation')},admitted:()=>allowed},admitted:()=>true,onError:error=>assert.fail(String(error))}));
 const click=()=>{const control=elements(panel.render()).find(e=>e.props['aria-label']==='Download '+image.prompt);assert.ok(control);control.props.onClick!();};
 try{panel.render();panel.flush();await settle();click();await settle();
  assert.deepEqual(downloads,[{href:'blob:checked-1',download:'zeroOS-'+image.id+'.png'}],'one Download click starts the verified download');
  assert.doesNotMatch(words(panel.render()),/Save file/);
  assert.deepEqual(new Uint8Array(await blobs[0].arrayBuffer()),new Uint8Array(bytes));
  allowed=false;panel.render();panel.flush();assert.ok(revoked.includes('blob:checked-1'));assert.doesNotMatch(words(panel.render()),/Own generated image/);assert.match(words(panel.render()),/Budget.txt/);
 }finally{panel.restore();}
 allowed=true;late=true;
 const delayed=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[item]}),write:async()=>{}},imagine:{client:{read:async target=>target==='/imagine'?{images:[image],canGenerate:true}:pending.promise,write:async()=>{}},admitted:()=>allowed},admitted:()=>true,onError:()=>assert.fail('late result')}));
 try{delayed.render();delayed.flush();await settle();const control=elements(delayed.render()).find(e=>e.props['aria-label']==='Download '+image.prompt)!;control.props.onClick!();allowed=false;pending.resolve(payload);await settle();delayed.render();delayed.flush();assert.equal(blobs.length,1);assert.equal(downloads.length,1,'revoked late response cannot start download');assert.doesNotMatch(words(delayed.render()),/Own generated image/);}
 finally{pending.resolve(payload);delayed.restore();}
});
test('Library is reachable on desktop and phone only with an effective signed grant', () => {
  for (const [args, expected] of [
    [base,false], [{...base, availableFeatures:{library:true}},false],
    [{...base, availableFeatures:{...toggles, library:false}},false],
    [{...base, features:{...toggles, library:false},availableFeatures:toggles},false],
    [{...base, availableFeatures:toggles},false], [{...base, availableFeatures:toggles,toolGrantRevision:2},true],
  ] as const){
    const result=parseContext(args);assert.ok(result.ok);
    const reparsed=parseContext(result.context,'super');assert.ok(reparsed.ok);
    assert.equal(personalPlaces(reparsed.context).includes('library'),expected);
    assert.equal(deriveCapabilities(reparsed.context).some(entry=>entry.id==='library'),expected);
  }
});

test('upload refuses oversized files before reading, and a changed session during file read prevents posting',async()=>{
  let calls=0,active=true;
  const client={read:async()=>{},write:async()=>{calls++;return item;}};
  const bytes=deferred<ArrayBuffer>();
  const file = {name:item.name,size:item.sizeBytes,arrayBuffer:()=>bytes.promise} as File;
  await assert.rejects(uploadLibraryFile(client,{...file,size:LIBRARY_LIMITS.documentBytes+1} as File,()=>active),/512 KiB/);
  const pending=uploadLibraryFile(client,file,()=>active);active=false;bytes.resolve(Uint8Array.of(1,2,3).buffer);
  assert.equal(await pending,undefined);assert.equal(calls,0);
});

test('Library roundtrip preserves opaque file bytes, checks ID and response metadata, and drops late download or upload responses',async()=>{
  const payload = new File([Uint8Array.of(0,128,255)],item.name);
  const upload=deferred<typeof item>(),download=deferred<unknown>();let active=true;
  const client={write:async(path:string,data:unknown)=>{assert.equal(path,'/library/upload');assert.deepEqual(data,{name:item.name,contentBase64:'AID/'});return upload.promise;},read:async(path:string)=>{assert.equal(path,'/library/'+item.id);return download.promise;}};
  const write=uploadLibraryFile(client,payload,()=>active);await settle();active=false;upload.resolve(item);assert.equal(await write,undefined);
  active=true;const read=readLibraryFile(client,item,()=>active);active=false;download.resolve({...item,contentBase64:'AID/'});assert.equal(await read,undefined);
  active=true;const blob=await readLibraryFile(client,item,()=>active);assert.ok(blob);assert.equal(blob.type,'application/octet-stream');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())],[0,128,255]);assert.deepEqual(await uploadLibraryFile(client,payload,()=>active),item);
  for(const response of [{...item,id:'5c2708e8-a311-402d-8ab7-74d3ed830773',contentBase64:'AID/'},{...item,name:'Other.txt',contentBase64:'AID/'},{...item,contentBase64:'!!!='}])
    await assert.rejects(readLibraryFile({...client,read:async()=>response},item,()=>true),/could not confirm/);
});

test('a pending list or download cannot render files or a Save link after its authority or mounted panel changes',async()=>{
  const lateList=deferred<unknown>(),lateFile=deferred<unknown>();
  let current=true;const props={
    client:{read:(path:string)=>path==='/library'?lateList.promise:lateFile.promise,write:async()=>{}},
    admitted:()=>current,onError:()=>assert.fail('late result should be discarded'),
  };
  const opening=harness(()=>PersonalLibrary(props));
  try{opening.render();opening.flush();current=false;lateList.resolve({documents:[item]});await settle();assert.doesNotMatch(words(opening.render()),/Budget\.txt/);}
  finally{opening.restore();}

  current=true;const downloading=harness(()=>PersonalLibrary(props));
  try{
    downloading.render();downloading.flush();await settle();const view=downloading.render();
    assert.match(words(view),/Budget\.txt/);
    const control=elements(view).find(e=>e.props['aria-label']==='Download '+item.name);assert.ok(control);
    control.props.onClick!();downloading.unmount();current=false;
    lateFile.resolve({...item,contentBase64:'AID/'});await settle();
    assert.equal(elements(downloading.render()).some(e=>React.isValidElement(e)&&e.type==='a'),false);
  }finally{downloading.restore();}
});

test('real Personal client signs only the three narrow Library operations',async()=>{
  const {PersonalClient}=await import('./personalClient');
  const {LEGACY_PRIVATE_ORIGIN}=await import('../shared/contracts/privateConnection');
  const calls:Array<{method: string;path:string}>=[];
  const client=new PersonalClient(async(url,init)=>{
    assert.ok(new Headers(init?.headers).get('x-zeroos-proof'));
    calls.push({method:init!.method!,path:new URL(String(url)).pathname+new URL(String(url)).search});
    return Response.json({ok:true,data:{}});
  },LEGACY_PRIVATE_ORIGIN);
  await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));
  client.acceptSession('s_abcdefghijkl');
  const scoped=clientForToolGrant(client,3);
  await scoped.read('/library');await scoped.read('/library/'+item.id);await scoped.write('/library/upload',{name:item.name,contentBase64:'AID/'});
  for(const path of ['/library','/library?grant=-1','/library?grant=03','/library?grant=9007199254740992','/library?grant=2&grant=9','/library?grant=6#fragment','/library/upload','/library/other','/library/'+item.id+'?user=other','/library/../context','/library?directory=elsewhere'])await assert.rejects(client.read(path));
  await assert.rejects(client.write('/library/'+item.id,{}));await assert.rejects(client.call('/library/upload',{}));
  assert.deepEqual(calls,[{method:'GET',path:'/library?grant=3'},{method:'GET',path:'/library/'+item.id+'?grant=3'},{method:'POST',path:'/library/upload?grant=3'}]);
});

test('a library refusal clears the panel and preserves other signed Personal access',async()=>{
  const {PersonalClient}=await import('./personalClient');
  const {LEGACY_PRIVATE_ORIGIN}=await import('../shared/contracts/privateConnection');
  let refused=false;
  const client=new PersonalClient(async url=>refused&&String(url).endsWith('/library/'+item.id+'?grant=3')
    ? Response.json({ok:false,code:'PERSONAL_FEATURE_UNAVAILABLE'},{status:403})
    : Response.json({ok:true,data:{documents:[item]}}),LEGACY_PRIVATE_ORIGIN);
  await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));
  client.acceptSession('s_abcdefghijkl');
  let notify!:(err:unknown)=>void;const failure=new Promise<unknown>(resolve=>{notify=resolve;});
  const panel=harness(()=>PersonalLibrary({client:clientForToolGrant(client,3),admitted:()=>client.signedIn,onError:notify}));
  try{
    panel.render();panel.flush();
    for(let n=0;n<50&&!words(panel.render()).includes(item.name);n++)await settle();
    const download=elements(panel.render()).find(e=>e.props['aria-label']==='Download '+item.name);assert.ok(download);
    refused=true;download.props.onClick!();assert.match(String(await failure),/access/);
    assert.doesNotMatch(words(panel.render()),/Budget\.txt/);assert.equal(client.signedIn,true);
    assert.equal((await client.read('/projects')).documents[0].id,item.id);
  }finally{panel.restore();}
});


test('Personal Library offers the shared metadata controls and details without unsupported actions',async()=>{
  const panel=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[item]}),write:async()=>{}},admitted:()=>true,onError:()=>{}}));
  try{
    panel.render();panel.flush();await settle();const view=panel.render();
    assert.ok(elements(view).find(e=>e.props['aria-label']==='Search Library metadata'));
    assert.ok(elements(view).find(e=>e.props['aria-label']==='Filter Library type'));
    assert.ok(elements(view).find(e=>e.props['aria-label']==='Sort Library'));
    for(const label of ['Grid','List','Details'])assert.ok(elements(view).find(e=>words(e)===label));
    assert.doesNotMatch(words(view),/Manage indexed sources|Delete|Use in answers/);
  }finally{panel.restore();}
});


test('Personal Library search, type/category filters, sorting, view and details use only the returned own records',async()=>{
  const image={...item,id:'4df865ee-3a93-4da8-aeeb-8ad5bbcf01fc',name:'Amber.png',sizeBytes:20};
  const note={...item,id:'5df865ee-3a93-4da8-aeeb-8ad5bbcf01fc',name:'Notes.md',sizeBytes:10};
  const panel=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[item,note,image]}),write:async()=>assert.fail('view controls cannot write')},admitted:()=>true,onError:()=>{}}));
  const nodes=()=>elements(panel.render());
  const names=()=>nodes().filter(e=>e.type==='p'&&e.props.title).map(e=>e.props.title);
  const change=(label:string,value:string)=>{const control=nodes().find(e=>e.props['aria-label']===label)!;assert.ok(control);(control.props as any).onChange({target:{value}});};
  const click=(label:string)=>{const control=nodes().find(e=>words(e)===label&&e.props.onClick);assert.ok(control);control.props.onClick!();};
  try{
    panel.render();panel.flush();await settle();assert.deepEqual(names(),['Amber.png','Budget.txt','Notes.md']);
    change('Search Library metadata','budget');assert.deepEqual(names(),['Budget.txt']);
    change('Search Library metadata','');change('Sort Library','size');click('Ascending');assert.deepEqual(names(),['Amber.png','Notes.md','Budget.txt']);
    click('Images');assert.deepEqual(names(),['Amber.png']);click('All');
    change('Filter Library type','file:.md');assert.deepEqual(names(),['Notes.md']);
    click('Details');assert.match(words(panel.render()),new RegExp(note.id));
    click('List');assert.ok(nodes().some(e=>e.props.className==='zero-workspace-list grid gap-2'));
    assert.doesNotMatch(words(panel.render()),/Projects|Manage indexed sources|Use in answers|Created date|Delete/);
  }finally{panel.restore();}
});

test('only checked raster bytes can be previewed; downloads remain opaque',()=>{
  assert.equal(libraryRasterType(Uint8Array.of(137,80,78,71,13,10,26,10)),'image/png');
  assert.equal(libraryRasterType(Uint8Array.of(255,216,255,224)),'image/jpeg');
  assert.equal(libraryRasterType(new TextEncoder().encode('RIFF1234WEBP')),'image/webp');
  for(const text of ['<svg onload="alert(1)">','<html>','data:image/png;base64,','not a picture'])
    assert.equal(libraryRasterType(new TextEncoder().encode(text)),null);
});

test('preview and download URLs are disposed on unmount, and stale signed reads create no URL',async t=>{
  const bytes=Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,0);
  const image={...item,name:'Tile.png',sizeBytes:bytes.length};
  const urls:string[]=[],revoked:string[]=[];let current=true,delayed=false;
  const late=deferred<unknown>();
  t.mock.method(URL,'createObjectURL',()=>{const url='blob:fixture-'+urls.length;urls.push(url);return url;});
  t.mock.method(URL,'revokeObjectURL',(url:string)=>revoked.push(url));
  const panel=harness(()=>PersonalLibrary({client:{read:async target=>target==='/library'?{documents:[image]}:delayed?late.promise:{...image,contentBase64:Buffer.from(bytes).toString('base64')},write:async()=>{}},admitted:()=>current,onError:()=>{}}));
  try{
    panel.render();panel.flush();await settle();
    elements(panel.render()).find(e=>e.props['aria-label']==='Preview '+image.name)!.props.onClick!();await settle();
    assert.equal(urls.length,1);panel.unmount();assert.deepEqual(revoked,urls);
  }finally{panel.restore();}
  delayed=true;const next=harness(()=>PersonalLibrary({client:{read:async target=>target==='/library'?{documents:[image]}:late.promise,write:async()=>{}},admitted:()=>current,onError:()=>assert.fail('stale result') }));
  try{
    next.render();next.flush();await settle();elements(next.render()).find(e=>e.props['aria-label']==='Preview '+image.name)!.props.onClick!();
    current=false;next.unmount();late.resolve({...image,contentBase64:Buffer.from(bytes).toString('base64')});await settle();assert.equal(urls.length,1);
  }finally{next.restore();}
});

test(' rejected Library read retires visible search text', async () => {
  let reads = 0;
  const panel = harness(() => PersonalLibrary({
    client: {
      read: async () => {
        if (++reads === 2) throw new Error('Access could not be confirmed');
        return { documents: [] };
      },
      write: async () => assert.fail('No mutation expected'),
    },
    admitted: () => true,
    onError: () => {},
  }));
  try {
    panel.render();panel.flush();await settle();
    const search = elements(panel.render()).find(e => e.props['aria-label'] === 'Search Library metadata')!;
    (search.props as unknown as { onChange: (e: unknown) => void }).onChange({ target: { value: 'private file name' } });
    const header = elements(panel.render()).find(e => e.type === PageHeader)!;
    const refresh = elements((header.props as { actions: ReactNode }).actions).find(e => words(e) === 'Refresh')!;
    refresh.props.onClick!();await settle();
    const next = elements(panel.render()).find(e => e.props['aria-label'] === 'Search Library metadata')!;
    assert.equal((next.props as { value: string }).value, '');
  } finally {panel.restore();}
});

 test('Library Date sort uses generated-image timestamps and keeps undated uploads last',async()=>{
 const images=[{id:'00000000-0000-4000-8000-000000000001',prompt:'Z older',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33},{id:'00000000-0000-4000-8000-000000000002',prompt:'A newer',createdAt:2,width:512 as const,height:512 as const,sizeBytes:33}];
 const panel=harness(()=>PersonalLibrary({client:{read:async()=>({documents:[item]}),write:async()=>{}},admitted:()=>true,onError:()=>{},imagine:{admitted:()=>true,client:{read:async()=>({images,canGenerate:true}),write:async()=>{}}}}));
 try{panel.render();panel.flush();await settle();
 const sort=elements(panel.render()).find(e=>e.props['aria-label']==='Sort Library')!;
 assert.match(words(sort),/Date/);
 (sort.props as unknown as {onChange:(e:unknown)=>void}).onChange({target:{value:'date'}});
 const names=()=>elements(panel.render()).filter(e=>e.type==='p'&&e.props.title).map(e=>e.props.title);
 assert.deepEqual(names(),['Z older','A newer','Budget.txt']);
 elements(panel.render()).find(e=>words(e)==='Ascending'&&e.props.onClick)!.props.onClick!();
 assert.deepEqual(names(),['A newer','Z older','Budget.txt']);
 }finally{panel.restore();}
 });
