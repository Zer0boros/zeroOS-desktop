import {useContext} from 'react';
import {ProtectedPresentation} from './protected-presentation';
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  className,
  children,
  overlayClassName,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {overlayClassName?:string}) {
  const paused=useContext(ProtectedPresentation);
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay inert={paused||undefined} className={cn("fixed inset-0 z-50 bg-bg/70",overlayClassName)} />
      <DialogPrimitive.Content
        className={cn(
          "zero-dialog fixed top-1/2 left-1/2 z-50 max-h-[min(90dvh,40rem)] w-[min(calc(100vw-1.5rem),440px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-elevated p-5 pt-6 shadow-soft",
          className,
        )}
        {...props}
        inert={paused||props.inert||undefined}
      >
        {children}
        <DialogPrimitive.Close className="zero-action-row absolute top-2.5 right-2.5 flex size-11 items-center justify-center rounded-sm text-muted hover:text-fg">
          <X className="size-4" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn("pr-8 text-base font-medium tracking-tight", className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn("mt-1 text-sm text-muted", className)}
      {...props}
    />
  );
}
