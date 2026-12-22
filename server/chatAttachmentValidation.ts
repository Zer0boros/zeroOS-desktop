import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CHAT_DOCUMENT_LIMITS, attachmentTransport, documentDataUrl, parseLibraryReference, validateCurrentDocuments, validateDocumentFile,
  type DocumentAttachment, type DocumentSelection, type AttachmentSelectionDescriptor } from '../shared/contracts/chatAttachments.js';
export function validateDocumentPayload(attachment: DocumentAttachment) {
  if (parseLibraryReference(attachment.id)) { if (attachment.dataUrl !== undefined) throw new Error('Library references cannot contain copied bytes.'); return null; }
  if (!attachment.dataUrl) throw new Error('This file has no retained bytes. Select it again.');
  const data = documentDataUrl(attachment.dataUrl);
  const extension = validateDocumentFile(attachment.name, data.mime, data.bytes);
  const bytes = Buffer.from(data.encoded, 'base64');
  if (bytes.length !== data.bytes || bytes.toString('base64') !== data.encoded) throw new Error('Document base64 is not canonical valid data.');
  if (extension === '.rar' && !bytes.subarray(0, 7).equals(Buffer.from('526172211a0700','hex')) && !bytes.subarray(0, 8).equals(Buffer.from('526172211a070100','hex'))) throw new Error('The RAR container is invalid.');
  if (extension === '.zip' && ![Buffer.from([0x50,0x4b,3,4]),Buffer.from([0x50,0x4b,5,6])].some(magic=>bytes.subarray(0,4).equals(magic))) throw new Error('The ZIP container is invalid.');
  if (extension === '.pdf' && !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('The PDF header is invalid.');
  if (['.docx', '.xlsx', '.pptx'].includes(extension) && !bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4])))
    throw new Error(`The ${extension.slice(1).toUpperCase()} container is invalid.`);
  return { bytes, extension, sha256: createHash('sha256').update(bytes).digest('hex') };
}
export function selectionDescriptor(selection: DocumentSelection | null): AttachmentSelectionDescriptor[] {
  return selection?.attachments.map(a => ({ messageId: selection.messageId, attachmentId: a.id,
    transportSha256: createHash('sha256').update(attachmentTransport(a), 'utf8').digest('hex') })) ?? [];
}
type Workspace = { conversations: Array<{ id: string; messages: Array<{ id: string; attachments?: DocumentAttachment[] }> }> };
/** Validate changed payloads at the writer boundary; legacy loading stays structural. */
export function validateChangedDocumentPayloads(before: Workspace, after: Workspace, access: string, currentId: string, expectedRevision: number): void {
  let changed = false;
  for (const conversation of after.conversations) {
    const old = before.conversations.find(c => c.id === conversation.id);
    for (const message of conversation.messages) {
      const previous = old?.messages.filter(m => m.id === message.id) ?? [];
      if (previous.some(m => isDeepStrictEqual(m.attachments, message.attachments))) continue;
      const readable = message.attachments?.filter(a => a.kind === 'file' && (a.dataUrl !== undefined || a.id.startsWith('lib1:'))) ?? [];
      const introduced = readable.filter(a => !previous.some(m => m.attachments?.some(oldAttachment => isDeepStrictEqual(oldAttachment, a))));
      if (!introduced.length) continue;
      changed = true;
      for (const attachment of introduced) validateDocumentPayload(attachment);
      // Count all admitted siblings, while unchanged legacy payloads keep their read-only exemption.
      const admitted = readable.filter(a => {
        if (introduced.includes(a)) return true;
        try { validateDocumentPayload(a); return true; } catch { return false; }
      });
      validateCurrentDocuments([...(message.attachments?.filter(a => a.kind === 'image') ?? []), ...admitted]);
    }
  }
  if (changed && Buffer.byteLength(JSON.stringify({ access, conversations: after.conversations, currentId, expectedRevision })) > CHAT_DOCUMENT_LIMITS.saveBytes)
    throw new Error('New documents exceed the 47 MiB conversation save envelope.');
}
