"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Lock, LockOpen, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type AppleImport, type LabResult, type MeasureType, type Measurement, type Medication, type Note, type TimelineItem, type VaultFile, MANUAL_MEASUREMENT_OPTIONS, authoritativeStoredMeasurements, bmiBandFill, buildTimeline, calcBmi, formatDay, formatTimestamp, labDates, labRangeText, labStatus, labStatusLabel, labTone, labsOnDate, labsOutside, latestLab, latestOf, medStatus, mergeMeasurements, namedOutside, originLabel, packDays, packUntil, previousLab, recentTimelineChanges, seriesLab, seriesOf, sortTimeline, submitAvailableManualMeasurement, useBioVault } from "@/lib/zeroos/biovault";
import { askBioVault, authoritativeWeight, useDurableBioVault, type HealthDailyPoint } from "@/lib/zeroos/bioVaultApi";
import { useZeroOS } from "@/lib/zeroos/store";
import { PageHeader } from "../primitives";
import type { AddStep, BodyRange, LabFilter, LatestWindow, PlotPoint, Range, Tab } from "./types";
import { CompactChart, LabChip, latestDate, mean, Snap, dailyMeasurementSeries, filterDateRange, horizonPoints, weightHorizonPoints } from "./shared";
import { BodyTab } from "./BodyTab";
import { ChangeDetail } from "./ChangeDetail";
import { DocumentsTab } from "./Documents";
import { HealthTab } from "./Health";
import { LabsTab } from "./Labs";
import { MedicationsTab } from "./Medications";
import { RecentChangesTab } from "./RecentChanges";
import { TimelineTab } from "./Timeline";
import { TrendsTab } from "./Trends";

