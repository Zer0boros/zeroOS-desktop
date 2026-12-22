"""Exercise the installed issuer process path with a sealed disposable app pair.

The qualification supplies a temporary account, synthetic approval and local
Keychain material. The actual issuer, controller, Node API, stamp, process
and socket proofs run unchanged. Only the qualification controller and API
bind disposable ports. No production account, signing or service is used.
"""
from contextlib import ExitStack, suppress, contextmanager
import json
import os
from pathlib import Path
import runpy
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
from time import monotonic, sleep
from traceback import format_exc
from types import SimpleNamespace
from unittest.mock import patch

if __name__=='__main__' and sys.argv[1:2]==['--qualify-native-issuer']:
    scripts = Path(__file__).resolve(strict=True).parent
    if len(sys.argv)!=5 or str(scripts)!=sys.argv[2]:
        raise SystemExit(2)
    sys.path.insert(0,str(scripts))

import desktop_release
from frontend_resources import write_manifest
import installed_controller_handoff
from installed_controller_handoff import code_directory_hash
import installer_apply
from installer_fixture_scope import maintenance_custody_test_root, owner_qualification_run, projection_test_root
from installer_issuer_runtime import issuer_bundle, issuer_entry
from installer_j5_probe import open_fixture_log, previous_probe_client, previous_probe_tempfiles
from installer_launcher_handoff import HandoffRefusal, group_gone, release_node, wait_for
from installer_maintenance_engine import canonical, place_record, read_object
from installer_maintenance_transport import ProofError, inspect_process
from installer_packaged_test_layout import _app, _clone, build_native_template
import installer_production_issuer as issuer
import installer_previous_api
import local_signing
import native_installation
import phone_link
import release_preflight
import restore_promotion
from rollback_kit import inventory
from validation_network import loopback_job_arguments


_NAME = 'installer-native-issuer.test.py'
_ENV = {'PATH':'/usr/bin:/bin','LC_ALL':'C'}
_API_START_FAILURE = 'Unexpected disposable API startup failure.'
_SLOW_PUBLICATION_SECONDS = 34


@contextmanager
def _timed(label):
    # Only the direct disposable exercise emits diagnostics. No paths, keys or user data.
    if __name__ != '__main__' or sys.argv[1:2] != ['--qualify-native-issuer']:
        yield
        return
    start = monotonic()
    print(f'J5 start {label}', flush=True)
    try:
        yield
    finally:
        print(f'J5 elapsed {label} {monotonic() - start:.3f}s', flush=True)


def _helpers(source):
    return runpy.run_path(str(source/'scripts/installer-production-issuer.test.py'))


