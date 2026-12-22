#!/usr/bin/env python3
"""Read-only setup preview for independently pinned zeroOS installation packages."""
import argparse
from hashlib import sha256
import html
import json
from pathlib import Path
import platform
import re
import shutil
import subprocess
import uuid

from doctor_ready import ObservationError, observe_listener
import identity_selection
import native_installation as installer
import installer_update_policy
from installer_official_actions import MACOS_FLOOR
from installer_maintenance_engine import TX, private_directory, read_object
from installer_component_artifacts import ComponentArtifactError, hash_artifact
from installer_rollback_backup import ROLLBACK_BACKUP_69194, RollbackBackupRefusal, require_69194_backup
from installer_zvid import ZVID_VERSION, ZVID_BUILD, parse_zvid_release, supports_zvid
import qualification
import release_preflight
from rollback_kit import RollbackKitError


# 206 (Owner L310): the FAQ on the zeroOS GitHub page; add its address here once it is public.
SEE_FAQ = ' See the zeroOS FAQ on GitHub.'
BLOCKERS = {
    'MAC_UNSUPPORTED': 'This release requires an Apple silicon computer with macOS 26.2 or later.',
    'PACKAGE_UNVERIFIED': 'This installer could not verify the package. Use the original verified package for this computer.',
    'PACKAGE_SCOPE': 'Use a signed installer package prepared for this computer.',
    'ACCOUNT_BINDING': 'This package belongs to a different computer account. Use the package prepared for your computer account.',
    'DESTINATION_UNAVAILABLE': 'The installer could not check the folders it needs. Make sure this computer’s Applications folder is available, then try again.',
    'PARTIAL_INSTALL': 'The installer found only one of the two apps. Use Recovery to check the previous installation before replacing either app.',
    'PREVIOUS_PACKAGE_REQUIRED': 'Select the verified package for the version already installed to check the update plan.',
    'PREVIOUS_PACKAGE_NOT_INSTALLED': 'This computer has no installed version that matches the previous package. Check which package you selected.',
    'PREVIOUS_INSTALL_UNVERIFIED': 'The installed version could not be verified against the previous package. Check the installation in Recovery.',
    'MAINTENANCE_ROOT_CHANGED': 'The maintenance directory’s identity has changed since an earlier update. Keep using the installed version until the installer can verify that history.',
    'MAINTENANCE_EXTERNAL_VOLUME': 'This update supports a zeroOS workspace and settings on the computer startup disk. The installer left the current setup in place.',
    'MAINTENANCE_ENROLLMENT_REQUIRED': 'This installer cannot verify a starting point for updates on this computer. You can keep using the installed version.',
    'MAINTENANCE_HISTORY_UNAVAILABLE': 'The installer could not check its update history. Keep using the installed version until the history can be verified.',
    'BINDING_CHANGED': 'The new package does not match this computer’s existing setup. Use the package prepared for this installation.',
    'SAME_BUILD': 'This version is already installed. Check the installation in Recovery if it needs repair.',
    'OLDER_PACKAGE': 'This package is older than the installed version. Use a newer package that supports the installed version.',
    'INCOMING_SLOTS_PRESENT': 'Files from this version already exist. Check the previous installation in Recovery before continuing.',
    'EARLIER_RUNTIME_PRESENT': 'The installer found part of an earlier installation. Check it in Recovery before starting Setup.',
    'EXISTING_WORKSPACE': 'A workspace already exists here. Check it in Setup or Recovery before continuing.',
    'MOVE_DESTINATION_OCCUPIED': 'zeroOS already has a workspace on this computer. Use Backup & Recovery to review the available restore options.',
    'ADOPTION_NOT_FOUND': 'The installer could not find an existing installation. Use Setup for a fresh installation.',
    'NO_FREE_SPACE': 'This computer needs more free disk space for the new version. Free some space, then run the installation check again.',
    'SPACE_UNAVAILABLE': 'The installer could not check the space needed. Check the package and the available disk space, then try again.',
    'DESTINATION_NOT_WRITABLE': 'The installer could not write to the destination. Check the destination permissions and close any other installer window.',
    'PORTS_BUSY': 'A service is already using a required local port. Stop that service before setup.',
    'PORTS_UNAVAILABLE': 'The required local ports could not be checked.',
    'OFF_NOT_PROVEN': 'The installer couldn’t confirm that zeroOS shut down. Use Shut down in zeroOS, then run the update check again.',
    'ROLLBACK_BACKUP_REQUIRED': ROLLBACK_BACKUP_69194,
    'ZVID_MAC_UNSUPPORTED': 'The packaged zVid build requires Apple silicon and macOS 27.2 or later.',
    'LIVE_UPDATES_DISABLED': 'This check could not confirm that this package is authorized for this update.' + SEE_FAQ,
}

