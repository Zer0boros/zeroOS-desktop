import assert from 'node:assert/strict';
import {test} from 'node:test';
// Eager guard: before application imports or cleanup registration.
assert.ok(process.env.HOME?.startsWith('/private/tmp/zeroos-validate-safe-'));
assert.ok(process.env.XDG_CONFIG_HOME?.startsWith('/private/tmp/zeroos-validate-safe-'));
const {parseChatOrigin}=await import('./chatRequests.js');
const {captureChatDocuments,documentHash,parseDocumentResponse}=await import('./chatDocumentEvidence.js');
const {capturedExcerpt,capturedLines}=await import('../shared/contracts/documentResearch.js');
const doc=(text:string,name='notes.txt',id='doc_1')=>({id,name,kind:'file' as const,dataUrl:'data:text/plain;base64,'+Buffer.from(text).toString('base64')});
const capture=(files=[doc('First\nSecond')],current=true)=>captureChatDocuments({messageId:'m',current,attachments:files},new AbortController().signal);
test('explicit Research uses Chat model mode only on its own route',()=>{
 const body={requestId:'research_test',conversationId:'synthetic_c',userMessageId:'synthetic_m',access:'user',capability:'research'};
 assert.equal(parseChatOrigin(body,'/ai-runtime/research').capability,'research');
 assert.equal(parseChatOrigin(body,'/ai-runtime/research').mode,'chat');
 assert.throws(()=>parseChatOrigin(body,'/ai-runtime/chat'));
});
test('raw and captured hashes stay distinct through real extraction; exact Unicode and CRLF ranges',async()=>{
 const raw='\ufeff\nRésumé — Αθήνα 😀\r\n\r\nLimit: 12.\r\n',e=(await capture([doc(raw)]))[0];
 assert.equal(e.rawSha256,documentHash(raw));assert.equal(e.text,'Résumé — Αθήνα 😀\r\n\r\nLimit: 12.');assert.equal(e.textSha256,documentHash(e.text));assert.notEqual(e.textSha256,e.rawSha256);
 assert.equal(capturedExcerpt(e.text,1,3),e.text);assert.equal(capturedExcerpt(e.text,3,3),'Limit: 12.');assert.equal(capturedLines('a\rb\r\n').length,2);assert.equal(capturedExcerpt('a\rb\r\n',1,2),'a\rb');
});
test('current complete selected text only; duplicates, formats and Research bounds refuse',async()=>{
 for(const files of [[],[doc('a'),doc('b')],[doc('x','a.html')],[doc('x','a.pdf')],[doc('x','a.docx')],[doc('x','a.zip')],[doc('x','a.rar')],[{...doc('x'),id:'lib1:synthetic:'+ 'a'.repeat(64)}],[{...doc('x'),kind:'image' as never}],[doc('x'.repeat(16385))],[doc('😀'.repeat(5000))]])await assert.rejects(capture(files));
 await assert.rejects(capture([doc('x')],false));const four=await capture(Array.from({length:4},(_,i)=>doc('x'.repeat(16384),'same-name.txt','id'+i)));assert.equal(four.length,4);assert.equal(four.reduce((n,e)=>n+e.textBytes,0),65536);
});
test('closed source-backed answers resolve only safe exact ranges and retain advisory distinctions',async()=>{
 const evidence=await capture(),base={version:1,status:'answered',blocks:[{text:'Second is recorded.',basis:'source',citations:[{sourceId:'D1',startLine:2,endLine:2}]}],gaps:[]};
 assert.equal(parseDocumentResponse(JSON.stringify(base),evidence).blocks[0].text,'Second is recorded.');
 for(const ref of [{sourceId:'D5',startLine:1,endLine:1},...[-1,0,1.5,'1',[1],null,99].map(startLine=>({sourceId:'D1',startLine,endLine:2})),{sourceId:'D1',startLine:2,endLine:1},{sourceId:'D1',startLine:1,endLine:2,quote:'forged'}])await assert.rejects(async()=>parseDocumentResponse(JSON.stringify({...base,blocks:[{...base.blocks[0],citations:[ref]}]}),evidence));
 for(const raw of ['{','{"version":1,"version":1,"status":"insufficient","blocks":[],"gaps":["Missing"]}',JSON.stringify({...base,permission:{read:true}}),JSON.stringify({...base,status:['answered']}),JSON.stringify({...base,blocks:[{...base.blocks[0],basis:['source']}]}),JSON.stringify({...base,blocks:[{...base.blocks[0],citations:[]}]}),'x'.repeat(16001)])assert.throws(()=>parseDocumentResponse(raw,evidence));
 const unsupported={...base,blocks:[{...base.blocks[0],text:'This deliberately unsupported claim still has a real reference.'}]};assert.equal(parseDocumentResponse(JSON.stringify(unsupported),evidence).blocks.length,1,'reference validation is not semantic truth');
 assert.equal(parseDocumentResponse(JSON.stringify({version:1,status:'insufficient',blocks:[],gaps:['The selected files do not answer the question.']}),evidence).status,'insufficient');
});
