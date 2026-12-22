import {useEffect, useState, type FormEvent} from "react";
import {AlertTriangle} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Switch} from "@/components/ui/switch";
import {runtimePreferencesApi} from "@/lib/zeroos/runtimePreferencesApi";
import {RAM_LIMIT_KEYS, type RamLimitKey, type RamLimits,
  type RuntimePreferencesPatch, type RuntimePreferencesView} from "../../../../shared/contracts/runtimePreferences";
import {Panel} from "../primitives";
import {InfoTip} from "./InfoTip";

// UIP rev1 R1: plain labels, each with a one-line hint that matches what server/ramPolice.ts does with the value.
export const RAM_LIMIT_COPY: Record<RamLimitKey, {label: string; hint: string}> = {
  emergencyReserveGb: {
    label: "Always keep free (GB)",
    hint: "Extra models, Coding tasks and extra replies don’t start if free memory is, or would go, below this.",
  },
  highHeadroomGb: {
    label: "Pause extra work below (GB)",
    hint: "Below this, extra replies and image or vision loads wait and Coding tasks don’t start. One reply can still run.",
  },
  optionalLoadHeadroomGb: {
    label: "Free memory for extra models (GB)",
    hint: "Image, vision and other extra models load only when this much is free. Below it, extra replies wait too.",
  },
  sustainedSwapThresholdGb: {
    label: "Swap use limit (GB)",
    hint: "Above this much swap, extra work waits if swap keeps growing or free memory is low.",
  },
  swapRiseThresholdGb: {
    label: "Swap growth limit (GB per minute)",
    hint: "If swap grows by this much within a minute, extra work waits.",
  },
};
export const RUNTIME_COPY = Object.freeze({
  limitsNote: "Enter 0 to turn off one limit. Changes apply to new replies and tasks.",
  imageIdleHint: "Frees memory 5 minutes after the last image. The next image takes a little longer to start.",
});

/** 69191 D: what each setting does and how, for its ⓘ tip. Each limit's tip starts with its UIP hint. Behaviour behind
 *  the text: limits enforced in both modes (server/ramPolice.ts), 0 turns off one check, Restore defaults turns
 *  Adaptive back on (server/runtimePreferences.ts), image-only idle unload after 5 minutes (server/mlxRuntime.ts). */
export const RUNTIME_TIPS: Readonly<Record<"adaptive" | "imageIdle" | RamLimitKey, string>> = Object.freeze({
  adaptive: "On: zeroOS sets the five memory limits from how much memory this Mac has. Off (Manual): you set each one under Advanced limits. The limits protect the Mac in both modes. Restore defaults turns Adaptive back on.",
  imageIdle: "On: the image model is unloaded 5 minutes after the last image, which frees its memory. The next image loads it again, so it takes a little longer to start. Off: it stays loaded. The main chat model is never unloaded by this.",
  emergencyReserveGb: `${RAM_LIMIT_COPY.emergencyReserveGb.hint} This is memory zeroOS tries to leave free for the Mac itself. A reply that is already running isn’t stopped. Enter 0 to turn off this check.`,
  highHeadroomGb: `${RAM_LIMIT_COPY.highHeadroomGb.hint} Work continues once free memory is back above it. Enter 0 to turn off this check.`,
  optionalLoadHeadroomGb: `${RAM_LIMIT_COPY.optionalLoadHeadroomGb.hint} Enter 0 to turn off this check.`,
  sustainedSwapThresholdGb: `${RAM_LIMIT_COPY.sustainedSwapThresholdGb.hint} Swap is disk space the Mac uses when memory runs out, and heavy swap slows everything down. Enter 0 to turn off this check.`,
  swapRiseThresholdGb: `${RAM_LIMIT_COPY.swapRiseThresholdGb.hint} Fast swap growth means memory is running out. Enter 0 to turn off this check.`,
});

/** UIP rev1 N5, revised (UIP 759a1dc note a): up to two decimals with trailing zeros trimmed, so a default reads the same
 *  as its field (0.75 → "0.75", 6 → "6", 0.5 → "0.5"). */
export function formatGb(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(2))) : "—";
}

/** UIP 759a1dc note c: the Advanced limits disclosure keeps its own open state. It opens when the page switches to Manual
 *  and collapses when it switches back to Adaptive; otherwise the owner's own toggle is kept across re-renders. */
export type AdvancedDisclosure = {open: boolean; manual: boolean};
export function nextAdvancedDisclosure(state: AdvancedDisclosure, manual: boolean): AdvancedDisclosure {
  return state.manual === manual ? state : {open: manual, manual};
}

