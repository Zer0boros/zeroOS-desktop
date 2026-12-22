import { FileArchive, FileText, X } from 'lucide-react';
import { PdfAttachmentThumbnail } from './PdfAttachmentThumbnail';
import type { Attachment } from '@/lib/zeroos/types';

function fileType(name: string): string {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  switch (extension) {
    case 'zip': return 'ZIP archive';
    case 'rar': return 'RAR archive';
    case 'pdf': return 'PDF';
    case 'docx': return 'Word document';
    case 'md':
    case 'markdown': return 'Markdown';
    case 'txt': return 'Text file';
    case 'json': return 'JSON';
    case 'csv': return 'CSV';
    case 'html':
    case 'htm': return 'HTML';
    default: return 'File';
  }
}

export function AttachmentFileCard({ attachment, onRemove }: { attachment: Attachment; onRemove?: () => void }) {
  const type = fileType(attachment.name);
  const Icon = type === 'ZIP archive' || type === 'RAR archive' ? FileArchive : FileText;
  const previewablePdf = type === 'PDF' && attachment.kind === 'file' && attachment.dataUrl && !attachment.id.startsWith('lib1:');
  return (
    <div className="zero-chat-attachment flex min-w-0 max-w-[min(100%,18rem)] items-center gap-2 rounded-md bg-panel px-2.5 py-1.5 text-xs text-fg shadow-[var(--shadow-border)]">
      {previewablePdf ? <PdfAttachmentThumbnail dataUrl={attachment.dataUrl!} name={attachment.name} /> : null}
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate font-medium" title={attachment.name}>{attachment.name}</span>
        <span className="truncate text-[11px] text-muted">{type}</span>
      </span>
      {onRemove ? (
        <button type="button" onClick={onRemove} aria-label={`Remove ${attachment.name}`}
          className="zero-chat-inline-action shrink-0 rounded-sm p-0.5 text-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <X aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
