"""Recipient-bound Finder presentation of the existing signed update operation."""
from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
from hashlib import sha256
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
import uuid

import installer_apply
from installer_cutover import SignedUpdateRequest
from installer_issuer_runtime import issuer_bundle
from installer_maintenance_engine import assert_no_cutover_marker, private_directory, place_record, replace_record, read_object
from installed_controller_handoff import lock_descriptions
from installer_transaction import assert_no_pending
from installer_maintenance_transport import inspect_process
from installer_plan import BLOCKERS, SEE_FAQ, inspect_plan
from installer_production_issuer import FOREIGN_RECOVERY_HOLD_MESSAGE, _packages, _running_entry, read_outcome
from installer_update_policy import _decode, mac_binding
from installer_update_progress import (UnsupportedUpdateProgress, decode_progress,
    read_finder_request, writable_progress)
import native_installation as installer
from release_preflight import installed_release


READ_ERRORS = (OSError, ValueError, TypeError, KeyError, RuntimeError, subprocess.SubprocessError)
MAX_ATTEMPTS = 16


def advances_update_ordinal(report):
    return report['state'] in ('aborted', 'rolled-back') or (
        report['state'] == 'not-started' and report.get('reason') == 'preparation')


def screen(state, title, detail, **fields):
    return dict(state=state, title=title, detail=detail, **fields)


def busy():
    return screen('busy', 'An update check or update is in progress',
                  'Let it finish, then check again. You can close and reopen this window.')


def uncertain(receipt=None):
    result = screen('uncertain', 'The update result is unconfirmed',
                    'Keep zeroOS closed. Use Check again to see whether the update finished.')
    if receipt:
        result['receipt'] = receipt
    return result


def stopped(name, report, explanation=None):
    state = report.get('state')
    if state == 'busy':
        return busy()
    if state == 'foreign-recovery-hold':
        return screen('stopped', 'Another update needs attention', FOREIGN_RECOVERY_HOLD_MESSAGE, receipt=name)
    if state == 'historical':
        return screen('stopped', 'A later update is installed',
                      'This earlier update is complete. Use the installer for the current build.', receipt=name)
    titles = {
        'committed-offline': 'The update was recorded, but zeroOS is offline',
        'committed-recovery-required': 'The recorded update needs verification',
        'rolled-back': 'The update was rolled back',
        'rolled-back-offline': 'The update was rolled back and zeroOS is offline',
        'recovery-required': 'The update needs recovery',
        'not-started': 'The update did not start',
        'aborted': 'The update stopped',
    }
    if state not in titles:
        return uncertain(name)
    if state=='not-started' and explanation is None and not report.get('message'):
        return uncertain(name)
    if explanation is None:
        explanation = installer_apply.SignedUpdateFailure(Path(name), report).explanation
    return screen('stopped', titles[state], explanation, receipt=name)


def cancelled_result(report, accepted, previous_verified):
    if not accepted or not previous_verified or report.get('reason') != 'interrupted':
        return None
    messages = {
        'aborted': 'The installed apps and user data were unchanged.',
        'rolled-back': 'The previous build was put back.',
        'rolled-back-offline': 'The previous build was put back, but zeroOS could not start for the final check.',
    }
    detail = messages.get(report.get('state'))
    if detail is None:
        return None
    return {'title':'Update cancelled', 'detail':detail}


def receipt_for(package, previous, ordinal):
    # Version 5 distinguishes the Finder domain from the attended wrapper's random v4 receipts.
    name = f'local.zeroos.installer.finder.v1/{previous[1]}/{package[1]}/{ordinal}'
    return str(uuid.uuid5(uuid.NAMESPACE_URL, name)) + '.json'


@contextmanager
def single_finder_writer(root):
    # This flock is only a Finder UI mutex. The signed issuer still owns its ordinary
    # installation lock, grant and local confirmation. Both the worker and its detached
    # issuer keep this description, including the interval before a journal exists.
    installer.directory(root)
    guard = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        observed = os.fstat(guard)
        if (not os.path.samestat(observed, root.lstat()) or observed.st_uid!=os.getuid()
                or observed.st_mode & 0o022):
            raise ValueError('The enrolled installation folder changed.')
        yield guard
    finally:
        os.close(guard)