// 69191 Runtime shape (the Owner): exactly two switches. Adaptive RAM limits ON shows the resolved values read-only;
// OFF is Manual and the Advanced limits become editable. RAM Police enforces the limits in both modes.
export const RUNTIME_SHAPE_COPY = Object.freeze({
  adaptive: "Adaptive RAM limits",
  adaptiveOn: (totalGb: number) => `Limits are set from this Mac’s ${totalGb.toFixed(0)} GB of memory. Turn off to set your own.`,
  adaptiveOff: "Manual: your own limits apply. Restore defaults turns Adaptive back on.",
  advancedLimits: "Advanced limits",
  imageIdle: "Unload image model when idle",
  allLimitsOff: "All memory limits are off. Memory protection is effectively turned off, and the Mac can slow down or freeze under heavy work.",
});

/** 69191 C (the Owner b): Manual only, and only when every one of the five limits being edited is 0. The fields start from
 *  the saved limits, so a reopened page with five saved zeros shows it too. Zeros stay allowed; no server change. */
export function allLimitsOff(adaptive: boolean, fields: Record<RamLimitKey, string>): boolean {
  return !adaptive && RAM_LIMIT_KEYS.every(key => fields[key].trim() !== "" && Number(fields[key]) === 0);
}

function displayValues(limits: RamLimits) {
  return Object.fromEntries(RAM_LIMIT_KEYS.map(key => [key, String(limits[key])])) as Record<RamLimitKey, string>;
}

type Area = "ram" | "image";
type Status = {area: Area; text: string} | null;
type ViewProps = {
  view: RuntimePreferencesView;
  fields: Record<RamLimitKey, string>;
  saving: boolean;
  status?: Status;
  onField: (key: RamLimitKey, value: string) => void;
  onSaveLimits: (event: FormEvent<HTMLFormElement>) => void;
  onSave: (patch: RuntimePreferencesPatch, refreshFields?: boolean) => void;
};

function StatusLine({status, area, inline = false}: {status?: Status; area: Area; inline?: boolean}) {
  // UIP rev1 N2: the status shows inside the panel that changed.
  return status?.area === area ? <p role="status" className={inline ? "text-sm text-muted" : "mt-2 text-sm text-muted"}>{status.text}</p> : null;
}

export function RuntimeSettingsView({view, fields, saving, status, onField, onSaveLimits, onSave}: ViewProps) {
  const manual = !view.ram.adaptive;
  const [disclosure, setDisclosure] = useState<AdvancedDisclosure>({open: manual, manual});
  const current = nextAdvancedDisclosure(disclosure, manual);
  if (current !== disclosure) setDisclosure(current);
  return <>
    <Panel>
      <h2 className="text-lg font-semibold">RAM limits</h2>
      <div className="relative my-4 flex items-center justify-between gap-4">
        <span className="inline-flex items-center gap-1.5">
          <label htmlFor="runtime-ram-adaptive">{RUNTIME_SHAPE_COPY.adaptive}</label>
          <InfoTip label={RUNTIME_SHAPE_COPY.adaptive} text={RUNTIME_TIPS.adaptive} />
        </span>
        <Switch id="runtime-ram-adaptive" checked={view.ram.adaptive} disabled={saving}
          onCheckedChange={adaptive => onSave({ram:{adaptive}}, true)} />
      </div>
      <p className="mb-3 text-sm text-muted">{manual ? RUNTIME_SHAPE_COPY.adaptiveOff : RUNTIME_SHAPE_COPY.adaptiveOn(view.ram.totalGb)}</p>
      <details className="mb-3 rounded-lg border border-border/70 bg-panel/50 px-3 py-2" open={current.open}
        onToggle={event => { const open = event.currentTarget.open; if (open !== current.open) setDisclosure({open, manual}); }}
        data-runtime-advanced={manual ? "editable" : "read-only"}>
        <summary className="cursor-pointer text-sm font-medium text-accent">{RUNTIME_SHAPE_COPY.advancedLimits}</summary>
        <form onSubmit={onSaveLimits} className="mt-3 space-y-3">
          {manual && <p className="text-sm text-muted">{RUNTIME_COPY.limitsNote}</p>}
          {allLimitsOff(view.ram.adaptive, fields) && <div role="alert" data-runtime-all-limits-off=""
            className="flex gap-2.5 rounded-lg bg-warn/10 px-3 py-2.5 text-sm text-warn">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>{RUNTIME_SHAPE_COPY.allLimitsOff}</p>
          </div>}
          {/* UIP rev1 T1: only Saving disables the fieldset, so the ⓘ tips stay reachable in Adaptive ON; the inputs stay
              readOnly there, Save isn't rendered, saveLimits() returns early, and the server refuses Adaptive edits. */}
          <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
            {/* 69191 D: each limit's hint now lives in its ⓘ tip (expanded); the visible line keeps only the default. */}
            {RAM_LIMIT_KEYS.map(key => <div key={key} className="block text-sm">
              <span className="relative mb-1 flex items-center gap-1.5">
                <label htmlFor={`runtime-limit-${key}`}>{RAM_LIMIT_COPY[key].label}</label>
                <InfoTip label={RAM_LIMIT_COPY[key].label} text={RUNTIME_TIPS[key]} />
              </span>
              <Input id={`runtime-limit-${key}`} type="number" min={0} max={view.ram.totalGb} step="any" required readOnly={!manual}
                value={manual ? fields[key] : String(view.ram.limits[key])}
                onChange={event => onField(key, event.target.value)} />
              <span className="mt-1 block text-xs text-muted">Default {formatGb(view.ram.defaults[key])} GB</span>
            </div>)}
          </fieldset>
          {/* UIP 759a1dc note b: in Manual the save result shows next to Save, not below the fold. */}
          {manual && <div className="flex flex-wrap items-center gap-3" data-runtime-save-row="">
            <Button type="submit" disabled={saving
              || RAM_LIMIT_KEYS.every(key => fields[key] === String(view.ram.limits[key]))}>Save RAM limits</Button>
            <StatusLine status={status} area="ram" inline />
          </div>}
        </form>
      </details>
      <Button type="button" variant="outline" disabled={saving}
        onClick={() => onSave({ram:{thresholds:null}}, true)}>Restore defaults</Button>
      {!manual && <StatusLine status={status} area="ram" />}
    </Panel>
    <Panel>
      <div className="relative flex items-center justify-between gap-4">
        <span className="inline-flex items-center gap-1.5">
          <label htmlFor="runtime-image-idle">{RUNTIME_SHAPE_COPY.imageIdle}</label>
          <InfoTip label={RUNTIME_SHAPE_COPY.imageIdle} text={RUNTIME_TIPS.imageIdle} />
        </span>
        <Switch id="runtime-image-idle" checked={view.imageIdleUnloadEnabled} disabled={saving}
          onCheckedChange={imageIdleUnloadEnabled => onSave({imageIdleUnloadEnabled})} />
      </div>
      <p className="mt-1 text-sm text-muted">{RUNTIME_COPY.imageIdleHint}</p>
      <StatusLine status={status} area="image" />
    </Panel>
  </>;
}

