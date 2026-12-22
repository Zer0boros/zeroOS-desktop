import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {validateCurrentDocuments,type DocumentSelection} from '../shared/contracts/chatAttachments.js';
import {currentResearchDocuments,DOCUMENT_RESEARCH_LIMITS,parseDocumentAnswer,parseDocumentEvidence,researchMust as must,type DocumentEvidence} from '../shared/contracts/documentResearch.js';
import {selectionDescriptor,validateDocumentPayload} from './chatAttachmentValidation.js';
import {extractDocument} from './documentExtraction.js';
import {strictCallerJson} from './codingCallerProtocol.js';
export const documentHash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
export async function captureChatDocuments(selection:DocumentSelection,signal:AbortSignal):Promise<DocumentEvidence[]>{
 must(selection.current,'attach files on the current question');currentResearchDocuments(selection.attachments);validateCurrentDocuments(selection.attachments);const descriptors=selectionDescriptor(selection);let total=0;
 const evidence:DocumentEvidence[]=[];for(const [i,a] of selection.attachments.entries()){signal.throwIfAborted();const raw=validateDocumentPayload(a)!;new TextDecoder('utf-8',{fatal:true}).decode(raw.bytes);const text=await extractDocument(raw.bytes,raw.extension,{bytes:1024*1024,chars:DOCUMENT_RESEARCH_LIMITS.fileBytes,timeoutMs:10000,chat:true},signal);const textBytes=Buffer.byteLength(text);must(textBytes<=DOCUMENT_RESEARCH_LIMITS.fileBytes,'captured text exceeds 16 KiB per document');total+=textBytes;must(total<=DOCUMENT_RESEARCH_LIMITS.sourceBytes,'captured text exceeds 64 KiB total');evidence.push(parseDocumentEvidence({sourceId:`D${i+1}`,attachmentId:a.id,name:a.name,transportSha256:descriptors[i].transportSha256,rawSha256:raw.sha256,rawBytes:raw.bytes.length,format:'utf8-trim-v1',text,textBytes,textSha256:documentHash(text)}));}signal.throwIfAborted();return evidence;
}
export function documentSelectionHash(evidence:readonly DocumentEvidence[]){return documentHash(JSON.stringify(evidence.map(({sourceId,attachmentId,name,transportSha256,rawSha256,rawBytes,format,textBytes,textSha256})=>({sourceId,attachmentId,name,transportSha256,rawSha256,rawBytes,format,textBytes,textSha256}))));}
export function validateDocumentEvidence(evidence:readonly DocumentEvidence[]){for(const s of evidence){must(isDeepStrictEqual(s,parseDocumentEvidence(s))&&documentHash(s.text)===s.textSha256,'captured-text digest changed');}}
export function parseDocumentResponse(text:string,evidence:readonly DocumentEvidence[]){must(typeof text==='string'&&Buffer.byteLength(text)<=DOCUMENT_RESEARCH_LIMITS.responseBytes,'response exceeds 16000 bytes');return parseDocumentAnswer(strictCallerJson(text),evidence);}
