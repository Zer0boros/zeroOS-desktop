/** Explicit loopback qualification using the exact API and runtime; never use fixed installed ports. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs, {constants} from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listenStagedApiFixture } from "./maintenanceApiStartup.js";
import { raw as request } from "./testSupport/identityConsequenceFixture.js";

const SELF = fileURLToPath(import.meta.url);
const maintenance = {state:"maintenance"};
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const fixtureArg = process.argv.indexOf("--api-fixture-child");

function raw(port: number, head: string) {
  return new Promise<string>((resolve,reject)=>{
    const client=net.connect({host:"127.0.0.1",port},()=>client.write(head));
    let reply="";
    client.setEncoding("utf8").setTimeout(2000);
    client.on("data",chunk=>{reply+=chunk;});
    client.once("end",()=>resolve(reply));
    client.once("error",reject);
    client.once("timeout",()=>client.destroy(new Error("The fixture request timed out.")));
  });
}

async function checkMarkerFence(root: string) {
  const markers = ["backend-release.json","identity-build.json","personal-access.json",
    "personal-preview.json","qualification-build.json"];
  const gateSource=fileURLToPath(new URL("./maintenanceApiStartup.ts",import.meta.url));
  const guardSource=fileURLToPath(new URL("../scripts/installer-fixture-scope.mjs",import.meta.url));
  const refusal=/staged API could not verify its open authorization/;
  const home=path.join(root,"home");
  for (const [index,marker] of markers.entries()) {
    const source=path.join(root,"source-"+index), server=path.join(source,"server");
    await fs.mkdir(server,{recursive:true,mode:0o700});
    await fs.mkdir(path.join(source,"scripts"),{mode:0o700});
    await fs.copyFile(gateSource,path.join(server,"maintenanceApiStartup.ts"));
    await fs.copyFile(guardSource,path.join(source,"scripts","installer-fixture-scope.mjs"));
    // A distinct error prevents a late refusal from hiding an ordinary import.
    await fs.writeFile(path.join(server,"index.ts"),'throw Error("Ordinary import ran");\n');
    const {listenStagedApiFixture:listen}:typeof import("./maintenanceApiStartup.js") =
      await import(pathToFileURL(path.join(server,"maintenanceApiStartup.ts")).href);
    const markerPath=path.join(source,marker);
    let authorizations=0;
    const owner={
      async authorize(){
        authorizations++;
        await fs.writeFile(markerPath,"untrusted marker",{flag:"wx",mode:0o600});
        return true;
      },
      async verifyDurableOpen(){throw Error("Open verification ran for an untrusted marker");},
    };
    if (index===0) {
      await fs.chmod(home,0o1700);
      try { await assert.rejects(()=>listen(root,owner),refusal); }
      finally { await fs.chmod(home,0o700); }
      const getuid=process.getuid;
      process.getuid=()=>0;
      try { await assert.rejects(()=>listen(root,owner),refusal); }
      finally { process.getuid=getuid; }
    }
    if (marker==="personal-access.json") await fs.symlink("missing",markerPath);
    else await fs.writeFile(markerPath,"untrusted marker",{flag:"wx",mode:0o600});
    await assert.rejects(()=>listen(root,owner),refusal);
    assert.equal(authorizations,0);
    await fs.unlink(markerPath);
    const gate=await listen(root,owner);
    await assert.rejects(gate.open,refusal);
    assert.equal(authorizations,1);
    assert.deepEqual(await fs.readdir(home),[]);
    await gate.close();
  }
}

async function checkPackagedHomeFence(root: string) {
  const source=path.join(root,"home","Library","Application Support","zeroOS","releases","1".repeat(64),"api");
  const server=path.join(source,"server"), scripts=path.join(source,"scripts");
  await Promise.all([server,scripts].map(dir=>fs.mkdir(dir,{recursive:true,mode:0o700})));
  await fs.copyFile(fileURLToPath(new URL("./maintenanceApiStartup.ts",import.meta.url)),path.join(server,"maintenanceApiStartup.ts"));
  await fs.copyFile(fileURLToPath(new URL("../scripts/installer-fixture-scope.mjs",import.meta.url)),path.join(scripts,"installer-fixture-scope.mjs"));
  await fs.writeFile(path.join(server,"index.ts"),'throw Error("Ordinary import ran");\n');
  const {listenStagedApiFixture:listen}:typeof import("./maintenanceApiStartup.js") =
    await import(pathToFileURL(path.join(server,"maintenanceApiStartup.ts")).href);
  const apiHome=path.join(root,"api-home"), moved=path.join(root,"former-api-home");
  const refusal=/staged API could not verify its open authorization/;
  let authorizations=0;
  const replaceHome=async () => {
    await fs.rename(apiHome,moved);
    await fs.symlink(moved,apiHome);
  };
  const owner={
    async authorize() {
      authorizations++;
      await replaceHome();
      return true;
    },
    async verifyDurableOpen(){throw Error("Open verification ran for an unsafe fixture home");},
  };
  await fs.chmod(apiHome,0o755);
  await assert.rejects(()=>listen(root,owner),refusal);
  await fs.chmod(apiHome,0o700);
  await replaceHome();
  await assert.rejects(()=>listen(root,owner),refusal);
  await fs.unlink(apiHome);
  await fs.rename(moved,apiHome);
  assert.equal(authorizations,0);
  const gate=await listen(root,owner);
  await assert.rejects(gate.open,refusal);
  assert.equal(authorizations,1);
  await gate.close();
}

if (fixtureArg >= 0 && process.argv[fixtureArg+2]==="markers") {
  await checkMarkerFence(process.argv[fixtureArg+1]);
  console.log("actual staged API fixture passed markers");
} else if (fixtureArg >= 0 && process.argv[fixtureArg+2]==="api-home") {
  await checkPackagedHomeFence(process.argv[fixtureArg+1]);
  console.log("actual staged API fixture passed api-home");
} else if (fixtureArg >= 0) {
  const [root,mode]=process.argv.slice(fixtureArg+1);
  const stamp=path.join(root,"door-proof");
  const token=randomBytes(32), expected=sha(token);
  const launcherCredential=randomBytes(32).toString("base64url");
  process.env.ZEROOS_LAUNCHER_SESSION=launcherCredential;
  let checked=false, authorized=false;
  const gate=await listenStagedApiFixture(root,{
    async authorize() {
      authorized=true;
      return mode!=="not-authorized";
    },
    async verifyDurableOpen(facts) {
      assert.equal(authorized,true);
      assert.equal(facts.pid,process.pid);
      assert.equal((await fetch("http://127.0.0.1:"+facts.port+"/health")).status,503);
      checked=true;
      const file=await fs.open(stamp,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try {
        const info=await file.stat();
        assert.ok(info.isFile() && info.nlink===1 && info.size===32 && (info.mode&0o777)===0o600);
        return sha(await file.readFile())===expected;
      } finally {await file.close();}
    },
  });
  // This deliberately does not speak the installer HMAC protocol. It verifies
  // the same-process integration and callback ordering after a fixture proof.
  const output=await fs.open(stamp,"wx",0o600);
  await output.writeFile(mode==="bad-stamp" ? randomBytes(32) : token);
  await output.sync();
  await output.close();
  const directory=await fs.open(root,constants.O_DIRECTORY|constants.O_RDONLY);
  await directory.sync();
  await directory.close();

  const {port}=gate.facts;
  const url="http://127.0.0.1:"+port;
  const client="http://127.0.0.1:8080";
  const before=await fetch(url+"/health");
  assert.equal(before.status,503);
  assert.equal(before.headers.get("retry-after"),"10");
  assert.equal(before.headers.get("cache-control"),"no-store");
  assert.deepEqual(await before.json(),maintenance);
  const options=await fetch(url+"/session",{method:"OPTIONS",headers:{Origin:client,"Access-Control-Request-Method":"POST"}});
  assert.equal(options.status,503);
  assert.equal(options.headers.has("access-control-allow-origin"),false);
  const upgrade=await raw(port,"GET / HTTP/1.1\r\nHost: 127.0.0.1:"+port+
    "\r\nConnection: upgrade\r\nUpgrade: websocket\r\n\r\n");
  assert.match(upgrade,/^HTTP\/1\.1 503 /);
  assert.match(upgrade,/^Retry-After: 10\r$/im);
  assert.match(upgrade,/^Cache-Control: no-store\r$/im);
  const expect=await raw(port,"POST /session HTTP/1.1\r\nHost: 127.0.0.1:"+port+
    "\r\nExpect: 100-continue\r\nContent-Length: 10\r\n\r\n");
  assert.match(expect,/^HTTP\/1\.1 503 /);
  assert.doesNotMatch(expect,/100 Continue/);
  assert.deepEqual(await fs.readdir(path.join(root,"home")),[]);

  if (mode === "open") {
    await gate.open();
    assert.equal(checked,true);
    const response=await fetch(url+"/health");
    assert.equal(response.status,200);
    assert.equal((await response.json()).ok,true);
    const afterOptions=await fetch(url+"/session",{method:"OPTIONS",headers:{Origin:client,"Access-Control-Request-Method":"POST"}});
    assert.equal(afterOptions.status,204);
    assert.equal(afterOptions.headers.get("access-control-allow-origin"),client);
    const browser={Origin:client};
    const preflight=await fetch(url+"/session",{method:"OPTIONS",headers:{...browser,
      "Access-Control-Request-Method":"GET","Access-Control-Request-Headers":"x-zeroos-launcher-entry"}});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get("access-control-allow-headers")?.includes("x-zeroos-launcher-entry"),true);
    const unauthenticated=await fetch(url+"/session",{headers:browser});
    assert.equal(unauthenticated.status,401);
    assert.equal(unauthenticated.headers.has("set-cookie"),false);
    const conversations=url+"/conversations?access=user";
    assert.equal((await fetch(conversations,{headers:browser})).status,401);
    assert.equal((await request(url+"/session/entry","POST",browser)).status,403);
    const minted=await request<{entry:string}>(url+"/session/entry","POST",{"x-zeroos-session":launcherCredential});
    assert.equal(minted.status,200);
    assert.equal(minted.cookie,"");
    const {entry}=minted.json;
    const exchange={...browser,"X-ZeroOS-Launcher-Entry":entry};
    const established=await fetch(url+"/session",{headers:exchange});
    assert.equal(established.status,204);
    assert.equal(established.headers.get("access-control-allow-origin"),client);
    assert.equal(established.headers.get("access-control-allow-credentials"),"true");
    const cookie=established.headers.get("set-cookie")?.split(";",1)[0] ?? "";
    assert.equal(cookie.startsWith("zeroos_session="),true);
    assert.equal((await fetch(conversations,{headers:{...browser,Cookie:cookie}})).status,200);
    const replay=await fetch(url+"/session",{headers:exchange});
    assert.equal(replay.status,401);
    assert.equal(replay.headers.has("set-cookie"),false);
    console.log("actual disabled-Identity browser exchange passed on the staged loopback API");
    assert.equal(gate.facts.port,port);
    assert.equal(gate.facts.pid,process.pid);
    await assert.rejects(gate.open,/authorization/);
  } else {
    await assert.rejects(gate.open,/authorization/);
    assert.equal(checked,mode==="bad-stamp");
    await assert.rejects(()=>fetch(url+"/health"));
  }
  console.log("actual staged API fixture passed",mode);
  if (mode === "not-authorized") process.exit(0);
  process.kill(process.pid,"SIGTERM");
} else {
  for (const mode of ["open","not-authorized","bad-stamp","markers","api-home"]) {
    test("Actual API staged startup "+mode,async t=>{
      const root=await fs.mkdtemp("/private/tmp/zeroos-maintenance-test-");
      t.after(()=>fs.rm(root,{recursive:true,force:true}));
      const fixtureHome=path.join(root,"home"), tmp=path.join(root,"tmp");
      const home=mode==="api-home"?path.join(root,"api-home"):fixtureHome;
      await Promise.all([...new Set([fixtureHome,home,tmp])].map(dir=>fs.mkdir(dir,{mode:0o700})));
      const result=spawnSync(process.execPath,["--import","tsx",SELF,"--api-fixture-child",root,mode],{
        cwd:path.resolve(path.dirname(SELF),".."),env:{PATH:"/usr/bin:/bin",HOME:home,TMPDIR:tmp},
        encoding:"utf8",timeout:20_000,stdio:["ignore","pipe","pipe"],
      });
      assert.equal(result.status,0,result.stdout+result.stderr+String(result.error??""));
      assert.match(result.stdout,/actual staged API fixture passed/);
    });
  }
}
