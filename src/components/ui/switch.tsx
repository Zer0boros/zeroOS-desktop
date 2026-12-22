import * as SwitchPrimitive from "@radix-ui/react-switch";
import { cn } from "@/lib/utils";

export function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "zero-switch peer relative inline-flex h-11 w-12 shrink-0 items-center rounded-full transition-colors duration-200",
        "before:absolute before:top-1/2 before:left-1 before:h-6 before:w-10 before:-translate-y-1/2 before:rounded-full before:border before:border-border before:bg-panel data-[state=checked]:before:border-accent data-[state=checked]:before:bg-accent",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        "disabled:cursor-not-allowed disabled:opacity-40",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none relative ml-1 block size-5 translate-x-0.5 rounded-full bg-fg shadow-sm transition-transform duration-200 data-[state=checked]:translate-x-4 data-[state=checked]:bg-accent-fg" />
    </SwitchPrimitive.Root>
  );
}
