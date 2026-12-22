// Production Supervisor, dispatch ownership and storage handler are composed
// here. Host commands and unrelated services remain synthetic.
import { assert, boot, supervisor, root, path, fs, barrier, turn, request } from './r09-5-fixture.js';
import type { CommandRunner } from '../server/volumes.js';

const roots = await import('../server/dataRoot.js');
const { ordinaryOperations } = await import('../server/ordinaryOperations.js');
const { createStorageHandler } = await import('../server/routes/storage.js');
const { storageTelemetry } = await import('../server/storageTelemetry.js');
const ram = await import('../server/ramPolice.js');

const listBefore = `/dev/disk1 (internal, physical):
   0: GUID_partition_scheme *1.0 TB disk1
   1: Apple_APFS Container disk2 999 GB disk1s1
/dev/disk4 (external, physical):
   0: GUID_partition_scheme *2.0 TB disk4
   1: EFI EFI 210 MB disk4s1
   2: Apple_APFS Container disk5 1.9 TB disk4s2
/dev/disk5 (synthesized):
   0: APFS Container Scheme - +1.9 TB disk5
                                 Physical Store disk4s2
   1: APFS Volume DataA 100 GB disk5s1
   2: APFS Volume DataB 100 GB disk5s2
`;
const listAfter = `/dev/disk1 (internal, physical):
   0: GUID_partition_scheme *1.0 TB disk1
   1: Apple_APFS Container disk2 999 GB disk1s1
`;
const apfs = `APFS Containers (1 found)
+-- Container disk5 synthetic
    APFS Container Reference: disk5
    +-< Physical Store disk4s2
    |   APFS Physical Store Disk: disk4s2
    +-> Volume disk5s1
    |   APFS Volume Disk (Role): disk5s1
    +-> Volume disk5s2
        APFS Volume Disk (Role): disk5s2
`;
const infos: Record<string, string> = {
  disk1: 'Device Identifier: disk1\nWhole: Yes\nDevice Location: Internal\n',
  disk1s1: 'Device Identifier: disk1s1\nVolume Name: Macintosh HD\nMounted: Yes\nMount Point: /\nFile System Personality: APFS\nDevice Location: Internal\nPart of Whole: disk1\nVolume UUID: internal\n',
  disk4: 'Device Identifier: disk4\nMedia Name: Portable NVMe\nWhole: Yes\nMounted: No\nMount Point: Not applicable\nDevice Location: External\n',
  disk4s1: 'Device Identifier: disk4s1\nMounted: No\nDevice Location: External\nPart of Whole: disk4\n',
  disk4s2: 'Device Identifier: disk4s2\nMounted: No\nDevice Location: External\nPart of Whole: disk4\nAPFS Container Reference: disk5\n',
  disk5: 'Device Identifier: disk5\nWhole: Yes\nMounted: No\nDevice Location: External\n',
  disk5s1: 'Device Identifier: disk5s1\nVolume Name: DataA\nMounted: Yes\nMount Point: /Volumes/DataA\nFile System Personality: APFS\nDevice Location: External\nPart of Whole: disk5\nAPFS Container Reference: disk5\nVolume UUID: data-a\n',
  disk5s2: 'Device Identifier: disk5s2\nVolume Name: DataB\nMounted: Yes\nMount Point: /Volumes/DataB\nFile System Personality: APFS\nDevice Location: External\nPart of Whole: disk5\nAPFS Container Reference: disk5\nVolume UUID: data-b\n',
};
const dfBefore = `Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/disk1s1 1000000 400000 600000 40% /
/dev/disk5s1 2000000 500000 1500000 25% /Volumes/DataA
/dev/disk5s2 2000000 500000 1500000 25% /Volumes/DataB
`;
const dfAfter = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk1s1 1000000 400000 600000 40% /\n';

let ejected = false;
let ejectCalls = 0;
let holdCommand: ReturnType<typeof barrier> | null = null;
let commandEntered: ReturnType<typeof barrier> | null = null;
const run: CommandRunner = async (command, args) => {
  if (command === '/usr/sbin/diskutil' && args[0] === 'list') return ejected ? listAfter : listBefore;
  if (command === '/usr/sbin/diskutil' && args[0] === 'apfs') return apfs;
  if (command === '/usr/sbin/diskutil' && args[0] === 'info') return infos[(args[1] ?? '').replace('/dev/', '')] ?? '';
  if (command === '/bin/df' && args.length === 1) return ejected ? dfAfter : dfBefore;
  if (command === '/bin/df') return '/dev/disk1s1 1000000 400000 600000 40% /\n';
  if (command === '/usr/sbin/diskutil' && args[0] === 'eject') {
    ejectCalls += 1;
    commandEntered?.release();
    await holdCommand?.promise;
    ejected = true;
    return 'Disk ejected';
  }
  throw new Error(`Unexpected synthetic command: ${command} ${args.join(' ')}`);
};

const runtime = path.join(root, 'runtime', 'python');
await fs.mkdir(path.dirname(runtime), { recursive: true });
await fs.writeFile(runtime, 'synthetic');
const storage = createStorageHandler({ volumeOptions: { platform: 'darwin', run }, runtimeDependencies: async () => [runtime] });
const eject = () => request('/storage/volumes/eject', { volumeId: '/dev/disk5s2' }, 'POST', [storage]);
let groups = 0;
const pass = (message: string) => console.log(`PASS ${++groups}: ${message}`);

try {
  await boot();
  await storageTelemetry.stop();
  ram.stopMonitor();
  holdCommand = barrier();
  commandEntered = barrier();
  const active = eject();
  await commandEntered.promise;
  assert.equal(ejectCalls, 1);
  assert.equal((await eject()).status, 409);
  assert.equal(roots.beginDataRootTransition(), null);
  assert.equal((await request('/lifecycle/stop')).status, 202);
  await turn();
  assert.equal(supervisor.status().lifecycle, 'stopping');
  let stopped = false;
  const draining = supervisor.waitForCurrentTransition().then(() => { stopped = true; });
  await turn();
  assert.equal(stopped, false);
  holdCommand.release();
  assert.equal((await active).status, 200);
  await draining;
  assert.equal(supervisor.status().lifecycle, 'off');
  assert.equal(ordinaryOperations.hasWork(), false);
  pass('eject owns ordinary/root admission through command and refresh; Stop drains it and concurrent eject/root transition cannot bypass ownership');

  ejected = false;
  holdCommand = null;
  commandEntered = null;
  const exclusive = roots.beginDataRootTransition();
  assert.ok(exclusive);
  const beforeConflict = ejectCalls;
  assert.equal((await eject()).status, 409);
  assert.equal(ejectCalls, beforeConflict);
  exclusive();
  assert.equal((await eject()).status, 409);
  assert.equal(ejectCalls, beforeConflict);
  pass('data-root transition and legitimate OFF lifecycle both reject eject before host-command execution');

  assert.equal((await request('/lifecycle/start')).status, 202);
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready');
  assert.equal((await eject()).status, 200);
  assert.equal(ejectCalls, beforeConflict + 1);
  assert.equal((await request('/lifecycle/stop')).status, 202);
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off');
  pass('a later READY lifecycle admits a fresh independently checked eject without self-drain');
  console.log(`COMPLETE ${groups} groups`);
} finally {
  holdCommand?.release();
  await supervisor.waitForCurrentTransition().catch(() => undefined);
  storageTelemetry.close();
  ram.stopMonitor();
}
