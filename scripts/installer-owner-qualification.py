"""Prepare and run the Owner-only offline installer qualification in disposable folders."""
import argparse
from contextlib import ExitStack, contextmanager
from functools import partial
from hashlib import sha256
import getpass
import json
import os
from pathlib import Path
import pwd
import plistlib
import re
import runpy
import secrets
import signal
import shutil
import stat
import subprocess
import sys
import tempfile
from unittest.mock import patch

import installer_apply
import installer_production_issuer as issuer
from installed_controller_handoff import verified_issuer, code_directory_hash
from installer_fixture_scope import (MAINTENANCE_CUSTODY_ROOT, OWNER_LAB_MARKER, maintenance_custody_test_root,
                                     owner_qualification_case_parent, owner_qualification_parent, owner_qualification_run)
from installer_j5_probe import launch_qualification_issuer, open_fixture_log
from installer_launcher_handoff import group_gone, listener_absent, release_node, wait_for
from installer_issuer_profile import approved_profile as _approved_profile, journal_entitlements, verify_profiled_issuer as _verify_profiled_issuer
from installer_issuer_runtime import ISSUER_ID, ISSUER_PROFILE, ISSUER_RUNTIME, file_pin, issuer_bundle, issuer_entry, verify_portable_runtime
from installer_k1_custody import assert_no_pending_k1
from installer_maintenance_engine import assert_no_cutover_marker, installer_lock, place_record, private_directory, read_object, replace_record
import native_installation
import release_preflight
from restore_promotion import PromotionError, rename_excl
from validation_network import deny_build_arguments, loopback_job_arguments


SOURCE = Path(__file__).resolve().parents[1]
SCENARIOS = (('update','none'),('rollback','precommit'),('recovery','crash:checks-passed'))
FLAGS = tuple(issuer.NATIVE_FLAGS)+('--owner-authority-check',)
ENV = {'PATH':'/usr/bin:/bin','LC_ALL':'C'}
RUN_MARKER = {'schema':2}
CASE_MARKER = 'owner-case.json'
ROLLBACK_BACKUP_RECEIPT = {'status':'NOT RUN','requirement':installer_apply.ROLLBACK_BACKUP_69194}


class QualificationRefusal(ValueError):
    pass


def _named_root(parent):
    root = parent/('zeroos-maintenance-test-'+secrets.token_hex(8))
    root.mkdir(mode=0o700)
    return root


def _case_root(run, name):
    case = maintenance_custody_test_root(_named_root(owner_qualification_case_parent(run/'cases')))
    place_record(case/CASE_MARKER,{'schema':1,'scenario':name})
    return case


def _files(root):
    path = root/'progress.json'
    return path,read_object(path)


def _exec(command, env, *, timeout=120, input_bytes=None):
    options = {'env':env,'capture_output':True,'check':True,'timeout':timeout}
    if input_bytes is None:
        options['stdin'] = subprocess.DEVNULL
    else:
        options['input'] = input_bytes
    return subprocess.run(command,**options).stdout


def _input_release(release_id):
    inputs = owner_qualification_parent()/'inputs'
    private_directory(inputs)
    release = inputs/native_installation.release_id(release_id)
    private_directory(release)
    return release


def _decode_owner_profile(path, pin, size):
    decoder = SOURCE/'scripts/installer_owner_profile_cms.py'
    return _exec(deny_build_arguments(['/usr/bin/python3','-I','-B','-S',str(decoder),str(path),pin,str(size)]),ENV,timeout=30)


approved_profile = partial(_approved_profile, decode=_decode_owner_profile)
verify_profiled_issuer = partial(_verify_profiled_issuer, decode=_decode_owner_profile)


def _copy_issuer(entry, parent):
    copied = issuer_entry(parent)
    shutil.copytree(issuer_bundle(entry),copied.parents[2],symlinks=True)
    return copied