def _run(arguments, *, root, timeout=30):
    env = {**_ENV, 'HOME':str(root/'home'), 'TMPDIR':str(root/'tmp'), 'TSX_DISABLE_CACHE':'1'}
    result = subprocess.run(arguments, cwd=root, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        with (root/'failing-process.log').open('ab') as log:
            log.write(result.stderr)
        raise RuntimeError('The private process fixture refused its startup.')


def _api_inputs(root, runtime, projection, source, node, app, api_port, *, initialize):
    from installer_maintenance_engine import digest
    for item in projection.iterdir():
        target = runtime/item.name
        if item.is_dir() and not item.is_symlink():
            shutil.copytree(item,target)
        elif item.name=='node_modules':
            _run(['/bin/cp','-cR',str(item.resolve(strict=True)),str(target)],root=root,timeout=90)
        elif item.is_file() and not item.is_symlink():
            shutil.copyfile(item,target)
    release = node.parents[3]
    packaged_node = runtime/'runtime/node/bin/node'
    packaged_node.parent.mkdir(parents=True)
    _clone(node,packaged_node)
    packaged_node.chmod(0o500)
    pin = release/'runtime-manifest.json'
    shutil.copyfile(pin,runtime/pin.name)
    release_node(runtime,digest(pin.read_bytes()))

    # Use a disposable account binding inside the projected source. The entry,
    # Identity checkpoint reader, application and socket code remain the real owners.
    home, data, config = root/'home', root/'data', root/'config'
    selected = {'mode':'production-required','scope':'production','home':str(home),
                'root':str(data),'configurationDirectory':str(config),'workspaceParent':str(root)}
    selection = runtime/'server/identitySelection.ts'
    before, separator, _ = selection.read_text().partition('export function selectRequiredIdentity()')
    if not separator:
        raise ValueError('The disposable account adapter no longer matches the source.')
    selection.write_text(before+'export function selectRequiredIdentity(){\n'
        'binding=new RequiredRootBinding(Object.freeze('+json.dumps(selected)+') as RequiredSelection);\n'
        'return binding;\n}\n')
    (runtime/'api-port-prelude.mjs').write_text(
        "import http from 'node:http';import os from 'node:os';\n"
        "const account=os.userInfo(),listen=http.Server.prototype.listen;\n"
        'os.userInfo=()=>({...account,homedir:'+json.dumps(str(home))+'});\n'
        "http.Server.prototype.listen=function(port,host,...rest){\n"
        " if(port!==8787||host!=='127.0.0.1')throw Error('Unexpected fixture bind');\n"
        f" return listen.call(this,{api_port},host,...rest);\n}};\n")
    # The test helper adapts the account and the qualification flag. Verification
    # uses the exact product module and its real kernel peer + code-signature checks.
    scripts = runtime/'scripts'
    peer = scripts/'installer-api-peer.py'
    shutil.copyfile(source/'scripts/installer-api-peer.py',peer)
    product = peer.read_text()
    first, separator, _ = product.partition("if __name__ == '__main__':")
    if not separator:
        raise ValueError('The staged API peer entry changed.')
    peer.write_text(first+
        'from types import SimpleNamespace\n'
        'from installed_controller_handoff import cutover_binding\n'
        f'fixture={str(root)!r}\napp={str(app)!r}\n'
        'pwd=SimpleNamespace(getpwuid=lambda _uid:SimpleNamespace(pw_dir=fixture+"/home"))\n'
        'def qualification_binding(_directories, release, inventory):\n'
        '    from installer_fixture_scope import maintenance_custody_test_root\n'
        '    maintenance_custody_test_root(fixture)\n'
        '    application=Path(app)\n'
        '    _check_signature(application)\n'
        '    binding=cutover_binding(application)\n'
        '    if not binding["qualification"] or binding["releaseID"]!=release or binding["inventorySHA256"]!=inventory:\n'
        '        raise ValueError()\n'
        '    return binding\n'
        '_matching_binding=qualification_binding\n'+separator+product.split(separator,1)[1])
    for script in (source/'scripts').glob('*.py'):
        if script.name!='installer-api-peer.py' and '.test.' not in script.name and script.is_file():
            shutil.copyfile(script,scripts/script.name)
    # The API uses the same staging location as a product Python. The existing
    # verified fixture Python provides the test binary, with no CLT install stub.
    python = runtime/'runtime/python'
    shutil.copytree(release/'runtime/python',python,symlinks=True)
    if not initialize:
        return
    config_doc = {'dataRoot':str(data),'layoutVersion':1}
    (config/'config.json').write_bytes(canonical(config_doc))
    place_record(data/'.zeroos-root.json',
                 {'product':'zeroOS','layoutVersion':1,'createdAt':'2024-01-01T00:00:00.000Z'})
    (data/'identity/store.json').unlink()
    helper = runtime/'fixture-identity.mjs'
    helper.write_text('import {initializeIdentityStore} from "./server/identity.ts";\n'
                      f'await initializeIdentityStore({str(data/"identity")!r});\n')
    _run(loopback_job_arguments([str(packaged_node),'--import',str(runtime/'node_modules/tsx/dist/loader.mjs'),
                                  str(helper)]),root=root)


def _stage(root, source, projection, node, template, binary, *, fault='none', fail_api_start=False):
    root=maintenance_custody_test_root(root)
    projection_test_root(projection.parent)
    if not binary.is_relative_to('/private/tmp'):
        bundle=issuer_bundle(binary)
        owner_qualification_run(bundle.parent.parent)
        if bundle.parent.name!='authority':
            raise ValueError('Choose the exact prepared Owner signer.')
    if (source.resolve(strict=True)!=source or projection.resolve(strict=True)!=projection
            or projection.name!='api-source' or binary.resolve(strict=True)!=binary or not binary.is_file()):
        raise ValueError('Choose the exact disposable qualification artifacts.')
    helpers = _helpers(source)
    if fault not in ('none','precommit','crash:checks-passed'):
        raise ValueError('Choose a fixed disposable issuer case.')
    if fail_api_start and (fault!='none' or not binary.is_relative_to('/private/tmp')):
        raise ValueError('The startup regression uses only the ad-hoc update fixture.')
    with _timed('fixture setup'):
        fixture = helpers['setup'](root,fault,synthetic_entry=False)
    (root/'tmp').mkdir(mode=0o700)
    place_record(root/'native-qualification.json',{'source':str(source)})
    from installer_packaged_test_layout import stage_fixture_issuer
    with _timed('issuer staging'):
        entry = stage_fixture_issuer(binary,issuer_entry(fixture.incoming[0]))
    pin = code_directory_hash(entry)
    for number, package in enumerate((fixture.previous, fixture.incoming),1):
        directory = package[0]
        manifest_path = directory/'fixture-package.json'
        manifest = read_object(manifest_path)
        runtime = directory/'releases'/manifest['releaseID']
        runtime.chmod(0o700)
        # Even the ordinary update can roll back and must restart its previous release.
        with _timed(f'API inputs {number}'):
            _api_inputs(root,runtime,projection,source,node,fixture.applications/'zeroOS.app',
                        fixture.ports[2],initialize=number==2)
        if number==1 and fail_api_start:
            # This restored API must prove both denials before it can serve health.
            reader = runtime/'scripts/startup-entry.mjs'
            reader.rename(reader.with_name('original-entry.mjs'))
            reader.write_text(
                "import fs from 'node:fs';import net from 'node:net';\n"
                'const denied=e=>["EPERM","EACCES"].includes(e.code);\n'
                'let blocked=false;\n'
                'try { fs.closeSync(fs.openSync('+json.dumps(str(root/'data/fixture-content'))+',"r+")); }\n'
                'catch(e) { if(!denied(e))throw e; blocked=true; }\n'
                'if(!blocked)throw Error("Restored data was writable");\n'
                'await new Promise((ok,refuse)=>{ const probe=net.connect(1,"127.0.0.1");\n'
                'probe.on("connect",()=>{probe.destroy();refuse(Error("Outbound access was allowed"));});\n'
                'probe.on("error",e=>denied(e)?ok():refuse(e)); });\n'
                "await import('./original-entry.mjs');\n")
        if number==2 and fail_api_start:
            (runtime/'scripts/maintenance-api-installed-entry.mjs').write_text(
                'throw new Error('+json.dumps(_API_START_FAILURE)+');\n')
        frontend = runtime/'frontend'
        frontend.mkdir()
        for page in ('index.html','zer0.html'):
            (frontend/page).write_text(f'<html>Verified {page}</html>')
        digest = write_manifest(frontend)['digest']
        manifest['frontendDigest'] = digest
        # The native controller uses the signed frontend resources itself. The
        # production resolver also requires this fixed frontend helper binding.
        frontend_helper = runtime/'native/frontend/zeroos-frontend'
        frontend_helper.parent.mkdir(parents=True)
        shutil.copy2(template/'zeroos-frontend',frontend_helper)
        (runtime/'frontend-service.json').write_bytes(canonical(
            {'schema':1,'digest':digest,'helperSha256':native_installation.sha(frontend_helper)}))
        evidence = directory/'release-inventory.json'
        evidence.unlink()
        with _timed(f'inventory {number}'):
            desktop_release.write_release_inventory(runtime,evidence)
        evidence.chmod(0o600)
        manifest['runtimeInventorySha256'] = native_installation.sha(evidence)
        release = SimpleNamespace(id=manifest['releaseID'],inventory_sha256=manifest['runtimeInventorySha256'],
                                  frontend_digest=digest)
        with _timed(f'apps {number}'):
            for role, name in zip(('controller','viewer'),native_installation.APPS):
                (directory/name/'release').unlink()
                _app(directory/name,role,release,pin,template,number)
            manifest['apps'] = {name:inventory(directory/name) for name in native_installation.APPS}
        if number==2:
            manifest['cutover'] = {'issuerCDHash':pin,'issuerSHA256':native_installation.sha(entry),'issuerProfileSHA256':'6'*64}
        else:
            slots = native_installation.targets(fixture.applications,fixture.home,manifest['releaseID'])
            with _timed('previous release copy'):
                shutil.copytree(runtime,slots['runtime'],dirs_exist_ok=True)
            shutil.copyfile(evidence,slots['inventory'])
            for name in native_installation.APPS:
                (fixture.applications/name/'release').unlink()
                shutil.copytree(directory/name,fixture.applications/name,dirs_exist_ok=True)
        manifest_path.write_bytes(canonical(manifest))
    return helpers['Fixture'](root)


def _launch_api(launch, command, env, descriptors, *, loopback_wrapper, **options):
    if loopback_wrapper is None:
        return launch(command,env,descriptors,**options)

    node = command[0]
    wrapped = loopback_wrapper(command)
    child = launch(wrapped,env,descriptors,**options)
    start = None

    def node_exec():
        nonlocal start
        if child.poll() is not None:
            raise HandoffRefusal('The disposable API launcher exited before the Node exec.')
        try:
            process = inspect_process(child.pid)
        except ProofError:
            return None
        if (process.pid!=child.pid or process.group!=child.pid or process.session!=child.pid
                or process.uid!=os.getuid() or (start is not None and process.start!=start)
                or process.executable not in (wrapped[0],node)):
            raise HandoffRefusal('The disposable API launcher changed identity.')
        start = process.start
        return process if process.executable==node else None

    try:
        # Popen only waits for sandbox-exec. The issuer must inspect Node itself.
        wait_for(node_exec,seconds=4)
    except BaseException:
        # The issuer has not received this Popen child yet. It is ours to reap.
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=5)
        wait_for(lambda: group_gone(child.pid) or None,seconds=3)
        raise
    return child


