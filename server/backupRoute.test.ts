import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import test from "node:test";

import type { BackupStatus } from "./backup.js";
import { createBackupRoute } from "./routes/backup.js";
import type { RouteContext } from "./routes/types.js";

const status: BackupStatus = {
  available: true,
  state: "idle",
  startedAt: null,
  finishedAt: null,
  capturedAt: null,
  verifiedAt: null,
  backupName: null,
  latestVerifiedBackup: null,
  verification: "not-run",
  verificationMessage: null,
  error: null,
  backups: [],
  restore: {
    state: "idle",
    backupName: null,
    startedAt: null,
    finishedAt: null,
    temporaryPath: null,
    verification: "not-run",
    verificationMessage: null,
    error: null,
  },
};

async function request(
  body: Record<string, unknown>,
  start: (options: { includeRuntime?: boolean }) => Promise<unknown>,
  options: { pathname?: string; verify?: (name: string) => Promise<unknown> } = {},
) {
  let responseStatus = 0;
  let responseBody: unknown;
  const handle = createBackupRoute({
    lifecycle: () => "ready",
    service: {
      status: async () => status,
      start: start as never,
      startRestore: async () => ({ accepted: false, status }),
      verify: (options.verify ?? (async () => ({ accepted: false, status, candidate: null }))) as never,
    },
  });
  const handled = await handle({
    req: { method: "POST" } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL(`http://fixture.invalid${options.pathname ?? "/backup/start"}`),
    sessionSecret: "fixture",
    readJson: async () => body,
    sendJson: (_res, code, value) => { responseStatus = code; responseBody = value; },
    streamUpload: async () => 0,
  } as RouteContext);
  return { handled, responseStatus, responseBody };
}

test("backup start API preserves default and explicit runtime intent", async () => {
  const received: boolean[] = [];
  const start = async (options: { includeRuntime?: boolean }) => {
    received.push(options.includeRuntime === true);
    return { accepted: true, status };
  };
  assert.equal((await request({}, start)).responseStatus, 202);
  assert.equal((await request({ includeRuntime: true }, start)).responseStatus, 202);
  assert.deepEqual(received, [false, true]);
});

test("backup start API rejects invalid runtime intent before service admission", async () => {
  let starts = 0;
  const result = await request({ includeRuntime: "yes" }, async () => {
    starts += 1;
    return { accepted: true, status };
  });
  assert.equal(result.handled, true);
  assert.equal(result.responseStatus, 400);
  assert.match(JSON.stringify(result.responseBody), /includeRuntime/);
  assert.equal(starts, 0);
});

test("backup verification API invokes the explicit one-artifact seam", async () => {
  const names: string[] = [];
  const result = await request(
    { backupName: "zeroOS-data-backup-20260913-120000" },
    async () => ({ accepted: false, status }),
    {
      pathname: "/backup/verify",
      verify: async (name) => {
        names.push(name);
        return { accepted: true, status, candidate: null };
      },
    },
  );
  assert.equal(result.responseStatus, 200);
  assert.deepEqual(names, ["zeroOS-data-backup-20260913-120000"]);
});

test("backup verification API rejects an invalid backup name before service work", async () => {
  let calls = 0;
  const result = await request(
    { backupName: "../../outside" },
    async () => ({ accepted: false, status }),
    { pathname: "/backup/verify", verify: async () => { calls += 1; return { accepted: true, status, candidate: null }; } },
  );
  assert.equal(result.responseStatus, 400);
  assert.equal(calls, 0);
});

 test("configuration-only intent is explicit and mutually exclusive with runtime", async()=>{
  const seen:unknown[]=[];
  const start=async(options:unknown)=>{seen.push(options);return {accepted:true,status};};
  assert.equal((await request({includeConfiguration:true},start)).responseStatus,202);
  assert.deepEqual(seen,[{includeRuntime:false,includeConfiguration:true}]);
  for(const body of [{includeConfiguration:'yes'},{includeConfiguration:true,includeRuntime:true}])assert.equal((await request(body,start)).responseStatus,400);
  assert.equal(seen.length,1);
 });


test('System picker request only accepts an empty body and cannot supply backup write authority',async()=>{
 let requests=0;const handle=createBackupRoute({lifecycle:()=>"ready"});
 const run=async(body:unknown,picker:(()=>Promise<boolean>)|undefined=async()=>{requests++;return true;},search='')=>{
  let status=0,value:unknown;
  await handle({req:{method:'POST'} as IncomingMessage,res:{} as ServerResponse,url:new URL('http://fixture.invalid/backup/choose-folder'+search),
   sessionSecret:'fixture',readJson:async()=>body as Record<string,unknown>,sendJson:(_r,s,b)=>{status=s;value=b;},streamUpload:async()=>0,requestBackupFolderPicker:picker});
  return {status,value};
 };
 assert.deepEqual(await run({}),{status:200,value:{ok:true,data:{status:'requested'}}});assert.equal(requests,1);
 for(const body of [{path:'/arbitrary'}, {action:'default'},null,[],{id:'supplied'}])assert.equal((await run(body)).status,400);
 assert.equal((await run({},async()=>{throw Error('must not dispatch');},'?extra=1')).status,400);
 let status=0;await handle({req:{method:'POST'} as IncomingMessage,res:{} as ServerResponse,url:new URL('http://fixture.invalid/backup/choose-folder'),sessionSecret:'fixture',readJson:async()=>({}),sendJson:(_r,s)=>{status=s;},streamUpload:async()=>0});assert.equal(status,403);
 assert.equal((await run({},async()=>false)).status,409);
});


test('pathless picker handoff owns no ordinary mutation or root work while awaiting native UI',async()=>{
 const {dispatchRoutes}=await import('./routes/dispatch.js'),{ordinaryOperations}=await import('./ordinaryOperations.js');
 ordinaryOperations.close();let status=0,calls=0;
 try{
  await dispatchRoutes({req:{method:'POST'} as IncomingMessage,res:{} as ServerResponse,url:new URL('http://fixture.invalid/backup/choose-folder'),
   sessionSecret:'fixture',readJson:async()=>({}),sendJson:(_r,s)=>{status=s;},streamUpload:async()=>0,
   requestBackupFolderPicker:async()=>{calls++;assert.equal(ordinaryOperations.hasWork(),false);return true;}},[createBackupRoute()]);
  assert.equal(status,200);assert.equal(calls,1);assert.equal(ordinaryOperations.hasWork(),false);
 }finally{ordinaryOperations.open('off');}
});
