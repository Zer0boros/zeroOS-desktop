/** Read-only self-fix handoff. This module owns no production cutover or signer. */
import { createHash } from "node:crypto";
import fs, {constants as fileFlags} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { matchesMaintenanceFixtureRoot, requireMaintenanceFixtureRoot } from "../scripts/installer-fixture-scope.mjs";

const MAX_RECEIPT_BYTES = 64 * 1024;
const eligibleChecks = ["focused", "typecheck", "review"] as const;
const reviewFields = ["id", "releaseID", "releaseCommit", "releaseTree", "productInventorySha256",
  "candidateBase", "candidateTree", "commit", "bundleSha", "reviewSha256"] as const;
type QualifiedReview = Readonly<Record<typeof reviewFields[number], string>>;
type Operation = "apply" | "rollback";
type TestEvidence = {
  schema: 1;
  candidateCommit: string;
  candidateTree: string;
  reviewSha256: string;
  checks: {name: typeof eligibleChecks[number]; status: "passed"}[];
};
type QualificationEvidence = {
  schema: 1;
  scope: "disposable";
  review: QualifiedReview;
  testsSha256: string;
  fromPackageSha256: string;
  toPackageSha256: string;
};

const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const digest = (value: unknown): value is string => typeof value === "string" && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const oid = (value: unknown): value is string => typeof value === "string" && value.length === 40 && /^[a-f0-9]{40}$/.test(value);
const refusal = () => new Error("The reviewed source, test results and checked release packages must agree.");

function object(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) ||
      Object.keys(value).length !== fields.length || !fields.every(field => Object.hasOwn(value, field))) throw refusal();
  return value as Record<string, unknown>;
}

function decode(bytes: Buffer) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_RECEIPT_BYTES) throw refusal();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  try {
    const value = JSON.parse(text);
    if (text !== JSON.stringify(value) && text !== JSON.stringify(value, null, 2) + "\n") throw refusal();
    return value;
  } catch { throw refusal(); }
}

function validateReview(value: unknown): QualifiedReview {
  const review = object(value, reviewFields);
  if (typeof review.id !== "string" || !/^fix-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(review.id) || review.id.length !== 40
      || typeof review.releaseID !== "string" || /[^A-Za-z0-9_-]/.test(review.releaseID) || !review.releaseID.length || review.releaseID.length > 80
      || ![review.releaseCommit, review.releaseTree, review.candidateBase, review.candidateTree, review.commit].every(oid)
      || ![review.productInventorySha256, review.bundleSha, review.reviewSha256].every(digest)
      || review.commit === review.candidateBase) throw refusal();
  return Object.freeze(Object.fromEntries(reviewFields.map(field => [field, review[field]])) as QualifiedReview);
}

function parseReview(value: unknown): QualifiedReview {
  const report = object(value, ["version", "status", ...reviewFields, "files", "evidence", "message"]);
  const evidence = object(report.evidence, ["sourceScope", "signedQualification", "rollbackRehearsal", "installedStartup"]);
  if (report.version !== 2 || report.status !== "review-only" || typeof report.message !== "string" || evidence.sourceScope !== "checked"
      || evidence.signedQualification !== "NOT RUN" || evidence.rollbackRehearsal !== "NOT RUN" ||
      evidence.installedStartup !== "NOT RUN" || !Array.isArray(report.files) || !report.files.length || report.files.length > 64) {
    throw refusal();
  }
  for (const raw of report.files) {
    const file = object(raw, ["path", "previousLines", "proposedLines"]);
    if (typeof file.path !== "string" || file.path.length > 240 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(file.path)
        || file.path.split("/").some(part => !part || part.startsWith("."))
        || ![file.previousLines, file.proposedLines].every(lines => Number.isSafeInteger(lines) && Number(lines) >= 0)) throw refusal();
  }
  const {reviewSha256, ...reviewed} = report;
  if (sha(JSON.stringify(reviewed)) !== reviewSha256) throw refusal();
  return validateReview(Object.fromEntries(reviewFields.map(field => [field, report[field]])));
}

