import { useEffect, useState } from 'react';
import { useZeroOS } from '@/lib/zeroos/store';
import { renderPdfAttachmentThumbnail } from '@/lib/zeroos/pdfAttachmentThumbnail';

export function PdfAttachmentThumbnail({ dataUrl, name }: { dataUrl: string; name: string }) {
  const chatId = useZeroOS(state => state.currentId);
  const [preview, setPreview] = useState<{ source: string; chatId: string; image: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void renderPdfAttachmentThumbnail(dataUrl, controller.signal).then(image => {
      if (!controller.signal.aborted) setPreview({ source: dataUrl, chatId, image });
    }).catch(() => { /* Presentation failure leaves the generic PDF card sendable. */ });
    return () => controller.abort();
  }, [dataUrl, chatId]);
  if (!preview || preview.source !== dataUrl || preview.chatId !== chatId) return null;
  return <img src={preview.image} alt={`First page of ${name}`} onError={() => setPreview(null)}
    className="zero-chat-attachment__pdf max-h-20 max-w-16 shrink-0 rounded-sm bg-white object-contain" />;
}
