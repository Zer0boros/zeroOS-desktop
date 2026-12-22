"use client";

import {CopyText} from "./CopyText";
import type { ElementType, ReactNode } from "react";


type MarkdownBlock =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[]; start?: number }
  | { kind: "code"; language: string; code: string };

function parseBlocks(source: string): MarkdownBlock[] {
  const lines = source.split("\n");
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let index = 0;

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", lines: paragraph });
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index];
    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      flushParagraph();
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ kind: "code", language: fence[1] || "", code: codeLines.join("\n") + (codeLines.length && index <= lines.length && /^\s*```\s*$/.test(lines[index-1]) ? "\n" : "") });
      continue;
    }

    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushParagraph();
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      index += 1;
      continue;
    }

    const list = line.match(/^\s*([-*+]\s+|\d+[.)]\s+)(.+)$/);
    if (list) {
      flushParagraph();
      const ordered = /^\d/.test(list[1]);
      const start = Number.parseInt(list[1], 10);
      const items: string[] = [list[2]];
      index += 1;
      while (index < lines.length) {
        const next = lines[index].match(/^\s*([-*+]\s+|\d+[.)]\s+)(.+)$/);
        if (!next || /^\d/.test(next[1]) !== ordered) break;
        items.push(next[2]);
        index += 1;
      }
      blocks.push({ kind: "list", ordered, items, start: Number.isSafeInteger(start) ? start : undefined });
      continue;
    }

    if (!line.trim()) flushParagraph();
    else paragraph.push(line);
    index += 1;
  }
  flushParagraph();
  return blocks;
}

function renderInline(text: string) {
  // Keep underscores inside identifiers literal in both live and saved replies.
  const token = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|(?<![\p{L}\p{M}\p{N}_])(?:__[^_]+__|_[^_]+_)(?![\p{L}\p{M}\p{N}_]))/gu;
  const parts: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(text))) {
    if (match.index > cursor) parts.push(text.slice(cursor, match.index));
    const value = match[0];
    if (value.startsWith("`")) parts.push(<code key={`${match.index}-code`} className="zero-chat-code--inline rounded bg-panel px-1.5 py-0.5 font-mono text-[0.9em] text-accent">{value.slice(1, -1)}</code>);
    else if (value.startsWith("**") || value.startsWith("__")) parts.push(<strong key={`${match.index}-strong`}>{value.slice(2, -2)}</strong>);
    else parts.push(<em key={`${match.index}-em`}>{value.slice(1, -1)}</em>);
    cursor = match.index + value.length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function CodeBlock({ language, code, selectionMode = false }: { language: string; code: string; selectionMode?: boolean }) {
  return (
    <div className="zero-chat-code my-3 overflow-hidden rounded-lg border border-border bg-panel shadow-[var(--shadow-border)]">
      {!selectionMode ? <div data-transcript-noncontent="" className="flex items-center justify-between border-b border-border/70 px-3 py-1.5 text-[10px] tracking-[0.14em] text-subtle uppercase">
        <span>{language || "code"}</span>
        <CopyText text={code} label="Copy code"/>
      </div> : null}
      <pre className="max-h-[32rem] overflow-auto p-3 text-xs leading-relaxed text-fg"><code>{code}</code></pre>
    </div>
  );
}

export function MarkdownMessage({ content, selectionMode = false }: { content: string; selectionMode?: boolean }) {
  return (
    <div className="space-y-2 leading-relaxed">
      {parseBlocks(content).map((block, index) => {
        if (block.kind === "code") return <CodeBlock key={`code-${index}`} language={block.language} code={block.code} selectionMode={selectionMode} />;
        if (block.kind === "heading") {
          const Heading = `h${Math.min(block.level, 6)}` as ElementType;
          return <Heading key={`heading-${index}`} className="pt-1 font-semibold tracking-tight">{renderInline(block.text)}</Heading>;
        }
        if (block.kind === "list") {
          const items = block.items.map((item, itemIndex) => <li key={`${index}-${itemIndex}`}>{renderInline(item)}</li>);
          return block.ordered
            ? <ol key={`list-${index}`} className="list-decimal space-y-1 pl-5" start={block.start}>{items}</ol>
            : <ul key={`list-${index}`} className="list-disc space-y-1 pl-5">{items}</ul>;
        }
        return <p key={`paragraph-${index}`} className="whitespace-pre-wrap">{block.lines.map((line, lineIndex) => <span key={`${index}-${lineIndex}`}>{lineIndex ? <br /> : null}{renderInline(line)}</span>)}</p>;
      })}
    </div>
  );
}