PATHS = {
    'fresh': ('Fresh setup', 'This installs zeroOS on this computer. Finish Setup first so your workspace is ready.'),
    'update': ('Update in place', 'This preview shows how an update would work on this computer. Your chats and files stay where they are.'),
    'adopt': ('Adopt and update', 'This preview shows how the installer could continue using your existing zeroOS setup. Your workspace stays where it is.'),
    'move': ('Move to this computer', 'This computer will receive your workspace from an encrypted backup. On this computer, restore that backup in Backup & Recovery. You’ll be asked to approve this computer before it can reconnect.'),
    'undetermined': ('Installation review', 'Resolve the checks below to select a setup path.'),
}

OBSERVATION_ERRORS = (ValueError, OSError, KeyError, TypeError, RollbackKitError,
                      subprocess.SubprocessError)
ZVID_MINIMUM_VERSION = ZVID_VERSION
ZVID_MINIMUM_BUILD = ZVID_BUILD


def _result(path, incoming=None, installed=None, *blockers, update_permitted=False):
    if path in ('update', 'adopt') and not (installer_update_policy.LIVE_UPDATES_ENABLED or update_permitted):
        blockers = (*blockers, 'LIVE_UPDATES_DISABLED')
    return {'schema': 1, 'path': path, 'status': 'blocked' if blockers else 'plan-only',
            'incomingBuild': incoming, 'installedBuild': installed, 'blockers': list(blockers)}