export function BioVaultView() {
  const displayName = useZeroOS((s) => s.settings.displayName);
  const durable = useDurableBioVault();
  const body = durable.vault?.body ?? { heightCm: null, weightKg: null };
  const storedMeasurements = useBioVault((s) => s.measurements);
  const healthDaily = durable.health?.daily ?? [];
  const durableMeasurements = durable.vault?.measurements ?? [];
  const measurements = useMemo<Measurement[]>(() => {
    const manualWeightDates = new Set(durableMeasurements.map((measurement) => measurement.date));
    const imported: Measurement[] = [];
    for (const point of healthDaily) {
      const createdAt = Date.parse(`${point.date}T12:00:00`);
      const add = (id: string, type: Measurement["type"], value: number, unit: string, values: Record<string, number>) => {
        if (Number.isFinite(value)) imported.push({ id, type, values, unit, date: point.date, source: "apple_health", origin: "apple_health", createdAt, notes: point.sources.join(", ") });
      };
      if (point.weightKg != null && !manualWeightDates.has(point.date)) add(`ah-weight-${point.date}`, "weight", point.weightKg, "kg", { kg: point.weightKg });
      if (point.hrAvg != null) add(`ah-hr-${point.date}`, "hr", point.hrAvg, "bpm", { bpm: point.hrAvg });
      if (point.hrResting != null) add(`ah-rhr-${point.date}`, "resting_hr", point.hrResting, "bpm", { bpm: point.hrResting });
      if (point.steps != null) add(`ah-steps-${point.date}`, "steps", point.steps, "steps", { count: point.steps });
      if (point.exerciseMin != null) add(`ah-exercise-${point.date}`, "exercise", point.exerciseMin, "min", { min: point.exerciseMin });
    }
    const durableManual: Measurement[] = durableMeasurements.map((measurement) => ({ ...measurement }));
    return mergeMeasurements(authoritativeStoredMeasurements(storedMeasurements), imported, durableManual);
  }, [durable.health, durable.vault, durableMeasurements, healthDaily, storedMeasurements]);
  const medications: Medication[] = [];
  const files = useMemo<VaultFile[]>(() => (durable.vault?.documents ?? []).map(d => ({
    id: d.id,
    name: d.title,
    date: d.importedAt.slice(0, 10),
    type: "Document",
    source: "manual",
    changedAt: Date.parse(d.importedAt),
  })), [durable.vault]);
  const notes: Note[] = [];
  const labs: LabResult[] = [];
  const appleImport = useMemo<AppleImport | null>(() => {
    const item = durable.health?.import;
    if (!item) return null;
    return {
      at: Date.parse(item.importedAt), fileName: item.fileName, counts: item.counts, skipped: item.skipped,
      workouts: (durable.health?.workouts ?? []).map((workout) => {
        const d = new Date(workout.start);
        return { activity: workout.activity, date: workout.start.slice(0, 10), time: d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }), durationMin: workout.durationMin };
      }),
      sleepMinutesByDate: healthDaily.filter((point) => point.sleepHours != null).map((point) => ({ date: point.date, minutes: (point.sleepHours ?? 0) * 60 })),
    };
  }, [durable.health, healthDaily]);
  const documentRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ecgFiles = durable.health?.ecgFiles ?? [];
  const orderedEcgFiles = useMemo(() => [...ecgFiles].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.name.localeCompare(a.name)), [ecgFiles]);
  const [selectedEcgName, setSelectedEcgName] = useState<string | null>(null);
  useEffect(() => {
    if (!orderedEcgFiles.length) {
      if (selectedEcgName !== null) setSelectedEcgName(null);
    } else if (!selectedEcgName || !orderedEcgFiles.some((file) => file.name === selectedEcgName)) {
      setSelectedEcgName(orderedEcgFiles[0].name);
    }
  }, [orderedEcgFiles, selectedEcgName]);
  const selectedEcgFile = orderedEcgFiles.find((file) => file.name === selectedEcgName) ?? orderedEcgFiles[0] ?? null;

  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<Tab>("health");
  const [askOpen, setAskOpen] = useState(false);
  const [ask, setAsk] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [range, setRange] = useState<Range>("all");
  const rangeAutoRef = useRef(true);
  const [latestWindow, setLatestWindow] = useState<LatestWindow>("week");
  const [bodyRange, setBodyRange] = useState<BodyRange>("1y");
  const [addOpen, setAddOpen] = useState(false);
  const [addStep, setAddStep] = useState<AddStep>("pick");
  const [measureKind, setMeasureKind] = useState<MeasureType>("weight");
  const [form, setForm] = useState({ kg: "", date: "", time: "" });
  const [formError, setFormError] = useState("");
  const [bodyOpen, setBodyOpen] = useState(false);
  const [heightDraft, setHeightDraft] = useState("");
  const [weightDraft, setWeightDraft] = useState("");
  const [detail, setDetail] = useState<TimelineItem | null>(null);
  const [medOpen, setMedOpen] = useState<Medication | null>(null);
  const [medEvent, setMedEvent] = useState<"start" | "stop" | null>(null);
  const [labOpen, setLabOpen] = useState<LabResult | null>(null);
  const [labFilter, setLabFilter] = useState<LabFilter>("all");
  const [labPanelDate, setLabPanelDate] = useState<string | null>(null);
  const tabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const weights = seriesOf(measurements, "weight");
  const bps = seriesOf(measurements, "bp");
  const lastW = latestOf(weights, "weight");
  const currentWeight = authoritativeWeight(durable.vault);
  const currentWeightKg = currentWeight.kg ?? lastW?.values.kg ?? null;
  const currentWeightDate = durable.vault ? currentWeight.date : lastW?.date ?? null;
  const timeline = useMemo(() => {
    const items = buildTimeline(measurements, medications, files, notes, labs, appleImport);
    if (currentWeight.source === "body_profile" && currentWeightKg != null && currentWeightDate) {
      const title = `Weight ${currentWeightKg} kg`;
      const alreadyListed = items.some((item) => item.kind === "measure" && item.date === currentWeightDate && item.title === title);
      if (!alreadyListed) {
        items.push({
          id: "tl_body_profile_weight",
          date: currentWeightDate,
          kind: "measure",
          title,
          detail: "Manually entered body profile",
          source: "manual",
          origin: "entered",
          changedAt: durable.vault?.updatedAt ? Date.parse(durable.vault.updatedAt) : undefined,
          createdAt: durable.vault?.updatedAt ? Date.parse(durable.vault.updatedAt) : undefined,
        });
      }
    }
    return sortTimeline(items);
  }, [measurements, medications, files, notes, labs, appleImport, currentWeight.source, currentWeightDate, currentWeightKg, durable.vault?.updatedAt]);
  const years = useMemo(() => [...new Set(timeline.map((e) => e.date.slice(0, 4)))], [timeline]);
  const lastLabDate = latestLab(labs)?.date;
  const panelDate = labPanelDate ?? lastLabDate;
  const lastPanel = lastLabDate ? labsOnDate(labs, lastLabDate) : [];
  const lastOut = labsOutside(lastPanel);
  const viewedPanel = panelDate ? labsOnDate(labs, panelDate) : [];
  const viewedOut = labsOutside(viewedPanel);
  const panelDates = labDates(labs);
  const activeMeds = medications.filter((m) => medStatus(m) === "active");
  const scheduledMeds = medications.filter((m) => medStatus(m) === "scheduled");
  const pastMeds = medications.filter((m) => medStatus(m) === "past");
  const recentChanges = useMemo(() => recentTimelineChanges(timeline), [timeline]);
  const recentChange = recentChanges[0];
  const heightCm = body.heightCm;
  const bmi = calcBmi(currentWeightKg, heightCm);
  const fileById = (id?: string) => files.find((f) => f.id === id);
  const tabs = [
    { id: "health" as Tab, label: "Health" },
    { id: "body" as Tab, label: "Body" },
    { id: "labs" as Tab, label: "Labs" },
    { id: "meds" as Tab, label: "Medications" },
    { id: "files" as Tab, label: "Files" },
    { id: "trends" as Tab, label: "Health Trends" },
    { id: "changes" as Tab, label: "Recent Changes" },
    { id: "timeline" as Tab, label: "Timeline" },
  ];

  useEffect(() => {
    tabBtnRefs.current[tab]?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [tab]);

  useEffect(() => {
    if (!rangeAutoRef.current || !durable.health) return;
    setRange(healthDaily.length >= 2 || weights.length >= 2 ? "1y" : "all");
    rangeAutoRef.current = false;
  }, [durable.health, healthDaily.length, weights.length]);

  const chart = (list: typeof weights, key: (m: (typeof weights)[0]) => number) =>
    dailyMeasurementSeries(filterDateRange(list, range, horizonAnchor), key);

  function openProfile() {
    setHeightDraft(heightCm ? String(heightCm) : "");
    setWeightDraft(body.weightKg === null ? "" : String(body.weightKg));
    setBodyOpen(true);
  }

  function openAdd() {
    setAddStep("pick");
    setFormError("");
    setForm({ kg: "", date: new Date().toISOString().slice(0, 10), time: "" });
    setAddOpen(true);
  }

  async function saveMeasurement() {
    try {
      const saved = await submitAvailableManualMeasurement(
        measureKind,
        () => durable.saveWeight(Number(form.kg), form.date, form.time || undefined, `manual_weight_${crypto.randomUUID()}`),
        () => {
          setAddOpen(false);
          toast("Saved. Source: Manual.");
        },
      );
      if (!saved) setFormError("This measurement is not available yet.");
    }
    catch (e) { setFormError(String(e)); }
  }

  function openChange(e: TimelineItem) {
    if (e.medicationId) {
      const med = medications.find((m) => m.id === e.medicationId);
      if (med) {
        setMedEvent(e.rxEvent ?? null);
        setMedOpen(med);
        return;
      }
    }
    setDetail(e);
  }

  async function submitAsk() {
    const q = ask.trim();
    if (!q) return;
    try {
      const result = await askBioVault(q);
      setReply(result.text);
    } catch (error) {
      setReply(String(error));
    }
  }

  async function onHealthFile(file: File) {
    try {
      const result = await durable.importAppleHealth(file);
      const imported = result.import;
      toast(imported ? `Imported ${imported.recordCount.toLocaleString()} Apple Health records.` : "Apple Health import complete.");
      setTab("health");
    } catch (error) {
      toast(String(error));
    }
  }

  const outNames = namedOutside(lastOut);
  const importedDate = appleImport && Number.isFinite(appleImport.at) ? new Date(appleImport.at).toISOString().slice(0, 10) : null;
  const workoutEntries = useMemo(() => (durable.health?.workouts ?? [])
    .map((workout) => ({ ...workout, date: workout.start.slice(0, 10), t: workout.start.slice(0, 10), v: 1 }))
    .filter((workout) => /^\d{4}-\d{2}-\d{2}$/u.test(workout.date)), [durable.health?.workouts]);
  const latestDisplayDate = latestDate([
    ...healthDaily.map((point) => point.date),
    ...measurements.map((measurement) => measurement.date),
    ...workoutEntries.map((workout) => workout.date),
    importedDate,
  ]);
  const horizonAnchor = latestDate([
    ...healthDaily.map((point) => point.date),
    ...measurements.map((measurement) => measurement.date),
    ...workoutEntries.map((workout) => workout.date),
  ]) ?? importedDate;
  const bodyWeightChart = dailyMeasurementSeries(filterDateRange(weights, bodyRange, horizonAnchor), (measurement) => measurement.values.kg);
  const bmiHist = heightCm
    ? bodyWeightChart.map((point) => ({ ...point, v: Number(calcBmi(point.v, heightCm)?.toFixed(1)) }))
    : [];
  const latestFileDate = latestDate(healthDaily.map((point) => point.date)) ?? importedDate;
  const latestWindowStart = latestFileDate ? new Date(`${latestFileDate}T12:00:00`) : null;
  if (latestWindowStart && latestWindow === "week") latestWindowStart.setDate(latestWindowStart.getDate() - 6);
  const latestWindowPoints = latestWindowStart
    ? healthDaily.filter((point) => {
        const date = new Date(`${point.date}T12:00:00`);
        const end = latestFileDate ? new Date(`${latestFileDate}T23:59:59`) : null;
        return !Number.isNaN(date.getTime()) && !!end && date >= latestWindowStart && date <= end;
      })
    : [];
  const latestSleepValues = latestWindowPoints.map((point) => point.sleepHours).filter((value): value is number => value != null && Number.isFinite(value));
  const latestStepValues = latestWindowPoints.map((point) => point.steps).filter((value): value is number => value != null && Number.isFinite(value));
  const latestHeartPoints = latestWindowPoints.filter((point) => point.hrAvg != null || point.hrMin != null || point.hrMax != null);
  const latestHeartAverageValues = latestHeartPoints.map((point) => point.hrAvg ?? point.hrMax ?? point.hrMin!).filter((value): value is number => Number.isFinite(value));
  const latestHeartRangeValues = latestHeartPoints.flatMap((point) => [point.hrMin ?? point.hrAvg ?? point.hrMax, point.hrMax ?? point.hrAvg ?? point.hrMin]).filter((value): value is number => value != null && Number.isFinite(value));
  const latestHeartAverage = mean(latestHeartAverageValues);
  const latestHeartMin = latestHeartRangeValues.length ? Math.min(...latestHeartRangeValues) : null;
  const latestHeartMax = latestHeartRangeValues.length ? Math.max(...latestHeartRangeValues) : null;
  const latestSleepAverage = mean(latestSleepValues);
  const latestStepsAverage = mean(latestStepValues);
  const latestSleepSeries = latestWindowPoints
    .filter((point) => point.sleepHours != null && Number.isFinite(point.sleepHours))
    .map((point) => ({ date: point.date, t: point.date, v: Number(point.sleepHours!.toFixed(1)) }));
  const latestStepsSeries = latestWindowPoints
    .filter((point) => point.steps != null && Number.isFinite(point.steps))
    .map((point) => ({ date: point.date, t: point.date, v: Number(point.steps!.toFixed(0)) }));
  const workoutSummaryByDate = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const workout of workoutEntries) {
      const values = grouped.get(workout.date) ?? [];
      values.push(`${workout.activity} ${Math.round(workout.durationMin)} min`);
      grouped.set(workout.date, values);
    }
    return new Map([...grouped.entries()].map(([date, values]) => [date, values.join(" · ")]));
  }, [workoutEntries]);
  const heartSeries = (selectedRange: Range = range): PlotPoint[] => filterDateRange(healthDaily, selectedRange, horizonAnchor)
    .filter((point) => point.hrMax != null || point.hrAvg != null)
    .map((point) => ({
      date: point.date,
      t: point.date,
      v: Number((point.hrAvg ?? point.hrMax!).toFixed(0)),
      valuePrefix: point.hrAvg != null ? "avg" : "max",
      ...(workoutSummaryByDate.get(point.date) ? { workout: workoutSummaryByDate.get(point.date) } : {}),
    }));
  const latestHeartSeries = latestWindowPoints
    .filter((point) => point.hrMax != null || point.hrAvg != null)
    .map((point) => ({
      date: point.date,
      t: point.date,
      v: Number((point.hrAvg ?? point.hrMax!).toFixed(0)),
      valuePrefix: point.hrAvg != null ? "avg" : "max",
      ...(workoutSummaryByDate.get(point.date) ? { workout: workoutSummaryByDate.get(point.date) } : {}),
    }));
  const healthSeries = (field: keyof HealthDailyPoint, decimals = 1, selectedRange: Range = range) => filterDateRange(healthDaily, selectedRange, horizonAnchor)
    .filter((point) => typeof point[field] === "number" && Number.isFinite(point[field] as number))
    .map((point) => ({ date: point.date, t: point.date, v: Number((point[field] as number).toFixed(decimals)) }));
  const workoutWeekDays = useMemo(() => {
    const buckets = new Map<string, number>();
    for (const workout of workoutEntries) {
      const date = new Date(`${workout.date}T12:00:00`);
      const weekday = date.getDay() || 7;
      date.setDate(date.getDate() - weekday + 1);
      const key = date.toISOString().slice(0, 10);
      buckets.set(key, (buckets.get(key) ?? 0) + 1);
    }
    return [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, t: date, v: value }));
  }, [workoutEntries]);
  const energySeries = healthDaily
    .filter((point) => point.basalKcal != null || point.activeKcal != null)
    .map((point) => ({
      date: point.date,
      t: point.date,
      v: Number(((point.basalKcal ?? 0) + (point.activeKcal ?? 0)).toFixed(0)),
    }));
  const allSleepDays = healthDaily.filter((point) => point.sleepHours != null).map((point) => ({ date: point.date, v: point.sleepHours ?? 0 }));
  const sleepRecentMean = mean(allSleepDays.slice(-7).map((point) => point.v));
  const sleepPriorMean = mean(allSleepDays.slice(-14, -7).map((point) => point.v));
  const horizonSleep = horizonPoints(healthSeries("sleepHours", 1, range), range);
  const horizonSleepDaily = healthSeries("sleepHours", 1, range);
  const horizonSleepAverage = mean(horizonSleepDaily.map((point) => point.v));
  const horizonSteps = horizonPoints(healthSeries("steps", 0, range), range);
  const horizonHeart = horizonPoints(heartSeries(), range);
  const horizonWeight = weightHorizonPoints(chart(weights, (m) => m.values.kg));
  const horizonEnergy = horizonPoints(filterDateRange(energySeries, range, horizonAnchor), range);
  const horizonWorkouts = horizonPoints(filterDateRange(workoutWeekDays, range, horizonAnchor), range, "sum");
  const horizonWorkoutSessions = filterDateRange(workoutEntries, range, horizonAnchor);
  const horizonSpO2 = horizonPoints(healthSeries("spo2Avg", 1, range), range);
  const horizonStand = horizonPoints(healthSeries("standMinutes", 0, range), range);
  const horizonPulse = horizonPoints(healthSeries("hrAvg", 0, range), range);
  const horizonWalkingHr = horizonPoints(healthSeries("walkingHrAvg", 1, range), range);
  const horizonHrv = horizonPoints(healthSeries("hrvAvg", 1, range), range);
  const horizonRespiratory = horizonPoints(healthSeries("respiratoryAvg", 1, range), range);
  const horizonWalkTest = horizonPoints(healthSeries("sixMinuteWalkM", 0, range), range);
  const horizonBp = horizonPoints(chart(bps, (m) => m.values.sys), range);
  const heartWorkoutMarks = horizonHeart.filter((point) => !!point.workout);

  if (!open) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-6">
        <div className="w-full max-w-md text-center">
          <Lock className="mx-auto size-8 text-subtle" />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">BioVault</h1>
          <p className="mt-2 text-sm text-muted">
            {measurements.length} measurements for {displayName}. Locked. Chat cannot see this.
          </p>
          <Button className="mt-6" onClick={() => setOpen(true)}>
            <LockOpen className="size-4" />
            Unlock vault
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <input ref={documentRef} type="file" className="hidden" onChange={async e => {
        const file = e.target.files?.[0]; e.target.value = "";
        if (!file) return;
        try { await durable.importDocument(file); toast("Document copied into BioVault."); }
        catch (error) { toast(String(error)); }
      }} />
      {durable.error ? <p role="alert" className="mb-3 text-sm text-red-400">{durable.error} <Button variant="ghost" onClick={() => void durable.hydrate()}>Retry</Button></p> : null}
      <p className="mb-3 text-xs text-muted">{durable.vault ? "Body profile, Apple Health series, and Files are stored on this Mac. Medications and Labs remain empty until a durable service exists." : "Loading BioVault from this Mac…"}</p>

      <input
        ref={fileRef}
        type="file"
        accept=".xml,text/xml,application/xml,.zip"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void onHealthFile(f);
          e.target.value = "";
        }}
      />
      <PageHeader
        kicker="Protected health"
        title="BioVault"
        hint="Evidence stays with the file. Observed trends are not diagnoses."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => { setOpen(false); setReply(null); }}>
              <Lock className="size-3.5" />
              Lock
            </Button>
            <Button size="sm" onClick={openAdd}>
              <Plus className="size-3.5" />
              Add record
            </Button>
          </div>
        }
      />

      <div className="grid gap-2 border-b border-border pb-5 sm:grid-cols-2 xl:grid-cols-3">
        <Snap label="Current medications" onClick={() => setTab("meds")}>
          <p className="mt-2 text-lg font-semibold tabular-nums">{activeMeds.length ? `${activeMeds.length} active` : "—"}</p>
          <p className="text-sm text-muted">{activeMeds.length ? "View medications" : "No records"}</p>
        </Snap>
        <Snap label="Body" onClick={() => setTab("body")}>
          {bmi != null ? (
            <p className="mt-2 text-lg font-semibold tabular-nums" style={{ color: bmiBandFill(bmi) }}>
              BMI {bmi.toFixed(1)}
            </p>
          ) : (
            <p className="mt-2 text-lg font-semibold">—</p>
          )}
          <p className="text-sm text-muted">
            {currentWeightKg != null ? `${currentWeightKg} kg` : "—"}
            {heightCm ? ` · ${heightCm} cm` : ""}
          </p>
          <span
            role="link"
            tabIndex={0}
            aria-label="Edit body profile"
            className="mt-2 inline-flex items-center gap-1 text-xs text-accent hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              openProfile();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                openProfile();
              }
            }}
          >
            <Pencil className="size-3" />
            Edit profile
          </span>
        </Snap>
        <Snap label="Health series" onClick={() => setTab("health")}>
          <p className="mt-2 text-lg font-semibold tabular-nums">{latestDisplayDate ? formatDay(latestDisplayDate) : "—"}</p>
          <p className="text-sm text-muted">{latestDisplayDate ? "Latest recorded series" : "No series recorded"}</p>
        </Snap>
        <Snap label="Latest labs" onClick={() => { setLabPanelDate(null); setTab("labs"); }}>
          {lastPanel.length ? (
            <>
              <p className={cn("mt-2 text-lg font-semibold tabular-nums", lastOut.length ? "text-fail" : "text-ready")}>
                {lastOut.length} of {lastPanel.length} outside reported range
              </p>
              {lastLabDate ? <p className="text-sm text-muted">{formatDay(lastLabDate)}</p> : null}
              {lastOut.length ? (
                <p className="mt-1 text-xs text-fail">
                  {outNames.names}
                  {outNames.more ? " and more — open Labs" : ""}
                </p>
              ) : (
                <p className="mt-1 text-xs text-ready">All results sit in the range printed on that report</p>
              )}
            </>
          ) : (
            <>
              <p className="mt-2 text-lg font-semibold">—</p>
              <p className="text-sm text-muted">No labs yet</p>
            </>
          )}
        </Snap>
        <Snap
          label="Recent Changes"
          onClick={() => {
            if (recentChange) openChange(recentChange);
            else setTab("changes");
          }}
        >
          {recentChange ? (
            <>
              <p className="mt-2 text-lg font-semibold">{recentChange.title}</p>
              <p className="text-sm text-muted">
                {formatTimestamp(recentChange.changedAt) ?? "Change time unavailable"}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted">No changes yet</p>
          )}
        </Snap>
      </div>

      <div className="mt-5">
        {!askOpen ? (
          <button
            type="button"
            onClick={() => setAskOpen(true)}
            className="zero-action-row flex h-11 w-full items-center rounded-full bg-elevated px-4 text-left text-sm text-subtle shadow-[var(--shadow-border)]"
          >
            <span className="min-w-0 truncate">Ask this vault about medications, measurements, reports…</span>
          </button>
        ) : (
          <div className="rounded-xl bg-elevated px-4 py-3 shadow-[var(--shadow-border)]">
            <p className="text-sm font-medium">Ask this vault</p>
            <p className="text-xs text-muted">Answers cite records. Not medical advice.</p>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <Input
                autoFocus
                value={ask}
                onChange={(e) => setAsk(e.target.value)}
                placeholder="What does this vault record?"
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitAsk();
                }}
              />
              <Button onClick={submitAsk}>Ask</Button>
            </div>
            {reply ? <p className="mt-3 text-sm leading-relaxed">{reply}</p> : null}
          </div>
        )}
      </div>

      <div className="-mx-4 mt-6 flex gap-0.5 overflow-x-auto overscroll-x-contain border-b border-border px-4 sm:mx-0 sm:gap-1 sm:px-0">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            ref={(el) => {
              tabBtnRefs.current[t.id] = el;
            }}
            aria-pressed={tab === t.id}
            data-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "zero-action-row -mb-px min-h-11 shrink-0 border-b-2 px-3 py-2.5 text-sm whitespace-nowrap",
              tab === t.id ? "border-fg font-medium text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "timeline" ? <TimelineTab years={years} timeline={timeline} onOpen={openChange} /> : null}

      {tab === "changes" ? <RecentChangesTab recentChanges={recentChanges} onOpen={openChange} /> : null}

      {tab === "health" ? <HealthTab latestDisplayDate={latestDisplayDate} latestWindow={latestWindow} setLatestWindow={setLatestWindow} latestSleepAverage={latestSleepAverage} latestSleepValues={latestSleepValues} latestSleepSeries={latestSleepSeries} latestStepsAverage={latestStepsAverage} latestStepValues={latestStepValues} latestStepsSeries={latestStepsSeries} latestHeartAverage={latestHeartAverage} latestHeartMin={latestHeartMin} latestHeartMax={latestHeartMax} latestHeartPoints={latestHeartPoints} latestHeartSeries={latestHeartSeries} appleImport={appleImport} fileRef={fileRef} ecgCount={durable.health?.ecgFiles.length ?? 0} /> : null}

      {tab === "body" ? <BodyTab bmi={bmi} currentWeightKg={currentWeightKg} currentWeightDate={currentWeightDate} heightCm={heightCm} openProfile={openProfile} bodyRange={bodyRange} setBodyRange={setBodyRange} bodyWeightChart={bodyWeightChart} bmiHist={bmiHist} /> : null}

      {tab === "labs" ? <LabsTab panelDate={panelDate} fileById={fileById} viewedPanel={viewedPanel} viewedOut={viewedOut} labFilter={labFilter} setLabFilter={setLabFilter} panelDates={panelDates} setLabPanelDate={(value) => setLabPanelDate(value)} labs={labs} setLabOpen={setLabOpen} /> : null}

      {tab === "meds" ? <MedicationsTab activeMeds={activeMeds} scheduledMeds={scheduledMeds} pastMeds={pastMeds} setMedOpen={setMedOpen} setMedEvent={setMedEvent} /> : null}

      {tab === "files" ? <DocumentsTab durableVault={Boolean(durable.vault)} busy={durable.busy} documentRef={documentRef} fileRef={fileRef} files={files} ecgFiles={durable.health?.ecgFiles ?? []} /> : null}

      {tab === "trends" ? <TrendsTab range={range} setRange={setRange} rangeAutoRef={rangeAutoRef} horizonSleep={horizonSleep} horizonSleepAverage={horizonSleepAverage} sleepRecentMean={sleepRecentMean} sleepPriorMean={sleepPriorMean} horizonSteps={horizonSteps} horizonHeart={horizonHeart} horizonWeight={horizonWeight} horizonEnergy={horizonEnergy} horizonWorkouts={horizonWorkouts} horizonWorkoutSessions={horizonWorkoutSessions} horizonSpO2={horizonSpO2} horizonStand={horizonStand} horizonRespiratory={horizonRespiratory} horizonWalkTest={horizonWalkTest} horizonBp={horizonBp} horizonPulse={horizonPulse} horizonWalkingHr={horizonWalkingHr} horizonHrv={horizonHrv} heartWorkoutMarks={heartWorkoutMarks} ecgFiles={durable.health?.ecgFiles ?? []} orderedEcgFiles={orderedEcgFiles} selectedEcgFile={selectedEcgFile} setSelectedEcgName={setSelectedEcgName} /> : null}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          {addStep === "pick" ? (
            <>
              <DialogTitle>Add health record</DialogTitle>
              <DialogDescription>Measurement is ready now.</DialogDescription>
              <div className="mt-4 grid gap-2">
                <Button variant="secondary" className="justify-start" onClick={() => setAddStep("measure-type")}>Measurement</Button>
                <Button variant="ghost" className="justify-start" disabled>Medication · later</Button>
                <Button variant="ghost" className="justify-start" disabled>Document · later</Button>
                <Button variant="ghost" className="justify-start" disabled>Note · later</Button>
              </div>
            </>
          ) : addStep === "measure-type" ? (
            <>
              <DialogTitle>Add measurement</DialogTitle>
              <DialogDescription>Source will be Manual.</DialogDescription>
              <div className="mt-4 grid grid-cols-2 gap-2">
                {MANUAL_MEASUREMENT_OPTIONS.map(({ id, label, available }) => (
                  <Button
                    key={id}
                    variant={available ? "secondary" : "ghost"}
                    disabled={!available}
                    className="justify-start"
                    onClick={() => {
                      if (available) {
                        setMeasureKind(id);
                        setAddStep("measure-form");
                      }
                    }}
                  >
                    {label}
                    {!available ? " · later" : ""}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <>
              <DialogTitle>{MANUAL_MEASUREMENT_OPTIONS.find((option) => option.id === measureKind)?.label ?? "Measurement"}</DialogTitle>
              <DialogDescription>{measureKind === "weight" ? "Manual · saved on this Mac." : "Manual entry is not available yet."}</DialogDescription>
              <div className="mt-4 space-y-3">
                {measureKind === "weight" ? (
                  <label className="block text-sm">Weight (kg)<Input className="mt-1" inputMode="decimal" value={form.kg} onChange={(e) => setForm({ ...form, kg: e.target.value })} /></label>
                ) : (
                  <p className="text-sm text-muted">Choose Weight, the currently supported durable measurement.</p>
                )}
                <label className="block text-sm">Date<Input className="mt-1" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
                <label className="block text-sm">Time (optional)<Input className="mt-1" type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} /></label>
                {formError ? <p className="text-sm text-fail">{formError}</p> : null}
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="ghost" onClick={() => setAddOpen(false)}>Cancel</Button>
                  <Button disabled={durable.busy || !durable.vault || measureKind !== "weight"} onClick={saveMeasurement}>Save measurement</Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={bodyOpen} onOpenChange={setBodyOpen}>
        <DialogContent>
          <DialogTitle>Body profile</DialogTitle>
          <DialogDescription>Height and weight are saved on this Mac. BMI is calculated in kg/m².</DialogDescription>
          <div className="mt-4 space-y-3">
            <label className="block text-sm">Height (cm)<Input className="mt-1" inputMode="decimal" value={heightDraft} onChange={(e) => setHeightDraft(e.target.value.replace(/[^\d.]/g, ""))} /></label>
            <label className="block text-sm">Weight (kg)<Input className="mt-1" inputMode="decimal" value={weightDraft} onChange={e => setWeightDraft(e.target.value.replace(/[^\d.]/g, ""))} /></label>
            <p className="text-sm text-muted">
              {bmi != null ? `BMI ${bmi.toFixed(1)} kg/m² from ${currentWeightKg ?? "—"} kg · ${heightCm ?? "—"} cm. Calculated, not a category.` : "BMI appears after height and a weight exist."}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setBodyOpen(false)}>Cancel</Button>
              <Button
                disabled={!durable.vault || durable.busy}
                onClick={async () => {
                  try {
                    await durable.saveBody({ heightCm: heightDraft.trim() ? Number(heightDraft) : null, weightKg: weightDraft.trim() ? Number(weightDraft) : null });
                    setBodyOpen(false); toast("Body profile saved on this Mac.");
                  } catch (error) { toast(String(error)); }
                }}
              >
                Save
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!detail} onOpenChange={() => setDetail(null)}>
        <DialogContent>
          {detail ? (
            <ChangeDetail
              item={detail}
              measurements={measurements}
              labs={labs}
              files={files}
              appleImport={appleImport}
              heightCm={heightCm}
              onOpenLabs={(date) => {
                setDetail(null);
                setLabPanelDate(date);
                setTab("labs");
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={!!labOpen} onOpenChange={() => setLabOpen(null)}>
        <DialogContent>
          {labOpen ? (
            <>
              <DialogTitle className={labTone(labStatus(labOpen))}>
                {labOpen.analyte} {labOpen.value} {labOpen.unit}
              </DialogTitle>
              <DialogDescription>{formatDay(labOpen.date)}</DialogDescription>
              <div className="mt-4 space-y-2 text-sm">
                <LabChip status={labStatus(labOpen)} />
                <p><span className="text-muted">Reported range · </span>{labRangeText(labOpen)}</p>
                {(() => {
                  const prev = previousLab(labs, labOpen.analyte, labOpen.date);
                  if (!prev) return null;
                  const prevSt = labStatus(prev);
                  const st = labStatus(labOpen);
                  const into = (prevSt === "high" || prevSt === "low") && st === "in";
                  return (
                    <p>
                      <span className="text-muted">Previous on file · </span>
                      {prev.value} {prev.unit} ({formatDay(prev.date)}, {labStatusLabel(prevSt)})
                      {into ? ". This result sits in the range printed on this report." : ""}
                    </p>
                  );
                })()}
                <p><span className="text-muted">Origin · </span>{originLabel(labOpen.origin)}</p>
                <CompactChart
                  data={seriesLab(labs, labOpen.analyte).map((l) => ({ t: formatDay(l.date).replace(/\s+\d{4}$/u, ""), v: l.value }))}
                  y={labOpen.analyte}
                  color={labStatus(labOpen) === "in" ? "var(--color-ready)" : labStatus(labOpen) === "unknown" ? "var(--color-muted)" : "var(--color-fail)"}
                  unit={labOpen.unit}
                  refHi={labOpen.refHigh}
                  refLo={labOpen.refLow}
                />
                <p className="text-muted">
                  Status is compared only to the interval printed on this report. Not a diagnosis. Not “good” or “bad.”
                </p>
                <Button variant="outline" size="sm" className="mt-2" onClick={() => toast(`Would open ${fileById(labOpen.sourceFileId)?.name} on this Mac.`)}>
                  Open source document
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!medOpen}
        onOpenChange={() => {
          setMedOpen(null);
          setMedEvent(null);
        }}
      >
        <DialogContent>
          {medOpen ? (
            <>
              <DialogTitle>{medOpen.name}</DialogTitle>
              <DialogDescription>
                {medOpen.dose} · {medOpen.frequency}
              </DialogDescription>
              <div className="mt-4 space-y-2 text-sm">
                <p><span className="text-muted">Status · </span>{medStatus(medOpen) === "active" ? "Active" : medStatus(medOpen) === "scheduled" ? "Scheduled" : "Inactive"}</p>
                <p><span className="text-muted">Started · </span>{formatDay(medOpen.start)}</p>
                {medOpen.end ? <p><span className="text-muted">Ended · </span>{formatDay(medOpen.end)}</p> : null}
                <p>
                  <span className="text-muted">Schedule · </span>
                  {medOpen.times.length ? medOpen.times.join(" · ") : "Schedule not recorded"}
                </p>
                {medOpen.instructions ? <p><span className="text-muted">Instructions · </span>{medOpen.instructions}</p> : null}

                <div className="mt-4 rounded-lg bg-elevated p-3">
                  <p className="text-[11px] font-medium tracking-[0.16em] text-subtle uppercase">On file</p>
                  {medOpen.sourceFileId && fileById(medOpen.sourceFileId) ? (
                    <p className="mt-2">
                      <span className="text-muted">Document · </span>
                      {fileById(medOpen.sourceFileId)!.name} · added {formatDay(fileById(medOpen.sourceFileId)!.date)}
                    </p>
                  ) : (
                    <p className="mt-2 text-muted">No source document on file.</p>
                  )}
                  <p className="mt-2">
                    <span className="text-muted">Course · </span>
                    {medOpen.course === "end_date" && medOpen.end
                      ? `Stop date on the source: ${formatDay(medOpen.end)}`
                      : medOpen.course === "until_finished"
                        ? "Take until finished — as written on the source"
                        : medOpen.course === "until_review"
                          ? `Until review${medOpen.reviewDate ? ` · ${formatDay(medOpen.reviewDate)}` : ""}`
                          : medOpen.course === "ongoing"
                            ? "Ongoing — no stop date on the source"
                            : "No stop date on the source"}
                  </p>
                  {medOpen.reviewDate && medOpen.course !== "until_review" ? (
                    <p className="mt-2"><span className="text-muted">Review on script · </span>{formatDay(medOpen.reviewDate)}</p>
                  ) : null}
                  {medOpen.quantity ? (
                    <p className="mt-2">
                      <span className="text-muted">Quantity · </span>
                      {medOpen.quantity}
                      {medOpen.dosesPerDay && packDays(medOpen) != null ? ` · about ${packDays(medOpen)} days if taken as printed` : ""}
                    </p>
                  ) : (
                    <p className="mt-2"><span className="text-muted">Quantity · </span>Not printed on the source on file</p>
                  )}
                  {packUntil(medOpen) ? (
                    <p className="mt-2">
                      <span className="text-muted">If taken as printed · </span>
                      that pack from {formatDay(medOpen.lastDispensed ?? medOpen.start)} would last until about {formatDay(packUntil(medOpen)!)}.
                      {medOpen.refillsOnFile ? ` ${medOpen.refillsOnFile} refill(s) on file.` : " No refill on file."}
                      {" "}The vault cannot see tablets at home.
                    </p>
                  ) : null}
                  {medEvent === "stop" || medStatus(medOpen) === "past" ? (
                    <p className="mt-2 text-muted">
                      {medOpen.stopKind === "document_stop"
                        ? "Prescription or letter indicates stop."
                        : medOpen.end
                          ? `Recorded with an end date of ${formatDay(medOpen.end)}.`
                          : "This medication is not active. No further reason is stored."}
                    </p>
                  ) : null}
                  <p className="mt-3 text-xs text-subtle">
                    A stop is recorded only if a prescription, letter, or note says so. An empty box is not a stop in this vault, and this is not a reminder to buy more.
                  </p>
                </div>

                {medOpen.sourceFileId ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    onClick={() => toast(`Would open ${fileById(medOpen.sourceFileId)?.name} on this Mac.`)}
                  >
                    Open source document
                  </Button>
                ) : (
                  <p className="text-xs text-subtle">No source document on file.</p>
                )}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
