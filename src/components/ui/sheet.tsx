import {useContext} from 'react';
import {ProtectedPresentation} from './protected-presentation';
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;

export function SheetContent({
  className,
  children,
  side = "left",
  title = "Menu",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  side?: "left" | "right";
  title?: string;
}) {
  const paused=useContext(ProtectedPresentation);
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay inert={paused||undefined} className="fixed inset-0 z-50 bg-bg/70" />
      <DialogPrimitive.Content
        className={cn(
          "zero-sheet fixed z-50 flex h-dvh max-h-dvh min-h-0 w-72 flex-col overflow-hidden border-border bg-surface p-3 shadow-soft",
          side === "left" ? "inset-y-0 left-0 border-r" : "inset-y-0 right-0 border-l",
          className,
        )}
        {...props}
        inert={paused||props.inert||undefined}
      >
        {children}
        <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
        <DialogPrimitive.Close className="zero-action-row absolute top-3 right-3 flex size-11 items-center justify-center rounded-sm text-muted hover:text-fg">
          <X className="size-4" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
