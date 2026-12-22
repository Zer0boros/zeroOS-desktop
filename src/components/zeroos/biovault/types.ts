export type Tab = "health" | "body" | "labs" | "meds" | "files" | "trends" | "changes" | "timeline";
export type Range = "1w" | "30d" | "6m" | "1y" | "3y" | "5y" | "all";
export type BodyRange = "1y" | "3y" | "5y" | "all";
export type LatestWindow = "day" | "week";
export type AddStep = "pick" | "measure-type" | "measure-form";
export type LabFilter = "all" | "out" | "none";

export type PlotPoint = { t: string; v: number; date?: string; valuePrefix?: string; workout?: string; gap?: boolean };
export type WorkoutEntry = { date: string; t: string; v: number; start: string; durationMin: number; activity: string; source: string };
export type EcgStripPoint = { seconds: number; microvolts: number };
