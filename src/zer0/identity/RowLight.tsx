/** One persistent composer-derived stroke; the caller owns exact task activity. */
export function RowLight({ moving }: { moving: boolean }) {
  return <svg className="zer0-row-light" data-moving={moving} aria-hidden="true" focusable="false">
    <rect pathLength={1000} />
  </svg>;
}
