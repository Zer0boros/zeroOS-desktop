"""Exercise production Apply, issuer journals and recovery in an isolated layout.

The child entry substitutes platform package/account and native approval checks.
Native and Node listeners are substituted by owned loopback HTTP children. The
production dispatcher, lock custody, application journal, checkpoint, stamps,
and signed-outcome frame remain in the exercised path.
"""
from contextlib import ExitStack
from hashlib import sha256
import fcntl
import http.server
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
from threading import Thread
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import desktop_release
import installed_controller_handoff
import installer_apply as apply
import installer_checkpoint_set as checkpoints
import installer_maintenance_engine as maintenance
import installer_maintenance_fault_fixture as interruptions
import installer_previous_api
import installer_production_issuer as issuer
import installer_startup
import installer_transaction as publication
import local_signing
import native_installation as installation
import release_preflight
import restore_promotion
from installer_cutover import SignedUpdateRequest, read_signed_update_request
from installer_rollback_backup import RollbackBackupRefusal
from installer_fixture_scope import TREE, maintenance_custody_test_root, maintenance_test_root
from installer_issuer_runtime import issuer_entry
from installer_launcher_handoff import check_http, listener_owned
from installer_maintenance_transport import inspect_process
from rollback_kit import inventory


SOURCE=Path(__file__).resolve()
FAULTS={'none','precommit','postcommit','previous-timeout','retirement-unverified','observe-handoff',
        'nonzero-api','nonzero-controller','observe-rollback-locks','interrupt-config-restore','busy-rollback-lock'}
SITE_HEADERS={'Cache-Control':'no-store','Retry-After':'10'}
PREVIOUS='previous'
CANDIDATE='candidate'
SYNTHETIC_CDHASH='c'*40
HELPER_PIN='fixture-helper'


def fixture_document(path, value):
    path.write_bytes(maintenance.canonical(value))
    path.chmod(0o600)


def free_ports():
    with ExitStack() as stack:
        sockets=[stack.enter_context(socket.socket()) for _ in range(3)]
        for listener in sockets:
            listener.bind(('127.0.0.1',0))
        return tuple(listener.getsockname()[1] for listener in sockets)


