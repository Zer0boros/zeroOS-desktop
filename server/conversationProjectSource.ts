/** Deterministic selection from current canonical typed text, never model data. */
import {CHAT_DOCUMENT_EXTENSIONS} from '../shared/contracts/chatAttachments.js';
export function conversationSourceSelection(text:string):{paths:string[]}|null {
 if(!/^(?:(?:please|can you|could you|would you)\s+)?(?:explain|describe|summari[sz]e|what|why|how|which|where|is|are|does|do|read|inspect|review|list|show|tell me)\b/i.test(text.trim()))return null;
 if(/^(?:(?:please|can you|could you|would you)\s+)?(?:show|give|provide|write)\b[^.!?]{0,80}\b(?:examples?|samples?|snippets?)\b/i.test(text.trim())&&!/\b(?:existing|actual|current|approved)\b/i.test(text))return null;
 const paths=[...new Set([...text.matchAll(/`([^`\n]+)`|(?:^|\s)([^\s`"'()<>{},;!?]+(?:\/|\\)[^\s`"'()<>{},;!?]+|[\w.-]+\.[A-Za-z0-9]{1,12})(?=$|[\s,;!?])/g)]
  .map(m=>m[1]??m[2]).map(p=>p.replace(/[.]$/,'')).filter(p=>!/^https?:\/\//i.test(p)&&
   (/[/\\]/.test(p)&&/\.[A-Za-z][A-Za-z0-9]{0,11}$/.test(p)||[...CHAT_DOCUMENT_EXTENSIONS,'.mdx','.command'].some(ext=>p.toLowerCase().endsWith(ext))
    ||/^(?:\.{1,2}[/\\]|[/\\]|[A-Za-z]:\\|(?:src|app|lib|server|test|tests|public)\/)/i.test(p))))];
 if(paths.length>4)throw new Error('Source request exceeds four explicit paths.');
 return paths.length||/\b(?:my|our|this|the|approved)\s+(?:project|repo(?:sitory)?|app|source|codebase)\b|\bproject[- ]source\b/i.test(text)?{paths}:null;
}
