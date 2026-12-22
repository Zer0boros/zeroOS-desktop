import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { archiveSelection, ProjectArchiveChoices } from '../src/components/zeroos/ProjectArchiveDialog.tsx';
import { archiveProject, reviewProjectArchive, type ProjectArchiveReview } from '../src/lib/zeroos/projectsApi.ts';
import { requiresJsonContentType } from '../server/requestGuard.ts';
const review:ProjectArchiveReview={project:{id:'p',name:'Atlas',state:'active'},token:'fixture',revisions:{user:1,advanced:2,admin:3},
 members:[{access:'user',id:'same',title:'First'},{access:'admin',id:'same',title:'Second'}]};
test('default/select all/deselect all use full authoritative access-qualified inventory',()=>{
 const all=archiveSelection(review,'all');assert.deepEqual(all,[{access:'user',id:'same'},{access:'admin',id:'same'}]);
 assert.deepEqual(archiveSelection(review,'none'),[]);
 const html=renderToStaticMarkup(createElement(ProjectArchiveChoices,{review,selected:all,busy:false,onSelection:()=>{}}));
 assert.equal((html.match(/checked=""/g)??[]).length,2);assert.match(html,/Select all/);assert.match(html,/Deselect all/);assert.match(html,/First/);assert.match(html,/Second/);assert.match(html,/admin/);
 const empty=renderToStaticMarkup(createElement(ProjectArchiveChoices,{review:{...review,members:[]},selected:[],busy:false,onSelection:()=>{}}));assert.match(empty,/no chats/);
 const none=renderToStaticMarkup(createElement(ProjectArchiveChoices,{review,selected:[],busy:true,onSelection:()=>{}}));assert.equal((none.match(/checked=""/g)??[]).length,0);assert.match(none,/disabled=""/);
});
test('review and final explicit selection use session credentials and S36 JSON contract',async t=>{
 const requests:Request[]=[];
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{const request=new Request(input,init);requests.push(request);return Response.json({ok:true,data:request.url.endsWith('archive-review')?review:{id:'p',state:'archived'}});});
 assert.deepEqual(await reviewProjectArchive('p'),review);
 await archiveProject('p',{token:review.token,selected:[{access:'admin',id:'same'}]});
 for(const request of requests){assert.equal(request.headers.get('content-type'),'application/json');assert.equal(request.credentials,'include');assert.equal(requiresJsonContentType(new URL(request.url).pathname,request.method),true);}
 assert.deepEqual(await requests[1].json(),{token:'fixture',selected:[{access:'admin',id:'same'}]});
});
