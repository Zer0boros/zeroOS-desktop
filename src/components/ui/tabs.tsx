import * as TabsPrimitive from "@radix-ui/react-tabs";
import { SelectionLens } from "@/components/zeroos/primitives";
import { cn } from "@/lib/utils";

export const Tabs = TabsPrimitive.Root;

export function TabsList({
  className,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn("zero-lens-scope zero-tabs-lens flex flex-wrap gap-1 text-sm", className)}
      {...props}
    >
      <SelectionLens selector="[role=tab][data-state=active]" />
      {children}
    </TabsPrimitive.List>
  );
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        "zero-tab min-h-11 rounded-full px-3 py-2 text-muted transition-colors duration-200",
        "hover:text-fg data-[state=active]:bg-panel data-[state=active]:text-fg",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("outline-none", className)} {...props} />;
}
