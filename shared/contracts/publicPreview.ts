/** Ephemeral public answer only. This is never a message or publication receipt. */
export type PublicPreview = Readonly<{ sequence: number; text: string; disabled?: boolean }>;
export type PreviewSink = (preview: PublicPreview) => void;
export const PREVIEW_BYTES = 64 * 1024;

/** Qualification belongs to the backend decoder, never to browser input. */
export function createPublicPreviewGate() {
  let last: PublicPreview = { sequence: 0, text: '' };
  let disabled = false;
  return {
    get: () => last,
    accept(value: PublicPreview): PublicPreview | undefined {
      if (disabled) return;
      if (!Number.isSafeInteger(value.sequence) || value.sequence <= 0) {
        disabled = true;
      } else if (value.sequence <= last.sequence) return;
      else if (value.disabled || typeof value.text !== 'string' || !value.text.startsWith(last.text)
        || new TextEncoder().encode(value.text).length > PREVIEW_BYTES) disabled = true;
      else { last = Object.freeze({ sequence: value.sequence, text: value.text }); return last; }
      last = Object.freeze({ sequence: Number.isSafeInteger(value.sequence) && value.sequence > last.sequence
        ? value.sequence : last.sequence + 1, text: last.text, disabled: true });
      return last;
    },
    seal() { disabled = true; },
  };
}
