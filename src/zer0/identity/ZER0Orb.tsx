/** Connection decoration only. The caller owns the verified connection signal and
 *  observed task activity; work motion never shows without a verified connection. */
export function ZER0Orb({ moving, working = false, className = '' }: { moving: boolean; working?: boolean; className?: string }) {
  return <span className={`zer0-orb${className ? ` ${className}` : ''}`} data-moving={moving} data-working={moving && working} aria-hidden="true">
    <span className="zero-mark zero-mark-normal" aria-hidden="true">
      <span className="zero-mark-face" />
      <svg viewBox="0 0 600 600" className="zero-glyph">
        <ellipse cx="300" cy="300" rx="92" ry="146" fill="none" stroke="currentColor" strokeWidth="34" />
        <line className="zero-glyph-slash" x1="282" y1="344" x2="318" y2="284" stroke="currentColor" strokeWidth="24" strokeLinecap="round" />
      </svg>
    </span>
  </span>;
}
