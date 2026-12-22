#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {constants, writeSync} from "node:fs";

import {
  qualifyRestoredRoot,
  writeQualificationReceipt,
  type RecoveryPointMetadata,
} from "../server/restoreQualification.js";

function argumentsMap(args: string[]): Map<string, string> {
  if (args.length % 2 !== 0) throw new Error("Qualification arguments are incomplete.");
  const result = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key.startsWith("--") || !value || result.has(key)) throw new Error("Qualification arguments are invalid.");
    result.set(key, value);
  }
  return result;
}

function required(args: Map<string, string>, name: string): string {
  const value = args.get(name);
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

async function recoveryPoint(file: string): Promise<{metadata:RecoveryPointMetadata;manifestBytes:string}> {
  const raw = await fs.readFile(file);
  const values = new Map<string, string>();
  const parse = (rows: string[]) => {
    values.clear();
    for (const line of rows) {
      const separator = line.indexOf("=");
      if (separator > 0) values.set(line.slice(0, separator), line.slice(separator + 1));
    }
  };
  const legacyText = raw.toString("utf8");
  let lines = legacyText.split(/\r?\n/);
  parse(lines);
  // Exactly Python str.splitlines(), including CRLF as one boundary. Use this
  // before closure checks so control separators cannot hide entries in values.
  const boundaries = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;
  const configuration = values.get("backupSchemaVersion") === "4"
    || legacyText.split(boundaries).includes("backupSchemaVersion=4");
  // Legacy decoding/parsing is unchanged. Schema4 uses strict UTF-8 and retains
  // a BOM so the exact header check refuses it, matching Python decode('utf-8').
  if (configuration) {
    if (raw.byteLength > 16 * 1024 * 1024) throw new Error("Invalid configuration-only recovery point.");
    try { lines = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(raw).split(boundaries); }
    catch { throw new Error("Invalid configuration-only recovery point."); }
    if (lines.at(-1) === "") lines.pop();
    parse(lines);
    const expected = new Set(["backupSchemaVersion", "scope", "createdAt", "dataRoot", "captureMode", "includedRuntime", "runtimeExcludedByDefault", "modelsExcluded", "sourceCheckoutExcluded", "lifecycleMarkerExcluded", "excludedPaths", "includedConfiguration", "contentLayoutVersion"]);
    const seen = new Set<string>();
    let invalid = lines[0] !== "zeroOS data backup" || values.get("backupSchemaVersion") !== "4";
    for (const line of lines.slice(1)) {
      const separator = line.indexOf("="), key = line.slice(0, separator);
      if (separator <= 0 || !expected.has(key) || seen.has(key)) invalid = true;
      seen.add(key);
    }
    if (invalid || seen.size !== expected.size || values.get("sourceCheckoutExcluded") !== "1"
      || values.get("includedConfiguration") !== "1" || values.get("includedRuntime") !== "0"
      || !["1", "2"].includes(values.get("contentLayoutVersion") ?? "")) {
      throw new Error("Invalid configuration-only recovery point.");
    }
  }
  const createdAt = values.get("createdAt") ?? "";
  if (!["2","3","4"].includes(values.get("backupSchemaVersion") ?? "") || values.get("scope") !== "ZeroOS" || !Number.isFinite(Date.parse(createdAt))) {
    throw new Error("Backup recovery-point metadata is invalid.");
  }
  const flag = (name: string): boolean => {
    const value = values.get(name);
    if (value !== "0" && value !== "1") throw new Error(`Backup recovery-point flag is invalid: ${name}.`);
    return value === "1";
  };
  const manifest=await fs.open(path.join(path.dirname(file),'MANIFEST.sha256'),constants.O_RDONLY|constants.O_NOFOLLOW);
  let manifestSha256:string,manifestBytes:string;
  try{const stat=await manifest.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>16*1024*1024)throw Error('Invalid backup manifest.');manifestBytes=await manifest.readFile('utf8');manifestSha256=createHash('sha256').update(manifestBytes).digest('hex');}finally{await manifest.close();}
  if(!configuration&&(values.has('includedConfiguration')||values.has('contentLayoutVersion')))throw Error('Forward configuration metadata requires schema4.');
  const result = {manifestSha256,
    ...(configuration?{includedConfiguration:true,contentLayoutVersion:Number(values.get('contentLayoutVersion'))}:{}),
    backupSchemaVersion: values.get("backupSchemaVersion")!,
    createdAt,
    includedRuntime: flag("includedRuntime"),
    runtimeExcludedByDefault: flag("runtimeExcludedByDefault"),
    modelsExcluded: flag("modelsExcluded"),
    lifecycleMarkerExcluded: flag("lifecycleMarkerExcluded"),
  };
  if (!result.runtimeExcludedByDefault || !result.modelsExcluded || !result.lifecycleMarkerExcluded) {
    throw new Error("Backup recovery-point exclusions are invalid.");
  }
  return {metadata:result,manifestBytes};
}

function printLine(key: string, value: string): void {
  process.stdout.write(`${key}=${value.replaceAll(/[\r\n|]/g, " ")}\n`);
}

try {
  const args = argumentsMap(process.argv.slice(2));
  const temporaryPath = path.resolve(required(args, "--temporary-path"));
  const root = path.resolve(required(args, "--root"));
  const backupInfo = path.resolve(required(args, "--backup-info"));
  const receipt = path.resolve(required(args, "--receipt"));
  const recovery=await recoveryPoint(backupInfo);
  const result = await qualifyRestoredRoot({
    root,
    temporaryPath,
    backupName: required(args, "--backup-name"),
    recoveryPoint: recovery.metadata,manifestBytes:recovery.manifestBytes,
  });
  const reserved = args.get("--custody-fd") === "8";
  const identity = await writeQualificationReceipt(receipt, result, reserved);
  if (reserved) writeSync(8, "\n" + identity);
  printLine("qualification_overall", result.overall);
  if (result.overall === "FAIL") {
    printLine("qualification_failures", result.services.filter((service) => service.status === "FAIL").map((service) => `${service.service}: ${service.message}`).join("; "));
  }
  printLine("qualification_receipt", receipt);
  for (const service of result.services) printLine("qualification_service", `${service.service}|${service.status}|${service.message}`);
  if (result.overall === "FAIL") process.exitCode = 1;
} catch (error) {
  process.stderr.write(`qualify-zeroos-restore: ${error instanceof Error ? error.message : "qualification failed"}\n`);
  process.exitCode = 1;
}