@contextmanager
def _publish_issuer(root, staged, state, *, prepared=None):
    authority = root/'authority'
    authority_identity = private_directory(authority)
    entry = issuer_entry(authority)
    destination = entry.parents[2]
    publication = Path(tempfile.mkdtemp(prefix='.publish-',dir=authority))
    previous = publication/'prepared.app'
    committed = False
    try:
        candidate = _copy_issuer(staged,publication)
        _verify_entry(candidate,state)
        if private_directory(authority)!=authority_identity:
            raise QualificationRefusal('The disposable signing folder changed.')
        if prepared is not None:
            _verify_entry(entry,prepared)
            rename_excl(destination,previous)
        try:
            rename_excl(issuer_bundle(candidate),destination)
            try:
                _verify_entry(entry,state)
                yield entry
            except BaseException:
                rename_excl(destination,candidate.parents[2])
                raise
        except BaseException:
            if os.path.lexists(previous):
                rename_excl(previous,destination)
                _verify_entry(entry,prepared)
            raise
        committed = True
    except PromotionError:
        raise QualificationRefusal('The disposable issuer could not be moved into its guarded folder.') from None
    finally:
        # Keep the prior bundle if a failed publication cannot be reversed.
        if committed or not os.path.lexists(previous):
            shutil.rmtree(publication)


def prepare(release_id):
    runtime = _input_release(release_id)
    node = release_node(runtime,native_installation.sha(runtime/'runtime-manifest.json'))
    root = owner_qualification_run(_named_root(owner_qualification_parent()))
    place_record(root/OWNER_LAB_MARKER,RUN_MARKER)
    authority = root/'authority'
    authority.mkdir(mode=0o700)
    (root/'cases').mkdir(mode=0o700)
    with installer_lock(root):
        print('Disposable run name: '+root.name,flush=True)
        builder = runpy.run_path(str(SOURCE/'scripts/installer-entry-build.py'))
        with tempfile.TemporaryDirectory(prefix='zeroos-j5-build-',dir='/private/tmp') as scratch:
            entry = issuer_entry(scratch)
            cdhash = builder['build'](SOURCE,runtime,runtime.name,entry,'-',qualification=True)
            state = {'schema':2,'phase':'prepared','releaseID':release_id,
                     'nodeSha256':native_installation.sha(node),'issuer':[cdhash,verified_issuer(entry,cdhash)]}
            with _publish_issuer(root,entry,state):
                place_record(root/'progress.json',state)
        print('Prepared the test issuer. The next step pauses before Apple signing.')


def _local_terminal():
    installer_apply._require_recovery_owner()
    return {**ENV,'HOME':pwd.getpwuid(os.getuid()).pw_dir}


def _signed_command(entry, env, command):
    raw = _exec(loopback_job_arguments([str(entry),FLAGS[2]]),env,input_bytes=command,timeout=45)
    if len(raw)>1024:
        raise ValueError('Unexpected signed helper response.')
    return json.loads(raw)