function parseQualification(value: unknown): QualificationEvidence {
  const record = object(value, ["schema", "scope", "review", "testsSha256", "fromPackageSha256", "toPackageSha256"]);
  if (record.schema !== 1 || record.scope !== "disposable"
      || !digest(record.testsSha256) || !digest(record.fromPackageSha256) || !digest(record.toPackageSha256)
      || record.fromPackageSha256 === record.toPackageSha256) throw refusal();
  return {schema: 1, scope: "disposable", review: validateReview(record.review),
    testsSha256: record.testsSha256, fromPackageSha256: record.fromPackageSha256, toPackageSha256: record.toPackageSha256};
}

function verifyTests(value: unknown, review: QualifiedReview) {
  const record = object(value, ["schema", "candidateCommit", "candidateTree", "reviewSha256", "checks"]);
  if (record.schema !== 1 || record.candidateCommit !== review.commit || record.candidateTree !== review.candidateTree
      || record.reviewSha256 !== review.reviewSha256 || !Array.isArray(record.checks) || record.checks.length !== eligibleChecks.length) throw refusal();
  const seen = new Set<string>();
  for (const raw of record.checks) {
    const check = object(raw, ["name", "status"]);
    if (typeof check.name !== "string" || !eligibleChecks.includes(check.name as TestEvidence["checks"][number]["name"])
        || seen.has(check.name) || check.status !== "passed") throw refusal();
    seen.add(check.name);
  }
}

export type SelfFixFixtureIntent = Readonly<{
  schema: 1;
  scope: "disposable";
  operation: Operation;
  data: "preserve-current";
  candidateCommit: string;
  candidateTree: string;
  sourceBundleSha256: string;
  reviewSha256: string;
  testsSha256: string;
  qualificationSha256: string;
  fromPackageSha256: string;
  toPackageSha256: string;
  intentSha256: string;
}>;

export type SelfFixFixtureEvidence = Readonly<{
  review: Buffer;
  tests: Buffer;
  qualification: Buffer;
}>;

/** The fixture owner supplies the independent qualification hash, never the model or receipt itself. */
export function selfFixFixtureIntents(evidence: SelfFixFixtureEvidence, qualificationSha256: string) {
  if (!digest(qualificationSha256) || !Buffer.isBuffer(evidence.qualification) ||
      evidence.qualification.length > MAX_RECEIPT_BYTES || sha(evidence.qualification) !== qualificationSha256) throw refusal();
  const proof = parseQualification(decode(evidence.qualification));
  const review = parseReview(decode(evidence.review));
  if (reviewFields.some(field => proof.review[field] !== review[field])
      || !Buffer.isBuffer(evidence.tests) || evidence.tests.length > MAX_RECEIPT_BYTES ||
      sha(evidence.tests) !== proof.testsSha256) throw refusal();
  verifyTests(decode(evidence.tests), review);
  function intent(operation: Operation): SelfFixFixtureIntent {
    const [fromPackageSha256, toPackageSha256] = operation === "apply"
      ? [proof.fromPackageSha256, proof.toPackageSha256] : [proof.toPackageSha256, proof.fromPackageSha256];
    const fields = {schema: 1, scope: "disposable", operation, data: "preserve-current",
      candidateCommit: review.commit, candidateTree: review.candidateTree, sourceBundleSha256: review.bundleSha,
      reviewSha256: review.reviewSha256, testsSha256: proof.testsSha256, qualificationSha256, fromPackageSha256, toPackageSha256} as const;
    return Object.freeze({...fields, intentSha256: sha(JSON.stringify(fields))});
  }
  return Object.freeze({apply: intent("apply"), rollback: intent("rollback")});
}

export function selfFixHandoffUnavailable() {
  return Object.freeze({status: "blocked", title: "Repair unavailable",
    message: "This repair isn’t available yet. You can keep using zeroOS as it is."} as const);
}


type VerifiedFixtureSelector = Readonly<{
  scope: "disposable-maintenance-v1";
  root: string;
  manifestSha256: string;
  operation: Operation;
  previous: string;
  target: string;
  evidence: string;
  confirmation: "local-at-run";
}>;
export type SelfFixFixtureAdapter = (intent: SelfFixFixtureIntent) => Promise<VerifiedFixtureSelector | null>;
const fixtureRunner = fileURLToPath(new URL("../scripts/installer_maintenance_fixture_cli.py", import.meta.url));

