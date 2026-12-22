// Actual index/routes/Identity/HostEntry/Supervisor; qualificationStartup is replaced entirely; Python selection and root binding are NOT exercised.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';

test('full backend qualification composition uses real admission and ordinary OFF', async (t) => {
  const root=await fs.mkdtemp('/private/tmp/run65-backend-');
  const home=path.join(root,'home'), data=path.join(root,'data');
  await fs.mkdir(path.join(home,'.zeroos'),{recursive:true});await fs.mkdir(data);
  process.env.HOME=home;process.env.XDG_CONFIG_HOME=home;process.env.XDG_DATA_HOME=home;
  process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR=path.join(root,'no-model');
  await fs.writeFile(path.join(home,'.zeroos/config.json'),JSON.stringify({dataRoot:data,layoutVersion:1}));
  const owner=await import('../server/identity.js');
  const { initializeIdentityStore }=owner;
  let observed: ReturnType<typeof owner.createIdentityRuntime>;
  mock.module('../server/identity.js',{namedExports:{...owner,createIdentityRuntime:(options:Parameters<typeof owner.createIdentityRuntime>[0])=>(observed=owner.createIdentityRuntime(options))}});
  await initializeIdentityStore(path.join(data,'identity'));
  const listener=net.createServer();await new Promise<void>(r=>listener.listen(0,'127.0.0.1',r));
  const port=(listener.address() as net.AddressInfo).port;await new Promise<void>(r=>listener.close(()=>r()));
  process.env.ZEROOS_API_PORT=String(port);
  mock.module('../server/qualificationStartup.js',{namedExports:{qualification:process.env.RUN65_OFF==='1'?null:{root:data,home,uid:process.getuid!()}}});
  await import('../server/index.js');
  t.after(()=>{process.kill(process.pid,'SIGTERM');});
  const base=`http://127.0.0.1:${port}`;
  const health=await fetch(base+'/health');assert.equal(health.status,200);
  // No fixture session/Admin/native confirmation: protected callers must refuse.
  const denied=await fetch(base+'/conversations',{headers:{Origin:'http://127.0.0.1:8090'}});assert.notEqual(denied.status,200);
  const store=JSON.parse(await fs.readFile(path.join(data,'identity/store.json'),'utf8'));
  assert.equal(store.authRun.state,'clean'); // No authenticated session was issued.
  assert.equal(observed!.state,process.env.RUN65_OFF==='1'?'disabled':'ready');
  console.log(`FULL_BACKEND_IDENTITY_${process.env.RUN65_OFF==='1'?'OFF':'ON'} real authority, no sessions issued; startup selection mocked; Python gate/root guard not covered`);
  // Existing production signal shutdown closes the real Identity owner and server.

});