def sign(root, entitlements, profile):
    env = _local_terminal()
    record,state = _files(root)
    if state['phase']!='prepared':
        raise QualificationRefusal('Start with a freshly prepared disposable issuer.')
    builder = runpy.run_path(str(SOURCE/'scripts/installer-entry-build.py'))
    try:
        raw = builder['_journal_entitlements'](entitlements)
        profile_pin,_ = approved_profile(profile,journal_entitlements(raw))
    except (OSError,ValueError,subprocess.SubprocessError,plistlib.InvalidFileException):
        raise QualificationRefusal('The Developer ID provisioning profile is missing, expired or does not match the approved entitlements.') from None
    entry = _pinned_entry(root,state)
    identity = getpass.getpass('Enter the approved Developer ID Application signing identity (hidden) ')
    if not identity or identity.startswith('-') or len(identity)>200:
        raise QualificationRefusal('A Developer ID Application signing identity is required.')
    input('Press Enter to sign the disposable helper. Approve the macOS signing prompt if it appears. ')
    try:
        with tempfile.TemporaryDirectory(prefix='zeroos-issuer-sign-',dir='/private/tmp') as scratch:
            staged = _copy_issuer(entry,Path(scratch))
            _verify_entry(staged,state)
            bundle = issuer_bundle(staged)
            private_plist = Path(scratch)/'entitlements.plist'
            with private_plist.open('xb') as output:
                output.write(raw)
            with (bundle/ISSUER_PROFILE).open('xb') as destination:
                destination.write(Path(profile).read_bytes())
            if file_pin(bundle/ISSUER_PROFILE)[0]!=profile_pin:
                raise ValueError('The Developer ID provisioning profile changed while it was being embedded.')
            _exec(deny_build_arguments(['/usr/bin/codesign','--force','--sign',identity,'--timestamp=none',
                  '--options','runtime','--entitlements',str(private_plist),str(bundle)]),env,timeout=180)
            cdhash = code_directory_hash(staged)
            signed = {**state,'phase':'signed','issuer':[cdhash,verified_issuer(staged,cdhash)],'profileSHA256':profile_pin}
            _verify_entry(staged,signed)
            receipt_unsynced = False
            with _publish_issuer(root,staged,signed,prepared=state) as published:
                if _signed_command(published,env,b'preflight\n')!={'preflight':'PASS'}:
                    raise ValueError('Signed authority preflight changed.')
                try:
                    replace_record(record,signed)
                except OSError:
                    if read_object(record)!=signed:
                        raise
                    # Replacement can succeed before its directory sync fails.
                    # Keep the bundle that matches the recorded progress.
                    receipt_unsynced = True
            if receipt_unsynced:
                raise ValueError('Signed qualification progress could not be synced.')
    except (OSError,ValueError,subprocess.SubprocessError):
        raise QualificationRefusal('The disposable issuer could not be signed and admitted. Check the certificate and profile. Run cleanup if the run cannot be retried.') from None
    print('The signed helper started and verified its exact entitlement. No approval or journal key was used.')


def _pinned_entry(root, state, *, for_cleanup=False):
    return _verify_entry(issuer_entry(root/'authority'),state,for_cleanup=for_cleanup)


def _verify_entry(entry, state, *, for_cleanup=False):
    try:
        cdhash,sha = state['issuer']
        if verified_issuer(entry,cdhash)!=sha:
            raise ValueError('Issuer pin differs.')
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        raise QualificationRefusal('Disposable helper signature or fingerprint check failed.') from None
    try:
        if for_cleanup or 'profileSHA256' in state:
            verify_profiled_issuer(entry,state['profileSHA256'],allow_expired=for_cleanup)
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError,plistlib.InvalidFileException):
        raise QualificationRefusal('Disposable helper provisioning profile check failed.') from None
    try:
        verify_portable_runtime(issuer_bundle(entry)/ISSUER_RUNTIME,_input_release(state['releaseID']))
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        raise QualificationRefusal('Disposable helper offline runtime check failed. Keep the verified inputs until cleanup finishes.') from None
    return entry


def _probe(root, state, env, command):
    result = _signed_command(_pinned_entry(root,state),env,command)
    if (set(result)!={'key','trust','vpn'} or
            result['key'] not in ('recorded','same-after-reboot') or
            result['trust'] not in ('observed','same','changed') or
            result['vpn'] not in ('observed','same','changed','unavailable')):
        raise ValueError('Unexpected witness response.')
    return result


def _boot_stamp():
    return sha256(_exec(['/usr/sbin/sysctl','-n','kern.bootsessionuuid'],ENV,timeout=5)).hexdigest()


def _retire(children):
    for child in children:
        if child.poll() is None:
            child.terminate()
    forced = False
    for child in children:
        try:
            child.wait(timeout=30)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=10)
            forced = True
        wait_for(lambda: group_gone(child.pid) or None,seconds=15)
    if forced:
        raise QualificationRefusal('A disposable issuer needed a forced stop. The retirement is not a clean pass.')


