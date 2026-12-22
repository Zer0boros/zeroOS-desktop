"""One explicit signed cutover with actual launcher ownership and the real API."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile


_TEST = 'installer-maintenance-launcher.test.py'
_SIDE = Path(__file__).resolve().parent
_LABEL = 'local.zeroos.launcher-cutover-fixture.'
_FAULTS = ('opened','broken-target','owner-killed','candidate-killed','reply-lost','witness-change')
_RETIRING_UNVERIFIED = object()


def _native(*command, required=True):
    run=subprocess.run(command,capture_output=True,stdin=subprocess.DEVNULL,timeout=15,
                       env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
    if required and run.returncode != 0:
        raise RuntimeError('The named disposable service operation failed: '+run.stderr.decode(errors='replace')[-800:])
    return run


def _label(root):
    suffix=root.name.rsplit('-',1)[-1]
    if re.fullmatch('[a-f0-9]{16}',suffix) is None:
        raise ValueError('Wrong disposable launcher root.')
    return 'gui/'+str(os.getuid()),_LABEL+suffix


def _registered(root):
    domain,label=_label(root)
    result=_native('/bin/launchctl','print',domain+'/'+label,required=False)
    return result if result.returncode==0 else None


def _finish_disposable_fixture(root, created):
    from installer_fixture_scope import maintenance_custody_test_root
    from installer_retention import _remove

    if _registered(root) is not None:
        raise RuntimeError('A disposable launcher label remained registered.')
    maintenance_custody_test_root(root)
    parent = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if not os.path.samestat(os.fstat(parent), created):
            raise RuntimeError('The completed disposable test root changed.')
        # The projections were copied for this fixture. Keep its receipts and logs.
        for name in ('api-source', 'api-source-old'):
            _remove(parent, name, created.st_dev)
    finally:
        os.close(parent)
    print('Verified label retired:',root.name,flush=True)


def _process_info(root, *, starting=False, retiring_pid=None):
    from installer_maintenance_transport import inspect_process,ProofError
    result=_registered(root)
    if result is None:
        return None
    out=result.stdout.decode()
    if re.findall(r'^\s*path = (.+)$',out,re.M)!=[str(root/'launcher-job.plist')]:
        raise ValueError('Another job occupies the disposable label.')
    found=re.findall(r'^\s*pid = (\d+)$',out,re.M)
    if not found:
        return None
    if len(found)!=1:
        raise ValueError('The disposable job has ambiguous process attribution.')
    pid=int(found[0])
    if retiring_pid is not None and pid!=retiring_pid:
        raise ValueError('An unexpected process replaced the retiring disposable job.')
    try:
        item=inspect_process(pid)
    except ProofError:
        if retiring_pid is not None:
            # launchd can retain the exact PID while libproc can no longer
            # attribute the dying process. This is a retry, never absence.
            return _RETIRING_UNVERIFIED
        if starting:
            return None  # The bounded startup wait has no peer to authorize yet.
        try:
            os.kill(pid,0)
        except ProcessLookupError:
            return None
        raise ValueError('The disposable job process could not be verified.') from None
    if item.group!=item.pid or item.executable!=sys.executable:
        if starting:
            # launchd may publish the PID before the job has exec'd its
            # sandbox and Python worker. Only the expected role can proceed.
            return None
        raise ValueError('An unexpected executable holds the disposable job label.')
    return item


def _retiring_launchd_group_gone(root, pid, matches):
    from installer_launcher_handoff import group_gone
    observed=_process_info(root,retiring_pid=pid)
    if observed is _RETIRING_UNVERIFIED:
        return False
    if observed is not None and not matches(observed):
        raise ValueError('The retiring disposable launchd job changed identity.')
    return pid is None or group_gone(pid)


def _signed(path):
    receipt=_native('/usr/bin/codesign','--display','--verbose=4','--arch','arm64',str(path))
    [fingerprint]=re.findall(r'^CDHash=([a-f0-9]{40})$',receipt.stderr.decode(),re.M)
    return fingerprint


def _installed_controller(layout,release,held,transaction,stamp,log_name,*,test_profile=False):
    from installed_controller_handoff import InstalledControllerProcess,cutover_binding
    mode=os.O_WRONLY|os.O_EXCL|os.O_CREAT|os.O_NOFOLLOW
    fd=os.open(layout.root/log_name,mode,0o600)
    with os.fdopen(fd,'wb') as log:
        return InstalledControllerProcess(layout.installed_controller,cutover_binding(layout.installed_controller),
                                          release.controller_cdhash,held,transaction,stamp,home=layout.home,
                                          controller_sha256=release.controller_sha256,
                                          manifest=release.runtime/'frontend/manifest.json',log=log,test_profile=test_profile)


def _layout_api(root,release,node_pin,program,layout=None,**kwargs):
    from installer_launcher_handoff import ApiProcess
    if layout is None:
        return ApiProcess(root,release,node_pin,program,**kwargs)
    slot=layout.previous if program=='legacy' else layout.candidate
    return ApiProcess(root,slot.runtime,slot.node_manifest_sha256,program,source=slot.api,
                      loader=layout.dependency_loader,**kwargs)


def _verify_installed_previous(layout, *, retained=None):
    from installed_controller_handoff import installation_lock_paths,lock_descriptions
    from installer_maintenance_engine import canonical,digest,place_record,remove_if
    layout.verify_previous()
    tx=secrets.token_hex(16)
    proof={'transaction':tx,'release':layout.previous.id,'token':secrets.token_hex(32)}
    stamp=layout.root/'data'/('.zeroos-maintenance-door-'+tx)
    paths=installation_lock_paths(layout.support,layout.root/'config',layout.root/'data')
    available={path:fd for path,fd in (retained or {}).items()
               if path in paths and os.path.samestat(path.lstat(),os.fstat(fd))}
    with lock_descriptions(paths,retained=available) as held:
        controller=_installed_controller(layout,layout.previous,held,tx,digest(canonical(proof)),
                                         'previous-controller-'+tx+'.log',test_profile=True)
        try:
            controller.verify_stamp_before_publication(canonical(proof))
            place_record(stamp,proof)
            controller.open()
        finally:
            try:
                controller.close()
            finally:
                remove_if(stamp,proof)


def _cutover_engine(root,driver,key,layout,*,previous):
    from installer_checkpoint_set import CheckpointSet
    from installer_maintenance_engine import DisposableCutover,active_release,CutoverRefusal
    if layout is None:
        return DisposableCutover(root,driver,CheckpointSet,receipt_key=key)

    class InstalledLayoutCutover(DisposableCutover):
        def _verify_previous_pair(self, plan):
            super()._verify_previous_pair(plan)
            layout.verify_previous()

        def _commit_publication(self):
            layout.commit()

        def _activate_committed(self, restricted):
            restricted.release()

        def _select(self,expected,target):
            if active_release(self.root)!=expected:
                raise CutoverRefusal('The actual package selection changed before publication.')
            if target==previous:
                layout.rollback()
            else:
                layout.publish()
            super()._select(expected,target)

    return InstalledLayoutCutover(root,driver,CheckpointSet,receipt_key=key)


def _child(root, tx, target, lock_ticket, open_ticket, engine_pid, signer, stamp, release, node_pin, bridge, fault):
    from installer_disposable_controller import ControllerProcess
    from installer_fixture_scope import maintenance_test_root
    from installer_launcher_handoff import check_http,listener_owned
    from installer_lock_custody import receive_custody
    from installer_maintenance_engine import active_release, place_record, read_file, read_object, replace_record, digest
    from installer_maintenance_peer import peer_cdhash
    from installer_maintenance_transport import inspect_process,persist_door_stamp,serve_maintenance
    root=maintenance_test_root(root)
    plan=read_object(root/'launcher-plan.json')
    if (set(plan)!={'previous','target','transaction','facts','frontend','controller','installed'} or plan['transaction']!=tx
            or plan['target']!=target or active_release(root)!=target or fault not in (*_FAULTS,'crash-stamp-before-ack')):
        raise ValueError('The launcher fixture does not match its transaction.')
    layout=None
    if plan['installed'] is True:
        from installer_packaged_test_layout import resume_layout
        layout=resume_layout(root,plan['previous'],target,signer)
        layout.verify_candidate()
    verify=peer_cdhash(signer)
    owner=inspect_process(int(engine_pid))
    releases=sorted([plan['previous'],target])
    if owner.executable!=sys.executable:
        raise ValueError('The controller peer executable is unknown.')

    def adopt(held, inventory):
        if len(held)!=(5 if layout else 4) or any(os.get_inheritable(fd) for fd in held.values()):
            raise ValueError('The staged launcher did not adopt all four exclusive locks.')
        if layout:
            controller=_installed_controller(layout,layout.candidate,held,tx,stamp,'controller-child.log')
        else:
            controller=ControllerProcess(root,Path(release)/'ControllerLockLeaseQualification',signer,plan['controller'],
                                         held,plan['previous'],target,tx,plan['frontend'],stamp)
        try:
            place_record(root/'launcher-controller.json',{'pid':controller.process.pid,'start':list(controller.process.start),
                                                          'ports':list(controller.ports),'transaction':tx})
        except BaseException:
            controller.close()
            raise
        def life():
            api=None
            expected=plan['facts']
            def prepare():
                nonlocal api
                state=root/'launcher-api-state.json'
                place_record(state,{'transaction':tx,'phase':'arming','pid':None,'start':None,'port':None})
                def note(phase,pid,start,port):
                    replace_record(state,{'transaction':tx,'phase':phase,'pid':pid,'start':start,'port':port})
                api=_layout_api(root,release,node_pin,'staged',layout,transaction=tx,target=target,stamp=stamp,
                                bridge_sha=bridge,observe=note)
                api.prepare()
                place_record(root/'launcher-api.json',{'pid':api.process.pid,'port':api.port,
                                                       'start':list(api.process.start),'lease':'retained'})
            def facts():
                if (api is None or not controller.check(503) or not listener_owned(api.process,api.port)
                        or not all(check_http(api.port,503,method=method) for method in ('GET','POST','OPTIONS'))):
                    raise ValueError('The launcher process lost the closed candidate listener.')
                return {'identity':digest(read_file(root/'data/identity.json')),
                        'pairings':digest(read_file(root/'data/pairings.json')),
                        'schema':read_object(root/'data/schema.json')['digest'],
                        'routes':expected['routes'],**read_object(root/'witness.json')}
            def activate():
                if layout:
                    from installer_checkpoint_set import CheckpointSet
                    from installer_maintenance_engine import DisposableCutover
                    recovery=read_object(root/'launcher-recovery-key.json')
                    engine=DisposableCutover(root,None,CheckpointSet,receipt_key=bytes.fromhex(recovery['key']))
                    layout.verify_committed()
                    if engine.report(tx)['state']!='committed' or facts()!=expected:
                        raise ValueError('The committed release no longer proves three closed listeners.')
                controller.open()
                api.open()
                if fault=='reply-lost':
                    place_record(root/'data/post-stamp-write.json',{'prior':'must survive response loss'})
                    os._exit(79)
            def stamp_prepared(raw):
                # Challenge is an earlier observation. A retired listener
                # must not cause the irreversible stamp to be published.
                if facts()!=expected or not listener_owned(api.process,api.port):
                    raise ValueError('The prepared API changed before opening.')
                if layout:
                    layout.verify_candidate()
                    controller.verify_stamp_before_publication(raw)
                persist_door_stamp(root,tx,raw)
                if fault=='crash-stamp-before-ack' and inspect_process(owner.pid)==owner:
                    os.kill(owner.pid,signal.SIGKILL)
            try:
                serve_maintenance(root/('m-'+open_ticket[:12]+'.sock'),tx,open_ticket,target,owner,verify,
                                  facts,stamp_prepared,activate,door_sha256=stamp,timeout=20,
                                  commit_gated=layout is not None,prepare=prepare)
            finally:
                try:
                    if api is not None:
                        api.close()
                finally:
                    controller.close()
        return life

    receive_custody(root/('l-'+lock_ticket[:12]+'.sock'),tx,lock_ticket,target,owner,verify,
                    releases,adopt,timeout=15,installed_layout=layout is not None)


def _api_retired(root,tx):
    from installer_launcher_handoff import group_gone,listener_absent
    from installer_maintenance_engine import CutoverRefusal,read_object
    state=read_object(root/'launcher-api-state.json')
    if (set(state)!={'transaction','phase','pid','start','port'} or state['transaction']!=tx
            or state['phase'] not in ('attributed','closed','retired')
            or type(state['pid']) is not int or state['pid']<=1):
        raise CutoverRefusal('The launched API process is not attributable for recovery.')
    port=state['port']
    start=state['start']
    valid_start=(type(start) is list and len(start)==2 and all(type(value) is int and value>=0 for value in start))
    if not valid_start and (state['phase']!='retired' or start is not None):
        raise CutoverRefusal('No birth or positive direct-child retirement proof.')
    if port is not None and (type(port) is not int or not 1024<=port<=65535 or port in (8080,8090,8787)):
        raise CutoverRefusal('The recovery listener was outside the test scope.')
    return group_gone(state['pid']) and (port is None or listener_absent(port))


def _controller_retired(root,tx):
    from installer_launcher_handoff import group_gone,listener_absent
    from installer_maintenance_engine import CutoverRefusal,read_object
    state=read_object(root/'launcher-controller.json')
    if (set(state)!={'pid','start','ports','transaction'} or state['transaction']!=tx
            or type(state['pid']) is not int or state['pid']<=1 or len(state['ports'])!=2
            or any(type(port) is not int or not 1024<=port<=65535 or port in (8080,8090,8787)
                   for port in state['ports'])):
        raise CutoverRefusal('The disposable controller retirement receipt is invalid.')
    return group_gone(state['pid']) and all(listener_absent(port) for port in state['ports'])


_TARGET_SCHEMA, _TARGET_ROUTES = '2'*64, 'b'*64


def _release_definition(schema, routes, fault='none'):
    from installer_maintenance_engine import canonical, digest
    value={'schema':schema,'routes':routes,'fault':fault}
    return value,digest(canonical(value))


def _build_release(root, schema, routes, fault='none'):
    from installer_maintenance_engine import place_record
    value,sha=_release_definition(schema,routes,fault)
    output=root/'releases'/sha
    output.mkdir(mode=0o700)
    (output/'.zeroos-runtime').mkdir(mode=0o700)
    place_record(output/'release.json',value)
    return sha


def _owner(root, release, node_pin, fault, template=None):
    from contextlib import ExitStack
    from installer_checkpoint_set import CheckpointSet
    from installer_disposable_controller import stage_frontend
    from installed_controller_handoff import lock_descriptions
    from installer_launcher_handoff import (ApiProcess,check_http,group_gone,listener_absent,listener_owned,release_node,
                                            STAGED_API_PREPARATION_SECONDS,wait_for)
    from installer_lock_custody import CustodyListener,paths_for
    from installer_maintenance_engine import (CutoverRefusal,DisposableCutover,Plan,active_release,canonical,
                                              digest,fixture_root,grant_for_fixture,place_record,read_file,read_object,
                                              replace_record)
    from installer_maintenance_fault_fixture import (PROCESS_RECEIPTS,crash_frontier,keep_processes,process_record,
                                                     run_until_interrupted,stage_fault)
    from installer_maintenance_fixture_cli import FixtureDriver
    from installer_maintenance_peer import peer_cdhash
    from installer_maintenance_transport import MaintenanceTransport,ProofError,inspect_process
    from launcher import spawn_owned_service
    from validation_network import loopback_job_arguments
    root=fixture_root(root)
    node=release_node(release,node_pin)
    frontier=crash_frontier(fault)
    if not frontier and fault not in _FAULTS:
        raise ValueError('Unknown qualification fault.')
    fault=stage_fault(fault)
    old=_build_release(root,'1'*64,'a'*64)
    target=_build_release(root,_TARGET_SCHEMA,_TARGET_ROUTES)
    identity,pairings={'fixture':'identity'},{'paired':['old','new']}
    place_record(root/'data'/'identity.json',identity)
    place_record(root/'data'/'pairings.json',pairings)
    place_record(root/'data'/'schema.json',{'digest':'1'*64})
    place_record(root/'config'/'config.json',{'fixture':'settings'})
    place_record(root/'current.json',{'release':old})
    witness={'trust':'3'*64,'vpn':'4'*64}
    place_record(root/'witness.json',witness)
    plan=Plan(secrets.token_hex(16),old,target,digest(canonical(identity)),digest(canonical(pairings)),
              '2'*64,'b'*64,**witness,migration_bytes=100)
    exe=str(Path(sys.executable).resolve())
    sign=_signed(exe)
    layout=None
    if template is not None:
        from installer_packaged_test_layout import prepare_layout
        layout=prepare_layout(root,old,target,sign,template,node)
        _verify_installed_previous(layout)
        frontend=layout.candidate.frontend_digest
        controller_pin=layout.candidate.controller_cdhash
        node=layout.candidate.runtime/'runtime/node/bin/node'
    else:
        frontend=stage_frontend(root)
        controller_pin=_signed(release/'ControllerLockLeaseQualification')
    place_record(root/'launcher-plan.json',{'previous':old,'target':target,'transaction':plan.transaction,'facts':plan.facts,
                                             'frontend':frontend,'controller':controller_pin,'installed':layout is not None})
    domain,label=_label(root)
    definition=root/'launcher-job.plist'
    entry=root/'api-source/scripts/maintenance-api-fixture-entry.mjs'
    entry_sha=digest(entry.read_bytes())
    before=open(root/'config/config.json','rb').read()
    key=secrets.token_bytes(32)
    place_record(root/'launcher-recovery-key.json',{'key':key.hex(),'transaction':plan.transaction})
    owned=inspect_process(os.getpid())

    with ExitStack() as cleanup:
        legacy=_layout_api(root,release,node_pin,'legacy',layout)
        cleanup.callback(legacy.close)
        writer=spawn_owned_service(loopback_job_arguments(['/usr/bin/python3','-I','-B','-c',
                                    'import os,sys\nf=open(sys.argv[1],"r+b")\nprint("ready",flush=True)\nsys.stdin.read()\nf.close()',
                                    str(root/'config/config.json')]),
                                   {'PATH':'/usr/bin:/bin','HOME':str(root/'old-home')},stdin=subprocess.PIPE)
        def reap_writer():
            if writer.stdin and not writer.stdin.closed:
                writer.stdin.close()
            try:
                writer.wait(timeout=5)
            except subprocess.TimeoutExpired:
                writer.kill()
                writer.wait(timeout=3)
            writer.stdout.close()
        cleanup.callback(reap_writer)
        if writer.stdout.readline()!=b'ready\n':
            raise RuntimeError('The disposable separate writer never opened config.')
        writer_info=inspect_process(writer.pid)
        if frontier:
            keep_processes(root,PROCESS_RECEIPTS[0],plan.transaction,key,
                           old=process_record(legacy.process,legacy.port),writer=process_record(writer_info))

        class Driver(FixtureDriver):
            def __init__(self):
                super().__init__(root)
                self.registered=False
                self.lease=False
                self.lease_attempted=False
                self.preparation_attempted=False
                self.peer=None
                self.api=None
                self.legacy_return=False
                self.old_stopped=False
                self.writer_retired=False
                self.installed_held={}

            def stop(self):
                legacy.close()
                reap_writer()
                if writer.returncode!=0 or not group_gone(writer_info.group) or not listener_absent(legacy.port):
                    raise CutoverRefusal('The prior launcher or its separate writer did not leave.')
                self.old_stopped=self.writer_retired=True
                super().stop()
                if layout:
                    original=cleanup.enter_context(lock_descriptions(layout.staged_lock_paths.values()))
                    self.installed_held=dict(zip(layout.lock_paths.values(),original.values()))

            def assert_quiet(self):
                if not self.old_stopped or not self.writer_retired or not group_gone(writer_info.group):
                    raise CutoverRefusal('The prior disposable writer is still active.')
                super().assert_quiet()

            def start_closed(self, offer, stamp):
                self.assert_quiet()
                held={}
                paths=paths_for(root,sorted([old,target]),installed_layout=layout is not None)
                if layout:
                    held={role:self.installed_held[path] for role,path in paths.items()}
                else:
                    for role,path in paths.items():
                        fd=os.open(path,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
                        self.stack.callback(os.close,fd)
                        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
                        held[role]=fd
                lock_ticket,ticket=secrets.token_hex(16),secrets.token_hex(16)
                lease=self.stack.enter_context(CustodyListener(root,offer.transaction,lock_ticket,target,timeout=15))
                doors=self.stack.enter_context(MaintenanceTransport(root,offer.transaction,ticket,target,timeout=20,
                                                                     commit_gated=layout is not None))
                definition.write_bytes(plistlib.dumps({'Label':label,'RunAtLoad':True,'KeepAlive':False,
                    'ProgramArguments':loopback_job_arguments([exe,'--stage',str(root),offer.transaction,target,lock_ticket,ticket,
                                        str(owned.pid),sign,digest(stamp),str(release),node_pin,entry_sha,fault]),
                    'WorkingDirectory':str(root),'StandardErrorPath':str(root/'launcher-stage.log')}))
                _native('/bin/launchctl','bootstrap',domain,str(definition))
                self.registered=True
                self.peer=wait_for(lambda:_process_info(root,starting=True),seconds=12)
                verified=peer_cdhash(sign)
                lease_digest=lease.transfer(self.peer,verified,sorted([old,target]),held,installed_layout=layout is not None)
                place_record(root/'launcher-lease.json',{'transaction':offer.transaction,'target':target,'lease':lease_digest})
                self.lease_attempted=True
                lease.commit(lease_digest)
                self.lease=True
                # Bind the signed channel before the API composes. Recovery
                # can close the peer even when there is no API receipt yet.
                self.session=doors.accept(self.peer,verified)
                self.preparation_attempted=True
                self.session.prepare(STAGED_API_PREPARATION_SECONDS)
                self.api=read_object(root/'launcher-api.json')
                if (set(self.api)!={'pid','port','start','lease'} or self.api['lease']!='retained'
                        or type(self.api['port']) is not int or self.api['port'] in (8080,8090,8787)):
                    raise CutoverRefusal('The exact staged listener could not be measured.')
                api_process=inspect_process(self.api['pid'])
                if (api_process.executable!=str(node) or list(api_process.start)!=self.api['start']
                        or not listener_owned(api_process,self.api['port']) or not check_http(self.api['port'],503)):
                    raise CutoverRefusal('The actual API process did not hold the closed loopback listener.')
                driver=self

                class Stage:
                    def challenge(self,facts):
                        result=driver.session.challenge(facts)
                        if fault=='witness-change':
                            replace_record(root/'witness.json',{'trust':'5'*64,'vpn':'6'*64})
                        if fault=='candidate-killed':
                            if inspect_process(api_process.pid)!=api_process or not listener_owned(api_process,driver.api['port']):
                                raise CutoverRefusal('The disposable API no longer has the recorded identity.')
                            os.kill(api_process.pid,signal.SIGKILL)
                            wait_for(lambda: True if listener_absent(driver.api['port']) else None)
                        if fault=='owner-killed':
                            place_record(root/'launcher-recovery-peer.json',{
                                'pid':driver.peer.pid,'start':list(driver.peer.start),'api':driver.api,
                                'writerGroup':writer_info.group,'oldPort':legacy.port,
                            })
                            os.kill(os.getpid(),signal.SIGKILL)
                        return result

                    def _verify_open_api(self):
                        if not listener_owned(api_process,driver.api['port']) or not check_http(driver.api['port'],200):
                            raise CutoverRefusal('The actual API did not open the same listener.')

                    def open(self,attestation):
                        receipt=driver.session.open(attestation,stamp)
                        if layout:
                            if not check_http(driver.api['port'],503):
                                raise CutoverRefusal('The API opened before the packaged commit.')
                        else:
                            self._verify_open_api()
                        return receipt

                    def release(self):
                        driver.session.release()
                        self._verify_open_api()
                return Stage()

            def retire(self):
                if self.session:
                    try:
                        self.session.close()
                    except (OSError,ValueError):
                        self.session.abort()
                    self.session=None
                if self.registered:
                    def stopped():
                        pid=self.peer.pid if self.peer is not None else None
                        if not _retiring_launchd_group_gone(root,pid,lambda current:current==self.peer):
                            return None
                        if self.preparation_attempted and not _api_retired(root,plan.transaction):
                            return None
                        if self.lease_attempted and not _controller_retired(root,plan.transaction):
                            return None
                        return True
                    wait_for(stopped,seconds=16)
                    if _registered(root) is not None:
                        _native('/bin/launchctl','bootout',domain+'/'+label)
                    if _registered(root) is not None:
                        raise CutoverRefusal('The exact disposable label remained registered.')
                    self.registered=False
                self.stack.close()

            def verify_previous(self,offer):
                super().verify_previous(offer)
                if layout:
                    layout.rollback()
                    _verify_installed_previous(layout,retained=self.installed_held)
                previous=_layout_api(root,release,node_pin,'legacy',layout)
                try:
                    if not check_http(previous.port,200) or active_release(root)!=offer.previous:
                        raise CutoverRefusal('The previous disposable reader did not return.')
                finally:
                    previous.close()
                self.legacy_return=True

        class MatrixDriver(Driver):
            def start_closed(self,offer,stamp):
                try:
                    staged=super().start_closed(offer,stamp)
                    candidate=inspect_process(self.api['pid'])
                    if (candidate.executable!=str(node) or list(candidate.start)!=self.api['start']
                            or not listener_owned(candidate,self.api['port']) or _process_info(root)!=self.peer):
                        raise CutoverRefusal('The exact disposable candidates could not be bound.')
                    keep_processes(root,PROCESS_RECEIPTS[1],plan.transaction,key,
                                   launcher=process_record(self.peer),candidate=process_record(candidate,self.api['port']))
                    return staged
                except Exception as error:
                    print('The disposable matrix could not bind its prepared owners:',error,file=sys.stderr,flush=True)
                    raise

        driver=MatrixDriver() if frontier else Driver()
        cleanup.callback(driver.retire)
        engine=_cutover_engine(root,driver,key,layout,previous=old)
        result=run_until_interrupted(engine,plan,grant_for_fixture(root,plan,key),key,frontier)
        if frontier:
            raise RuntimeError('The requested signed journal boundary did not interrupt its owner.')
        if layout and result['state']=='committed':
            layout.verify_committed()
        old_ready=driver.old_stopped and driver.writer_retired
        if not old_ready or (root/'pending.json').exists():
            raise RuntimeError('The authentic retirement or final journal is incomplete.')
        if fault in ('broken-target','candidate-killed','witness-change'):
            if (result['state']!='rolled-back' or result['stamped'] or not driver.legacy_return or not driver.lease
                    or active_release(root)!=old or read_file(root/'config/config.json')!=before
                    or read_object(root/'data/schema.json')!={'digest':'1'*64}):
                raise RuntimeError('No-stamp recovery did not restore and reopen the previous reader.')
            if fault=='witness-change':
                if (set(result['warnings'])!={'trust-changed','vpn-changed'}
                        or read_object(root/'witness.json')!={'trust':'5'*64,'vpn':'6'*64}):
                    raise RuntimeError('The changed witnesses were overwritten or omitted.')
                print('PASS: simulated trust and VPN changes refused Open; old API returned and witness changes were preserved.',flush=True)
            elif fault=='candidate-killed':
                print('PASS: prepared candidate death after Challenge was refused before stamp; old API returned.',flush=True)
            else:
                print('PASS: broken signed candidate retired without a stamp; exact data/config restored and old API returned.',flush=True)
                if layout:
                    print('PASS: packaged rollback restored the verified previous signed app pair and health.',flush=True)
        elif fault=='reply-lost':
            if (result['state']!='committed' or not result['stamped'] or driver.legacy_return or active_release(root)!=target
                    or read_object(root/'data/post-stamp-write.json')!={'prior':'must survive response loss'}):
                raise RuntimeError('Stamped write was lost during response-loss recovery.')
            print('PASS: signed launcher death after the durable stamp preserved post-stamp writes and selected successor.',flush=True)
        elif (result['state']!='committed' or not result['stamped'] or not driver.lease or driver.legacy_return
              or active_release(root)!=target or not check_http(driver.api['port'],200)):
            raise RuntimeError('The actual listener did not complete the signed launcher transaction.')
        else:
            print('PASS: prior API and writer retired, signed lease adopted, actual closed API opened on the same socket.',flush=True)
            print('PASS: the native controller proved original lock custody and opened both already-bound frontend listeners.',flush=True)
            if layout:
                print('PASS: packaged app publication confirmed all three gates opened after commit.',flush=True)


def _resume_dead_owner(root, release, node_pin):
    from installer_checkpoint_set import CheckpointSet
    from installer_launcher_handoff import ApiProcess,check_http,group_gone,listener_absent,wait_for
    from installer_maintenance_engine import (CutoverRefusal,DisposableCutover,active_release,canonical,
                                              fixture_root,read_file,read_object)
    from installer_maintenance_fixture_cli import FixtureDriver
    root=fixture_root(root)
    owner=read_object(root/'launcher-recovery-peer.json')
    secret=read_object(root/'launcher-recovery-key.json')
    plan=read_object(root/'launcher-plan.json')
    api=owner['api']
    if (set(secret)!={'key','transaction'} or secret['transaction']!=plan['transaction']
            or set(owner)!={'pid','start','api','writerGroup','oldPort'}
            or set(api)!={'pid','port','start','lease'} or api['lease']!='retained'
            or type(owner['pid']) is not int or owner['pid']<=1 or type(api['pid']) is not int or api['pid']<=1
            or type(owner['writerGroup']) is not int or owner['writerGroup']<=1
            or owner['oldPort'] in (8080,8090,8787) or api['port'] in (8080,8090,8787)):
        raise CutoverRefusal('The interrupted disposable owner cannot be attributed.')
    key=bytes.fromhex(secret['key'])
    domain,label=_label(root)

    class Recovery(FixtureDriver):
        def __init__(self):
            super().__init__(root)
            self.retired=False
            self.returned=False
            self.serving_previous=False

        def retire(self):
            def closed():
                if (_retiring_launchd_group_gone(root,owner['pid'],lambda peer:list(peer.start)==owner['start'])
                        and group_gone(owner['writerGroup'])
                        and listener_absent(owner['oldPort']) and _api_retired(root,plan['transaction'])
                        and _controller_retired(root,plan['transaction'])):
                    return True
                return None
            wait_for(closed,seconds=17)
            if _registered(root) is not None:
                _native('/bin/launchctl','bootout',domain+'/'+label)
            if _registered(root) is not None:
                raise CutoverRefusal('The exact abandoned label remains registered.')
            self.retired=True
            super().retire()

        def assert_quiet(self):
            if not self.retired:
                raise CutoverRefusal('The abandoned candidate process has not retired.')
            super().assert_quiet()

        def verify_previous(self, offer):
            super().verify_previous(offer)
            old=ApiProcess(root,release,node_pin,'legacy')
            try:
                if not check_http(old.port,200) or active_release(root)!=offer.previous:
                    raise CutoverRefusal('The previous disposable API could not reopen.')
                self.returned=True
            finally:
                old.close()

    recovery=Recovery()
    engine=DisposableCutover(root,recovery,CheckpointSet,receipt_key=key)
    result=engine.recover(secret['transaction'])
    if (result['state']!='rolled-back' or result['stamped'] or not recovery.returned
            or not recovery.retired or (root/'pending.json').exists() or active_release(root)!=plan['previous']
            or read_file(root/'config/config.json')!=canonical({'fixture':'settings'})
            or read_object(root/'data/schema.json')!={'digest':'1'*64}):
        raise RuntimeError('The new signed recovery owner did not restore the previous reader.')
    print('PASS: installer SIGKILL before Open retired the real candidate and recovered the old reader with no stamp.',flush=True)


def _resume_journal_fault(root, release, node_pin, frontier):
    from contextlib import ExitStack
    from installed_controller_handoff import installation_lock_paths,lock_descriptions
    from installer_checkpoint_set import CheckpointSet
    from installer_launcher_handoff import ApiProcess,check_http,group_gone,listener_absent,release_node,wait_for
    from installer_maintenance_engine import (CutoverRefusal,DisposableCutover,FORWARD,MARKER,REVERSE,
                                              active_release,canonical,fixture_root,place_record,read_file,read_object)
    from installer_maintenance_fault_fixture import (COMMITTED_FRONTIERS,FRONTIERS,PROCESS_RECEIPTS,
                                                     STAMP_BEFORE_REPLY,read_processes,retire_prior)
    from installer_maintenance_fixture_cli import FixtureDriver
    root=fixture_root(root)
    node=release_node(release,node_pin)
    secret=read_object(root/'launcher-recovery-key.json')
    if set(secret)!={'key','transaction'} or frontier not in FRONTIERS:
        raise CutoverRefusal('The interrupted signed journal scope did not match.')
    key=bytes.fromhex(secret['key'])
    transaction=secret['transaction']
    layout=None
    plan_binding=read_object(root/'launcher-plan.json')
    if plan_binding['installed'] is True:
        from installer_packaged_test_layout import resume_layout
        layout=resume_layout(root,plan_binding['previous'],plan_binding['target'],_signed(sys.executable))
    previous_node=layout.previous.node if layout else node
    candidate_node=layout.candidate.node if layout else node
    old=read_processes(root,PROCESS_RECEIPTS[0],transaction,key)
    if old['old'][0].executable!=str(previous_node) or old['old'][1] is None or old['writer'][1] is not None:
        raise CutoverRefusal('The previous signed journal roles did not match.')
    domain,label=_label(root)

    class Recovery(FixtureDriver):
        def __init__(self):
            super().__init__(root)
            self.retired=False
            self.returned=False
            self.serving_previous=False
            self.installed_held={}

        def retire(self):
            if self.retired:
                return
            for process,port in old.values():
                retire_prior(process,port)

            requires_successor=(frontier==STAMP_BEFORE_REPLY or frontier in FORWARD[FORWARD.index('maintenance-entered'):])
            if requires_successor:
                roles=read_processes(root,PROCESS_RECEIPTS[1],transaction,key)
                bound_peer,peer_port=roles['launcher']
                candidate,candidate_port=roles['candidate']
                if candidate.executable!=str(candidate_node) or candidate_port is None or peer_port is not None:
                    raise CutoverRefusal('The signed successor roles did not match.')

                def quiet():
                    if (_retiring_launchd_group_gone(root,bound_peer.pid,lambda observed:observed==bound_peer)
                            and group_gone(candidate.group)
                            and listener_absent(candidate_port) and _api_retired(root,transaction)
                            and _controller_retired(root,transaction)):
                        return True
                    return None

                wait_for(quiet,seconds=22)
                if _registered(root) is not None:
                    _native('/bin/launchctl','bootout',domain+'/'+label)
            elif frontier in REVERSE:
                if not _api_retired(root,transaction) or not _controller_retired(root,transaction):
                    raise CutoverRefusal('The candidate that caused rollback has not retired.')
            elif any(os.path.lexists(root/file) for file in (*PROCESS_RECEIPTS[1:], 'launcher-api-state.json',
                                                             'launcher-job.plist', 'launcher-controller.json')):
                raise CutoverRefusal('A successor appeared before the signed journal frontier.')
            if _registered(root) is not None:
                raise CutoverRefusal('The exact disposable launcher label remains registered.')
            self.retired=True
            super().retire()

        def assert_quiet(self):
            if not self.retired:
                raise CutoverRefusal('The interrupted launchers have not retired.')
            super().assert_quiet()

        def verify_previous(self, offer):
            super().verify_previous(offer)
            if layout:
                layout.rollback()
                _verify_installed_previous(layout,retained=self.installed_held)
            previous=_layout_api(root,release,node_pin,'legacy',layout)
            try:
                if not check_http(previous.port,200) or active_release(root)!=offer.previous:
                    raise CutoverRefusal('The previous API could not reopen after replay.')
                self.returned=True
            finally:
                previous.close()

    recovery=Recovery()
    engine=_cutover_engine(root,recovery,key,layout,previous=plan_binding['previous'])
    retained=frontier in COMMITTED_FRONTIERS
    prior=engine.report(transaction)
    expected_frontier='doors-opening' if frontier==STAMP_BEFORE_REPLY else frontier
    if prior['state']!=expected_frontier or prior['stamped']!=retained:
        raise RuntimeError('The requested durable signed journal frontier was not observed.')
    _,plan=engine._read(transaction)
    with ExitStack() as fences:
        recovery.retire()
        recovery.assert_quiet()
        if layout:
            paths=installation_lock_paths(layout.support,root/'config',root/'data')
            recovery.installed_held=fences.enter_context(lock_descriptions(paths))
        later={'matrix':'survives a durable Open'}
        if retained:
            place_record(root/'data/post-stamp-replay.json',later)
        result=engine.recover(transaction)
        expected_state=('committed' if retained else 'aborted' if frontier in FORWARD[:FORWARD.index('checkpointed')]
                        else 'rolled-back')
        if (result['state']!=expected_state or result['stamped']!=retained or engine.recover(transaction)!=result
                or active_release(root)!=(plan.target if retained else plan.previous)
                or os.path.lexists(root/'pending.json') or os.path.lexists(root/'data'/MARKER)
                or read_file(root/'config/config.json')!=canonical({'fixture':'settings'})
                or read_file(root/'data/identity.json')!=canonical({'fixture':'identity'})
                or read_file(root/'data/pairings.json')!=canonical({'paired':['old','new']})
                or read_object(root/'data/schema.json')!={'digest':('2' if retained else '1')*64}
                or retained and read_object(root/'data/post-stamp-replay.json')!=later):
            raise RuntimeError('Signed journal replay changed the wrong selector, data or configuration.')
        if retained and layout:
            layout.verify_committed()
        if not retained and not recovery.returned:
            recovery.verify_previous(plan)
    print('PASS: signed durable journal boundary',frontier,'replayed twice;',expected_state+'.',flush=True)


def _stage_release_node(workspace, manifest, node_source):
    from installer_launcher_handoff import HandoffRefusal, release_node
    release=workspace/'release'
    release.mkdir(mode=0o700)
    manifest_bytes=manifest.read_bytes()
    node_pin=hashlib.sha256(manifest_bytes).hexdigest()
    runtime=release/'runtime-manifest.json'
    runtime.write_bytes(manifest_bytes)
    runtime.chmod(0o600)
    node=release/'runtime/node/bin/node'
    node.parent.mkdir(mode=0o700,parents=True)
    shutil.copyfile(node_source,node)
    node.chmod(0o500)
    if release_node(release,node_pin)!=node:
        raise RuntimeError('The release-owned Node failed qualification.')
    try:
        release_node(release,'0'*64)
    except HandoffRefusal:
        pass
    else:
        raise RuntimeError('A foreign Node runtime manifest pin was accepted.')
    moved=node.with_name('retained-test-node')
    node.rename(moved)
    node.symlink_to(moved)
    try:
        release_node(release,node_pin)
    except HandoffRefusal:
        pass
    else:
        raise RuntimeError('A substituted Node executable was accepted.')
    finally:
        node.unlink()
        moved.rename(node)
    print('PASS: the release-owned Node matched its manifest; foreign pins and executable links were refused.',flush=True)
    return release,node_pin


def _build_disposable_controller(workspace, repository, release):
    from installer_fixture_scope import maintenance_custody_scope_swift
    from validation_network import deny_build_arguments
    output=release/'ControllerLockLeaseQualification'
    rules=workspace/'ControllerFixtureScopeRules.swift'
    rules.write_text(maintenance_custody_scope_swift(),encoding='utf-8')
    files=[repository/'native/zeroos/ControllerLockLease.swift',repository/'native/zer0/FrontendServer.swift',
           repository/'native/zeroos/ComponentFixtureScope.swift',
           repository/'native/zeroos/tests/ControllerLockLeaseQualification.swift',rules]
    cache=workspace/'swift-cache'
    _native(*deny_build_arguments(['/usr/bin/xcrun','swiftc','-module-cache-path',str(cache),'-Xcc',f'-fmodules-cache-path={cache}',
                                  '-o',str(output),*map(str,files)]))
    _native(*deny_build_arguments(['/usr/bin/codesign','--force','--sign','-','--timestamp=none',str(output)]))
    _native('/usr/bin/codesign','--verify','--strict',str(output))
    for file in files:
        print('source',file.name,hashlib.sha256(file.read_bytes()).hexdigest(),flush=True)


def _dispatch_packaged_fixture(binary, root, release, node_pin, fault, template):
    from uuid import UUID
    from installed_controller_handoff import verified_issuer
    from installer_cutover import DispatchStatus, dispatch_signed_update
    from installer_maintenance_engine import place_record
    incoming, previous = root/'incoming-package', root/'previous-package'
    for package in (incoming, previous):
        package.mkdir(mode=0o700)
        place_record(package/'verification.json', {'fixture':package.name})
    from installer_issuer_runtime import issuer_entry
    from installer_packaged_test_layout import stage_fixture_issuer
    entry = stage_fixture_issuer(binary,issuer_entry(incoming))
    pin = _signed(entry)
    cutover = {'issuerCDHash':pin,'issuerSHA256':verified_issuer(entry,pin),'issuerProfileSHA256':'6'*64}
    def offer(directory):
        return (directory,hashlib.sha256((directory/'verification.json').read_bytes()).hexdigest(),'synthetic-key-helper')
    candidate, old = offer(incoming), offer(previous)
    _, target = _release_definition(_TARGET_SCHEMA, _TARGET_ROUTES)
    name = str(UUID(target[:32]))+'.json'
    place_record(root/'signed-update-fixture.json', {'incoming':list(map(str,candidate)),'previous':list(map(str,old)),
        'release':str(release),'node':node_pin,'template':str(template),'fault':fault,'receipt':name})
    from unittest.mock import patch
    spawn = subprocess.Popen

    def diagnosed(command,**options):
        return spawn(command,**{**options,'stderr':diagnostics}) if command[0]==str(entry) else spawn(command,**options)

    with (root/'dispatch-diagnostics.log').open('w+b') as diagnostics, patch.object(subprocess,'Popen',diagnosed):
        if dispatch_signed_update(candidate, {'cutover':cutover}, old, action='update', receipt=name) is not DispatchStatus.ACKNOWLEDGED:
            diagnostics.seek(0)
            failure = diagnostics.read(8192).decode(errors='replace')
            failure = re.sub(r'/(?:Users|private/tmp)/[^\s"' + "'"+r'<>]*','<disposable>',failure)
            raise RuntimeError('The signed installer did not acknowledge the reserved receipt. '+failure)
    from installer_packaged_test_layout import _SUPPORT
    from installer_transaction import report
    state=report(root/'home'/_SUPPORT/'installer-history'/name)['state']
    if state!=('committed' if fault=='opened' else 'rolled-back'):
        raise RuntimeError('The signed installer response does not match its application journal.')
    print((root/'signed-update-proof.log').read_text(),end='',flush=True)
    print('PASS: installer dispatch invoked the manifest-pinned signed entry and verified the recorded outcome.',flush=True)


def _run_signed_fixture():
    from contextlib import redirect_stdout
    from installer_cutover import read_signed_update_request
    from installer_fixture_scope import maintenance_custody_test_root
    from installer_maintenance_engine import read_object
    from installer_packaged_test_layout import _SUPPORT
    request=read_signed_update_request(sys.stdin.buffer)
    incoming, previous=request.incoming, request.previous
    root=maintenance_custody_test_root(incoming[0].parent)
    if incoming[0]!=root/'incoming-package' or previous[0]!=root/'previous-package':
        raise ValueError('The signed installer cannot use this fixture layout.')
    record=read_object(root/'signed-update-fixture.json')
    if (request.action!='update' or request.receipt!=record['receipt']
            or record['incoming']!=list(map(str,incoming)) or record['previous']!=list(map(str,previous))
            or record['fault'] not in ('opened','broken-target')
            or any(hashlib.sha256((pair[0]/'verification.json').read_bytes()).hexdigest()!=pair[1]
                   for pair in (incoming,previous))):
        raise ValueError('A disposable installer input changed.')
    with (root/'signed-update-proof.log').open('x') as log, redirect_stdout(log):
        _owner(root,Path(record['release']),record['node'],record['fault'],Path(record['template']))
    receipts=list((root/'home'/_SUPPORT/'installer-history').glob('*.json'))
    if len(receipts)!=1 or receipts[0].name!=request.receipt:
        raise ValueError('The signed installer did not create a single release receipt.')
    print(json.dumps({'receipt':receipts[0].name}),flush=True)


def main():
    if len(sys.argv)==14 and sys.argv[1]=='--stage':
        _child(*sys.argv[2:])
    elif len(sys.argv) in (6,7) and sys.argv[1]=='--owner':
        _owner(Path(sys.argv[2]),Path(sys.argv[3]),sys.argv[4],sys.argv[5],Path(sys.argv[6]) if len(sys.argv)==7 else None)
    elif len(sys.argv)==5 and sys.argv[1]=='--recover':
        _resume_dead_owner(Path(sys.argv[2]),Path(sys.argv[3]),sys.argv[4])
    elif len(sys.argv)==6 and sys.argv[1]=='--recover-journal':
        _resume_journal_fault(Path(sys.argv[2]),Path(sys.argv[3]),sys.argv[4],sys.argv[5])
    elif len(sys.argv)==2 and sys.argv[1]=='--installed-cutover':
        _run_signed_fixture()
    elif len(sys.argv)>=5 and sys.argv[1] in ('--qualify-disposable-launcher','--qualify-disposable-journal-matrix',
                                             '--qualify-packaged-layout','--qualify-packaged-journal-matrix'):
        source=Path(sys.argv[2]).resolve(strict=True)
        projection=Path(sys.argv[3])
        if str(projection)!=sys.argv[3] or projection.name!='api-source' or projection.resolve(strict=True)!=projection:
            raise RuntimeError('Select a marker-free disposable API projection.')
        node_source=Path(sys.argv[4]).absolute()
        if node_source.resolve(strict=True)!=node_source or not node_source.is_file():
            raise RuntimeError('Supply the existing regular Node named by the release runtime manifest.')
        # Isolated Python omits the script directory. Resolve only this fixture's fixed source closure.
        sys.path.insert(0,str(_SIDE))
        from installer_fixture_scope import projection_test_root
        from installer_maintenance_fault_fixture import FRONTIERS,crash_frontier,stage_fault
        projection_test_root(projection.parent)
        packaged=sys.argv[1] in ('--qualify-packaged-layout','--qualify-packaged-journal-matrix')
        if sys.argv[1] in ('--qualify-disposable-journal-matrix','--qualify-packaged-journal-matrix'):
            selected=sys.argv[5:] or FRONTIERS
            if len(set(selected))!=len(selected) or set(selected)-set(FRONTIERS):
                raise RuntimeError('Choose the named journal frontiers once each.')
            faults=tuple('crash:'+stage for stage in selected)
        elif len(sys.argv)==5:
            faults=('opened','broken-target') if packaged else _FAULTS
        else:
            raise RuntimeError('Choose the default launcher qualification or its separate journal matrix.')
        helper=runpy.run_path(str(_SIDE/'installer-lock-custody-launchd.test.py'))
        with tempfile.TemporaryDirectory(prefix='zeroos-launcher-build-',dir='/private/tmp') as workspace:
            release,node_pin=_stage_release_node(Path(workspace),source.parent/'runtime-manifest.json',node_source)
            template=None
            if packaged:
                from installer_packaged_test_layout import build_native_template
                template=build_native_template(Path(workspace),source.parent)
            else:
                _build_disposable_controller(Path(workspace),source.parent,release)
            binary=helper['_build'](Path(workspace),source,entry=_TEST,extra=('launcher','installer_launcher_handoff',
                                                                            'installer_maintenance_fixture_cli',
                                                                            'installer_disposable_controller',
                                                                            'installer_maintenance_fault_fixture',
                                                                            'installed_controller_handoff',
                                                                            'installer_cutover',
                                                                            'installer_packaged_test_layout'))
            for fault in faults:
                boundary=crash_frontier(fault)
                root=Path('/private/tmp')/('zeroos-maintenance-test-'+secrets.token_hex(8))
                root.mkdir(mode=0o700)
                created = root.lstat()
                for directory in ('data','config','home','old-home','tmp','releases'):
                    (root/directory).mkdir(mode=0o700)
                if packaged:
                    (root/'api-home').mkdir(mode=0o700)
                shutil.copytree(projection,root/'api-source',symlinks=True)
                shutil.copytree(projection,root/'api-source-old',symlinks=True)
                bridge=root/'api-source/scripts/maintenance-api-fixture-entry.mjs'
                if bridge.exists():
                    if bridge.read_bytes()!=(_SIDE/bridge.name).read_bytes():
                        raise RuntimeError('The projected bridge differs from the tested source.')
                else:
                    shutil.copyfile(_SIDE/bridge.name,bridge)
                if stage_fault(fault)=='broken-target':
                    module=root/'api-source/server/index.ts'
                    source_bytes=module.read_text()
                    if 'const HOST =' not in source_bytes:
                        raise RuntimeError('The exact actual API module has no expected entry.')
                    module.write_text(source_bytes.replace('const HOST =',
                        'throw new Error("Broken disposable API composition");\nconst HOST =',1))
                if packaged and not boundary:
                    _dispatch_packaged_fixture(binary,root,release,node_pin,fault,template)
                    _finish_disposable_fixture(root, created)
                    continue
                run=subprocess.run([str(binary),'--owner',str(root),str(release),node_pin,fault,
                                    *([str(template)] if template else [])],
                                   capture_output=True,stdin=subprocess.DEVNULL,timeout=160 if template else 110,
                                   env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
                print(run.stdout.decode(),end='',flush=True)
                if fault=='owner-killed' and run.returncode==-signal.SIGKILL and (root/'launcher-recovery-peer.json').is_file():
                    run=subprocess.run([str(binary),'--recover',str(root),str(release),node_pin],
                                       capture_output=True,stdin=subprocess.DEVNULL,timeout=45,
                                       env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
                    print(run.stdout.decode(),end='',flush=True)
                if boundary:
                    if run.returncode!=-signal.SIGKILL:
                        print(run.stderr.decode(),file=sys.stderr)
                        raise RuntimeError('SIGKILL did not interrupt the signed owner at '+boundary+'.')
                    run=subprocess.run([str(binary),'--recover-journal',str(root),str(release),node_pin,boundary],
                                       capture_output=True,stdin=subprocess.DEVNULL,timeout=50,
                                       env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
                    print(run.stdout.decode(),end='',flush=True)
                if run.returncode:
                    for receipt in ('launcher-stage.log','controller-child.log','staged-child.log','legacy-child.log'):
                        log=root/receipt
                        if log.is_file():
                            print(receipt+': '+log.read_text(errors='replace')[-1700:],file=sys.stderr,flush=True)
                    print('Disposable fixture:',root.name,file=sys.stderr,flush=True)
                    raise RuntimeError(run.stderr.decode(errors='replace')[-2600:])
                _finish_disposable_fixture(root, created)
    else:
        raise SystemExit('Run only explicit disposable launcher qualification.')


if __name__=='__main__':
    main()
