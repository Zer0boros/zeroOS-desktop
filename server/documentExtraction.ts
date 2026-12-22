import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CHAT_SOURCE_TEXT_EXTENSIONS } from '../shared/contracts/chatAttachments.js';
export type ExtractionProfile = Readonly<{ bytes: number; chars: number; timeoutMs: number; chat?: boolean }>;
export class DocumentExtractionError extends Error {}
export function checkExtraction(signal?: AbortSignal, deadline = Infinity): void {
  signal?.throwIfAborted(); if (Date.now() >= deadline) throw new DocumentExtractionError('Document extraction exceeded its time limit.');
}
function bounded(text: string, profile: ExtractionProfile): string {
  if (text.length > profile.chars) throw new DocumentExtractionError(profile.chat ? `Document extraction exceeds the ${profile.chars.toLocaleString('en-US')}-character output limit.` : 'Knowledge extraction exceeds the 8,000,000-character output limit.');
  const result = text.trim();
  if (profile.chat && !result) throw new DocumentExtractionError('The document contains no extractable text. Scanned PDFs require OCR, which is not supported.');
  return result;
}
function entities(text: string, html: boolean): string {
  // Preserve Knowledge's established entity order (including double-encoded input).
  let result = html ? text.replace(/&nbsp;/gi, ' ') : text;
  result = result.replace(html ? /&amp;/gi : /&amp;/g, '&')
    .replace(html ? /&lt;/gi : /&lt;/g, '<').replace(html ? /&gt;/gi : /&gt;/g, '>')
    .replace(html ? /&quot;/gi : /&quot;/g, '"');
  return html ? result.replace(/&#39;/gi, "'") : result.replace(/&apos;/g, "'");
}
/** Bounded XML well-formedness subset. DTD/entity declarations are never processed. */
function validateDocumentXml(xml: string): string {
  const fail = () => { throw new DocumentExtractionError('The DOCX document XML is malformed or uses unsupported declarations.'); };
  const namespaces = new Map<string, string>();
  type Element = { name: string; normalized: string; declarations: Array<[string, string | undefined]> };
  const stack: Element[] = []; const output: string[] = []; let root = false; let ended = false;
  const restore = (node: Element) => { for (const [key, value] of node.declarations.reverse()) { if (value === undefined) namespaces.delete(key); else namespaces.set(key, value); } };
  for (let i = 0; i < xml.length;) {
    if (xml[i] !== '<') {
      const next = xml.indexOf('<', i); const end = next < 0 ? xml.length : next;
      const value = xml.slice(i, end);
      if ((!stack.length && value.trim()) || /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/.test(value)) fail();
      output.push(value); i = end; continue;
    }
    if (xml.startsWith('<!--', i)) { const end = xml.indexOf('-->', i + 4); if (end < 0) fail(); i = end + 3; continue; }
    if (xml.startsWith('<?xml ', i) && !root) { const end = xml.indexOf('?>', i + 6); if (end < 0) fail(); i = end + 2; continue; }
    if (xml.startsWith('<!', i) || xml.startsWith('<?', i)) fail();
    let quote = ''; let end = i + 1;
    for (; end < xml.length; end++) { const c = xml[end]; if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '>') break; }
    if (end === xml.length || quote) fail();
    const tag = xml.slice(i + 1, end); const closing = tag.startsWith('/'); const selfClosing = tag.endsWith('/');
    const match = /^(?:\/)?([A-Za-z_][A-Za-z0-9_.:-]*)([\s\S]*)$/.exec(tag); if (!match) fail();
    const name = match![1]; let rest = match![2];
    if (closing) {
      const node = stack.pop(); if (rest.trim() || node?.name !== name) fail();
      output.push(`</${node!.normalized}>`); restore(node!); if (!stack.length) ended = true;
    } else {
      if (ended) fail();
      const node: Element = { name, normalized: name, declarations: [] };
      if (selfClosing) rest = rest.slice(0, -1);
      const attributes = new Set<string>();
      while (rest.trim()) {
        const attribute = /^\s+([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*("[^"<]*"|'[^'<]*')/.exec(rest);
        if (!attribute || attributes.has(attribute[1])) fail();
        const key = attribute![1]; const value = attribute![2].slice(1, -1);
        attributes.add(key); rest = rest.slice(attribute![0].length);
        if (key === 'xmlns' || key.startsWith('xmlns:')) {
          const prefix = key === 'xmlns' ? '' : key.slice(6);
          node.declarations.push([prefix, namespaces.get(prefix)]); namespaces.set(prefix, value);
        }
      }
      const colon = name.indexOf(':'); const prefix = colon < 0 ? '' : name.slice(0, colon); const local = name.slice(colon + 1);
      const uri = namespaces.get(prefix);
      const word = uri === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' || uri === 'http://purl.oclc.org/ooxml/wordprocessingml/main';
      if (!root) { if (local !== 'document' || !word) fail(); root = true; }
      if (word) node.normalized = `w:${local}`;
      output.push(`<${node.normalized}${selfClosing ? '/' : ''}>`);
      if (!selfClosing) stack.push(node); else { restore(node); if (!stack.length) ended = true; }
    }
    i = end + 1;
  }
  if (!root || stack.length || !ended) fail();
  return output.join('');
}
/** One scan, no repeated wildcard backtracking over attacker-controlled markup. */
function markup(text: string, html: boolean, signal: AbortSignal | undefined, deadline: number): string {
  const pieces: string[] = []; let skipped = '';
  for (let i = 0; i < text.length;) {
    checkExtraction(signal, deadline);
    const open = text.indexOf('<', i);
    if (open < 0) { if (!skipped) pieces.push(text.slice(i)); break; }
    if (!skipped) pieces.push(text.slice(i, open));
    const end = text.indexOf('>', open + 1);
    if (end < 0) { if (!skipped) pieces.push(text.slice(open)); break; }
    const tag = text.slice(open + 1, end).trim().toLowerCase();
    if (html) {
      if (skipped) { if (tag === `/${skipped}`) { skipped = ''; pieces.push(' '); } }
      else if (/^(script|style)(?:\s|$)/.test(tag)) skipped = tag.startsWith('script') ? 'script' : 'style';
      else if (/^br(?:\s|\/|$)/.test(tag) || tag === '/p' || tag === '/div') pieces.push('\n');
      else pieces.push(' ');
    } else {
      if (/^w:tab\s*\/$/.test(tag)) pieces.push('\t');
      else if (tag.startsWith('w:br') || tag === '/w:p') pieces.push('\n');
    }
    i = end + 1;
  }
  return entities(pieces.join(''), html).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
async function run(command: string, args: string[], maximum: number, profile: ExtractionProfile, signal: AbortSignal | undefined, deadline: number): Promise<string> {
  checkExtraction(signal, deadline);
  return new Promise<string>((resolve, reject) => {
    let callback: { error: Error | null; output: string | Buffer } | undefined;
    let closed = false; let stderrBytes = 0; let stderrOverflow = false;
    const finish = () => {
      if (!closed || !callback) return;
      try {
        checkExtraction(signal, deadline);
        if (stderrOverflow || Buffer.byteLength(callback.output) > maximum) throw new Error('output limit');
        if (callback.error) throw callback.error;
        const output = typeof callback.output === 'string' ? callback.output : new TextDecoder('utf-8', { fatal: true }).decode(callback.output);
        resolve(profile.chat ? output : bounded(output, profile));
      } catch (error) {
        if (signal?.aborted) reject(signal.reason);
        else {
          const detail = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
          if (!profile.chat && detail.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && !detail.killed && detail.signal !== 'SIGKILL') reject(error);
          else {
            const known = ['PDF exceeds 128 pages', 'Encrypted PDFs are not supported', 'PDF has no extractable text; OCR is not supported', 'PDFKit could not open the PDF', 'PDF extraction exceeds its character limit'].find(message => detail.message?.includes(message));
            reject(new DocumentExtractionError(known ?? (profile.chat ? 'Document extraction failed, exceeded its output limit or did not finish before the timeout.' : 'Knowledge extraction exceeded its output limit or did not finish before the timeout.'), { cause: error }));
          }
        }
      }
    };
    const child = execFile(command, args, { encoding: profile.chat ? 'buffer' : 'utf8', maxBuffer: maximum,
      timeout: profile.chat ? Math.max(1, Math.min(profile.timeoutMs, deadline - Date.now())) : profile.timeoutMs, killSignal: 'SIGKILL', windowsHide: true,
      ...(signal ? { signal } : {}) }, (error, output) => { callback = { error, output }; finish(); });
    // execFile callback can precede close on AbortSignal. Keep ownership until close.
    if (typeof child.once === 'function') child.once('close', () => { closed = true; finish(); });
    else { closed = true; finish(); } // callback-only isolated Knowledge test hook
    if (profile.chat) child.stderr?.on('data', (data: Buffer) => {
      stderrBytes += data.length; if (stderrBytes > 16 * 1024) { stderrOverflow = true; child.kill('SIGKILL'); }
    });
  });
}
export async function extractDocument(bytes: Buffer, extension: string, profile: ExtractionProfile, signal?: AbortSignal, outerDeadline = Infinity): Promise<string> {
  const deadline = profile.chat ? Math.min(outerDeadline, Date.now() + profile.timeoutMs) : outerDeadline; checkExtraction(signal, deadline);
  if (!bytes.length || bytes.length > profile.bytes) throw new DocumentExtractionError('Document input exceeds its byte limit or is empty.');
  if (['.txt', '.md', '.markdown', '.csv', '.json', '.html', '.htm'].includes(extension)
    || (profile.chat && CHAT_SOURCE_TEXT_EXTENSIONS.includes(extension))) {
    let text: string;
    try { text = profile.chat ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes.toString('utf8'); }
    catch { throw new DocumentExtractionError('Document text must be valid UTF-8.'); }
    if (profile.chat && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new DocumentExtractionError('The document contains binary/control data rather than readable text.');
    if (profile.chat && extension === '.json') { try { JSON.parse(text); } catch { throw new DocumentExtractionError('The document is not valid JSON.'); } }
    if (extension === '.html' || extension === '.htm') text = markup(text, true, signal, deadline);
    checkExtraction(signal, deadline); return bounded(text, profile);
  }
  if (extension !== '.pdf' && extension !== '.docx') throw new DocumentExtractionError(`Unsupported source type: ${extension || 'unknown'}`);
  if (extension === '.pdf' && process.platform !== 'darwin') throw new DocumentExtractionError("PDF reading isn't working. Contact your Admin.");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-knowledge-extract-'));
  const file = path.join(directory, `source${extension}`);
  try {
    await fs.chmod(directory, 0o700); checkExtraction(signal, deadline);
    await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    if (extension === '.pdf') {
      if (profile.chat && !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new DocumentExtractionError('The PDF header is invalid.');
      const helper = fileURLToPath(new URL('./knowledgePdfExtract.jxa', import.meta.url));
      return bounded(await run('/usr/bin/osascript', ['-l', 'JavaScript', helper, file, ...(profile.chat ? [String(profile.chars), '128'] : [])], profile.chat ? 128 * 1024 : profile.chars * 4 + 1, profile, signal, deadline), profile);
    }
    if (profile.chat) {
      if (!bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) throw new DocumentExtractionError('The DOCX container is invalid.');
      const listing = await run('/usr/bin/unzip', ['-Z1', file], 64 * 1024, profile, signal, deadline);
      const entries = listing.replace(/\n$/, '').split('\n');
      if (entries.length > 1024 || entries.some(n => !n || /[\u0000-\u001f\u007f]/.test(n))
        || ['[Content_Types].xml', '_rels/.rels', 'word/document.xml'].some(n => entries.filter(e => e === n).length !== 1))
        throw new DocumentExtractionError('The DOCX inventory is malformed, ambiguous or too large.');
    }
    const xml = await run('/usr/bin/unzip', ['-p', file, 'word/document.xml'], profile.chat ? 256 * 1024 : profile.chars * 4 + 1, profile, signal, deadline);
    // Chat needs the row structure. Only change the separator between two
    // adjacent Word cells after XML validation and namespace normalization.
    const input = profile.chat
      ? validateDocumentXml(xml).replace(/<\/w:p>\s*<\/w:tc>\s*<w:tc>/g, '<w:tab/>')
      : xml;
    return bounded(markup(input, false, signal, deadline), profile);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}

export type CallerDocumentUnits={kind:'pdf'|'docx';version:1;units:Array<{number:number;text:string}>};
/** Caller owns the input directory and its typed claim before calling this leaf.
 * Fixed non-detached children remain in the producer group; run waits for close. */
export async function extractCallerDocument(file:string,extension:'.pdf'|'.docx',signal:AbortSignal,deadline:number):Promise<CallerDocumentUnits>{
 const profile={bytes:1048576,chars:65536,timeoutMs:10000,chat:true};
 checkExtraction(signal,deadline);
 let result:CallerDocumentUnits;
 if(extension==='.pdf'){
  if(process.platform!=='darwin')throw new DocumentExtractionError("PDF reading isn't working. Contact your Admin.");
  const helper=fileURLToPath(new URL('./callerPdfExtract.jxa',import.meta.url));
  result=JSON.parse(await run('/usr/bin/osascript',['-l','JavaScript',helper,file],524288,profile,signal,deadline));
 }else{
  const listing=await run('/usr/bin/unzip',['-Z1',file],65536,profile,signal,deadline),entries=listing.replace(/\n$/,'').split('\n');
  if(entries.length>1024||new Set(entries).size!==entries.length||entries.some(n=>!n||/[\x00-\x1f\x7f]/.test(n))||['[Content_Types].xml','_rels/.rels','word/document.xml'].some(n=>!entries.includes(n)))throw new DocumentExtractionError('DOCX inventory unsupported or ambiguous.');
  const xml=validateDocumentXml(await run('/usr/bin/unzip',['-p',file,'word/document.xml'],262144,profile,signal,deadline));
  const body=/<w:body>([\s\S]*)<\/w:body>/.exec(xml)?.[1];if(body===undefined)throw new DocumentExtractionError('DOCX body missing.');
  const units:Array<{number:number;text:string}>=[];
  // The XML leaf validates namespaces/well-formedness first. Only actual body
  // paragraph elements establish locators; headers/footers/comments are absent.
  for(const match of body.matchAll(/<w:p>([\s\S]*?)<\/w:p>|<w:p\/>/g))units.push({number:units.length+1,text:markup(match[1]??'',false,signal,deadline)});
  result={kind:'docx',version:1,units};
 }
 if(result.kind!==(extension==='.pdf'?'pdf':'docx')||result.version!==1||!Array.isArray(result.units)||result.units.length>(extension==='.pdf'?128:65536)||result.units.some((u,i)=>u.number!==i+1||typeof u.text!=='string')||result.units.reduce((n,u)=>n+u.text.length,0)>65536||result.units.reduce((n,u)=>n+Buffer.byteLength(u.text),0)>262144||!result.units.some(u=>u.text.trim()))throw new DocumentExtractionError('Document unit output unavailable or exceeds limits.');
 return result;
}
