import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
export async function copyAssistantAnswer(message: { role: string; content: string }, writeText: (text: string) => Promise<void>): Promise<boolean> {
  if (message.role !== "assistant") return false;
  try {
    await writeText(message.content);
    return true;
  } catch {
    return false;
  }
}

export function CopyAnswerButton({message,allowed=()=>true}: {message:{role:string;content:string};allowed?:()=>boolean}) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
  }, []);

  async function copy() {
    if (!allowed()) return;
    if (resetTimer.current) clearTimeout(resetTimer.current);
    setCopied(false);
    const ok = await copyAssistantAnswer(message, text => navigator.clipboard.writeText(text));
    if (!allowed()) return;
    setCopied(ok);
    if (ok) resetTimer.current = setTimeout(() => setCopied(false), 1_500);
  }

 return <>      {message.content ? (
        <button type="button" onClick={() => void copy()}
          aria-label={copied ? "Copied answer" : "Copy answer"}
          className="zero-chat-inline-action inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      ) : null}</>;
}
