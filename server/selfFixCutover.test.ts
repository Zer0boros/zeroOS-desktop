import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { prepareSelfFixCommandHandoff, selfFixFixtureIntents, selfFixHandoffUnavailable } from "./selfFixCutover.js";
import { projectSelfFixFixtureReport, projectSelfFixMaintenance } from "../shared/contracts/selfFixMaintenance.js";

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const hash = (value: Buffer) => createHash("sha256").update(value).digest("hex");

function fixture() {
  const bindings = {id:"fix-01234567-89ab-4cde-8fab-0123456789cd", candidateBase:"1".repeat(40),
    candidateTree:"2".repeat(40), releaseID:"fixture-69194", releaseCommit:"3".repeat(40), releaseTree:"4".repeat(40),
    productInventorySha256:"5".repeat(64), commit:"6".repeat(40), bundleSha:"7".repeat(64)};
  const original = {version:2, status:"review-only", ...bindings, files:[{path:"server/chatPresentation.ts", previousLines:1, proposedLines:2}],
    evidence:{sourceScope:"checked", signedQualification:"NOT RUN", rollbackRehearsal:"NOT RUN", installedStartup:"NOT RUN"},
    message:"The proposal is available for review."};
  const reviewSha256 = hash(encode(original));
  const review = encode({...original, reviewSha256});
  const testsRecord = {schema:1, candidateCommit:bindings.commit, candidateTree:bindings.candidateTree, reviewSha256,
    checks:[{name:"focused",status:"passed"},{name:"typecheck",status:"passed"},{name:"review",status:"passed"}]};
  const tests = encode(testsRecord);
  const qualificationRecord = {schema:1, scope:"disposable", review:{...bindings,reviewSha256},
    testsSha256:hash(tests), fromPackageSha256:"8".repeat(64), toPackageSha256:"9".repeat(64)};
  const qualification = encode(qualificationRecord);
  return {review, tests, qualification, qualificationRecord, testsRecord, qualificationSha256:hash(qualification)};
}

test("self-fix intents bind the same source and passed-test evidence to opposite signed package pairs", () => {
  const evidence = fixture();
  const {apply,rollback} = selfFixFixtureIntents(evidence,evidence.qualificationSha256);
  assert.equal(apply.scope,"disposable");
  assert.equal(apply.operation,"apply");
  assert.equal(rollback.operation,"rollback");
  assert.equal(apply.fromPackageSha256,rollback.toPackageSha256);
  assert.equal(apply.toPackageSha256,rollback.fromPackageSha256);
  assert.equal(apply.reviewSha256,rollback.reviewSha256);
  assert.equal(apply.testsSha256,rollback.testsSha256);
  assert.equal(apply.sourceBundleSha256,evidence.qualificationRecord.review.bundleSha);
  assert.equal(rollback.data,"preserve-current");
  assert.notEqual(apply.intentSha256,rollback.intentSha256);
  assert.equal(Object.isFrozen(apply),true);
  assert.doesNotMatch(JSON.stringify(apply),/Terminal|python3|--restore-data|private/);
  assert.deepEqual(selfFixHandoffUnavailable(),{status:"blocked",title:"Repair unavailable",
    message:"This repair isn’t available yet. You can keep using zeroOS as it is."});
});

test("a changed receipt, skipped test, different candidate or identical package pair cannot be qualified", () => {
  const evidence = fixture();
  const qualified = (change: Partial<typeof evidence.qualificationRecord>, tests = evidence.tests) => {
    const qualification = encode({...evidence.qualificationRecord,...change,testsSha256:hash(tests)});
    return selfFixFixtureIntents({...evidence,qualification,tests},hash(qualification));
  };
  assert.throws(() => selfFixFixtureIntents(evidence,"0".repeat(64)), /must agree/);
  assert.throws(() => selfFixFixtureIntents({...evidence,review:Buffer.from(" unverified")},evidence.qualificationSha256), /must agree/);
  assert.throws(() => qualified({review:{...evidence.qualificationRecord.review,candidateTree:"a".repeat(40)}}), /must agree/);
  assert.throws(() => qualified({toPackageSha256:evidence.qualificationRecord.fromPackageSha256}), /must agree/);
  const t=evidence.testsRecord;
  for (const checks of [[],[...t.checks.slice(0,2),{name:"review",status:"not-run"}],[t.checks[0],t.checks[0],t.checks[2]]]) {
    assert.throws(() => qualified({},encode({...t,checks})), /must agree/);
  }
});

const baseFacts = {schema:1,state:"checking",failure:null,stamped:false,recovery:[],warnings:[]};
const recovered = ["data-restored","apps-restored","old-health"];
const restoreFailure = "The new version of zeroOS didn’t start correctly.";
const restored = {title:"Previous version restored", detail:restoreFailure, progress:[],
  restoration:"Your chats, files and settings were not changed. The previous apps were put back and checked."};
