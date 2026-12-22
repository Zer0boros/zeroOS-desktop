"""Run accepted maintenance cutovers against a disposable fixture only."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
from threading import Thread

# -I intentionally drops implicit import locations. Bind extensions to this fixture source.
sys.path.insert(0,str(Path(__file__).resolve().parent))

from installer_checkpoint_set import CheckpointSet
from installer_maintenance_engine import (
    CutoverRefusal, DisposableAppsOnlyCutover, DisposableCutover, Plan, active_release, canonical, checked_sha,
    digest, fixture_root, grant_for_fixture, protected_manifest, read_file, read_object,
    private_directory, replace_record,
)
from installer_maintenance_gate import ClosedClientGate
from installer_maintenance_transport import (MaintenanceTransport, inspect_process, persist_door_stamp,
                                             persist_selected_door_stamp, serve_maintenance)


def load_fixture(root, manifest_sha):
    root=fixture_root(root)
    raw=read_file(root/'fixture.json')
    if digest(raw)!=checked_sha(manifest_sha):
        raise CutoverRefusal('The disposable plan inventory changed.')
    row=json.loads(raw)
    if (not isinstance(row,dict) or set(row)!={'schema','scope','operations','receiptKeySha256'}
            or row['schema']!=1 or row['scope']!='disposable-maintenance-v1'
            or not isinstance(row['operations'],dict) or not row['operations']
            or any(action not in ('update','apply','rollback','update-apps') for action in row['operations'])):
        raise CutoverRefusal('The disposable plan inventory is invalid.')
    key=read_file(root/'receipt.key',32)
    if len(key)!=32 or digest(key)!=checked_sha(row['receiptKeySha256']):
        raise CutoverRefusal('The disposable receipt key changed.')
    return root,row['operations'],key


def load_plan(root, operations, action, evidence=None):
    if action not in operations:
        raise CutoverRefusal('There is no verified plan for that operation.')
    plan=Plan(**operations[action])
    (plan.validate_update_apps if action=='update-apps' else plan.validate)()
    if plan.action!=action or plan.evidence!=evidence:
        raise CutoverRefusal('The requested action or self-fix evidence does not match.')
    previous=stage_release(root,plan.previous)
    target=stage_release(root,plan.target)
    if target['schema']!=plan.schema or target['routes']!=plan.routes:
        raise CutoverRefusal('The disposable release expectations changed.')
    if action in ('rollback','update-apps') and previous['schema']!=target['schema']:
        raise CutoverRefusal('Code-only rollback requires a compatible current schema.')
    return plan


def stage_release(root,release):
    manifest=json.loads(protected_manifest(root,release))
    if not isinstance(manifest,dict) or set(manifest)!={'schema','routes','fault'}:
        raise CutoverRefusal('The disposable release is invalid.')
    checked_sha(manifest['schema'])
    checked_sha(manifest['routes'])
    if manifest['fault'] not in ('none','startup','bad-health','bad-open'):
        raise CutoverRefusal('The disposable release uses an unknown fixture state.')
    return manifest


def request_gate(gate,method='GET'):
    with socket.create_connection(('127.0.0.1',gate.port),timeout=3) as client:
        client.sendall((method+' /fixture HTTP/1.1\r\nHost: fixture\r\nConnection: close\r\n\r\n').encode())
        raw=client.recv(4096)
        return raw.split(b'\r\n',1)[0]


class FixtureDriver:
    """Real local socket and APFS proof with simulated old-service and VPN owners."""
    def __init__(self,root):
        self.root=fixture_root(root)
        self.stack=ExitStack()
        self.session=self.gate=self.child=None
        self.failures=[]
        self.serving_previous=True

    def check_space(self,pinned_estimate):
        # Fixture reserve. The real installer must measure its full migration and volume footprint.
        if shutil.disk_usage(self.root).free < pinned_estimate*2+64*1024**2:
            raise CutoverRefusal('The disposable fixture has insufficient space.')

    def check_apps_space(self,plan):
        # Fixture reserve. Apps-only publication renames releases and copies no data.
        if plan.migration_bytes!=0 or shutil.disk_usage(self.root).free < 64*1024**2:
            raise CutoverRefusal('The disposable fixture has insufficient space.')

    def stop(self):
        self.serving_previous=False

    def assert_quiet(self):
        if self.serving_previous or self.child is not None and self.child.is_alive():
            raise CutoverRefusal('The disposable fixture still has an owned writer.')
        for name in ('data','config'):
            selected=self.root/name
            if not os.path.lexists(selected):
                continue  # A recorded rename can temporarily empty this exact slot.
            private_directory(selected)
            result=subprocess.run(['/usr/sbin/lsof','-nP','-w','-a','-u',str(os.getuid()),
                                   '-p','^'+str(os.getpid()),'-F','p','+D',str(selected)],
                                  capture_output=True,stdin=subprocess.DEVNULL,timeout=8,
                                  env={'PATH':'/usr/bin:/bin'})
            # lsof reports no selection as 1 with empty output. Unknown results also refuse.
            if result.returncode!=1 or result.stdout or result.stderr:
                raise CutoverRefusal('Another process has a disposable store open or quiet cannot be verified.')

    def witness(self):
        value=read_object(self.root/'witness.json')
        if set(value)!={'trust','vpn'}:
            raise CutoverRefusal('The fixture witness is unavailable.')
        return {name:checked_sha(value[name]) for name in value}

    def migrate(self,plan):
        self.assert_quiet()
        expected=stage_release(self.root,plan.target)
        if plan.action=='rollback':
            if read_object(self.root/'data/schema.json')!={'digest':expected['schema']}:
                raise CutoverRefusal('Code-only rollback cannot migrate current data.')
            return
        replace_record(self.root/'data/schema.json',{'digest':expected['schema']})

    def start_closed(self,plan,stamp,door=None):
        self.assert_quiet()
        if active_release(self.root)!=plan.target:
            raise CutoverRefusal('The disposable target is not selected.')
        manifest=stage_release(self.root,plan.target)
        if manifest['fault']=='startup':
            raise CutoverRefusal('The disposable release failed at startup.')
        gate=self.stack.enter_context(ClosedClientGate())
        ticket=secrets.token_hex(16)
        listener=self.stack.enter_context(MaintenanceTransport(self.root,plan.transaction,ticket,plan.target,timeout=5))
        self.gate=gate
        engine=inspect_process(os.getpid())

        def observed():
            return {'identity':digest(read_file(self.root/'data/identity.json')),
                    'pairings':digest(read_file(self.root/'data/pairings.json')),
                    'schema':read_object(self.root/'data/schema.json')['digest'],
                    'routes': manifest['routes'] if manifest['fault']!='bad-health' else '0'*64,
                    **self.witness()}

        def store(raw):
            if manifest['fault']=='bad-open':
                raise CutoverRefusal('The disposable release refused to open.')
            if door is None:
                persist_door_stamp(self.root,plan.transaction,raw)
            else:
                persist_selected_door_stamp(door,plan.transaction,raw)

        def run_stage():
            try:
                # Local fixture runs both ends under one process identity. The
                # transport's native test verifies a separate signed process.
                serve_maintenance(listener.path,plan.transaction,ticket,plan.target,engine,
                                  lambda _connection,peer:peer.process==engine,observed,store,gate.activate,
                                  door_sha256=digest(stamp),timeout=7)
            except (OSError, ValueError) as error:
                self.failures.append(type(error).__name__)

        self.child=Thread(target=run_stage,daemon=True)
        self.child.start()
        self.session=listener.accept(engine,lambda _connection,peer:peer.process==engine)

        class Stage:
            def challenge(inner,facts):
                for method in ('GET','POST','OPTIONS','CONNECT'):
                    if request_gate(gate,method)!=b'HTTP/1.1 503 Service Unavailable':
                        raise CutoverRefusal('A disposable client bypassed the closed gate.')
                return self.session.challenge(facts)

            def open(inner,attestation):
                receipt=self.session.open(attestation,stamp)
                if request_gate(gate)!=b'HTTP/1.1 200 OK':
                    raise CutoverRefusal('The matching disposable stage did not open.')
                return receipt

        return Stage()

    def retire(self):
        if self.session:
            try:
                self.session.close()
            except (OSError, ValueError):
                self.session.abort()
        self.stack.close()
        if self.child:
            self.child.join(4)
        self.serving_previous=False

    def verify_previous(self,plan):
        self.assert_quiet()
        manifest=stage_release(self.root,plan.previous)
        if (active_release(self.root)!=plan.previous or manifest['fault']!='none'
                or read_object(self.root/'data/schema.json')!={'digest':manifest['schema']}
                or digest(read_file(self.root/'data/identity.json'))!=plan.identity
                or digest(read_file(self.root/'data/pairings.json'))!=plan.pairings):
            raise CutoverRefusal('The previous disposable release failed its health proof.')


def fixture_engine(action):
    return DisposableAppsOnlyCutover if action=='update-apps' else DisposableCutover


def operate_fixture(root,manifest_sha,action,evidence,confirm):
    root,operations,receipt_key=load_fixture(root,manifest_sha)
    plan=load_plan(root,operations,action,evidence)
    if not confirm(plan,digest(canonical(plan.__dict__))):
        raise CutoverRefusal('Disposable approval was not provided.')
    driver=FixtureDriver(root)
    engine=fixture_engine(action)(root,driver,CheckpointSet,receipt_key=receipt_key)
    key=secrets.token_bytes(32)
    try:
        return engine.run(plan,grant_for_fixture(root,plan,key),key)
    finally:
        driver.retire()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=('run','inspect','recover'))
    parser.add_argument('root',type=Path)
    parser.add_argument('action',choices=('update','apply','rollback','update-apps'))
    parser.add_argument('manifest_sha')
    parser.add_argument('evidence',nargs='?')
    args=parser.parse_args()
    try:
        def confirm(plan,fingerprint):
            if not sys.stdin.isatty():
                return False
            print('Disposable '+plan.action+' to '+plan.target[:12]+'. Confirm '+fingerprint[:12]+'.',file=sys.stderr)
            return input().strip()==fingerprint[:12]
        if args.command=='run':
            result=operate_fixture(args.root,args.manifest_sha,args.action,args.evidence,confirm)
        else:
            root,operations,receipt_key=load_fixture(args.root,args.manifest_sha)
            plan=load_plan(root,operations,args.action,args.evidence)
            driver=FixtureDriver(root)
            engine=fixture_engine(args.action)(root,driver,CheckpointSet,receipt_key=receipt_key)
            try:
                if args.command=='recover':
                    driver.stop()
                    result=engine.recover(plan.transaction)
                else:
                    result=engine.report(plan.transaction)
            finally:
                driver.retire()
        print(json.dumps(result,sort_keys=True))
    except (OSError,ValueError,TypeError,subprocess.SubprocessError):
        print('The disposable maintenance operation could not be verified or completed.',file=sys.stderr)
        return 1
    return 0


if __name__=='__main__':
    raise SystemExit(main())