def _prove_case_stopped(root):
    launches = sorted((*root.glob('owner-launch-*.json'),*root.glob('owner-previous-probe-*.json')))
    boot = _boot_stamp()
    records = [read_object(item) for item in launches]
    for item,row in zip(launches,records):
        probe = re.fullmatch(r'owner-previous-probe-[0-9]+\.json',item.name)
        if (not (probe or re.fullmatch(r'owner-launch-[0-9]+\.json',item.name))
                or set(row)!=({'boot','pid','port'} if probe else {'boot','pid'}) or not isinstance(row['boot'],str)
                or not re.fullmatch(r'[a-f0-9]{64}',row['boot'])
                or (row['pid'] is not None and (type(row['pid']) is not int or row['pid']<2))
                or (probe and (type(row['port']) is not int or not 1024<=row['port']<=65535
                               or row['port'] in (8080,8090,8787)))):
            raise QualificationRefusal('The disposable retirement record is invalid.')
    active_boot = [row for row in records if row['boot']==boot]
    if not active_boot:
        return
    for row in active_boot:
        pid = row['pid']
        if type(pid) is not int or pid<2 or not group_gone(pid):
            raise QualificationRefusal('A disposable process may still be running. Stop it or reboot before retrying cleanup.')
    ports = set(read_object(root/'fixture.json')['ports'])
    ports.update(row['port'] for row in active_boot if 'port' in row)
    groups = set()
    history = root/'home'/native_installation.SUPPORT/'installer-cutover'/'maintenance-history'
    if os.path.lexists(history):
        private_directory(history)
        for path in history.iterdir():
            if re.fullmatch(r'[a-f0-9]{32}\.(?:api|controller)',path.name):
                groups.add(read_object(path)['body']['group'])
    if os.path.lexists(root/'actual-listeners.json'):
        listeners = read_object(root/'actual-listeners.json')
        ports.update((*listeners['controller'],listeners['api']))
        groups.update(listeners['groups'])
    if (any(type(port) is not int or not 0<port<65536 for port in ports) or
            any(type(group) is not int or group<2 for group in groups)):
        raise QualificationRefusal('The disposable retirement record is invalid.')
    for port in ports:
        wait_for(lambda: listener_absent(port) or None,seconds=15)
    for group in groups:
        wait_for(lambda: group_gone(group) or None,seconds=15)


def _case(root, fixture, label):
    if maintenance_custody_test_root(root)!=fixture.root or label not in ('update','unexpected-startup','rollback','recovery'):
        raise QualificationRefusal('Unexpected disposable installer case.')
    entry = str(issuer_entry(fixture.incoming[0]))
    children = []
    relays = []
    launch = subprocess.Popen
    boot = _boot_stamp()
    prior = fixture.open_package(fixture.previous)
    runtime = native_installation.targets(fixture.applications,fixture.home,prior['releaseID'])['runtime']
    manifest_pin = native_installation.sha(fixture.previous[0]/'releases'/prior['releaseID']/'runtime-manifest.json')

    def track(command, **options):
        if not (isinstance(command,list) and command and command[0]==entry):
            return launch(command,**options)
        with open_fixture_log(root,'issuer-diagnostics.log') as log:
            return launch_entry(command,{**options,'stderr':log})

    def launch_entry(command, options):
        if command == [entry,FLAGS[1]]:
            return launch(loopback_job_arguments(command),**options)
        if command != [entry,FLAGS[0]]:
            raise QualificationRefusal('Unexpected disposable issuer invocation.')
        marker = root/f'owner-launch-{len(children)}.json'
        place_record(marker,{'boot':boot,'pid':None})
        try:
            child, relay = launch_qualification_issuer(launch,command,options,root=root,runtime=runtime,manifest_pin=manifest_pin,
                record=root/f'owner-previous-probe-{len(children)}.json',boot=boot)
        except (OSError,subprocess.SubprocessError):
            marker.unlink()
            raise
        children.append(child)
        relays.append(relay)
        replace_record(marker,{'boot':boot,'pid':child.pid})
        return child

    def apply(receipt=None):
        return installer_apply.apply(fixture.home,fixture.applications,fixture.incoming,
            previous=fixture.previous,receipt=receipt,confirm_off=True)

    def close_relays():
        with ExitStack() as stack:
            for relay in relays:
                stack.callback(relay.close)

    def verified_rollback(failed, launch_index):
        report = failed.report or {}
        if (report.get('state')!='rolled-back' or report.get('warnings')!=[]
                or report.get('events',[])[-2:]!=['old-verified','rolled-back']
                or (label=='unexpected-startup' and report.get('reason')!='start')):
            raise QualificationRefusal('Rollback or previous health was not verified.') from None
        if not (root/f'owner-previous-probe-{launch_index}.json').is_file():
            raise QualificationRefusal('The previous API process was not recorded.')
        fixture.installed(fixture.home,fixture.applications,trusted=prior)
        support = fixture.home/native_installation.SUPPORT
        assert_no_cutover_marker(support/'installer-cutover',fixture.data)

    with ExitStack() as stack:
        # Only the separate, fixed throwaway composition can exercise the OFF
        # update gate. The signed child also has to select this exact lab root.
        for target,name,value in (
            (installer_apply,'LIVE_UPDATES_ENABLED',True),
            (installer_apply,'_open_package',fixture.open_package),
            (installer_apply,'_verify_recovery_destination',lambda *_args: None),
            (native_installation,'qualification_destination',lambda *_args: None),
            (release_preflight,'installed_release',fixture.installed),
            (subprocess,'Popen',track),
        ):
            stack.enter_context(patch.object(target,name,value))
        stack.callback(close_relays)
        stack.callback(_retire,children)
        if label=='update':
            apply()
            listeners = read_object(root/'actual-listeners.json')
            # Apply verifies health through the original attributed listeners
            # before the installer records and returns the completed handoff.
            if (children[0].wait(timeout=10)!=0 or len(listeners['groups'])!=2
                    or len(listeners['controller'])!=2 or not all(group_gone(group) for group in listeners['groups'])
                    or not all(listener_absent(port) for port in (*listeners['controller'],listeners['api']))):
                raise QualificationRefusal('The updated zeroOS did not return to a verified stopped state.')
        else:
            try:
                apply()
                raise ValueError('The bounded fault did not occur.')
            except installer_apply.RecordedFailure as failed:
                if label in ('unexpected-startup','rollback'):
                    verified_rollback(failed,0)
                else:
                    if failed.report.get('state')!='recovery-required' or children[0].wait(timeout=10)!=-signal.SIGKILL:
                        raise ValueError('The selected interruption was not recorded.') from None
                    try:
                        apply(failed.path.name)
                        raise ValueError('Recovery did not return a rollback report.')
                    except installer_apply.RecordedFailure as recovered:
                        verified_rollback(recovered,1)
    _prove_case_stopped(root)

