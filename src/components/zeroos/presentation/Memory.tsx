import type { ReactNode } from 'react';
import { Badge } from '../../ui/badge';
import { Input } from '../../ui/input';
import { Textarea } from '../../ui/textarea';
import { Panel } from '../primitives';
import { cn } from '../../../lib/utils';

type MemoryCardProps = {
  title: string;
  body: string;
  status: string;
  selected: boolean;
  onSelect: () => void;
  metadata?: ReactNode;
};

export function MemoryCard({ title, body, status, selected, onSelect, metadata }: MemoryCardProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-selected={selected}
      onClick={onSelect}
      className={cn(
        'zero-workspace-card zero-action-card w-full min-w-0 rounded-xl bg-elevated p-4 text-left shadow-[var(--shadow-border)]',
        selected && 'ring-1 ring-accent/40',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 max-w-full [overflow-wrap:anywhere] font-medium">{title}</p>
        <Badge variant={status === 'active' ? 'ready' : 'warn'}>{status}</Badge>
      </div>
      <p className="mt-1 line-clamp-2 break-words text-sm text-muted">{body}</p>
      {metadata && <p className="mt-2 text-[11px] tracking-wide text-subtle uppercase">{metadata}</p>}
    </button>
  );
}

type MemoryDetailProps = {
  title: string;
  body: string;
  badges: ReactNode;
  children?: ReactNode;
};

export function MemoryDetail({ title, body, badges, children }: MemoryDetailProps) {
  return (
    <Panel className="zero-workspace-detail min-w-0 h-fit">
      <div className="flex flex-wrap gap-1.5">{badges}</div>
      <h3 className="mt-3 [overflow-wrap:anywhere] text-lg font-semibold">{title}</h3>
      <p className="mt-3 whitespace-pre-wrap [overflow-wrap:anywhere] text-sm text-muted">{body}</p>
      {children}
    </Panel>
  );
}

type MemoryTextFieldsProps = {
  title: string;
  body: string;
  onTitle: (value: string) => void;
  onBody: (value: string) => void;
  disabled?: boolean;
  titleLimit?: number;
  bodyLimit?: number;
};

export function MemoryTextFields({ title, body, onTitle, onBody, disabled, titleLimit, bodyLimit }: MemoryTextFieldsProps) {
  return (
    <>
      <label className="block">
        <span className="mb-1 block text-xs text-subtle">Title</span>
        <Input
          aria-label="Memory title"
          required
          disabled={disabled}
          maxLength={titleLimit}
          value={title}
          onChange={event => onTitle(event.currentTarget.value)}
          placeholder="e.g. Prefers concise technical answers"
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs text-subtle">Memory</span>
        <Textarea
          aria-label="Memory text"
          required
          disabled={disabled}
          maxLength={bodyLimit}
          className="min-h-28 rounded-lg bg-elevated px-3"
          value={body}
          onChange={event => onBody(event.currentTarget.value)}
          placeholder="The note you want to keep…"
        />
      </label>
    </>
  );
}