def _native_main(*, authority_factory=None, measure_witness=False, fixture_helpers=None, loopback_wrapper=None):
    entry=Path(sys.executable).resolve(strict=True)
    root=maintenance_custody_test_root(issuer_bundle(entry).parent.parent)
    source=Path(read_object(root/'native-qualification.json')['source'])
    if source.resolve(strict=True)!=source:
        raise ValueError('The private source fixture changed.')
    if authority_factory is not None and fixture_helpers is None:
        raise ValueError('The Owner qualification needs embedded test helpers.')
    if measure_witness and (authority_factory is None or loopback_wrapper is None):
        raise ValueError('The Owner witness needs the signed isolated test profile.')
    helpers=_helpers(source) if fixture_helpers is None else fixture_helpers
    fixture=helpers['Fixture'](root)
    if entry!=issuer_entry(fixture.incoming[0]):
        raise ValueError('Wrong disposable issuer.')
    args=(fixture.home,fixture.applications,fixture.open_package(fixture.incoming),fixture.open_package(fixture.previous))
    real_start = issuer.InstalledDriver.start_closed
    service_alive = issuer.InstalledDriver.service_alive
    launch = issuer.spawn_owned_service

    def packages(request):
        if (request.incoming,request.previous)!=(fixture.incoming,fixture.previous):
            raise ValueError('The request escaped its fixture.')
        return args

    def api_command(command, env, descriptors, **kwargs):
        runtime=Path(kwargs['cwd'])
        entry=runtime/'scripts/maintenance-api-installed-entry.mjs'
        if str(entry) not in command or not runtime.is_relative_to(root):
            raise ValueError('Unexpected disposable API.')
        command=[*command[:3],'--import',str(runtime/'api-port-prelude.mjs'),*command[3:]]
        return _launch_api(launch,command,{**env,'TMPDIR':str(root/'tmp'),'TSX_DISABLE_CACHE':'1'},
                           descriptors,loopback_wrapper=loopback_wrapper,**{**kwargs,'stdout': diagnostics})

    def start(driver, plan, stamp):
        try:
            staged=real_start(driver,plan,stamp)
        except Exception:
            with suppress(OSError):
                diagnostics.write(format_exc().encode('utf-8'))
            raise
        # This record is evidence for the test runner. Both real listeners have
        # already been independently attributed and checked by the owners.
        value={'controller':list(staged.controller.ports),'api':staged.api.port,
               'groups':[staged.controller.process.group,staged.api.process.group]}
        place_record(root/'actual-listeners.json',value)
        if fixture.scenario['fault']=='precommit':
            raise issuer.CutoverRefusal('The disposable issuer stopped before commit.')
        return staged

    def serving(driver, role, ports):
        return service_alive(driver,role,read_object(root/'actual-listeners.json')['controller']
                             if role=='controller' else ports)

    with ExitStack() as stack:
        diagnostics=stack.enter_context(open_fixture_log(root,'api-diagnostics.log'))
        overrides = (
            (issuer,'LIVE_UPDATES_ENABLED',True),(issuer,'PORTS',fixture.ports),
            (issuer,'_ordinary_selected',lambda _release: fixture.selected_paths()),
            (issuer,'_packages',packages),
            (issuer,'MacAuthority',authority_factory or (lambda: helpers['Authority'](root))),
            (issuer,'spawn_owned_service',api_command),(issuer.InstalledDriver,'start_closed',start),
            (issuer.InstalledDriver,'service_alive',serving),
            (installer_apply,'_open_package',fixture.open_package),(release_preflight,'installed_release',fixture.installed),
            (native_installation,'helper',lambda *_args: None),
            (desktop_release,'verify_release',lambda *_args,**_kwargs: {}),
            (restore_promotion,'require_clean_off',lambda _home: None),
            (local_signing,'verify_signed',lambda *_args: None),
        )
        if sys.argv[1:] == [issuer.NATIVE_FLAGS[0]]:
            prior_spawn = stack.enter_context(previous_probe_client())
            overrides += ((installer_previous_api,'spawn_owned_service',prior_spawn),
                          (installer_previous_api,'tempfile',previous_probe_tempfiles(root)))
        if not measure_witness:
            overrides += ((issuer.InstalledDriver,'witness',lambda _driver: {'trust':'d'*64,'vpn':'e'*64}),)
        controller_launch = installed_controller_handoff.spawn_owned_service
        def controller_command(command, *args, **kwargs):
            executable = fixture.applications/'zeroOS.app/Contents/MacOS/zeroOS'
            if Path(command[0])!=executable or command[1:2]!=['--installer-maintenance']:
                raise ValueError('Unexpected disposable controller.')
            if loopback_wrapper is not None:
                command=loopback_wrapper(command)
            return controller_launch(command,*args,**{**kwargs,'stderr':diagnostics})
        overrides += ((installed_controller_handoff,'spawn_owned_service',controller_command),)
        if measure_witness:
            observe = phone_link._json
            def witness_command(command, runner):
                if command[0]!=phone_link.TAILSCALE or command[1:] not in (['status','--json'],['serve','status','--json']):
                    raise ValueError('The qualification witness is read-only.')
                return observe(loopback_wrapper(command),runner)
            overrides += ((phone_link,'_json',witness_command),)
        for owner,name,value in overrides:
            stack.enter_context(patch.object(owner,name,value))
        if authority_factory is None and fixture.scenario['fault']=='none' and sys.argv[1:]==[issuer.NATIVE_FLAGS[0]]:
            commit=issuer.InstalledCutover._commit_publication
            delayed=False

            def commit_after_delay(engine):
                nonlocal delayed
                api, controller = engine.driver.api, engine.driver.controller
                if not delayed and api is not None and controller is not None:
                    delayed=True
                    started=monotonic()
                    sleep(_SLOW_PUBLICATION_SECONDS)
                    if not api.closed() or not controller.check(503):
                        raise RuntimeError('A maintenance listener did not stay closed during slow publication.')
                    place_record(root/'slow-publication.json',{'elapsedSeconds':int(monotonic()-started)})
                return commit(engine)

            stack.enter_context(patch.object(issuer.InstalledCutover,'_commit_publication',commit_after_delay))
        if fixture.scenario['fault']=='crash:checks-passed':
            advance=issuer.InstalledCutover._advance
            def interrupt(engine, record, status, *args, **kwargs):
                advance(engine,record,status,*args,**kwargs)
                if status=='checks-passed':
                    os.kill(os.getpid(),signal.SIGKILL)
            stack.enter_context(patch.object(issuer.InstalledCutover,'_advance',interrupt))
        return issuer.main(sys.argv[1:])


