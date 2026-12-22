"""Entry embedded only in the separately built Owner qualification binary."""
import ctypes
from hashlib import sha256
import hmac
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import patch

from installer_fixture_scope import OWNER_LAB_MARKER, maintenance_custody_test_root, owner_qualification_run
from installer_issuer_runtime import issuer_bundle, issuer_entry
from installer_maintenance_engine import CutoverRefusal, place_record, read_object
from installer_production_issuer import InstalledDriver, MacAuthority, NATIVE_FLAGS
from validation_network_profile import LOOPBACK_TEST_PROFILE


_OFFLINE_CASE_ROUTE = sha256(b'zeroos-j5-fixture-only:no-private-route-observation').hexdigest()
_INSTALLED_WITNESS = InstalledDriver.witness


def _local_only(command):
    return ['/usr/bin/sandbox-exec','-p',LOOPBACK_TEST_PROFILE,*command]


def _private_route_mode(root):
    if read_object(root/OWNER_LAB_MARKER) != {'schema':2}:
        raise ValueError('The signed witness is outside the disposable run.')
    mode = read_object(root/'progress.json').get('privateRouteMode')
    if mode not in ('observed','unavailable'):
        raise ValueError('The disposable private-route mode is invalid.')
    return mode


def _observe_witness(authority, *, measure_route):
    # Native trust failure still refuses. Only route unavailability is optional.
    trust = authority.trust()
    witness = {'trust':trust,'vpn':None}
    if measure_route:
        import phone_link
        if not os.path.isfile(phone_link.TAILSCALE):
            return witness
        measured = set()

        def read_only_route(command, runner):
            if command[0]!=phone_link.TAILSCALE or command[1:] not in (['status','--json'],['serve','status','--json']):
                raise ValueError('The qualification witness is read-only.')
            status,output = phone_link._call(_local_only(command),runner,capture=True)
            if status!=0 or not output.strip():
                return None
            try:
                result = json.loads(output)
            except ValueError:
                return None
            if not isinstance(result,dict):
                return None
            if command[1]=='status':
                own = result.get('Self')
                if (result.get('BackendState')!='Running' or not isinstance(own,dict)
                        or not isinstance(own.get('ID'),str) or not own['ID'].strip()):
                    return None
            measured.add(command[1])
            return result

        try:
            with patch.object(phone_link,'_json',read_only_route):
                route = _INSTALLED_WITNESS(SimpleNamespace(
                    authority=SimpleNamespace(trust=lambda:trust)))['vpn']
            if measured=={'status','serve'}:
                witness['vpn'] = route
        except CutoverRefusal:
            pass
    return witness


def _offline_case_witness(driver):
    # Internal equality for synthetic cases, never a real-route observation.
    return {'trust':driver.authority.trust(),'vpn':_OFFLINE_CASE_ROUTE}


def _observed_case_witness(driver):
    witness = _observe_witness(driver.authority,measure_route=True)
    if witness['vpn'] is None:
        raise CutoverRefusal('The previously observed private route is unavailable.')
    return witness


def _boot():
    result = subprocess.run(['/usr/sbin/sysctl','-n','kern.bootsessionuuid'],check=True,
                            capture_output=True,stdin=subprocess.DEVNULL,timeout=5)
    return result.stdout.strip()


def _authority_check():
    entry = Path(sys.executable).resolve(strict=True)
    bundle = issuer_bundle(entry)
    root = owner_qualification_run(bundle.parent.parent)
    if entry != issuer_entry(root/'authority') or read_object(root/OWNER_LAB_MARKER) != {'schema':2}:
        raise ValueError('The signed witness is outside the disposable run.')
    command = sys.stdin.buffer.read(64)
    if command in (b'preflight\n',b'cleanup\n'):
        native = ctypes.CDLL(None)
        check = (native.zeroos_installer_qualification_preflight if command==b'preflight\n'
                 else native.zeroos_installer_qualification_cleanup)
        if check()!=1:
            raise ValueError('The disposable issuer could not use its exact signed authority.')
        return {'preflight':'PASS'} if command==b'preflight\n' else {'cleanup':'done'}
    if command==b'private-route\n':
        witness = _observe_witness(MacAuthority(),measure_route=True)
        return {'privateRoute':'observed' if witness['vpn'] else 'unavailable'}
    if command not in (b'record\n',b'read-back\n'):
        raise ValueError('The witness phase is invalid.')
    mode = _private_route_mode(root)
    authority = MacAuthority()
    witness = _observe_witness(authority,measure_route=mode=='observed')
    key = authority.receipt_key()
    boot = hmac.digest(key,b'owner-qualification-boot\0'+_boot(),'sha256').hex()
    record = root/'private-reboot-challenge.json'
    if command == b'record\n':
        nonce = secrets.token_bytes(32)
        mark = hmac.digest(key,b'owner-qualification-key\0'+nonce,'sha256').hex()
        place_record(record,{'boot':boot,'nonce':nonce.hex(),'mark':mark,'witness':witness})
        return {'key':'recorded','trust':'observed','vpn':'observed' if witness['vpn'] else 'unavailable'}
    saved = read_object(record)
    if hmac.compare_digest(saved['boot'],boot):
        raise ValueError('Reboot before checking the saved Keychain item.')
    mark = hmac.digest(key,b'owner-qualification-key\0'+bytes.fromhex(saved['nonce']),'sha256').hex()
    if not hmac.compare_digest(mark,saved['mark']):
        raise ValueError('The same journal key was not available after reboot.')
    return {'key':'same-after-reboot','trust':'same' if witness['trust']==saved['witness']['trust'] else 'changed',
            'vpn':('unavailable' if not witness['vpn'] or not saved['witness']['vpn']
                   else 'same' if witness['vpn']==saved['witness']['vpn'] else 'changed')}


def main(argv):
    try:
        if argv==['--owner-authority-check']:
            print(json.dumps(_authority_check()),flush=True)
            return 0
        if len(argv)==1 and argv[0] in NATIVE_FLAGS:
            import installer_native_fixture
            import installer_issuer_fixture
            bundle = issuer_bundle(Path(sys.executable).resolve(strict=True))
            case = maintenance_custody_test_root(bundle.parent.parent)
            root = owner_qualification_run(case.parent.parent)
            mode = _private_route_mode(root)
            witness = _offline_case_witness if mode=='unavailable' else _observed_case_witness
            with patch.object(InstalledDriver,'witness',witness):
                return installer_native_fixture._native_main(authority_factory=MacAuthority,measure_witness=True,
                    fixture_helpers=vars(installer_issuer_fixture),loopback_wrapper=_local_only)
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        print('The disposable signed authority check did not complete.',file=sys.stderr)
        return 1
    return 2