def listener_main(folder, role):
    root=maintenance_test_root(folder)
    plan=maintenance.read_object(root/'fixture.json')
    if role not in ('controller','api','old'):
        raise ValueError('The fixture listener role is invalid.')
    active=role=='old'

    class Server(http.server.ThreadingHTTPServer):
        allow_reuse_address=True
        daemon_threads=True

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if not active:
                status,body=503,b'{"state":"maintenance"}'
            elif role=='controller':
                page='index.html' if self.server.server_port==plan['ports'][0] else 'zer0.html'
                status,body=200,('<html>Verified '+page+'</html>').encode()
            else:
                status,body=200,b'{"ok":true,"service":"zeroos-supervisor-api"}'
            self.send_response(status)
            if status==503:
                for key,value in SITE_HEADERS.items(): self.send_header(key,value)
            self.send_header('Content-Length',str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_POST=do_OPTIONS=do_CONNECT=do_GET

        def log_message(self,*_args):
            pass

    ports=plan['ports'][:2] if role=='controller' else plan['ports'][2:]
    with ExitStack() as stack:
        for port in ports:
            server=stack.enter_context(Server(('127.0.0.1',port),Handler))
            thread=Thread(target=server.serve_forever,kwargs={'poll_interval':.02},daemon=True)
            thread.start()
            stack.callback(server.shutdown)
        print('ready',flush=True)
        for command in sys.stdin:
            if command!='open\n' or active:
                return 1
            active=True
            print('open',flush=True)
    return 1 if active and plan['fault']=='nonzero-'+role else 0


class FixtureService:
    def __init__(self, root, role, ports):
        self.root,self.role,self.ports=root,role,ports
        self.child=subprocess.Popen([sys.executable,'-I','-B',str(SOURCE),'--fixture-listener',str(root),role],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=True,
            cwd=root,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
        try:
            if self.child.stdout.readline(16)!=b'ready\n':
                raise ValueError('Fixture listener did not start.')
            self.process=inspect_process(self.child.pid)
        except BaseException:
            self.close()
            raise

    def check(self, status):
        if self.role=='controller':
            return all(check_http(port,status,host_port=host,route='/') for port,host in zip(self.ports,(8080,8090)))
        return check_http(self.ports[0],status)

    def closed(self):
        return self.check(503)

    def prepare(self):
        if not self.closed():
            raise ValueError('Fixture API did not stay closed.')

    def verify_stamp_before_publication(self, _raw):
        if not self.check(503):
            raise ValueError('Fixture frontends did not stay closed.')

    def open(self):
        scenario=maintenance.read_object(self.root/'fixture.json')
        if self.role=='controller' and scenario['fault']=='postcommit':
            raise ValueError('Fixture frontend failed to open.')
        self.child.stdin.write(b'open\n')
        self.child.stdin.flush()
        if self.child.stdout.readline(16)!=b'open\n' or not self.check(200):
            raise ValueError('Fixture did not open its original listener.')

    def close(self):
        running=self.child.poll() is None
        self.child.stdin.close()
        self.child.stdout.close()
        return self.child.wait(timeout=6)==0 and running


class Authority:
    """Private synthetic key and proof, deliberately never opens the Keychain."""
    def __init__(self, root):
        self.root=root

    def confirm(self, plan):
        proof=maintenance.digest(maintenance.canonical(plan.__dict__))
        maintenance.place_record(self.root/'fixture-approved.json',{'pin':proof})
        return proof

    def receipt_key(self, *, create=False):
        path=self.root/'fixture-key'
        if create and not path.exists():
            fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
            with os.fdopen(fd,'wb') as target:
                target.write(os.urandom(32))
        return maintenance.read_file(path,32)


class Fixture:
    def __init__(self, root):
        self.root=(maintenance_test_root(root) if root.parent==TREE else maintenance_custody_test_root(root))
        self.home=root/'home'
        self.applications=self.home/'Applications'
        self.support=self.home/installation.SUPPORT
        self.data,self.config=root/'data',root/'config'
        self.scenario=maintenance.read_object(root/'fixture.json')
        self.ports=tuple(self.scenario['ports'])
        self.incoming=self.package(CANDIDATE)
        self.previous=self.package(PREVIOUS)

    def package(self, release):
        directory=self.root/('package-'+release)
        return directory,hash_file(directory/'fixture-package.json'),HELPER_PIN

    def open_package(self, selection):
        if selection not in (self.incoming,self.previous):
            raise ValueError('Package does not match the disposable pin.')
        return maintenance.read_object(selection[0]/'fixture-package.json')

    def installed(self, home, apps, *, trusted):
        if (home,apps)!=(self.home,self.applications):
            raise ValueError('Application check left the fixture.')
        slots=installation.targets(apps,home,trusted['releaseID'])
        if (hash_file(slots['inventory'])!=trusted['runtimeInventorySha256']
                or (slots['runtime']/'release').read_text()!=trusted['releaseID']
                or any(inventory(apps/name)!=trusted['apps'][name] for name in installation.APPS)):
            raise ValueError('The exact fixture pair changed.')
        return {'releaseID':trusted['releaseID'],'status':'PASS'},None,None

    def stage(self, driver, plan, stamp):
        driver.controller=FixtureService(self.root,'controller',self.ports[:2])
        driver.record_process('controller',driver.controller.process)
        driver.api=FixtureService(self.root,'api',self.ports[2:])
        driver.record_process('api',driver.api.process)
        staged=issuer.ClosedStage(driver,driver.controller,driver.api,plan,stamp)
        fault=self.scenario['fault']
        if fault == 'busy-rollback-lock':
            snapshot, = self.config.parent.glob('.zeroos-maintenance-*-config/snapshot')
            # The independent fixture lease lasts until this child exits.
            self.busy_lock = (snapshot/'identity-maintenance.lock').open('rb')
            fcntl.flock(self.busy_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if fault in ('precommit','previous-timeout','observe-rollback-locks','interrupt-config-restore','busy-rollback-lock') or interruptions.crash_frontier(fault) in maintenance.REVERSE:
            # Force a bounded pre-door failure after publication and a synthetic
            # data change, to prove the previously sealed checkpoint is used.
            (self.data/'fixture-content').write_text('failed candidate')
            raise ValueError('The fixture candidate failed before the door.')
        return staged

    def check_previous(self, runtime, _proof, manifest, *, context):
        old=installation.targets(self.applications,self.home,PREVIOUS)
        if runtime!=old['runtime'] or manifest['releaseID']!=PREVIOUS or context!='post-use':
            raise ValueError('The prior reader selected the wrong release.')
        self.installed(self.home,self.applications,trusted=manifest)
        if (self.data/'fixture-content').read_text()!='before update':
            raise ValueError('The prior reader did not receive restored data.')

    def record_rollback_locks(self, phase, original, restored):
        observations = []
        for directory in (original, restored):
            with (directory/'identity-maintenance.lock').open('rb') as stream:
                info = os.fstat(stream.fileno())
                try:
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    busy = True
                else:
                    busy = False
                observations.append([info.st_dev, info.st_ino, busy])
        fixture_document(self.root/('observed-'+phase+'.json'), {'locks': observations})

    def serve_previous(self, runtime, data, config, home):
        old=installation.targets(self.applications,self.home,PREVIOUS)
        if (runtime,data,config,home)!=(old['runtime'],self.data,self.config,self.home):
            raise ValueError('The prior startup probe escaped the fixture.')
        if self.scenario['fault'] in ('observe-rollback-locks','interrupt-config-restore'):
            failed, = self.config.parent.glob('.zeroos-maintenance-*-config/failed')
            self.record_rollback_locks('previous-reader', failed, self.config)
        if self.scenario['fault']=='previous-timeout':
            raise installer_startup.StartupFailure('startup-timeout')
        service=FixtureService(self.root,'old',self.ports[2:])
        try:
            if not (listener_owned(service.process,self.ports[2]) and service.check(200)):
                raise ValueError('The fixture previous reader is not healthy.')
            (self.root/'verified-previous').touch()
        finally:
            service.close()

    def selected_paths(self):
        return {'root':str(self.data),'configurationDirectory':str(self.config)}


def hash_file(path):
    return sha256(path.read_bytes()).hexdigest()


def child_main():
    entry=Path(sys.argv[0]).resolve(strict=True)
    fixture=Fixture(entry.parents[4])
    if entry!=issuer_entry(fixture.incoming[0]) or sys.argv[1:] not in ([flag] for flag in issuer.NATIVE_FLAGS):
        raise ValueError('Invalid fixture issuer entry.')
    request=read_signed_update_request(sys.stdin.buffer)
    if (request.incoming,request.previous)!=(fixture.incoming,fixture.previous):
        raise ValueError('Issuer request escaped the fixture.')
    incoming,prior=map(fixture.open_package,(request.incoming,request.previous))
    auth=Authority(fixture.root)
    with ExitStack() as stack:
        for owner,name,value in (
            (issuer,'LIVE_UPDATES_ENABLED',True),(issuer,'PORTS',fixture.ports),
            (issuer,'_ordinary_selected',lambda _release: fixture.selected_paths()),
            (apply,'_open_package',fixture.open_package),(release_preflight,'installed_release',fixture.installed),
            (installation,'helper',lambda *_args: None),(desktop_release,'verify_release',lambda *_args,**_kwargs: {}),
            (restore_promotion,'require_clean_off',lambda _home: None),
            (local_signing,'verify_signed',lambda *_args: None),(installer_startup,'check_release',fixture.check_previous),
            (installer_previous_api,'check_previous_api',fixture.serve_previous),
            (issuer.InstalledDriver,'start_closed',lambda driver,plan,stamp: fixture.stage(driver,plan,stamp)),
            (issuer.InstalledDriver,'witness',lambda _driver: {'trust':'d'*64,'vpn':'e'*64}),
        ):
            stack.enter_context(patch.object(owner,name,value))
        if fixture.scenario['fault'] in ('observe-rollback-locks','interrupt-config-restore'):
            move = checkpoints._move
            def observe_configuration_move(source, target, *args):
                if source == fixture.config:
                    fixture.record_rollback_locks('before-displacement', source, target.parent/'snapshot')
                if target == fixture.config:
                    fixture.record_rollback_locks('before-publication', source.parent/'failed', source)
                    if request.action == 'update' and fixture.scenario['fault'] == 'interrupt-config-restore':
                        os.kill(os.getpid(),signal.SIGKILL)
                return move(source, target, *args)
            stack.enter_context(patch.object(checkpoints, '_move', observe_configuration_move))
            clear = issuer.InstalledCutover._clear
            def observe_marker_clear(engine, record):
                rollback = record['events'][-1] == 'rolled-back' and engine.pending.exists()
                if rollback:
                    failed, = fixture.config.parent.glob('.zeroos-maintenance-*-config/failed')
                    fixture.record_rollback_locks('before-cleanup', failed, fixture.config)
                clear(engine, record)
                if rollback:
                    fixture.record_rollback_locks('after-cleanup', failed, fixture.config)
            stack.enter_context(patch.object(issuer.InstalledCutover, '_clear', observe_marker_clear))
        args=(request,fixture.home,fixture.applications,incoming,prior,auth)
        if sys.argv[1]==issuer.NATIVE_FLAGS[1]:
            print(maintenance.canonical(issuer._settled_read(*args)).decode(),end='',flush=True)
            return 0
        if request.action=='update' and fixture.scenario['fault']=='retirement-unverified':
            retire=issuer.InstalledDriver.retire
            def unverified(driver):
                retire(driver)
                raise maintenance.CutoverRefusal('The fixture cannot verify its stage retirement.')
            stack.enter_context(patch.object(issuer.InstalledDriver,'retire',unverified))
        if request.action=='update' and fixture.scenario['fault']=='observe-handoff':
            clear=issuer.InstalledCutover._clear
            def pause_before_unlock(engine, record):
                clear(engine,record)
                (fixture.root/'fences-cleared').touch()
                issuer.wait_for(lambda: (fixture.root/'release-fixture-locks').is_file() or None,seconds=20)
            stack.enter_context(patch.object(issuer.InstalledCutover,'_clear',pause_before_unlock))
        frontier=interruptions.crash_frontier(fixture.scenario['fault'])
        if request.action=='update' and frontier:
            if frontier==interruptions.STAMP_BEFORE_REPLY:
                write_stamp=issuer.persist_selected_door_stamp
                def at_stamp(*args, **kwargs):
                    write_stamp(*args,**kwargs)
                    os.kill(os.getpid(),signal.SIGKILL)
                stack.enter_context(patch.object(issuer,'persist_selected_door_stamp',at_stamp))
            else:
                run=issuer.InstalledCutover.run
                def interrupted(engine, plan, grant, authority):
                    with patch.object(engine,'run',run.__get__(engine)):
                        return interruptions.run_until_interrupted(engine,plan,grant,authority,frontier)
                stack.enter_context(patch.object(issuer.InstalledCutover,'run',interrupted))
        try:
            issuer._bootstrap(*args)
            issuer._acknowledge(request)
        finally:
            if hasattr(fixture, 'busy_lock'):
                fixture.busy_lock.close()
    return 0


def setup(root, fault, *, synthetic_entry=True):
    if fault not in FAULTS and interruptions.crash_frontier(fault) is None:
        raise ValueError('Unknown fixture interruption.')
    ports=free_ports()
    fixture_document(root/'fixture.json',{'ports':list(ports),'fault':fault})
    home=root/'home'
    apps=home/'Applications'
    apps.mkdir(parents=True,mode=0o700)
    support=home/installation.SUPPORT
    (support/'releases').mkdir(parents=True,mode=0o700)
    (support/'installer-history').mkdir(mode=0o700)
    for name in ('data','config','data/identity'):
        (root/name).mkdir(mode=0o700)
    fixture_document(root/'config/config.json',{'layoutVersion':1})
    fixture_document(root/'data/identity/store.json',{'kind':'zeroos-identity','schemaVersion':1,
        'storeId':'isolated-store','epoch':0,'remote':None,'accounts':[]})
    (root/'data/fixture-content').write_text('before update')
    for build,release in enumerate((PREVIOUS,CANDIDATE),1):
        package=root/('package-'+release)
        runtime=package/'releases'/release
        (runtime/'.zeroos-runtime').mkdir(parents=True,mode=0o700)
        (runtime/'release').write_text(release)
        (package/'release-inventory.json').write_text(release+' proof')
        for app in installation.APPS:
            (package/app).mkdir(mode=0o700)
            (package/app/'release').write_text(release)
        manifest={'releaseID':release,'releaseProfile':{'buildVersion':str(build),'identity':{'fixture':True}},
                  'runtimeInventorySha256':hash_file(package/'release-inventory.json'),
                  'localSigning':{'fixture':True},'keyHelper':HELPER_PIN,
                  'apps':{app:inventory(package/app) for app in installation.APPS}}
        if release==PREVIOUS:
            slots=installation.targets(apps,home,PREVIOUS)
            shutil.copytree(runtime,slots['runtime'])
            shutil.copyfile(package/'release-inventory.json',slots['inventory'])
            for app in installation.APPS:
                shutil.copytree(package/app,apps/app)
        elif synthetic_entry:
            entry=issuer_entry(package)
            entry.parent.mkdir(mode=0o700,parents=True)
            entry.write_text('#!/usr/bin/python3\nimport runpy\nsuite=runpy.run_path('+repr(str(SOURCE))+')\nraise SystemExit(suite["child_main"]())\n')
            entry.chmod(0o700)
            manifest['cutover']={'issuerCDHash':SYNTHETIC_CDHASH,'issuerSHA256':hash_file(entry),'issuerProfileSHA256':'6'*64}
        fixture_document(package/'fixture-package.json',manifest)
    return Fixture(root)


class ApplyIssuerTests(unittest.TestCase):
    def fixture(self, stack, fault):
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='zeroos-maintenance-test-issuer-',dir='/private/tmp'))).resolve()
        fixture=setup(root,fault)
        expected=issuer_entry(fixture.incoming[0])
        work=[]
        spawn=subprocess.Popen
        def fixture_issuer(entry, pin):
            return hash_file(entry) if entry==expected and pin==SYNTHETIC_CDHASH else ''
        def track(args, **kwargs):
            child=spawn(args,**kwargs)
            if args==[str(expected),issuer.NATIVE_FLAGS[0]]:
                work.append(child)
            return child
        def finish():
            # Only explicitly tracked disposable issuer processes. A successful
            # case checks live listeners before retiring this test process.
            for child in work:
                if child.poll() is None:
                    child.terminate()
                child.wait(timeout=8)
            for port in fixture.ports:
                issuer.wait_for(lambda: True if issuer.listener_absent(port) else None,seconds=8)
        for owner,name,value in (
            (apply,'LIVE_UPDATES_ENABLED',True),(apply,'_open_package',fixture.open_package),
            (apply,'_verify_recovery_destination',lambda *_args: None),
            (installation,'qualification_destination',lambda *_args: None),
            (release_preflight,'installed_release',fixture.installed),
            (installed_controller_handoff,'verified_issuer',fixture_issuer),
            (issuer,'verified_issuer',fixture_issuer),
            (subprocess,'Popen',track),
        ):
            stack.enter_context(patch.object(owner,name,value))
        stack.callback(finish)
        return fixture,work

    def update(self, fixture, *, receipt=None):
        return apply.apply(fixture.home,fixture.applications,fixture.incoming,previous=fixture.previous,
                           receipt=receipt,confirm_off=True)

    def test_existing_full_lock_set_refuses_fresh_candidate_before_approval(self):
        with ExitStack() as stack:
            fixture,_=self.fixture(stack,'none')
            releases=fixture.support/'releases'
            for number in range(60):
                (releases/f'old-{number:02d}'/'.zeroos-runtime').mkdir(parents=True,mode=0o700)
            self.assertEqual(len(installed_controller_handoff.installation_lock_paths(
                fixture.support,fixture.config,fixture.data)),64)
            incoming,prior=map(fixture.open_package,(fixture.incoming,fixture.previous))
            request=SignedUpdateRequest('update','aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json',
                                        fixture.incoming,fixture.previous)
            stack.enter_context(patch.object(issuer,'LIVE_UPDATES_ENABLED',True))
            stack.enter_context(patch.object(issuer,'_ordinary_selected',return_value=fixture.selected_paths()))
            stack.enter_context(patch.object(restore_promotion,'require_clean_off'))
            stage=stack.enter_context(patch.object(installation,'stage_installation'))
            authority=Mock()
            with self.assertRaisesRegex(ValueError,'lock set is incomplete'):
                issuer._bootstrap(request,fixture.home,fixture.applications,incoming,prior,authority)
            authority.confirm.assert_not_called()
            authority.receipt_key.assert_not_called()
            stage.assert_not_called()
            self.assertFalse((fixture.support/'installer-cutover').exists())
            self.assertEqual((fixture.data/'fixture-content').read_text(),'before update')

    def test_69194_backup_is_required_before_approval_and_must_survive_it(self):
        class BeforeReceiptKey(Exception):
            pass

        for backup in ('missing', 'swapped', 'stable'):
            with self.subTest(backup=backup), ExitStack() as stack:
                fixture,_=self.fixture(stack,'none')
                incoming,prior=map(fixture.open_package,(fixture.incoming,fixture.previous))
                prior['releaseProfile']['buildVersion']='69194'
                incoming['releaseProfile']['buildVersion']='69195'
                request=SignedUpdateRequest('update','aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json',
                                            fixture.incoming,fixture.previous)
                events=[]
                authority=Mock()
                authority.confirm.side_effect=lambda _plan: events.append('approve')
                authority.receipt_key.side_effect=BeforeReceiptKey
                stack.enter_context(patch.object(issuer,'LIVE_UPDATES_ENABLED',True))
                stack.enter_context(patch.object(issuer,'PORTS',fixture.ports))
                stack.enter_context(patch.object(issuer,'_ordinary_selected',return_value=fixture.selected_paths()))
                stack.enter_context(patch.object(issuer.InstalledDriver,'witness',return_value={'trust':'d'*64,'vpn':'e'*64}))
                stack.enter_context(patch.object(restore_promotion,'require_clean_off'))
                stage=stack.enter_context(patch.object(installation,'stage_installation'))
                if backup != 'missing':
                    def verify(selected):
                        self.assertEqual(selected,fixture.selected_paths())
                        events.append('verify')
                        return len(events) if backup=='swapped' else 1
                    stack.enter_context(patch.object(issuer,'require_69194_backup',side_effect=verify))
                if backup=='stable':
                    with self.assertRaises(BeforeReceiptKey):
                        issuer._bootstrap(request,fixture.home,fixture.applications,incoming,prior,authority)
                    authority.receipt_key.assert_called_once_with(create=True)
                else:
                    with self.assertRaisesRegex(RollbackBackupRefusal,'backup.*69194'):
                        issuer._bootstrap(request,fixture.home,fixture.applications,incoming,prior,authority)
                    authority.receipt_key.assert_not_called()
                self.assertEqual(events,[] if backup=='missing' else ['verify','approve','verify'])
                stage.assert_not_called()
                self.assertFalse((fixture.home/installation.SUPPORT/'installer-cutover').exists())
                self.assertEqual((fixture.data/'fixture-content').read_text(),'before update')

    def test_scope_refusal_before_locks_and_after_native_approval_precedes_staging(self):
        for initially_allowed in (False, True):
            with self.subTest(initially_allowed=initially_allowed), ExitStack() as stack:
                fixture,_=self.fixture(stack,'none')
                incoming,prior=map(fixture.open_package,(fixture.incoming,fixture.previous))
                request=SignedUpdateRequest('update','aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json',
                                            fixture.incoming,fixture.previous)
                sealed=b'synthetic installer grant'
                hints=[initially_allowed, False] if initially_allowed else [False]
                guard=stack.enter_context(patch.object(issuer,'allows_scoped_update',side_effect=hints))
                stack.enter_context(patch.object(issuer,'LIVE_UPDATES_ENABLED',False))
                stack.enter_context(patch.object(issuer,'PORTS',fixture.ports))
                stack.enter_context(patch.object(issuer,'_ordinary_selected',return_value=fixture.selected_paths()))
                stack.enter_context(patch.object(issuer.InstalledDriver,'witness',return_value={'trust':'d'*64,'vpn':'e'*64}))
                stack.enter_context(patch.object(restore_promotion,'require_clean_off'))
                first_lock=stack.enter_context(patch.object(issuer,'lock_descriptions',wraps=issuer.lock_descriptions))
                stage=stack.enter_context(patch.object(installation,'stage_installation'))
                authority=Mock()
                with self.assertRaises(issuer.CutoverRefusal):
                    issuer._bootstrap(request,fixture.home,fixture.applications,incoming,prior,authority,
                                      activation_grant=sealed)
                self.assertEqual(guard.call_count, len(hints))
                for check in guard.call_args_list:
                    self.assertEqual(check.args,(fixture.incoming[0],fixture.previous,incoming,prior))
                    self.assertEqual(check.kwargs,{'sealed_grant':sealed})
                self.assertEqual(authority.confirm.call_count,int(initially_allowed))
                if not initially_allowed:
                    first_lock.assert_not_called()
                authority.receipt_key.assert_not_called()
                stage.assert_not_called()

    def test_apply_retires_maintenance_and_releases_locks_before_handoff(self):
        with ExitStack() as stack:
            fixture,work=self.fixture(stack,'none')
            receipt=self.update(fixture)
            self.assertEqual(publication.report(receipt)['state'],'committed')
            def report():
                return apply.report_signed(fixture.home,fixture.applications,fixture.incoming,fixture.previous,receipt.name)
            handoff=report()
            self.assertEqual(handoff['state'],'committed-stage-retired')
            self.assertTrue(handoff['stamped'])
            self.assertEqual(work[0].wait(timeout=5),0)
            self.assertTrue(all(issuer.listener_absent(port) for port in fixture.ports))
            root=fixture.support/'installer-cutover'
            maintenance.assert_no_cutover_marker(root,fixture.data)
            locks=issuer.installation_lock_paths(fixture.support,fixture.config,fixture.data)
            with issuer.lock_descriptions(locks):
                pass
            self.assertEqual((fixture.data/'fixture-content').read_text(),'before update')
            # A later listener is no longer the installer's stage. A historical
            # handoff report does not diagnose the later ordinary service.
            service=FixtureService(fixture.root,'old',fixture.ports[2:])
            try:
                self.assertEqual(report(),handoff)
            finally:
                service.close()
            marker=root/'pending.json'
            maintenance.place_record(marker,{'foreign':True})
            self.assertEqual(report()['state'],'committed-recovery-required')

    def test_unverified_retirement_keeps_both_pending_fences(self):
        with ExitStack() as stack:
            fixture,_=self.fixture(stack,'retirement-unverified')
            with self.assertRaises(apply.RecordedFailure) as initial:
                self.update(fixture)
            receipt=initial.exception.path
            self.assertEqual(initial.exception.report['state'],'committed-recovery-required')
            self.assertTrue(initial.exception.report['stamped'])
            root=fixture.support/'installer-cutover'
            self.assertTrue((root/'pending.json').is_file())
            self.assertTrue((fixture.data/maintenance.MARKER).is_file())
            with self.assertRaises(apply.RecordedFailure) as recovered:
                self.update(fixture,receipt=receipt.name)
            self.assertEqual(recovered.exception.report['state'],'committed-offline')
            fixture.installed(fixture.home,fixture.applications,trusted=fixture.open_package(fixture.incoming))
            maintenance.assert_no_cutover_marker(root,fixture.data)

    def test_standalone_report_attests_retirement_without_claiming_start_while_locks_are_held(self):
        with ExitStack() as stack:
            fixture,_=self.fixture(stack,'observe-handoff')
            entry=issuer_entry(fixture.incoming[0])
            request=SignedUpdateRequest('update','aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json',
                                        fixture.incoming,fixture.previous)
            with subprocess.Popen([str(entry),issuer.NATIVE_FLAGS[0]], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, start_new_session=True) as child:
                try:
                    with child.stdin as source:
                        source.write(issuer._request_bytes(request))
                    issuer.wait_for(lambda: (fixture.root/'fences-cleared').is_file() or None,seconds=15)
                    lock=fixture.support/'installation.lock'
                    with self.assertRaises(BlockingIOError), issuer.lock_descriptions((lock,)):
                        self.fail('Installer custody was still held.')
                    report=apply.report_signed(fixture.home,fixture.applications,fixture.incoming,
                                               fixture.previous,request.receipt)
                    self.assertEqual(report['state'],'committed-stage-retired')
                    self.assertNotIn('message',report)
                    self.assertIsNone(child.poll())
                finally:
                    (fixture.root/'release-fixture-locks').touch()
                self.assertEqual(json.loads(child.stdout.readline()),{'receipt':request.receipt})
                with issuer.lock_descriptions((lock,)):
                    pass

    def test_nonzero_stage_close_never_qualifies_as_cooperative_handoff(self):
        for role in ('api','controller'):
            with self.subTest(role=role), ExitStack() as stack:
                fixture,_=self.fixture(stack,'nonzero-'+role)
                with self.assertRaises(apply.RecordedFailure) as initial:
                    self.update(fixture)
                self.assertEqual(initial.exception.report['state'],'committed-offline')
                self.assertTrue(initial.exception.report['stamped'])
                self.assertTrue(all(issuer.listener_absent(port) for port in fixture.ports))
                fixture.installed(fixture.home,fixture.applications,trusted=fixture.open_package(fixture.incoming))

    def test_apply_refused_candidate_rolls_back_and_probes_the_prior_reader(self):
        with ExitStack() as stack:
            fixture,_=self.fixture(stack,'precommit')
            with self.assertRaises(apply.RecordedFailure) as result:
                self.update(fixture)
            self.assertEqual(result.exception.report['state'],'rolled-back')
            self.assertFalse(result.exception.report['stamped'])
            self.assertEqual(publication.report(result.exception.path)['state'],'rolled-back')
            self.assertTrue((fixture.root/'verified-previous').exists())
            self.assertEqual((fixture.data/'fixture-content').read_text(),'before update')

    def test_rollback_holds_both_configuration_file_descriptions_through_the_previous_reader(self):
        for fault in ('observe-rollback-locks', 'interrupt-config-restore'):
            with self.subTest(fault=fault), ExitStack() as stack:
                fixture,work = self.fixture(stack, fault)
                settings = (fixture.config/'config.json').read_bytes()
                library = b'\xef\xbb\xbf{"version":1,"folders":[]}\n'
                (fixture.config/'model-library.json').write_bytes(library)
                with self.assertRaises(apply.RecordedFailure) as first:
                    self.update(fixture)
                initial = maintenance.read_object(fixture.root/'observed-before-displacement.json')['locks']
                self.assertNotEqual(initial[0][:2], initial[1][:2])
                self.assertEqual([row[2] for row in initial], [True, True])
                result = first.exception.report
                if fault == 'interrupt-config-restore':
                    self.assertEqual(result['state'], 'recovery-required')
                    self.assertEqual(work[0].wait(timeout=6), -signal.SIGKILL)
                    self.assertFalse(fixture.config.exists())
                    with self.assertRaises(apply.RecordedFailure) as resumed:
                        self.update(fixture, receipt=first.exception.path.name)
                    result = resumed.exception.report
                self.assertEqual(result['state'], 'rolled-back')
                for phase in ('before-publication', 'previous-reader', 'before-cleanup', 'after-cleanup'):
                    self.assertEqual(maintenance.read_object(fixture.root/('observed-'+phase+'.json'))['locks'], initial)
                self.assertEqual((fixture.config/'config.json').read_bytes(), settings)
                self.assertEqual((fixture.config/'model-library.json').read_bytes(), library)
                with self.assertRaises(apply.RecordedFailure) as replay:
                    self.update(fixture, receipt=first.exception.path.name)
                self.assertEqual(replay.exception.report, result)
                failed, = fixture.config.parent.glob('.zeroos-maintenance-*-config/failed')
                fixture.record_rollback_locks('released', failed, fixture.config)
                released = maintenance.read_object(fixture.root/'observed-released.json')['locks']
                self.assertEqual(released, [[dev, ino, False] for dev, ino, busy in initial])

    def test_recovery_refuses_a_missing_identity_lock_without_recreating_it(self):
        for fault in ('busy-rollback-lock', 'interrupt-config-restore'):
            with self.subTest(fault=fault), ExitStack() as stack:
                fixture, workers = self.fixture(stack, fault)
                with self.assertRaises(apply.RecordedFailure) as first:
                    self.update(fixture)
                self.assertEqual(first.exception.report['state'], 'recovery-required')
                configuration = fixture.config
                if fault == 'interrupt-config-restore':
                    self.assertEqual(workers[0].wait(timeout=6), -signal.SIGKILL)
                    self.assertFalse(configuration.exists())
                    configuration, = fixture.config.parent.glob('.zeroos-maintenance-*-config/failed')
                lock = configuration/'identity-maintenance.lock'
                self.assertTrue(lock.is_file())
                lock.unlink()
                with self.assertRaises(ValueError):
                    self.update(fixture, receipt=first.exception.path.name)
                self.assertFalse(os.path.lexists(lock))
                self.assertFalse((fixture.root/'verified-previous').exists())

    def test_busy_snapshot_lock_holds_before_displacement_and_the_exact_receipt_recovers(self):
        with ExitStack() as stack:
            fixture,_ = self.fixture(stack, 'busy-rollback-lock')
            before = [path.stat() for path in (fixture.data, fixture.config)]
            with self.assertRaises(apply.RecordedFailure) as first:
                self.update(fixture)
            self.assertEqual(first.exception.report['state'], 'recovery-required')
            self.assertTrue(all(os.path.samestat(info, path.stat())
                                for info, path in zip(before, (fixture.data, fixture.config))))
            self.assertFalse((fixture.root/'verified-previous').exists())
            with self.assertRaises(apply.RecordedFailure) as resumed:
                self.update(fixture, receipt=first.exception.path.name)
            self.assertEqual(resumed.exception.report['state'], 'rolled-back')
            self.assertTrue((fixture.root/'verified-previous').exists())

    def test_apply_reports_restored_but_offline_when_previous_start_times_out(self):
        with ExitStack() as stack:
            fixture,_=self.fixture(stack,'previous-timeout')
            with self.assertRaises(apply.RecordedFailure) as initial:
                self.update(fixture)
            receipt=initial.exception.path
            outcome=initial.exception.report
            self.assertEqual(outcome['state'],'rolled-back-offline')
            self.assertIn('previous-startup-timeout',outcome['warnings'])
            self.assertEqual(publication.report(receipt)['state'],'rolled-back')
            self.assertEqual((fixture.data/'fixture-content').read_text(),'before update')
            publication.assert_no_pending(fixture.support/'installer-history')
            for _ in range(2):
                with self.assertRaises(apply.RecordedFailure) as replay:
                    self.update(fixture,receipt=receipt.name)
                self.assertEqual(replay.exception.report,outcome)

    def test_apply_postcommit_failure_keeps_published_pair_and_reports_offline(self):
        with ExitStack() as stack:
            fixture,_=self.fixture(stack,'postcommit')
            with self.assertRaises(apply.RecordedFailure) as result:
                self.update(fixture)
            self.assertEqual(result.exception.report['state'],'committed-offline')
            self.assertTrue(result.exception.report['stamped'])
            self.assertEqual(publication.report(result.exception.path)['state'],'committed')
            self.assertTrue(all(issuer.listener_absent(port) for port in fixture.ports))

    def test_killed_issuer_recovers_exact_pending_receipt_twice_through_apply(self):
        with ExitStack() as stack:
            fixture,work=self.fixture(stack,'crash:checks-passed')
            self.assertEqual(self.replay(fixture,work,'checks-passed'),'rolled-back')
            self.assertTrue((fixture.root/'verified-previous').exists())

    def replay(self, fixture, work, frontier):
        with self.assertRaises(apply.RecordedFailure) as loss:
            self.update(fixture)
        receipt=loss.exception.path
        expected_loss={'committed':'committed-recovery-required'}
        self.assertEqual(loss.exception.report['state'],expected_loss.get(frontier,'recovery-required'))
        self.assertEqual(work[0].wait(timeout=6),-signal.SIGKILL)
        retained=frontier in interruptions.COMMITTED_FRONTIERS
        if retained:
            # The durable door forbids restoring the older snapshot, even after
            # the crash and before any ordinary listener is opened again.
            (fixture.data/'fixture-content').write_text('preserve post-stamp bytes')
        for port in fixture.ports:
            issuer.wait_for(lambda: True if issuer.listener_absent(port) else None,seconds=8)
        reports=[]
        for _ in range(2):
            with self.assertRaises(apply.RecordedFailure) as recovery:
                self.update(fixture,receipt=receipt.name)
            reports.append(recovery.exception.report)
        self.assertEqual(reports[0],reports[1])
        expected=('committed-offline' if retained else 'aborted' if frontier in maintenance.FORWARD[:maintenance.FORWARD.index('checkpointed')]
                  else 'rolled-back')
        self.assertEqual(reports[0]['state'],expected)
        self.assertEqual(reports[0]['stamped'],retained)
        fixture.installed(fixture.home,fixture.applications,
                          trusted=fixture.open_package(fixture.incoming if retained else fixture.previous))
        self.assertEqual((fixture.data/'fixture-content').read_text(),'preserve post-stamp bytes' if retained else 'before update')
        self.assertFalse((fixture.data/maintenance.MARKER).exists())
        self.assertFalse((fixture.support/'installer-cutover/pending.json').exists())
        publication.assert_no_pending(fixture.support/'installer-history')
        return expected

    def test_production_apply_replays_all_twenty_two_frontiers_twice(self):
        self.assertEqual(len(interruptions.FRONTIERS),22)
        for frontier in interruptions.FRONTIERS:
            with self.subTest(frontier=frontier), ExitStack() as stack:
                fixture,work=self.fixture(stack,'crash:'+frontier)
                result=self.replay(fixture,work,frontier)
                print(f'PASS: production Apply frontier {frontier} replayed twice; {result}.',flush=True)


if __name__=='__main__':
    if len(sys.argv)==4 and sys.argv[1]=='--fixture-listener':
        raise SystemExit(listener_main(Path(sys.argv[2]),sys.argv[3]))
    unittest.main()
