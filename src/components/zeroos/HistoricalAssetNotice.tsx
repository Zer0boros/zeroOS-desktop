import type { AssetIdentityState } from "@/lib/zeroos/assetsApi";

export function HistoricalAssetNotice({ state, inlineCopyPresent }: {
  state: Exclude<AssetIdentityState, "active"> | "checking" | "unavailable";
  inlineCopyPresent: boolean;
}) {
  const title = state === "deleted" ? "Generated Asset deleted"
    : state === "deletion_pending" ? "Generated Asset deletion pending"
    : state === "checking" ? "Checking generated Asset status…"
    : "Generated Asset status unavailable";
  return (
    <div role="status" className="zero-chat-notice rounded-md border border-border bg-panel px-3 py-2 text-xs text-muted">
      <p className="font-medium text-fg">{title}</p>
      {state === "deleted" || state === "deletion_pending" ? (
        <p className="mt-1">The managed file cannot be previewed or downloaded. {inlineCopyPresent ? "An inline historical copy may remain in this conversation; " : ""}downloaded copies and old backups may remain.</p>
      ) : <p className="mt-1">The managed preview and download are withheld until the backend confirms its state.</p>}
    </div>
  );
}