def _qualify_case(root, source, projection, node, template, binary, owner, *, label, fault):
    with _timed(f'{label} stage'):
        fixture=_stage(root,source,projection,node,template,binary,fault=fault,fail_api_start=label=='unexpected-startup')
    historical = {}
    if label == 'update':
        releases = fixture.home/native_installation.SUPPORT/'releases'
        assert len(tuple(releases.iterdir())) > 0
        for number in range(37):
            folder = releases/f'historical-{number:02d}'/'.zeroos-runtime'
            folder.mkdir(parents=True, mode=0o700)
            path = folder/'launcher.lock'
            mode = 0o644 if number < 12 else 0o600
            path.touch(mode=mode)
            path.chmod(mode)
            historical[path] = path.lstat()
        paths = installed_controller_handoff.installation_lock_paths(
            fixture.home/native_installation.SUPPORT, root/'config', root/'data')
        assert len(paths) == 41
    with _timed(f'{label} exercise'):
        owner['_case'](root,fixture,label)
    if historical:
        delay = read_object(root/'slow-publication.json')
        assert delay['elapsedSeconds'] >= _SLOW_PUBLICATION_SECONDS
        print('PASS: closed native listeners survived a publication delay longer than the prior deadline.',flush=True)
        paths = installed_controller_handoff.installation_lock_paths(
            fixture.home/native_installation.SUPPORT, root/'config', root/'data')
        assert len(paths) == 42 and historical.keys() <= set(paths)
        for path, before in historical.items():
            after = path.lstat()
            assert os.path.samestat(before, after) and stat.S_IMODE(before.st_mode) == stat.S_IMODE(after.st_mode)
        print('PASS: real native custody retained all 42 locks and preserved their modes and inodes.',flush=True)
    if label=='unexpected-startup':
        diagnostics = (root/'api-diagnostics.log').read_bytes()
        assert ('Error: '+_API_START_FAILURE).encode() in diagnostics
    print(f'PASS: confined J5 {label} and process retirement.',flush=True)