def exercise(root):
    env = _local_terminal()
    record,state = _files(root)
    if state['phase']!='signed':
        raise ValueError('Verify Apple signing before the owner-only run.')
    entry = _pinned_entry(root,state)
    route = _signed_command(entry,env,b'private-route\n')
    if set(route)!={'privateRoute'} or route['privateRoute'] not in ('observed','unavailable'):
        raise ValueError('Unexpected signed private-route probe response.')
    if route['privateRoute']=='unavailable':
        print('Private-route verification is NOT RUN. Continuing the disposable exercise offline.',flush=True)
    runtime = _input_release(state['releaseID'])
    node = release_node(runtime,native_installation.sha(runtime/'runtime-manifest.json'))
    if native_installation.sha(node)!=state['nodeSha256']:
        raise ValueError('The offline Node runtime changed.')
    from installer_packaged_test_layout import build_native_template
    native = runpy.run_path(str(SOURCE/'scripts/installer-native-issuer.test.py'))
    result = {name:'NOT RUN' for name,_ in SCENARIOS}
    result.update({'authority':'NOT RUN','privateRouteAfterReboot':'NOT RUN','physicalPowerLoss':'NOT RUN','liveUpdates':'NOT RUN',
                   'rollbackBackup69194':ROLLBACK_BACKUP_RECEIPT})
    if route['privateRoute']=='unavailable':
        result['privateRoute'] = 'NOT RUN'
    out = root/'QUALIFICATION-RESULTS.json'
    place_record(out,result)
    state = {**state,'privateRouteMode':route['privateRoute']}
    replace_record(record,{**state,'phase':'exercising'})
    with tempfile.TemporaryDirectory(prefix='zeroos-launcher-build-',dir='/private/tmp') as build, \
         tempfile.TemporaryDirectory(prefix='zeroos-launcher-projection-',dir='/private/tmp') as projection_root:
        template = build_native_template(Path(build),SOURCE,owner_cases=root/'cases',frontend_probe=True)
        projection = Path(projection_root)/'api-source'
        _exec(deny_build_arguments([str(node),str(SOURCE/'scripts/stage-maintenance-api-fixture.mjs'),str(projection)]),env)
        for name,fault in SCENARIOS:
            case = _case_root(root,name)
            fixture = native['_stage'](case,SOURCE,projection,node,template,entry,fault=fault)
            input(f'Press Enter for the disposable {name} check, then approve Touch ID or password when macOS asks. ')
            try:
                _case(case,fixture,name)
            except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
                result[name] = 'FAIL'
                replace_record(out,result)
                raise
            result[name] = 'PASS'
            replace_record(out,result)
    try:
        result['authority'] = _probe(root,state,env,b'record\n')
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        result['authority'] = 'FAIL'
        replace_record(out,result)
        raise
    replace_record(out,result)
    replace_record(record,{**state,'phase':'reboot-pending'})
    print('Update, rollback and recovery completed on disposable installs. Reboot before the read-back phase.')