function matchesIntent(plan: VerifiedFixtureSelector | null, intent: SelfFixFixtureIntent): plan is VerifiedFixtureSelector {
  return !!plan && Object.keys(plan).length === 8 && plan.scope === "disposable-maintenance-v1" && plan.confirmation === "local-at-run"
    && matchesMaintenanceFixtureRoot(plan.root)
    && digest(plan.manifestSha256) && plan.operation === intent.operation && plan.evidence === intent.intentSha256
    && plan.previous === intent.fromPackageSha256 && plan.target === intent.toPackageSha256;
}

async function matchesFixtureManifest(apply: VerifiedFixtureSelector, rollback: VerifiedFixtureSelector) {
  const file = path.join(apply.root, "fixture.json");
  const handle = await fs.open(file, fileFlags.O_RDONLY | fileFlags.O_NOFOLLOW | fileFlags.O_NONBLOCK);
  try {
    const before = await handle.stat({bigint:true});
    if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid?.() ?? -1)
        || (before.mode & 0o777n) !== 0o600n || before.size <= 0n || before.size > BigInt(MAX_RECEIPT_BYTES)) return false;
    const raw = Buffer.alloc(Number(before.size));
    const {bytesRead} = await handle.read(raw,0,raw.length,0);
    const after = await fs.lstat(file,{bigint:true});
    if (bytesRead !== raw.length || after.dev !== before.dev || after.ino !== before.ino || after.nlink !== before.nlink
        || after.mode !== before.mode || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs
        || sha(raw) !== apply.manifestSha256) return false;
    const value = object(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)),["schema","scope","operations","receiptKeySha256"]);
    if (value.schema !== 1 || value.scope !== "disposable-maintenance-v1" || !digest(value.receiptKeySha256)) return false;
    const supplied = value.operations;
    if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)) return false;
    const operations = object(supplied,Object.hasOwn(supplied,"update") ? ["apply","rollback","update"] : ["apply","rollback"]);
    return [apply,rollback].every(plan => {
      const recorded = object(operations[plan.operation],["transaction","previous","target","identity","pairings",
        "schema","routes","trust","vpn","migration_bytes","action","evidence"]);
      return recorded.action === plan.operation && recorded.previous === plan.previous
        && recorded.target === plan.target && recorded.evidence === plan.evidence;
    });
  } finally { await handle.close(); }
}

/** Construct fixed argv only when the verified disposable adapter can serve both directions.
 * Reading a receipt is never a substitute for the CLI's current-state checks and owner prompt. */
export async function prepareSelfFixCommandHandoff(
  evidence: SelfFixFixtureEvidence, qualificationSha256: string, adapter?: SelfFixFixtureAdapter,
) {
  const intents = selfFixFixtureIntents(evidence, qualificationSha256);
  if (!adapter) return selfFixHandoffUnavailable();
  try {
    const [apply, rollback] = await Promise.all([adapter(intents.apply), adapter(intents.rollback)]);
    if (!matchesIntent(apply, intents.apply) || !matchesIntent(rollback, intents.rollback)
        || apply.root !== rollback.root || apply.manifestSha256 !== rollback.manifestSha256) return selfFixHandoffUnavailable();
    requireMaintenanceFixtureRoot(apply.root);
    const runner = await fs.lstat(fixtureRunner);
    if (!runner.isFile() || await fs.realpath(fixtureRunner) !== fixtureRunner
        || !await matchesFixtureManifest(apply, rollback)) {
      return selfFixHandoffUnavailable();
    }
    const command = (plan: VerifiedFixtureSelector) => Object.freeze(["/usr/bin/python3", "-I", "-B", fixtureRunner, "run",
      plan.root, plan.operation, plan.manifestSha256, plan.evidence]);
    return Object.freeze({status:"fixture-only", workingDirectory:path.dirname(fixtureRunner),
      apply:command(apply), rollback:command(rollback)} as const);
  } catch { return selfFixHandoffUnavailable(); }
}
