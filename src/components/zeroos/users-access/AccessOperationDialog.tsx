import { useEffect, useReducer, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  OPERATION_LABEL,
  flowReducer,
  outcomePresentation,
  type AccessOperation,
  type FlowState,
  type OperationOutcome,
} from "@/lib/zeroos/usersAccess";
import { Notice, useUsersAccessAdapter } from "./shared";

/**
 * Review → exact effect → confirm → server outcome. Nothing is shown as done unless the
 * adapter returns a confirmed read-back. Closing the dialog or opening another operation
 * advances the token, so a late result can never land on a different context.
 */
export function AccessOperationDialog({ operation, targetName, fallbackFocusId = "users-access-people", onClose, onSettled }: {
  operation: AccessOperation | null;
  targetName?: string;
  fallbackFocusId?: string;
  onClose: () => void;
  onSettled: (outcome: OperationOutcome) => void;
}) {
  const adapter = useUsersAccessAdapter();
  const [state, dispatch] = useReducer(flowReducer, { step: "idle", token: 0 } as FlowState);
  const committed = useRef(new Set<number>());
  const [now, setNow] = useState(() => Date.now());
  const [reviewed, setReviewed] = useState({ token: -1, at: 0 });
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (operation && document.activeElement instanceof HTMLElement) returnFocus.current = document.activeElement;
    dispatch(operation ? { type: "open", operation } : { type: "close" });
  }, [operation]);

  useEffect(() => {
    if (state.step !== "reviewing") return;
    const { token, operation: op } = state;
    void adapter.review(op).then(
      (result) => dispatch({ type: "reviewed", token, result }),
      () => dispatch({ type: "reviewed", token, result: { status: "unavailable", reason: "zeroOS could not be reached. Nothing was sent." } }),
    );
  }, [adapter, state]);

  useEffect(() => {
    if (state.step === "confirm") { setReviewed({ token: state.token, at: Date.now() }); setNow(Date.now()); }
  }, [state.step, state.token]);

  useEffect(() => {
    if (state.step !== "confirm") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [state.step]);

  useEffect(() => {
    if (state.step !== "committing" || committed.current.has(state.token)) return;
    committed.current.add(state.token);
    const { token, operation: op, effect } = state;
    void adapter.commit(op, effect.operationId).then(
      (outcome) => { dispatch({ type: "committed", token, outcome }); onSettled(outcome); },
      () => {
        const outcome: OperationOutcome = { status: "unknown", reason: "The connection ended before zeroOS answered." };
        dispatch({ type: "committed", token, outcome });
        onSettled(outcome);
      },
    );
  }, [adapter, onSettled, state]);

  const open = operation !== null && state.step !== "idle";
  const label = operation ? OPERATION_LABEL[operation.kind] : "";
  const timed = state.step === "confirm" && reviewed.token === state.token;
  const remaining = state.step === "confirm"
    ? timed ? Math.max(0, state.effect.expiresInSeconds - Math.floor((now - reviewed.at) / 1_000)) : state.effect.expiresInSeconds
    : 0;
  const expired = timed && remaining === 0;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="w-[min(calc(100vw-1.5rem),520px)]"
        aria-describedby="users-access-op-description"
        onCloseAutoFocus={(event) => {
          // Return focus to the control that opened the review, or to the section if it is gone.
          event.preventDefault();
          const target = returnFocus.current?.isConnected ? returnFocus.current : document.getElementById(fallbackFocusId);
          target?.focus();
        }}
      >
        <DialogTitle>{state.step === "confirm" || state.step === "committing" ? state.effect.title : label}</DialogTitle>
        <DialogDescription id="users-access-op-description">
          {targetName ? `${targetName} · ` : ""}Review what will change before you confirm.
        </DialogDescription>

        <div className="mt-4 space-y-3" aria-live="polite">
          {state.step === "reviewing" ? <p className="text-sm text-muted">Asking zeroOS for the exact effect…</p> : null}

          {state.step === "review-unavailable" ? (
            <Notice title="Unavailable in this build">{state.reason}</Notice>
          ) : null}

          {state.step === "confirm" || state.step === "committing" ? (
            <div className="space-y-3 text-sm">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg bg-panel px-3 py-2.5">
                <dt className="text-subtle">Target</dt><dd className="min-w-0 truncate">{state.effect.target}</dd>
                <dt className="text-subtle">Context</dt><dd className="min-w-0 truncate">{state.effect.context}</dd>
                <dt className="text-subtle">Revision</dt><dd>{state.effect.revision}</dd>
                <dt className="text-subtle">Operation</dt><dd className="min-w-0 truncate font-mono text-xs leading-5">{state.effect.operationId}</dd>
              </dl>
              <div>
                <p className="text-[11px] font-medium tracking-[0.14em] text-subtle uppercase">Will</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">{state.effect.will.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
              <div>
                <p className="text-[11px] font-medium tracking-[0.14em] text-subtle uppercase">Will not</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">{state.effect.willNot.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
              {state.step === "confirm" ? (
                expired
                  ? <Notice tone="warn" title="This review expired" alert>Review again to see the current effect. Nothing was sent.</Notice>
                  : <p className="text-xs text-subtle">One-use review · expires in {remaining}s</p>
              ) : <p className="text-sm text-muted">{state.operation.kind === "review-hold"
                ? "Bring the zeroOS controller window to the front to confirm this hold release on your Mac. Closing or leaving the controller during confirmation cancels that request. Not confirmed yet."
                : "Waiting for zeroOS… not confirmed yet."}</p>}
            </div>
          ) : null}

          {state.step === "result" ? (() => {
            const shown = outcomePresentation(state.outcome);
            return <Notice tone={shown.tone} title={shown.title} alert={!shown.done}>{shown.detail}</Notice>;
          })() : null}
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {state.step === "confirm" && expired && operation ? (
            <Button variant="secondary" size="sm" onClick={() => dispatch({ type: "open", operation })}>Review again</Button>
          ) : null}
          <Button variant={state.step === "result" || state.step === "review-unavailable" ? "secondary" : "ghost"} size="sm" onClick={onClose}>
            {state.step === "result" || state.step === "review-unavailable" ? "Close" : "Cancel"}
          </Button>
          {state.step === "confirm" ? (
            <Button
              variant={operation?.kind === "block" || operation?.kind === "retire" || operation?.kind === "reject" ? "destructive" : "default"}
              size="sm"
              disabled={expired}
              onClick={() => dispatch({ type: "confirm" })}
            >
              Confirm
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