def after_reboot(root):
    env = _local_terminal()
    record,state = _files(root)
    if state['phase']!='reboot-pending':
        raise ValueError('Complete the signed exercise before the reboot check.')
    input('Press Enter to read the same journal key after reboot. Approve a macOS prompt only if it names this disposable helper. ')
    readback = _probe(root,state,env,b'read-back\n')
    out = root/'QUALIFICATION-RESULTS.json'
    status = 'NOT RUN'
    if state.get('privateRouteMode')=='observed':
        status = {'same':'PASS','changed':'FAIL'}.get(readback['vpn'],'NOT RUN')
    replace_record(out,{**read_object(out),'afterReboot':readback,'privateRouteAfterReboot':status})
    replace_record(record,{**state,'phase':'complete'})
    print('The same journal key was available after reboot. The values-free receipt records the trust and VPN observations.')


def _finder_metadata(path):
    return path.name=='.DS_Store' and stat.S_ISREG(path.lstat().st_mode)


def cleanup(root, *, force=False):
    try:
        env = _local_terminal()
    except (OSError,ValueError,subprocess.SubprocessError):
        raise QualificationRefusal('Cleanup requires Terminal in the active computer account session.') from None
    try:
        if (not shutil.rmtree.avoids_symlink_attacks or root!=owner_qualification_run(root)
                or read_object(root/OWNER_LAB_MARKER)!=RUN_MARKER):
            raise ValueError('Run marker differs.')
        cases = owner_qualification_case_parent(root/'cases')
        entries = tuple(cases.iterdir())
    except (OSError,ValueError,TypeError,KeyError):
        raise QualificationRefusal('Cleanup refused by the disposable run scope check.') from None
    with installer_lock(root):
        try:
            if root != owner_qualification_run(root) or read_object(root/OWNER_LAB_MARKER) != RUN_MARKER:
                raise ValueError('Run marker changed.')
            assert_no_pending_k1(root)
        except (OSError,ValueError,TypeError,KeyError):
            raise QualificationRefusal('The disposable K1 run has unfinished cleanup. Keep its folder and results.') from None
        return _cleanup_locked(root, entries, env, force)


