import {useEffect,type ReactNode} from 'react';
import {MoreHorizontal,X} from 'lucide-react';
import {DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuTrigger} from '../../ui/dropdown-menu';
import {CopyAnswerButton} from './CopyAnswer';

export const GENERATED_IMAGE_BITMAP_CLASS = 'zero-chat-image__bitmap max-h-64 w-full max-w-full rounded-md object-cover outline outline-1 -outline-offset-1 outline-border transition-opacity group-hover:opacity-90';
export const GENERATED_IMAGE_EXPANDED_CLASS = 'max-h-[calc(100dvh-2rem)] max-w-full rounded-lg object-contain shadow-2xl sm:max-h-[calc(100dvh-4rem)]';

/** The caller retains image access, source validation and resource lifetime. */
export function GeneratedImageButton({children,onOpen}:{children:ReactNode;onOpen:()=>void}) {
  return (
    <button
      type="button"
      className="zero-chat-image group block w-full cursor-zoom-in rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
      onClick={onOpen}
      aria-label="Open generated image"
    >
      {children}
    </button>
  );
}

export function GeneratedImageDialog({children,label,onClose}:{children:ReactNode;label:string;onClose:()=>void}) {
  useEffect(() => {
    const close = (event:KeyboardEvent) => {if (event.key === 'Escape') onClose();};
    window.addEventListener('keydown',close);
    return () => window.removeEventListener('keydown',close);
  },[onClose]);
  return <GeneratedImageDialogFrame label={label} onClose={onClose}>{children}</GeneratedImageDialogFrame>;
}

export function GeneratedImageDialogFrame({children,label,onClose}:{children:ReactNode;label:string;onClose:()=>void}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm sm:p-8"
      onMouseDown={onClose}
    >
      <button
        type="button"
        className="zero-chat-image-close absolute top-4 right-4 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        onClick={onClose}
        aria-label="Close image"
      >
        <X className="size-5"/>
      </button>
      {children}
    </div>
  );
}

/** Render-only reply controls. A protected download element is supplied by each data adapter. */
export function ImageReplyActions({message,download,allowed}:{
  message:{role:string;content:string};download?:ReactNode;allowed?:()=>boolean;
}) {
  return (
    <div data-transcript-noncontent="" className="zero-chat-message-controls flex items-center gap-1 pl-1 text-xs text-subtle">
      <CopyAnswerButton message={message} allowed={allowed}/>
      {download ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Assistant actions"
              className="zero-chat-inline-action inline-flex size-7 items-center justify-center rounded-md hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <MoreHorizontal className="size-4"/>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem asChild>{download}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
