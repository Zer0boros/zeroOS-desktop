import { qualificationConfigurationDirectory } from './qualification.js';
import fs from "node:fs/promises";
import path from "node:path";
import { sanitizeAuditMessage } from "./auditMessage.js";

export type SystemLogLevel = "INFO" | "WARN" | "ERROR";

export type SystemLogEntry = {
  id: string;
  at: string;
  source: string;
  level: SystemLogLevel;
  message: string;
};

export function systemLogLevel(message: string): SystemLogLevel {
  if (/\b(?:error|failed|failure|denied|invalid)\b/i.test(message)) return "ERROR";
  if (/\b(?:warn|warning|abnormal|dirty|wait(?:ing)?)\b/i.test(message)) return "WARN";
  return "INFO";
}

async function readRecoveryLog(stateDir: string): Promise<SystemLogEntry[]> {
  let raw = "";
  try {
    raw = await fs.readFile(path.join(stateDir, "recovery.log"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  return raw
    .split("\n")
    .map((line, index) => {
      const trimmed = line.trim();
      if (!trimmed) return null;
      const match = trimmed.match(/^(\S+)\s+(.*)$/);
      const at = match?.[1] ?? "unknown";
      const message = sanitizeAuditMessage(match?.[2] ?? trimmed);
      return {
        id: `recovery-${index}-${at}`,
        at,
        source: "SUPERVISOR",
        level: systemLogLevel(message),
        message,
      } satisfies SystemLogEntry;
    })
    .filter((entry): entry is SystemLogEntry => entry !== null)
    .slice(-500)
    .reverse();
}

export function createSystemLogs(resolveStateDir: () => Promise<string>) {
  return {
    async list(limit = 200): Promise<SystemLogEntry[]> {
      const stateDir = await resolveStateDir();
      const entries = await readRecoveryLog(stateDir);
      return entries.slice(0, Math.max(1, Math.min(500, Math.floor(limit))));
    },
  };
}

export const systemLogs = createSystemLogs(async () => qualificationConfigurationDirectory());
