// The web keep and Personal browser queue each observe their own request.
// The phone persistence and ZER0 caller boundaries stay distinct.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("the Personal browser pins its waiting-state and model-selection presentation", () => {
  // 206 integration: one code comment reworded (the Owner's name out of shipped comments); no code change.
  assert.equal(createHash("sha256").update(read("../personal/main.ts")).digest("hex"), "082cc611b6449d970cc9442a8a72a5a5a9280834b1277762e22137a6eee3b2d5");
});

test("chatRequests: the phone keepTyped, its Stop and failure branches and the phone view are as before", () => {
  const source = read("./chatRequests.ts");
  for (const line of [
    "if(!personal||!ownership||!canonicalContext||!text||text.length>PERSONAL_REPLY_LIMITS.maxOutputChars||text.includes('\\0')||Buffer.from(text,'utf8').toString('utf8')!==text)return undefined;",
    "const assistant={id:endedEarlyReplyId(`reply_${createHash('sha256').update(requestKey).digest('hex')}`,endedEarly),role:'assistant' as const,content:text,createdAt:Date.now(),endedEarly};",
    "const endedEarly=personalFailure?ENDED_EARLY_BY_FAILURE[personalFailure]:undefined,kept=endedEarly?await keepTyped(endedEarly):undefined;",
    "personalFailure=personal?personalFailureCode(error):undefined;",
    "return preview&&!preview.disabled&&preview.text&&(rest.status==='admitting'||rest.status==='running')?{...rest,preview:preview.text}:rest;",
    "if(running.has(entry)&&!entry.publishing){entry.snapshot.cancellationRequested=true;entry.stopRequested=true;entry.controller.abort();}",
  ]) assert.ok(source.includes(line), line.slice(0, 80));
  // The phone's Stop keep is evaluated first and unchanged; the web keep only runs for non-phone entries.
  assert.ok(source.includes("const kept=(personal&&entry.stopRequested?await keepTyped('stopped'):undefined)??(!personal&&entry.stopRequested?await keepTypedLocal('stopped'):undefined);"));
  assert.match(source, /const keepTypedLocal=async\(endedEarly:EndedEarly\)=>\{\n[^\n]*\n\s*if\(personal\|\|/);
  assert.ok(source.includes("localFailure=personal?undefined:personalFailureCode(error);"));
  assert.ok(source.includes("entry.snapshot.preview = !personal && shown.disabled ?"), "the withdrawn-text strip is web only");
});

// Code Reviewer V2-N1 (d78f7d1): relabelled. The pinned chatAIRuntime call is the ZER0 caller's (chatCallerAIRuntime);
// the phone goes through runPersonal/dispatchReply and never reaches the scheduled Mac entry at all.
test("mlxRuntime: neither the phone (runPersonal) nor the ZER0 caller goes through the Mac ended-early wrapper", () => {
  const source = read("./mlxRuntime.ts");
  assert.ok(source.includes("reply=await chatAIRuntime(messages,selection.maxTokens,selection.mode,undefined,true,signal,undefined,"),
    "the ZER0 caller's (chatCallerAIRuntime) chat call passes no preview sink and calls the unscheduled chatAIRuntime, so neither typing nor macChatEndedEarly applies");
  assert.equal(source.match(/macChatAIRuntime\b/g)?.length, 2, "the wrapper is defined once and used only as the exported Mac chatAIRuntime (not by runPersonal/dispatchReply)");
  assert.match(source, /return mode === 'chat' && onPreview \? pending\.catch/);
});