def offer_file(root, package, previous):
    folder = root/'finder-update-offers'
    folder.mkdir(mode=0o700, exist_ok=True)
    private_directory(folder)
    pair = sha256((previous[1] + package[1]).encode('ascii')).hexdigest()
    return folder/(pair+'.json')


def offer_token(path, receipt):
    try:
        offer = read_object(path)
    except FileNotFoundError:
        offer = {'generation': secrets.token_hex(16)}
        place_record(path, offer)
    if set(offer) != {'generation'} or not re.fullmatch(r'[a-f0-9]{32}', offer['generation']):
        raise ValueError('The previous Finder action could not be verified.')
    return sha256((receipt+offer['generation']).encode('ascii')).hexdigest()


def selected(home, applications, manifest):
    try:
        observed, _, _ = installed_release(home, applications, trusted=manifest)
        return observed['status']=='PASS' and observed['releaseID']==manifest['releaseID']
    except READ_ERRORS:
        return False


def current_plan(package, previous):
    return inspect_plan(package[0], package[1], helper=package[2], previous_package=previous[0],
                        previous_sha=previous[1], previous_helper=previous[2])


@dataclass
class FinderAttempt:
    home: Path
    applications: Path
    package: tuple
    previous: tuple
    incoming: dict
    prior: dict
    authorization: 'dict | None' = None

    progress_enabled: bool = False
    cancel_fd: 'int | None' = None

    def approval_window(self, now=None):
        # Presentation only: the plan and the signed issuer still decide authorization.
        row, stamp = self.authorization, int(time.time()) if now is None else now
        if not row:
            return None
        if stamp >= row['expiresAt']:
            ended = time.localtime(row['expiresAt'])
            return (f"This update could only be used until {ended.tm_mday} {time.strftime('%B %Y at %H:%M', ended)}. "
                    'Ask for a new update prepared for this computer and its installed build.')
        if stamp < row['issuedAt']:
            return 'This update can’t be used yet. Check that this computer’s date and time are correct, then check again.'
        return None

    def outcome(self, name):
        request = SignedUpdateRequest('recover', name, self.package, self.previous,
                                      schema=3 if self.previous[0] is None else 2)
        return read_outcome(request, self.home, self.applications, self.incoming, self.prior)

    def installed_screen(self, name, action, token):
        build = self.incoming['releaseProfile']['buildVersion']
        root = self.home/installer.SUPPORT
        try:
            with lock_descriptions((root/'installation.lock',),create_missing=False):
                assert_no_cutover_marker(root/'installer-cutover')
                assert_no_pending(root/'installer-history')
                if not selected(self.home,self.applications,self.incoming):
                    return uncertain(name)
        except READ_ERRORS:
            return screen('stopped','The update was recorded',
                          'The installer cannot verify the currently selected apps while another operation may be in progress. Check again later.',receipt=name)
        if action=='open' and token==name:
            # The ordinary launcher acquires this same nonblocking maintenance lock
            # on start. Release it before LaunchServices dispatch so it can recheck.
            app = installer.targets(self.applications,self.home,self.incoming['releaseID'])['controller']
            subprocess.run(['/usr/bin/open', str(app)],check=True,stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
            return screen('opened','Opened zeroOS',f'Build {build} is installed.',receipt=name)
        return screen('installed',f'Build {build} is installed',
                      'The signed update finished and the installed apps passed verification.',
                      action='open',token=name,receipt=name)

    def display(self, action, token, guard):
        root = self.home/installer.SUPPORT
        prior_message = None
        for index in range(MAX_ATTEMPTS):
            name = receipt_for(self.package, self.previous, index)
            report = self.outcome(name)
            if report is None:
                return uncertain(name)
            state = report['state']
            if state=='not-started' and report.get('reason') is None:
                break
            if advances_update_ordinal(report):
                if state=='aborted':
                    prior_message = 'The previous update stopped.'
                    if report.get('reason')=='checkpoint' and report.get('warnings')==['vpn-changed']:
                        prior_message = 'The installer could not confirm the private connection stayed the same.'
                elif state=='rolled-back':
                    prior_message = 'The installer recorded a rollback of the previous attempt.'
                else:
                    prior_message = 'The previous update stopped while preparing files.'
            elif state=='committed-stage-retired' and report.get('reason')=='handoff' and report.get('stamped') is True:
                return self.installed_screen(name,action,token)
            else:
                return stopped(name, report)
        else:
            return screen('blocked', 'Several update attempts have stopped',
                          'Keep zeroOS closed.', receipt=name)

        _progress(self.progress_enabled, 4)
        plan = current_plan(self.package, self.previous)
        installed, incoming = plan.get('installedBuild'), plan.get('incomingBuild')
        if (plan['path']!='update' or plan['status']!='plan-only' or plan['blockers']
                or str(installed)!=self.prior['releaseProfile']['buildVersion']
                or str(incoming)!=self.incoming['releaseProfile']['buildVersion']):
            if selected(self.home, self.applications, self.incoming):
                build = self.incoming['releaseProfile']['buildVersion']
                return screen('present', f'Build {build} is already installed',
                              'The installed apps match this package. Check the zeroOS launcher for its current status.')
            package_versions = f'Installed build {installed}. Package build {incoming}.' if installed and incoming else ''
            details = [prior_message, package_versions]
            required = self.prior['releaseProfile']['buildVersion']
            finder_messages = {
                'PREVIOUS_PACKAGE_NOT_INSTALLED': f'This update requires the installed apps from build {required}. For a new installation, ask for the full installer for this computer.',
                'PREVIOUS_INSTALL_UNVERIFIED': f'This update requires build {required}. The installer could not verify that build on this computer. Keep zeroOS closed.',
            }
            for code in plan['blockers']:
                window = self.approval_window() if code=='LIVE_UPDATES_DISABLED' else None
                details.append(window or finder_messages.get(code) or BLOCKERS.get(code, 'The installer could not verify this update.'))
            if not plan['blockers']:
                details.append('This package requires its verified, enrolled previous installation.')
            return screen('blocked', 'Update unavailable', '\n'.join(filter(None, details)))
        path = offer_file(root, self.package, self.previous)
        expected = offer_token(path, name)
        if action!='update' or not token or not hmac.compare_digest(expected, token):
            versions = f'Installed build {installed}. Update to build {incoming}.'
            detail = '\n'.join(filter(None, [prior_message, versions, 'macOS will ask you to approve the update.']))
            return screen('ready', f'Update to build {incoming}', detail, action='update', token=expected)

        # Durably consume this screen's offer before dispatch. Its only power is
        # preventing duplicate clicks. Fresh grant and signature checks remain mandatory.
        replace_record(path, {'generation': secrets.token_hex(16)})
        _progress(self.progress_enabled, 5)
        accepted = False

        def forward_progress(raw):
            nonlocal accepted
            if decode_progress(raw) == ('event', 'cancel-accepted'):
                accepted = True
            writable_progress(raw)

        options = {} if self.cancel_fd is None else {'cancel_fd':self.cancel_fd, 'progress_frame':forward_progress}
        try:
            _, _, checked, prior = installer_apply._verified_apply_inputs(
                self.home,self.applications,self.package,self.previous,None,True)
            _progress(self.progress_enabled, 6)
            _, outcome = installer_apply._apply_signed(self.home,self.applications,self.package,self.previous,
                None,checked,prior,finder_receipt=name,finder_guard=guard,**options)
        except installer_apply.SignedUpdateFailure as error:
            result = stopped(name, error.report, error.explanation)
            if accepted:
                cancellation = cancelled_result(error.report, accepted,
                    selected(self.home, self.applications, self.prior))
                if cancellation is not None:
                    result['cancelled'] = cancellation
            return result
        except installer_apply.LiveUpdateDisabled as error:
            return screen('blocked', 'This update could not be authorized', self.approval_window() or str(error), receipt=name)
        except READ_ERRORS:
            return uncertain(name)
        if outcome.get('state')=='committed-stage-retired' and outcome.get('reason')=='handoff' and outcome.get('stamped') is True:
            _progress(self.progress_enabled, 7)
            return self.installed_screen(name,action,token)
        return uncertain(name)


def _progress(enabled, stage):
    # Optional one-byte presentation frames. Only the final JSON may offer an action.
    if enabled:
        try:
            os.write(1, bytes([stage]))
        except OSError:
            pass  # Closing the window must never interrupt an update.


def coordinate(action, token, package, previous, sealed_grant, *, progress_enabled=False, cancel_fd=None):
    if action not in ('check','update','open'):
        raise ValueError('Unknown Finder action.')
    from installer_release_description import DESCRIPTION_RESOURCE
    if previous[0] is None or os.path.lexists(Path(package[0])/DESCRIPTION_RESOURCE):
        return screen('blocked', 'This update needs a newer installer',
                      'Use the signed installer that supports this version.')
    authorization = _decode(sealed_grant)
    if (authorization['previous']!=list(previous[1:]) or not hmac.compare_digest(
            authorization['machineDigest'], mac_binding(authorization['machineSalt']))):
        return screen('blocked','This update belongs to another installation',
                      'Use the update prepared for this computer and its installed build.')
    request = SignedUpdateRequest('recover',receipt_for(package,previous,0),package,previous)
    _progress(progress_enabled, 1)
    home, applications, incoming, prior = _packages(request, incoming_verified=lambda: _progress(progress_enabled, 2))
    _running_entry(request, incoming)
    if sha256(sealed_grant).hexdigest()!=incoming.get('activationGrantSHA256'):
        return screen('blocked','Update authorization could not be verified','Use the original complete update for this computer.')
    _progress(progress_enabled, 3)
    attempt = FinderAttempt(home,applications,package,previous,incoming,prior,authorization,progress_enabled,cancel_fd)
    try:
        with single_finder_writer(home/installer.SUPPORT) as guard:
            return attempt.display(action,token,guard)
    except BlockingIOError:
        return busy()


def serve(action, signer, sealed_grant):
    try:
        if not signer or not sealed_grant:
            raise ValueError('This installer has no signed Finder delivery.')
        from installer_finder_delivery import resolve
        binary = Path(inspect_process(os.getpid()).executable)
        package, previous = resolve(issuer_bundle(binary).parent, signer)
    except READ_ERRORS:
        result = screen('blocked', 'This update package could not be verified',
                        'Open Update zeroOS from the complete extracted update folder prepared for this computer.' + SEE_FAQ)
    else:
        try:
            stream = getattr(sys.stdin.buffer, 'raw', sys.stdin.buffer)
            token, progress_enabled, cancellable = read_finder_request(stream, action)
            options = {'progress_enabled':progress_enabled}
            if cancellable:
                # fd 0 is replaced by Popen's signed issuer request pipe.
                cancel_fd = os.dup(stream.fileno())
                try:
                    result = coordinate(action, token, package, previous, sealed_grant, cancel_fd=cancel_fd, **options)
                finally:
                    os.close(cancel_fd)
            else:
                result = coordinate(action, token, package, previous, sealed_grant, **options)
        except UnsupportedUpdateProgress:
            result = screen('blocked','Update progress format unavailable',
                "This installer can't read this update's progress format. Check again with the matching installer.")
        except READ_ERRORS:
            result = screen('blocked','The installer could not verify this update',
                            'Keep zeroOS closed. Check that you are using the complete update for this computer account, then check again.')
    print(json.dumps(result,ensure_ascii=True),flush=True)
    return 0
