"""Disposable actual launcher.main driver; injected child custody, real guarded HTTP.
No service/native UI/root/model operation. Called only by identityLauncher.test.ts.
"""
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from unittest import mock
from urllib.parse import urlsplit
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher
import rollback_kit
from controller_intents import ControllerIntents, LauncherLifecycleOrder
from host_entry import HostLane

config = json.loads(sys.stdin.readline())
endpoint=urlsplit(config['origin'])
assert endpoint.scheme=='http' and endpoint.hostname=='127.0.0.1' and endpoint.port
launcher.API = config['origin']
launcher.SESSION = config['launcher']
launcher.lifecycle_order = LauncherLifecycleOrder()
launcher.requested_exit = False
mode = config['mode']
if mode == 'observe':
    output = io.StringIO()
    intents = ControllerIntents(launcher.request, launcher.owned_api, io.StringIO(), output, start_reader=False)
    intents.handle({'action': 'observe', 'nonce': 'fixture'})
    print(output.getvalue().strip())
    sys.exit(0)
if mode == 'stop':
    with mock.patch.object(launcher,'log'):
        off=launcher.graceful_stop(deadline=launcher.time.monotonic()+1)
    print(json.dumps({'off':off}))
    sys.exit(0)

with tempfile.TemporaryDirectory(prefix='identity-launcher-') as tmp:
    base = Path(tmp).resolve()
    root = base / 'release'
    root.mkdir()
    # The launcher deliberately uses the OS account for legacy locks. Give that
    # boundary a disposable account so these tests cannot touch an installed pair.
    fixture_home = base / 'account'
    (fixture_home / launcher.SUPPORT).mkdir(parents=True)
    (root/'node_modules/tsx/dist').mkdir(parents=True)
    (root/'node_modules/tsx/dist/loader.mjs').write_text('// inert fixture')
    # Packaged profile: build the helper inventory the way a package provides it
    # (release.inventory.json beside the release, pinned by the native controller).
    def packaged_helpers(release):
        runtime = release / '.zeroos-runtime'
        runtime.mkdir(exist_ok=True)
        for prefix in ('coding-recovery-observer', 'coding-build-gate', 'zeroos-volume-identity'):
            data = ('inert fixture ' + prefix).encode()
            helper = runtime / (prefix + '-' + rollback_kit.digest(data))
            helper.write_bytes(data)
            helper.chmod(0o700)
        rows = rollback_kit.inventory(release)
        raw = json.dumps({'schema': 1, 'files': rows, 'digest': rollback_kit.inventory_digest(rows)}).encode()
        (release.parent / (release.name + '.inventory.json')).write_bytes(raw)
        return rollback_kit.digest(raw)
    if not config.get('withoutInventory'):
        os.environ['ZEROOS_RELEASE_HELPER_INVENTORY_SHA256'] = packaged_helpers(root)
    children=[]; logs=[]; snapshots=[]; cleanup=[]; iterations=[0]
    lane = HostLane((json.dumps({'v':1,'key':config['key']})+'\n').encode())
    def spawn(*args, **kwargs):
        child=mock.Mock(pid=70000+len(children),stdout=io.BytesIO(b'fixture'))
        child.poll.return_value=None
        children.append(child)
        return child
    lifecycle_events = []
    send_request = launcher.request
    def observed_request(path, method='GET', **kwargs):
        if path == '/lifecycle/stop' and method == 'POST':
            lifecycle_events.append('stop-post')
        return send_request(path, method, **kwargs)
    def sleep(_):
        iterations[0]+=1
        if iterations[0] >= 4:
            if mode=='loss':children[0].poll.return_value=1
            else:
                if 'native-exit' not in lifecycle_events:
                    lifecycle_events.append('native-exit')
                launcher.on_signal(None,None)  # retained native unknown-confirmed fallback
    def clean(owned, **kwargs):
        # Real graceful_stop; only destructive process cleanup is injected.
        ok=launcher.graceful_stop(owned[0],deadline=launcher.time.monotonic()+1,**({'stop_already_requested':True} if kwargs.get('stop_already_requested') else {}))
        cleanup.append(ok)
        return ok
    publisher=mock.Mock();publisher.publish.side_effect=lambda state:snapshots.append(state)
    with contextlib.ExitStack() as stack:
        replacements={'ROOT':root,'layer_one_scope':lambda selection:(str(fixture_home),None),'port_busy':lambda p:False,'resolve_owned_node':lambda r:'/fixture/node',
          'resolve_frontend':lambda r:{'helper':root/'helper','manifest':root/'manifest','digest':'a'*64},
          'fixed_recovery_observer':lambda r:('/fixture/observer','b'*64),'build_run_environment':lambda *a:{},'volume_identity_environment':lambda *a:{},
          'handoff_browser_when_ready':lambda *a,**kw:launcher.owned_api(),
          'cleanup_owned_processes':clean,'request':observed_request,'log':lambda *a,**kw:logs.append(' '.join(map(str,a)))}
        if mode=='monitor':replacements['start_zeroos_once']=lambda:'starting'  # isolate the second Run18 defect on unchanged base
        for name,value in replacements.items():stack.enter_context(mock.patch.object(launcher,name,value))
        stack.enter_context(mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn))
        stack.enter_context(mock.patch.object(launcher.time,'sleep',side_effect=sleep))
        stack.enter_context(mock.patch.object(HostLane,'from_controller',return_value=lane))
        stack.enter_context(mock.patch.object(launcher.ControllerStartupPublisher,'from_stderr',return_value=publisher))
        # stdin stays open, but do not start a fixture reader thread racing JSON input.
        def intents(*args,**kwargs):return ControllerIntents(*args,**kwargs,start_reader=False)
        stack.enter_context(mock.patch.object(launcher,'ControllerIntents',side_effect=intents))
        code=launcher.main(profile='packaged-desktop',browser_handoff=False,start_zeroos=True,controller_intents=True,host_entry=True)
    lane.close()
    print(json.dumps({'code':code,'iterations':iterations[0],'lifecycleEvents':lifecycle_events,'cleanup':cleanup,'snapshots':snapshots,'startupError':any('STARTUP_ERROR' in s for s in logs)}))
