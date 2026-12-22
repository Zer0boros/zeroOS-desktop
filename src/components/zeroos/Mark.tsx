import { useId } from "react";
import { Power } from "lucide-react";
import { cn } from "@/lib/utils";

export function Mark({ className, sealed = false, variant = "working" }: { className?: string; sealed?: boolean; variant?: "normal" | "working" | "sidebar" }) {
  const gradientId = useId();
  const sidebar = variant === "sidebar";
  return (
    <span
      className={cn(
        "zero-mark inline-flex shrink-0 items-center justify-center rounded-full text-accent",
        `zero-mark-${variant}`,
        className,
      )}
      aria-hidden="true"
    >
      <span className="zero-mark-face" />
      {sealed ? <Power className="zero-power-glyph size-[22px]" /> : <svg viewBox={sidebar ? "0 0 12 16" : "0 0 30 42"} className="zero-glyph">
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--zero-skin-a)" />
            <stop offset="50%" stopColor="var(--zero-skin-b)" />
            <stop offset="100%" stopColor="var(--zero-skin-c)" />
          </linearGradient>
        </defs>
        <ellipse cx={sidebar ? 6 : 15} cy={sidebar ? 8 : 21} rx={sidebar ? 5.15 : 13.5} ry={sidebar ? 7.15 : 19.5} fill="none" stroke="currentColor" strokeWidth={sidebar ? 1.7 : 3} />
        <rect className="zero-glyph-slash" x={sidebar ? 4 : 10} y={sidebar ? 7.4 : 19.5} width={sidebar ? 4 : 10} height={sidebar ? 1.2 : 3} rx={sidebar ? .6 : 1.5} transform={sidebar ? "rotate(-32 6 8)" : "rotate(-32 15 21)"} fill={`url(#${gradientId})`} />
      </svg>}
    </span>
  );
}