def _present(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    return True


def _maintenance_history_blocker(home):
    # Advisory negative evidence only. Only the signed issuer authenticates records.
    root = home / installer.SUPPORT / 'installer-cutover'
    history = root / 'maintenance-history'
    try:
        if not _present(root):
            return None
        expected = private_directory(root)
        if not _present(history):
            return None
        private_directory(history)
        for entry in history.iterdir():
            if entry.suffix != '.json' or not TX.fullmatch(entry.stem):
                continue
            record = read_object(entry)
            identity = record.get('root')
            if (type(record.get('schema')) is not int or record['schema'] != 1 or
                    not isinstance(identity, list) or len(identity) != 2 or
                    not all(type(part) is int and part > 0 for part in identity)):
                return 'MAINTENANCE_HISTORY_UNAVAILABLE'
            if identity != expected:
                return 'MAINTENANCE_ROOT_CHANGED'
    except (ValueError, OSError, RuntimeError):
        return 'MAINTENANCE_HISTORY_UNAVAILABLE'
    return None


def _supported_mac():
    if platform.system() != 'Darwin' or platform.machine() != 'arm64':
        return False
    # Same floor and version parsing as the official issuer (installer_official_actions.py:13,104-106).
    version = re.fullmatch(r'([0-9]{1,3})\.([0-9]{1,3})(?:\.[0-9]{1,3})?', platform.mac_ver()[0])
    return version is not None and (int(version[1]), int(version[2])) >= MACOS_FLOOR


def _build(profile):
    number = profile['buildVersion']
    if not isinstance(number, str) or not re.fullmatch(r'[1-9][0-9]{0,11}', number):
        raise ValueError('Unexpected build version')
    return number


def _payload_bytes(rows):
    sizes = [entry['bytes'] for entry in rows]
    if any(type(size) is not int or size < 0 for size in sizes):
        raise ValueError('Invalid inventory size')
    return sum(sizes)


def _has_space(package, verified, applications, support):
    while not _present(support):
        support = support.parent
    with installer.regular(package / 'release-inventory.json').open('rb') as source:
        proof = source.read(16 * 1024 * 1024 + 1)
    if len(proof) > 16 * 1024 * 1024 or sha256(proof).hexdigest() != verified['runtimeInventorySha256']:
        raise ValueError('Runtime inventory no longer matches the verified package')
    runtime_bytes = _payload_bytes(json.loads(proof)['files']) + len(proof)
    app_bytes = sum(_payload_bytes(verified['apps'][name]) for name in installer.APPS)
    if 'zVid' in verified:
        app_bytes += verified['zVid']['regularBytes']
    if applications.stat().st_dev == support.stat().st_dev:
        return shutil.disk_usage(support).free >= runtime_bytes + app_bytes
    return (shutil.disk_usage(support).free >= runtime_bytes
            and shutil.disk_usage(applications).free >= app_bytes)


def _port_blocker():
    for port in (8787, 8080, 8090):
        try:
            observe_listener(port)
        except ObservationError as error:
            if error.code == 'LISTENER_ABSENT':
                continue
            return 'PORTS_UNAVAILABLE'
        return 'PORTS_BUSY'
    return None


def _rollback_backup_blocker(runtime):
    previous_selection = identity_selection._selected
    try:
        require_69194_backup(identity_selection.select(runtime))
    except (RollbackBackupRefusal, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return ('ROLLBACK_BACKUP_REQUIRED',)
    finally:
        identity_selection._selected = previous_selection
    return ()


def _inspect_pair(package, package_sha, *, helper, previous_package, previous_sha,
                  previous_helper, adopt, move, sealed_members=None, verified_start=None):
    path = 'move' if move else 'adopt' if adopt else 'undetermined'
    if not _supported_mac():
        return _result(path, None, None, 'MAC_UNSUPPORTED')
    try:
        package = installer.directory(package)
        options = {} if sealed_members is None else {'sealed_members': sealed_members}
        verified = installer.verify_package(package, package_sha, helper, **options)
        profile = verified['releaseProfile']
        build = _build(profile)
        release_id = installer.release_id(verified['releaseID'])
    except OBSERVATION_ERRORS:
        return _result(path, None, None, 'PACKAGE_UNVERIFIED')
    if not (verified.get('localSigning') and profile['schema'] == 3 and installer.installable_profile(profile)):
        return _result(path, build, None, 'PACKAGE_SCOPE')

    try:
        account = qualification.actual_account()
        identity = profile['identity']
        if identity['schema'] != 2:
            return _result(path, build, None, 'ACCOUNT_BINDING')
        home = installer.directory(account['home'])
        applications = installer.deployment_destination(verified['installationProfile'], profile, verified['localSigning'])
        if applications is None:
            return _result(path, build, None, 'DESTINATION_UNAVAILABLE')
        slots = installer.targets(applications, home, release_id)
        app_presence = [_present(slots[name]) for name in ('controller', 'viewer')]
        workspace_present = _present(home / identity['workspace'])
        incoming_present = any(_present(slots[name]) for name in ('runtime', 'inventory'))
    except OBSERVATION_ERRORS:
        return _result(path, build, None, 'DESTINATION_UNAVAILABLE')

    uses_description = 'releaseDescriptionSHA256' in verified
    installed_build = None
    rollback_blockers = ()
    update_permitted = False
    if any(app_presence):
        if not all(app_presence):
            return _result(path, build, None, 'PARTIAL_INSTALL')
        if move:
            return _result(path, build, None, 'MOVE_DESTINATION_OCCUPIED')
        path = 'adopt' if adopt else 'update'
        try:
            identity_selection.bound_account(identity, account=account)
        except OBSERVATION_ERRORS:
            return _result(path, build, None, 'ACCOUNT_BINDING')
        if not uses_description and (previous_package is None or previous_sha is None):
            return _result(path, build, None, 'PREVIOUS_PACKAGE_REQUIRED')
        try:
            if uses_description:
                if (adopt or previous_package is not None or verified_start is None
                        or (home, applications, verified) != (
                            verified_start.home, verified_start.applications, verified_start.incoming)
                        or (package, package_sha, helper) != verified_start.incoming_package
                        or (None, previous_sha, previous_helper) != verified_start.previous_package):
                    raise ValueError('The verified starting installation is unavailable.')
                previous = verified_start.prior
                installer.verify_description_start(sealed_members, previous_sha, previous)
            else:
                previous = installer.verify_package(previous_package, previous_sha, previous_helper)
            old, _, runtime = release_preflight.installed_release(home, applications, trusted=previous)
            if old['status'] != 'PASS' or old['releaseID'] != previous['releaseID']:
                raise ValueError('The installed pair did not verify')
            installed_build = _build(old)
        except OBSERVATION_ERRORS:
            return _result(path, build, None, 'PREVIOUS_INSTALL_UNVERIFIED')
        if int(installed_build) >= int(build):
            return _result(path, build, installed_build, 'SAME_BUILD' if int(installed_build) == int(build) else 'OLDER_PACKAGE')
        if (previous['releaseProfile'].get('identity') != identity or
                previous.get('localSigning') != verified['localSigning'] or
                previous.get('keyHelper') != verified.get('keyHelper')):
            return _result(path, build, installed_build, 'BINDING_CHANGED')
        if installed_build == '69194':
            rollback_blockers = _rollback_backup_blocker(runtime)
        if path == 'update' and not uses_description and not installer_update_policy.LIVE_UPDATES_ENABLED:
            update_permitted = installer_update_policy.allows_scoped_update(package,
                (previous_package,previous_sha,previous_helper),verified,previous)
    else:
        path = 'move' if move else 'adopt' if adopt else 'fresh'
        if adopt:
            return _result(path, build, None, 'ADOPTION_NOT_FOUND')
        if previous_package is not None or previous_sha is not None or previous_helper is not None:
            return _result(path, build, None, 'PREVIOUS_PACKAGE_NOT_INSTALLED')
        if workspace_present:
            return _result(path, build, None, 'EXISTING_WORKSPACE')

    if incoming_present:
        return _result(path, build, installed_build, 'INCOMING_SLOTS_PRESENT', *rollback_blockers,
                       update_permitted=update_permitted)
    if installed_build is None:
        releases = slots['runtime'].parent
        try:
            if _present(releases) and any(releases.iterdir()):
                return _result(path, build, None, 'EARLIER_RUNTIME_PRESENT')
        except OBSERVATION_ERRORS:
            return _result(path, build, None, 'DESTINATION_UNAVAILABLE')

    blockers = list(rollback_blockers)
    first_enrollment = False
    if path == 'update' and uses_description:
        from installer_cutover import SignedUpdateRequest
        from installer_production_issuer import review_enrolled_history

        request = SignedUpdateRequest('review-enrolled-history', str(uuid.uuid4())+'.json',
                                      verified_start.incoming_package, verified_start.previous_package, schema=3)
        proof = review_enrolled_history(request, verified)
        if proof == 'unsupported-volume':
            blockers.append('MAINTENANCE_EXTERNAL_VOLUME')
        elif proof is None:
            blockers.append('MAINTENANCE_HISTORY_UNAVAILABLE')
        else:
            update_permitted = True
    elif path == 'update' and 'cutover' in verified:
        history_blocker = _maintenance_history_blocker(home)
        from installer_enrollment import seal_path
        from installer_production_issuer import enrollment_transition, requires_enrolled_writer, review_history
        history_root = home/installer.SUPPORT/'installer-cutover'
        enrolled = _present(seal_path(history_root)) or _present(history_root/'v2')
        if enrollment_transition(verified,previous) or enrolled:
            proof = review_history((package,package_sha,helper),(previous_package,previous_sha,previous_helper),verified)
            if proof == 'unsupported-volume':
                history_blocker = 'MAINTENANCE_EXTERNAL_VOLUME'
            elif proof is None:
                history_blocker = history_blocker or 'MAINTENANCE_HISTORY_UNAVAILABLE'
            else:
                history_blocker = None
                first_enrollment = not enrolled
        elif requires_enrolled_writer(verified):
            history_blocker = history_blocker or 'MAINTENANCE_ENROLLMENT_REQUIRED'
        if history_blocker:
            blockers.append(history_blocker)
    if 'zVid' in verified and not supports_zvid():
        blockers.append('ZVID_MAC_UNSUPPORTED')
    try:
        if not _has_space(package, verified, applications, home / installer.SUPPORT):
            blockers.append('NO_FREE_SPACE')
    except OBSERVATION_ERRORS:
        blockers.append('SPACE_UNAVAILABLE')
    try:
        installer.apply_probe(applications, home, account['uid'])
    except OBSERVATION_ERRORS:
        blockers.append('DESTINATION_NOT_WRITABLE')
    try:
        if installed_build is None:
            port_blocker = _port_blocker()
            if port_blocker:
                blockers.append(port_blocker)
        elif release_preflight.observe_identity_off(home, runtime, identity, previous)['status'] != 'PASS':
            blockers.append('OFF_NOT_PROVEN')
    except OBSERVATION_ERRORS:
        blockers.append('OFF_NOT_PROVEN')
    result = _result(path, build, installed_build, *blockers, update_permitted=update_permitted)
    if first_enrollment:
        result['updateHistoryNote'] = 'Approving this update makes the verified installation on this computer the starting point for future updates.'
    if 'zVid' in verified:
        result['packagedZVidVersion'] = verified['zVid']['version']
    return result


def zvid_preflight(version=None, build=None):
    """Compare supplied metadata only. zVid requires its own trusted package."""
    result = {'minimumVersion': ZVID_MINIMUM_VERSION, 'minimumBuild': ZVID_MINIMUM_BUILD,
              'suppliedVersion': None, 'suppliedBuild': None, 'status': 'unknown',
              'package': 'trusted-package-required'}
    try:
        numeric_version, numeric_build = parse_zvid_release(version, build)
        minimum_version, minimum_build = parse_zvid_release(ZVID_MINIMUM_VERSION, ZVID_MINIMUM_BUILD)
        version_ok = numeric_version >= minimum_version
        build_ok = numeric_build >= minimum_build
    except ValueError:
        return result
    return {**result, 'suppliedVersion': version, 'suppliedBuild': build,
            'status': 'meets-minimum' if version_ok and build_ok else 'stale'}


def inspect_omlx_file(path, pin):
    """Identify an exact, independently pinned vendor image from its bytes."""
    version = pin['version']
    expected = installer.digest(pin['artifactSha256'])
    if pin.get('schema') != 2 or pin.get('platform') != 'darwin' or pin.get('arch') != 'arm64' or not re.fullmatch(r'[0-9]+(?:\.[0-9]+){2}', version):
        raise ValueError('The oMLX release pin is unavailable.')
    outcome = {'state': 'unavailable', 'testedVersion': version}
    try:
        actual = hash_artifact(path)
        return {**outcome, 'state': 'matches-pinned-image' if actual == expected else 'unrecognized-image'}
    except ComponentArtifactError:
        return outcome


def inspect_enrolled_start(delivery, previous_digest):
    """Check an exact listed start through the signed issuer's read-only route."""
    from installer_cutover import SignedUpdateRequest
    from installer_production_issuer import _AuthenticatedEnrolledDelivery, review_enrolled_history

    if type(delivery) is not _AuthenticatedEnrolledDelivery:
        return _result('update', None, None, 'PACKAGE_UNVERIFIED')
    try:
        incoming = delivery.checked_manifest(delivery.package)
        build = _build(incoming['releaseProfile'])
        start = delivery.start(previous_digest)
        prior = start.manifest
        installed_build = _build(prior['releaseProfile'])
        if prior['releaseProfile']['identity'] != incoming['releaseProfile']['identity']:
            return _result('update', build, installed_build, 'BINDING_CHANGED')
    except OBSERVATION_ERRORS:
        return _result('update', None, None, 'PREVIOUS_INSTALL_UNVERIFIED')
    request = SignedUpdateRequest('review-enrolled-history', str(uuid.uuid4())+'.json',
                                  delivery.package, start.previous, schema=3)
    proof = review_enrolled_history(request, incoming)
    if proof == 'unsupported-volume':
        return _result('update', build, installed_build, 'MAINTENANCE_EXTERNAL_VOLUME')
    if proof is None:
        return _result('update', build, installed_build, 'MAINTENANCE_HISTORY_UNAVAILABLE')
    return _result('update', build, installed_build, update_permitted=True)


def inspect_plan(package, package_sha, *, helper=None, previous_package=None,
                 previous_sha=None, previous_helper=None, adopt=False, move=False,
                 zvid_version=None, zvid_build=None):
    """Observe the current host and trusted packages. No output is an apply authority."""
    report = _inspect_pair(package, package_sha, helper=helper, previous_package=previous_package,
                           previous_sha=previous_sha, previous_helper=previous_helper, adopt=adopt, move=move)
    video = zvid_preflight(zvid_version, zvid_build)
    if version := report.pop('packagedZVidVersion', None):
        video.update(package='verified-in-paired-package', packagedVersion=version)
    return {**report, 'zVid': video}


def render_html(report):
    title, handoff = PATHS[report['path']]
    if report.get('updateHistoryNote'):
        handoff += ' ' + report['updateHistoryNote']
    absent = report['path'] in ('fresh', 'move') and report['status'] == 'plan-only'
    installed = html.escape(report['installedBuild'] or ('Not installed yet' if absent else 'Unable to verify'))
    incoming = html.escape(report['incomingBuild'] or 'Unable to verify')
    if report['blockers']:
        paused = 'LIVE_UPDATES_DISABLED' in report['blockers']
        messages = []
        if paused:
            messages.append(BLOCKERS['LIVE_UPDATES_DISABLED'])
        for code in report['blockers']:
            if code == 'LIVE_UPDATES_DISABLED':
                continue
            messages.append(BLOCKERS[code])
        messages = ''.join(f'<li>{html.escape(message)}</li>' for message in messages)
        status = f'<section><h2>Needs attention</h2><ul>{messages}</ul></section>'
    else:
        status = '<section><h2>Plan available</h2><p>This check made no changes.' + SEE_FAQ + '</p></section>'
    video = report['zVid']
    video_messages = {'stale': 'The supplied version or build is older than the minimum.',
                      'meets-minimum': 'The supplied version and build meet the minimum.'}
    if video['package'] == 'verified-in-paired-package':
        version = html.escape(video['packagedVersion'])
        video_detail = f'<p>zVid version {version} is included and verified in this package.</p>'
    else:
        video_detail = '<p>zVid needs a separately verified package before installation.</p>'
        if video['suppliedBuild'] is not None:
            supplied = html.escape(f"zVid {video['suppliedVersion']} ({video['suppliedBuild']}).")
            video_detail += f'<p>{supplied} {video_messages[video["status"]]}</p>'
    offline = ''
    if artifact := report.get('omlxFile'):
        messages = {'matches-pinned-image': 'The file matches the tested image.',
                    'unrecognized-image': 'The file differs from the tested image.',
                    'unavailable': 'The file could not be checked.'}
        version = html.escape(artifact['testedVersion'])
        offline = f'<section><h2>oMLX from file</h2><p>Tested version {version}. {messages[artifact["state"]]}</p></section>'
    return f'''<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>zeroOS Installer</title><style>
* {{box-sizing:border-box}} body {{margin:0;background:#f4f7f8;color:#17252e;font:16px system-ui,sans-serif}}
main {{width:min(680px,calc(100% - 32px));margin:8vh auto;background:#fff;border:1px solid #cfdde2;border-radius:16px;overflow:hidden}}
header {{padding:24px 32px;background:#132e3d;color:#fff}} h1,h2,p {{margin:0}} h1 {{font-size:1.65rem}} h2 {{font-size:1.1rem}}
article {{padding:28px 32px}} p {{line-height:1.55;margin-top:8px}} dl {{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:20px 0}}
dl div,section {{padding:16px;background:#edf3f5;border-radius:8px}} section+section {{margin-top:16px}} dd {{margin:5px 0 0;font-weight:650}} dt {{font-size:.9rem}}
ul {{margin-bottom:0;padding-left:22px;line-height:1.5}} footer {{padding:14px 32px;border-top:1px solid #cfdde2;color:#425761}}
@media(max-width:420px) {{article,header,footer {{padding-left:20px;padding-right:20px}} dl {{grid-template-columns:1fr}}}}
</style><main><header><h1>zeroOS Installer</h1></header><article>
<h2>{html.escape(title)}</h2><p>{html.escape(handoff)}</p>
<dl><div><dt>Currently installed</dt><dd>{installed}</dd></div><div><dt>New version</dt><dd>{incoming}</dd></div></dl>
{status}<section><h2>zVid</h2>{video_detail}</section>{offline}
</article><footer>This preview makes no changes.</footer></main></html>'''


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--package', type=Path, required=True)
    parser.add_argument('--package-sha', required=True, help='Trusted package manifest SHA-256 from a separate source')
    parser.add_argument('--key-helper-identity')
    parser.add_argument('--previous-package', type=Path)
    parser.add_argument('--previous-package-sha')
    parser.add_argument('--previous-key-helper-identity')
    paths = parser.add_mutually_exclusive_group()
    paths.add_argument('--adopt', action='store_true')
    paths.add_argument('--move', action='store_true')
    parser.add_argument('--zvid-version', help='Candidate zVid version for comparison only')
    parser.add_argument('--zvid-build', help='Candidate zVid build for comparison only')
    parser.add_argument('--omlx-file', type=Path, help='Compare a local oMLX image with the checked-in release fingerprint')
    parser.add_argument('--html', action='store_true', help='Write the static installer preview to standard output')
    args = parser.parse_args(argv)
    if (args.previous_package is None) != (args.previous_package_sha is None):
        parser.error('The previous package and its trusted SHA-256 must be supplied together.')
    if args.previous_key_helper_identity and not args.previous_package:
        parser.error('The previous Key helper pin requires the previous package.')
    if (args.zvid_version is None) != (args.zvid_build is None):
        parser.error('The supplied zVid version and build must be supplied together.')
    report = inspect_plan(args.package, args.package_sha, helper=args.key_helper_identity,
                          previous_package=args.previous_package, previous_sha=args.previous_package_sha,
                          previous_helper=args.previous_key_helper_identity, adopt=args.adopt, move=args.move,
                          zvid_version=args.zvid_version, zvid_build=args.zvid_build)
    if args.omlx_file:
        pin_path = Path(__file__).resolve().parents[1]/'server/omlx/release.json'
        report['omlxFile'] = inspect_omlx_file(args.omlx_file, json.loads(pin_path.read_text()))
    print(render_html(report) if args.html else json.dumps(report, indent=2))
    return 2 if report['blockers'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