def qualify(source, projection, node):
    projection_test_root(projection.parent)
    if source.resolve(strict=True)!=source or projection.resolve(strict=True)!=projection or projection.name!='api-source':
        raise ValueError('Choose the exact disposable API projection.')
    helper=runpy.run_path(str(source/'scripts/installer-lock-custody-launchd.test.py'))
    owner=runpy.run_path(str(source/'scripts/installer-owner-qualification.py'))
    with tempfile.TemporaryDirectory(prefix='zeroos-launcher-build-',dir='/private/tmp') as build:
        with _timed('build template'):
            template=build_native_template(Path(build),source,frontend_probe=True)
        with _timed('build issuer'):
            binary=helper['_build'](Path(build),source/'scripts',entry=_NAME,
                                    extra=('installer_production_issuer','installer_packaged_test_layout','installer_j5_probe'))
        cases = {}
        failed = []
        for label,fault in (*owner['SCENARIOS'],('unexpected-startup','none')):
            # The ad-hoc controller admits only the existing disposable custody grammar.
            root=Path('/private/tmp')/('zeroos-maintenance-test-'+secrets.token_hex(8))
            root.mkdir(mode=0o700)
            try:
                _qualify_case(root,source,projection,node,template,binary,owner,label=label,fault=fault)
            except Exception:
                print(format_exc(),file=sys.stderr,flush=True)
                owner['_prove_case_stopped'](root)
                failed.append(label)
                continue
            cases[label] = root
        if failed:
            raise RuntimeError('Disposable J5 failed: '+', '.join(failed))
        rehearsal=runpy.run_path(str(source/'scripts/installer-j5-dry-run.test.py'))
        with _timed('reboot and cleanup'):
            rehearsal['verify_reboot_and_cleanup'](source,owner,cases)


if __name__=='__main__':
    if sys.argv[1:] in ([flag] for flag in issuer.NATIVE_FLAGS):
        raise SystemExit(_native_main(loopback_wrapper=loopback_job_arguments))
    if len(sys.argv)==5 and sys.argv[1]=='--qualify-native-issuer':
        scripts,projection,node=map(Path,sys.argv[2:])
        if scripts.name!='scripts':
            raise SystemExit(2)
        qualify(scripts.parent,projection,node)
    else:
        raise SystemExit(2)