const changedWarning = "Some security or network settings changed while updating. Check Settings → Network if zeroOS can’t connect.";
const uncheckedWarning = "The installer couldn’t check trusted keys or connection settings. Check Settings → Network if zeroOS can’t connect.";
const restoredNext = "You can open zeroOS and keep working. To try this update again, shut down zeroOS first, then open the installer.";
const restoring = {title:"Restoring the previous version", detail:restoreFailure, progress:[],
  restoration:"Your chats, files and settings are not being changed. The previous apps are being put back.",
  nextStep:"Keep this window open until it finishes."};
const incomplete = {title:"Recovery needs attention", detail:"The previous version of zeroOS could not be fully put back.",
  progress:[], nextStep:"Don’t open zeroOS yet. Open the installer and choose Recover interrupted update."};
const dataVerified = "Your chats, files and settings were not changed.";

test("maintenance copy makes the recovery frontier and next action explicit", () => {
  assert.equal(projectSelfFixMaintenance(baseFacts).title,"Checking the new version");
  const opening = {...baseFacts,state:"doors-opening"};
  assert.equal(projectSelfFixMaintenance(opening).title,"Finishing connections");
  for (const stamped of [false,true]) assert.equal(projectSelfFixMaintenance({...opening,stamped}).nextStep,undefined);
  const committed = projectSelfFixMaintenance({...baseFacts,state:"committed",stamped:true});
  assert.equal(committed.title,"Update complete");
  assert.equal(committed.nextStep,"You can open zeroOS.");

  const record = {...baseFacts,state:"rolled-back",failure:"pairings",recovery:recovered};
  assert.deepEqual(projectSelfFixMaintenance(record),{...restored,nextStep:restoredNext});
  const partial = {...record,state:"rollback-incomplete",failure:"recovery"};
  assert.deepEqual(projectSelfFixMaintenance({...partial,recovery:[]}),incomplete);
  for (const milestone of [1,2]) {
    assert.deepEqual(projectSelfFixMaintenance({...partial,recovery:recovered.slice(0,milestone)}),
      {...incomplete,restoration:dataVerified});
  }
  for (let milestone=0; milestone<=recovered.length; milestone++) {
    assert.deepEqual(projectSelfFixMaintenance({...record,state:"rolling-back",recovery:recovered.slice(0,milestone)}),
      restoring);
  }
  assert.deepEqual(projectSelfFixMaintenance({...record,warnings:["trust-changed","vpn-changed"]}),
    {...restored,nextStep:restoredNext,warning:changedWarning});
  assert.deepEqual(projectSelfFixMaintenance({...record,warnings:["witness-unavailable"]}),
    {...restored,nextStep:restoredNext,warning:uncheckedWarning});
  const mixed = projectSelfFixMaintenance({...record,warnings:["trust-changed","witness-unavailable"]});
  assert.match(mixed.warning ?? "",/changed while updating.*couldn’t check trusted keys/);
  for (const row of [{...record,stamped:true}, {...record,recovery:["apps-restored","data-restored","old-health"]},
    {...record,recovery:recovered.slice(0,2)}, {...record,recovery:Array<string>(3)}, {...baseFacts,state:"committed"},
    {...partial,recovery:["apps-restored"]}, {...partial,stamped:true},
    {...record,warnings:["vpn-changed","vpn-changed"]},
    {...record,warnings:["vpn-changed","trust-changed"]}, {...record,warnings:["/private/key"]},
  ]) {
    assert.equal(projectSelfFixMaintenance(row).title,"Update details are unavailable");
  }
});

test("maintenance projection never publishes diagnostic payloads or internal values", () => {
  const injected = {...baseFacts,state:"aborted",failure:"/private/tmp/owner-file-name"};
  const tainted = {...baseFacts,journal:"synthetic local secret"};
  const preview = {...baseFacts,title:"SOURCE PREVIEW",banner:"Simulated maintenance receipts"};
  for (const row of [injected,tainted,preview]) {
    const card = JSON.stringify(projectSelfFixMaintenance(row));
    assert.match(card,/could not verify the recovery record/);
    assert.doesNotMatch(card,/owner-file|private|secret|aborted|SOURCE PREVIEW|Simulated maintenance receipts/);
  }
});

test("self-fix commands stay unavailable without both bound disposable CLI plans", async () => {
  const evidence = fixture();
  assert.deepEqual(await prepareSelfFixCommandHandoff(evidence,evidence.qualificationSha256),selfFixHandoffUnavailable());
  const seen: string[] = [];
  const handoff = await prepareSelfFixCommandHandoff(evidence,evidence.qualificationSha256,async intent => {
    seen.push(intent.intentSha256);
    return {scope:"disposable-maintenance-v1", root:"/Applications/zeroOS.app", manifestSha256:"c".repeat(64),
      operation:intent.operation, previous:intent.fromPackageSha256, target:intent.toPackageSha256,
      evidence:intent.intentSha256, confirmation:"local-at-run"};
  });
  assert.equal(new Set(seen).size,2);
  assert.deepEqual(handoff,selfFixHandoffUnavailable());
});