def _cleanup_locked(root, entries, env, force):
    for item in entries:
        try:
            if _finder_metadata(item):
                continue
            case = maintenance_custody_test_root(item)
            marker = case/CASE_MARKER
            if os.path.lexists(marker):
                if read_object(marker) not in ({'schema':1,'scenario':label} for label,_ in SCENARIOS):
                    raise ValueError('Case marker differs.')
            else:
                remaining = [child for child in case.iterdir() if not _finder_metadata(child)]
                if remaining and not any(re.fullmatch(r'owner-launch-[0-9]+\.json', child.name) for child in remaining):
                    # An interrupted _case_root is empty. A nonempty case must have a launch record to check.
                    raise ValueError('Unexpected content in an unmarked case.')
        except (OSError,ValueError,TypeError,KeyError):
            raise QualificationRefusal('Cleanup refused by the disposable case scope or marker check.') from None
        try:
            _prove_case_stopped(case)
        except QualificationRefusal:
            raise
        except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
            raise QualificationRefusal('Cleanup could not prove the disposable processes and listeners stopped.') from None
    receipt = root/'QUALIFICATION-RESULTS.json'
    progress = root/'progress.json'
    try:
        result = read_object(receipt) if os.path.lexists(receipt) else {}
        state = read_object(progress) if os.path.lexists(progress) else {}
        if root!=owner_qualification_run(root) or read_object(root/OWNER_LAB_MARKER)!=RUN_MARKER:
            raise ValueError('Run marker changed.')
    except (OSError,ValueError,TypeError,KeyError):
        raise QualificationRefusal('Cleanup refused by the qualification receipt, progress or run marker check.') from None
    needs_keychain = state.get('phase') in ('signed','exercising','reboot-pending','complete')
    # Preserve the values-free verdict independently of the private fixture.
    report = root.parent/('qualification-results-'+root.name.removeprefix('zeroos-maintenance-test-')+'.json')
    pending = {**result,'cleanup':'pending'}
    try:
        if os.path.lexists(report) and read_object(report)!=pending:
            raise ValueError('Receipt differs.')
    except (OSError,ValueError,TypeError,KeyError):
        raise QualificationRefusal('Cleanup refused by the existing values-free receipt check.') from None
    if force:
        if input('Type Force clean to remove the stopped disposable run without removing its Keychain item: ')!='Force clean':
            raise QualificationRefusal('Force cleanup was cancelled.')
    elif needs_keychain:
        entry = _pinned_entry(root,state,for_cleanup=True)
        try:
            if _signed_command(entry,env,b'cleanup\n')!={'cleanup':'done'}:
                raise ValueError('Keychain cleanup did not finish.')
        except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
            raise QualificationRefusal('Qualification Keychain cleanup failed. See the checklist for recovery.') from None
    if not os.path.lexists(report):
        place_record(report,pending)
    shutil.rmtree(root)
    keychain_status = 'manual-required' if force and needs_keychain else 'done' if needs_keychain else 'NOT RUN'
    replace_record(report,{**result,'cleanup':'done','qualificationKeychainCleanup':keychain_status,
                           'rollbackBackup69194':ROLLBACK_BACKUP_RECEIPT})
    print('Cleanup complete. The values-free receipt and the offline inputs remain.')
    if keychain_status=='manual-required':
        print('The qualification Keychain item may remain. See the checklist for manual removal.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest='action',required=True)
    actions.add_parser('prepare').add_argument('release_name')
    auth = actions.add_parser('sign')
    auth.add_argument('run_name')
    auth.add_argument('approved_entitlements',type=Path)
    auth.add_argument('approved_provisioning_profile',type=Path)
    for action in ('exercise','after-reboot','cleanup','force-clean'):
        actions.add_parser(action).add_argument('run_name')
    args = parser.parse_args()
    try:
        if args.action=='prepare':
            prepare(args.release_name)
        else:
            if not MAINTENANCE_CUSTODY_ROOT.fullmatch(args.run_name):
                raise QualificationRefusal('Use only the disposable run name printed by prepare.')
            try:
                root = owner_qualification_run(owner_qualification_parent()/args.run_name)
                if read_object(root/OWNER_LAB_MARKER)!=RUN_MARKER:
                    raise ValueError('Run marker differs.')
            except (OSError,ValueError,TypeError,KeyError):
                raise QualificationRefusal('Disposable run scope or marker check failed.') from None
            with ExitStack() as stack:
                try:
                    stack.enter_context(installer_lock(root))
                except (OSError,ValueError):
                    raise QualificationRefusal('Disposable qualification lock check failed.') from None
                if args.action=='sign': sign(root,args.approved_entitlements,args.approved_provisioning_profile)
                elif args.action=='exercise': exercise(root)
                elif args.action=='after-reboot': after_reboot(root)
                else: cleanup(root,force=args.action=='force-clean')
    except QualificationRefusal as refusal:
        parser.exit(1,str(refusal)+'\n')
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError,EOFError):
        parser.exit(1,'The disposable qualification stopped. Completed checks remain in its values-free receipt.\n')


if __name__=='__main__':
    main()