export function RuntimeSettings() {
  const [view, setView] = useState<RuntimePreferencesView>();
  const [fields, setFields] = useState<Record<RamLimitKey, string>>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState<Status>(null);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    void runtimePreferencesApi.get().then(next => {
      if (!current) return;
      setView(next);
      setFields(displayValues(next.ram.limits));
    }, failure => {
      if (current) setError(failure instanceof Error ? failure.message : "Runtime settings are unavailable.");
    });
    return () => { current = false; };
  }, [retry]);

  useEffect(() => {
    // UIP rev1 N2: "Saved" clears after about 2 s.
    if (status?.text !== "Saved") return;
    const timer = setTimeout(() => setStatus(null), 2_000);
    return () => clearTimeout(timer);
  }, [status]);

  async function save(patch: RuntimePreferencesPatch, refreshFields = false) {
    const area: Area = "ram" in patch ? "ram" : "image";
    setSaving(true);
    setStatus({area, text: "Saving…"});
    setError("");
    try {
      const next = await runtimePreferencesApi.update(patch);
      setView(next);
      if (refreshFields) setFields(displayValues(next.ram.limits));
      setStatus({area, text: "Saved"});
    } catch (failure) {
      setStatus(null);
      setError(failure instanceof Error ? failure.message : "The runtime setting could not be confirmed.");
    } finally { setSaving(false); }
  }

  function saveLimits(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view || !fields || view.ram.adaptive) return;
    const changed = RAM_LIMIT_KEYS.filter(key => fields[key] !== String(view.ram.limits[key]));
    if (changed.some(key => fields[key].trim() === "" || !Number.isFinite(Number(fields[key])))) {
      setError("Enter a number for each limit. Use 0 to turn off a limit.");
      return;
    }
    if (changed.length) void save({ram:{thresholds:Object.fromEntries(changed.map(key => [key, Number(fields[key])]))}}, true);
  }

  return <div className="space-y-4 max-w-3xl">
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {!view || !fields ? (
      error ? <Button variant="outline" onClick={() => {setError("");setRetry(value => value + 1);}}>Try again</Button>
        : <p role="status" className="text-sm text-muted">Loading runtime settings…</p>
    ) : <RuntimeSettingsView view={view} fields={fields} saving={saving} status={status}
      onField={(key, value) => setFields({...fields, [key]: value})} onSaveLimits={saveLimits}
      onSave={(patch, refreshFields) => void save(patch, refreshFields)} />}
  </div>;
}