test("fixture journal projection checks the durable open proof and the complete reversal order", () => {
  const tx = "d".repeat(32);
  const forward = ["approved", "space-checked", "stopping", "old-stopped", "quiet-verified", "checkpoint-pending",
    "checkpointed","apps-swapping","apps-swapped","migrated","maintenance-armed","maintenance-entered","checks-passed","doors-opening","doors-open","committed"];
  const engine = {transaction:tx,state:"committed",events:forward,reason:null,stamped:true,warnings:[]};
  assert.equal(projectSelfFixFixtureReport(engine).title,"Update complete");
  assert.equal(projectSelfFixFixtureReport({...engine,stamped:false}).title,"Update details are unavailable");
  const rollback = [...forward.slice(0,12),"rollback-started","data-restored","apps-restored","old-verified","rolled-back"];
  const report = {...engine,state:"rolled-back",events:rollback,reason:"attestation",stamped:false};
  const view = projectSelfFixFixtureReport(report);
  assert.deepEqual(view,{...restored,nextStep:restoredNext});
  const warning = projectSelfFixFixtureReport({...report,warnings:["vpn-changed"]});
  assert.deepEqual(warning,{...restored,nextStep:restoredNext,warning:changedWarning});
  const {warnings: _warnings, ...oldReport} = report;
  const legacy = projectSelfFixFixtureReport(oldReport);
  assert.deepEqual(legacy,{...restored,nextStep:restoredNext,warning:uncheckedWarning});
  const pending = projectSelfFixFixtureReport({...report,state:"apps-restored",events:rollback.slice(0,-2)});
  assert.deepEqual(pending,restoring);
  assert.doesNotMatch(JSON.stringify(view),new RegExp(tx));
  assert.equal(projectSelfFixFixtureReport({...report,events:rollback.filter(step=>step!=="old-verified")}).title,"Update details are unavailable");
  assert.equal(projectSelfFixFixtureReport({...report,reason:"/home/private-source"}).title,"Update details are unavailable");
});

test("fixture CLI argv carries both package directions and the one exact physical manifest", async t => {
  const evidence = fixture();
  const intents = selfFixFixtureIntents(evidence,evidence.qualificationSha256);
  const root = await fs.mkdtemp("/private/tmp/zeroos-maintenance-test-");
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const fixtureFile = path.join(root,"fixture.json");
  const model = (intent: typeof intents.apply, transaction: string) => ({
    action:intent.operation, evidence:intent.intentSha256, identity:"a".repeat(64), migration_bytes:0,
    pairings:"b".repeat(64), previous:intent.fromPackageSha256, routes:"c".repeat(64), schema:"d".repeat(64),
    target:intent.toPackageSha256, transaction, trust:"e".repeat(64), vpn:"f".repeat(64),
  });
  const receiptKey = Buffer.alloc(32,21);
  const written = Buffer.from(JSON.stringify({operations:{apply:model(intents.apply,"1".repeat(32)),
    rollback:model(intents.rollback,"2".repeat(32))},receiptKeySha256:hash(receiptKey),schema:1,scope:"disposable-maintenance-v1"})+"\n");
  await fs.writeFile(path.join(root,"receipt.key"),receiptKey,{mode:0o600,flag:"wx"});
  await fs.writeFile(fixtureFile,written,{mode:0o600,flag:"wx"});
  const manifestSha256 = hash(written);
  const resolve = async (intent: typeof intents.apply) => ({scope:"disposable-maintenance-v1" as const,
    root, manifestSha256, operation:intent.operation, previous:intent.fromPackageSha256,
    target:intent.toPackageSha256, evidence:intent.intentSha256, confirmation:"local-at-run" as const});
  const result = await prepareSelfFixCommandHandoff(evidence,evidence.qualificationSha256,resolve);
  assert.equal(result.status,"fixture-only");
  if (result.status !== "fixture-only") throw Error("Missing fixture argv");
  assert.deepEqual(result.apply.slice(0,3),["/usr/bin/python3","-I","-B"]);
  assert.equal(result.apply[3],path.join(result.workingDirectory,"installer_maintenance_fixture_cli.py"));
  assert.deepEqual(result.apply.slice(4),["run",root,"apply",manifestSha256,intents.apply.intentSha256]);
  assert.deepEqual(result.rollback.slice(4),["run",root,"rollback",manifestSha256,intents.rollback.intentSha256]);
  for (const alias of [root + "/", root + "\n", "/tmp/" + path.basename(root)]) {
    const refused = await prepareSelfFixCommandHandoff(evidence,evidence.qualificationSha256,
      async intent => ({...await resolve(intent),root:alias}));
    assert.deepEqual(refused,selfFixHandoffUnavailable());
  }
  await fs.chmod(root,0o1700);
  try {
    assert.deepEqual(await prepareSelfFixCommandHandoff(evidence,evidence.qualificationSha256,resolve),selfFixHandoffUnavailable());
  } finally { await fs.chmod(root,0o700); }
  // Preparation only. No command is executed by routine-safe validation.
  await fs.appendFile(fixtureFile," ");
  assert.deepEqual(await prepareSelfFixCommandHandoff(evidence,evidence.qualificationSha256,resolve),selfFixHandoffUnavailable());
});
