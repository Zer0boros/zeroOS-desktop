import { Button } from "@/components/ui/button";
import type { AssetDeletePreparation } from "@/lib/zeroos/assetsApi";

type Phase = "preparing" | "ready" | "confirming" | "stale" | "error";

export function AssetDeletionDetails({ phase, preparation, error, onConfirm, onCancel, onPrepareAgain }: {
  phase: Phase;
  preparation: AssetDeletePreparation | null;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
  onPrepareAgain: () => void;
}) {
  const busy = phase === "confirming";
  return (
    <div className="mt-4 space-y-4 text-sm">
      <p>Deleting removes the stored generated Asset file and retains historical Asset identity. It does not guarantee complete image erasure: conversation inline image payloads, downloaded copies and old backups may remain.</p>
      {phase === "preparing" ? <p role="status">Preparing the authoritative reference inventory…</p> : null}
      {preparation && (phase === "ready" || phase === "confirming") ? (
        <div className="space-y-2">
          <p className="font-medium">{preparation.references.length} {preparation.references.length === 1 ? "reference" : "references"} to {preparation.asset.filename}</p>
          {preparation.references.length ? (
            <ol className="max-h-48 space-y-2 overflow-y-auto rounded-md border border-border p-3">
              {preparation.references.map((reference, index) => (
                <li key={`${reference.access}:${reference.conversationId}:${reference.messageId}:${reference.occurrence}:${index}`}>
                  <span className="font-medium">{reference.conversationTitle}</span>
                  <span className="block text-xs text-muted">{reference.access} · conversation {reference.conversationId}
                    {reference.projectId ? ` · Project ${reference.projectId}` : ""} · {reference.role} message {reference.messageId} · occurrence {reference.occurrence + 1}</span>
                </li>
              ))}
            </ol>
          ) : <p className="text-muted">No conversation references were found by the backend.</p>}
        </div>
      ) : null}
      {phase === "stale" || phase === "error" ? (
        <p role="alert" className="text-fail">{error ?? "The deletion outcome is not confirmed. Refresh the preparation before trying again."}</p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
        {phase === "ready" && preparation ? <Button type="button" className="bg-fail text-white" onClick={onConfirm}>Delete stored file</Button> : null}
        {phase === "confirming" ? <Button type="button" disabled>Confirming…</Button> : null}
        {phase === "stale" || phase === "error" ? <Button type="button" onClick={onPrepareAgain}>Prepare again</Button> : null}
      </div>
    </div>
  );
}
