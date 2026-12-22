"""Current installed release preflight, composed by Doctor. Read-only, no activation.

No canonical content is read. In particular OFF is not Backup eligibility; an
unobserved fresh capture/restore, rollback or model admission remains UNKNOWN.
"""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import plistlib
import pwd
import subprocess

import bundle_signing
import desktop_release
import native_installation
import restore_promotion
from zeroos_doctor import ROOT, real_path

VERIFIER_VERSION = 'release-preflight-v2'


def report(*, observed_at, source, installed, immutable, operational, off, backup):
    """One closed receipt shape; facts are observed by inspect, never supplied by CLI."""
    unknown = dict(status='UNKNOWN', code='NOT_QUALIFIED_BY_THIS_OBSERVER')
    checks = dict(sourceIdentity=dict(status=source.get('status', 'UNKNOWN')),
                  installedIdentity=dict(status=installed.get('status', 'UNKNOWN')),
                  immutableEntries=immutable, operationalArtifacts=operational,
                  authoritativeOFF=off, backupEligibility=backup,
                  freshBackupRestoreProof=dict(unknown), compatibleRollback=dict(unknown),
                  modelAdmission=dict(unknown))
    blockers = sorted(key for key, value in checks.items() if value.get('status') != 'PASS')
    return dict(schema=1, mode='release-preflight', verifierVersion=VERIFIER_VERSION,
                observedAt=observed_at, verificationContext='post-use', source=source,
                installed=installed, **{k: v for k, v in checks.items() if k not in ('sourceIdentity', 'installedIdentity')},
                knownBlockers=blockers, releaseReady='BLOCKED' if blockers else 'PASS',
                status='FAIL' if any(v.get('status') == 'FAIL' for v in checks.values()) else 'UNKNOWN' if blockers else 'PASS')


def source_identity(root, installed_commit=None):
    def git(*args):
        return subprocess.run(['/usr/bin/git', *args], cwd=root, check=False,
                              capture_output=True, text=True, timeout=10)
    head, tree, dirty = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}'), git('status', '--porcelain')
    if any(p.returncode for p in (head, tree, dirty)):
        return dict(status='UNKNOWN', code='SOURCE_IDENTITY_UNAVAILABLE')
    value = dict(status='PASS' if not dirty.stdout else 'FAIL', commit=head.stdout.strip(),
                 tree=tree.stdout.strip(), clean=not bool(dirty.stdout), relationship='UNKNOWN')
    if installed_commit == value['commit']:
        value['relationship'] = 'same'
    elif installed_commit:
        a = git('merge-base', '--is-ancestor', installed_commit, value['commit'])
        b = git('merge-base', '--is-ancestor', value['commit'], installed_commit)
        if a.returncode == 0:value['relationship'] = 'ahead'
        elif b.returncode == 0:value['relationship'] = 'behind'
        elif a.returncode == b.returncode == 1:value['relationship'] = 'diverged'
    return value


def json_file(path, limit=4096):
    path = real_path(path, 'file', 'METADATA_MISSING')
    if path.stat().st_size > limit:raise ValueError('Metadata bound')
    return json.loads(path.read_bytes())


def installed_release(home, applications, *, trusted=None, expected_signing=None, _mapped_verifier=None):
    """Verify the installed pair. The official line is supplied by the independent verifier."""
    from doctor_environment import bundle_topology

    local = trusted.get('localSigning') if trusted else None
    official = None
    if expected_signing is not None or (trusted and (trusted.get('schema') == 3 or 'signing' in trusted)):
        from installer_signing_trust import SigningDescriptor, read_manifest_signing, same_line, verify_official_artifact

        official = read_manifest_signing(trusted)
        if (type(expected_signing) is not SigningDescriptor or expected_signing.kind != 'developer-id'
                or not same_line(expected_signing, official)):
            raise ValueError('The installed signing line does not match an independent verifier.')
        roles = dict(official.identifiers)
        identifiers = [roles[name] for name in native_installation.APPS]
    elif local:
        identifiers = [local['applications'][name] for name in native_installation.APPS]
    else:
        identifiers = native_installation.IDENTIFIERS
    bindings, infos = [], []
    for name, identifier, resource in zip(native_installation.APPS, identifiers,
                                         ('zeroos-controller.json', 'zer0-release.json')):
        app = real_path(applications / name, 'directory', 'APP_MISSING')
        bundle_topology(app)
        info = plistlib.loads(real_path(app / 'Contents/Info.plist', 'file', 'PLIST_MISSING').read_bytes())
        if info.get('CFBundleIdentifier') != identifier or info.get('CFBundlePackageType') != 'APPL':raise ValueError('App identity')
        if trusted:
            from rollback_kit import inventory
            if inventory(app) != trusted['apps'][name]:raise ValueError('Installed app differs from trusted package')
        if official is not None:
            verify_official_artifact(expected_signing, official, name, app)
        elif local:
            from local_signing import verify_signed
            verify_signed(app, name, local)
        else:
            bundle_signing.verify_app(app)
        bindings.append(json_file(app / 'Contents/Resources' / resource));infos.append(info)
    binding, viewer = bindings
    fields = {'schema','layout','releaseID','frontendDigest','runtimeInventorySha256','backendManifestSha256','controllerIntentsSha256','controllerStartupSha256'}
    if set(binding) != fields or binding['schema'] != 2 or binding['layout'] != 'application-support':raise ValueError('Controller binding')
    identifier = native_installation.release_id(binding['releaseID'])
    if viewer != dict(schema=2, releaseID=identifier, frontendDigest=binding['frontendDigest']):raise ValueError('Pair mismatch')
    for field in fields - {'schema','layout','releaseID'}:native_installation.digest(binding[field])
    base = home / native_installation.SUPPORT / 'releases'
    runtime = real_path(base / identifier, 'directory', 'RUNTIME_MISSING')
    proof = real_path(base / (identifier + '.inventory.json'), 'file', 'PROOF_MISSING')
    if desktop_release.sha(proof) != binding['runtimeInventorySha256']:raise ValueError('Inventory anchor')
    # The small shipped profile is authenticated before parsing or any runtime import.
    from zeroos_doctor import proof_rows, preflight_runtime
    if proof.stat().st_size > 16*1024*1024:raise ValueError('Inventory bound')
    raw_proof = proof.read_bytes()
    rows = proof_rows(raw_proof)
    if _mapped_verifier is None:
        preflight_runtime(runtime, rows)
    else:
        if trusted is None or hashlib.sha256(raw_proof).hexdigest() != binding['runtimeInventorySha256']:
            raise ValueError('The mapped release has no verified package and inventory.')
        _mapped_verifier(runtime, proof)
    relative = 'scripts/release-profiles/' + identifier + '.json'
    path = real_path(runtime / relative, 'file', 'PROFILE_MISSING')
    if rows.get(relative, {}).get('type') != 'file' or desktop_release.sha(path) != rows[relative]['sha256']:raise ValueError('Profile anchor')
    profile = desktop_release.load_profile(path)
    if trusted and (profile != trusted['releaseProfile'] or binding['runtimeInventorySha256'] != trusted['runtimeInventorySha256']):raise ValueError('Installed release differs from trusted package')
    if profile['schema'] == 2 and not trusted:raise ValueError('Qualification requires an independently pinned package')
    if profile['schema'] == 3:
        # RB3 phone Q6: the runtime's pinned identity-build.json must be exactly the shipped profile's identity (incl. workspace).
        import identity_selection
        if identity_selection.policy(runtime) != profile['identity']:raise ValueError('Installed Identity policy differs from profile')
    if _mapped_verifier is None:
        verified = desktop_release.verify_release(runtime, proof, profile=profile, context='post-use')
    else:
        from installer_runtime_contents import RUNTIME

        shell_rows = {name: row for name, row in rows.items() if name != RUNTIME and not name.startswith(RUNTIME+'/')}
        artifacts = preflight_runtime(runtime, shell_rows)
        full = json.loads(raw_proof)
        verified = desktop_release._verify_release_profile(runtime, full, full['files'], profile, 'post-use', artifacts)
        _mapped_verifier(runtime, proof)
    for key, rel in [('backendManifestSha256','backend-release.json'),('controllerIntentsSha256','scripts/controller_intents.py'),('controllerStartupSha256','scripts/controller_startup.py')]:
        if desktop_release.sha(runtime / rel) != binding[key]:raise ValueError('Controller source binding')
    if binding['frontendDigest'] != verified['frontendDigest'] or any(i.get('CFBundleVersion') != profile['buildVersion'] for i in infos):raise ValueError('Build/frontend mismatch')
    return dict(status='PASS', releaseID=identifier, buildVersion=profile['buildVersion'],
                frontendDigest=verified['frontendDigest'], sourceCommit=profile['productCommit'],
                sourceTree=profile['productTree']), verified, runtime


def observe_off(home):
    """Existing authoritative marker plus passive listener/process/launcher observations."""
    import restore_promotion
    from doctor_ready import observe_listener, ObservationError
    before = restore_promotion.require_clean_off(home)
    for port in (8787,8080,8090):
        try:observe_listener(port)
        except ObservationError as error:
            if str(error) == 'LISTENER_ABSENT':continue
            return dict(status='UNKNOWN', code='LISTENER_OBSERVATION_UNAVAILABLE')
        return dict(status='FAIL', code='SERVICE_LISTENER_PRESENT')
    process = subprocess.run(['/bin/ps','-axo','comm='], check=True, capture_output=True, text=True, timeout=5)
    for executable in process.stdout.splitlines():
        if (executable.endswith('/MacOS/zeroOS') or executable.endswith('/MacOS/ZER0')
                or '/Library/Application Support/zeroOS/releases/' in executable
                or '/ZeroOS/runtime/mlx/' in executable):
            return dict(status='FAIL', code='APP_OR_RUNTIME_PRESENT')
    # Existing lock procedure does not create a lock, start services or change markers.
    with restore_promotion.launcher_locks(home):
        after = restore_promotion.require_clean_off(home)
        if after != before:return dict(status='UNKNOWN', code='OFF_CHANGED_DURING_OBSERVATION')
    return dict(status='PASS', code='CLEAN_OFF_OBSERVED', cleanShutdownAt=before['cleanShutdownAt'], markerSha256=before['sha256'])


def observe_identity_off(home, runtime, policy, trusted):
    """RB3 phone Q6: a schema-3 production install observes OFF through its own Identity binding.

    The bound configuration is <home>/<identity.workspace>/.zeroos (PROFILE-SCHEMA3-FROZEN v2), chosen by
    identity_selection.select on the verified runtime with the actual account. Never ~/.zeroos; any failure is OFF_NOT_PROVEN.
    """
    import identity_selection
    if trusted and trusted['releaseProfile'].get('identity') != policy:
        raise ValueError('Verified Identity policy changed')
    selected = identity_selection.select(runtime)
    if selected.get('mode') != 'production-required' or selected.get('scope') != 'production' or selected.get('namespace') is not None:
        raise ValueError('Installed Identity is not a production binding')
    if str(home) != selected['home'] or identity_selection.policy(runtime) != policy:
        raise ValueError('Identity package/account binding unavailable')
    if Path(selected['configurationDirectory']) == Path(home) / '.zeroos':
        raise ValueError('Required Identity never binds the canonical configuration')
    off = observe_off(home)
    off['configurationScope'] = 'identity-production'
    return off


def inspect_release_preflight(*, home=None, applications=None, root=ROOT, observed_at=None,
                              package=None, package_sha=None, expected_helper=None):
    """Overrides are synthetic Python seams; CLI always uses UID HOME and /Applications."""
    stamp = observed_at or datetime.now(timezone.utc).isoformat()
    home = Path(pwd.getpwuid(os.getuid()).pw_dir) if home is None else Path(home)
    applications = Path('/Applications') if applications is None else Path(applications)
    installed = dict(status='UNKNOWN', code='INSTALLED_NOT_OBSERVED')
    immutable = dict(status='UNKNOWN', code='IMMUTABLE_NOT_OBSERVED')
    operational = dict(status='UNKNOWN', code='OPERATIONAL_NOT_OBSERVED')
    try:
        trusted = None
        if package is not None or package_sha is not None or expected_helper is not None:
            if package is None or package_sha is None:raise ValueError('Package and independent SHA are required together')
            trusted = native_installation.verify_package(package, package_sha, expected_helper)
        installed, verified, runtime = installed_release(home, applications, trusted=trusted)
        immutable = dict(status='PASS', entries=verified['entries'], inventoryDigest=verified['inventoryDigest'])
        operational = dict(status='PASS', counts=verified['operationalArtifacts'])
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        installed = dict(status='FAIL', code='INSTALLED_VERIFICATION_FAILED')
        immutable = dict(status='UNKNOWN', code='INSTALLED_VERIFICATION_INCOMPLETE')
        operational = dict(status='UNKNOWN', code='INSTALLED_VERIFICATION_INCOMPLETE')
    off = dict(status='UNKNOWN', code='VERIFIED_CONFIGURATION_UNAVAILABLE')
    if installed['status'] == 'PASS':
        # Never read the ordinary marker after failed app/profile verification,
        # or reuse a previous inspection's selected qualification context.
        import qualification
        import identity_selection
        previous = qualification._selected
        previous_identity = identity_selection._selected
        qualification._selected = None
        identity_selection._selected = None
        try:
            identity_policy = identity_selection.policy(runtime)
            if identity_policy is not None:
                off = observe_identity_off(home, runtime, identity_policy, trusted)
            else:
                expected_policy = trusted['releaseProfile'].get('qualification') if trusted else None
                if qualification.policy(runtime) != expected_policy:
                    raise ValueError('Verified qualification policy changed')
                selected = qualification.select(runtime)
                if bool(selected) != (expected_policy is not None) or qualification.policy(runtime) != expected_policy:
                    raise ValueError('Verified qualification selection unavailable')
                if selected and (not trusted or str(home) != selected['home']):
                    raise ValueError('Qualification package/account binding unavailable')
                off = observe_off(home)
                off['configurationScope'] = 'qualification' if selected else 'ordinary'
        except (OSError, ValueError, KeyError, TypeError, restore_promotion.PromotionError, subprocess.SubprocessError):
            off = dict(status='UNKNOWN', code='OFF_NOT_PROVEN')
        finally:
            qualification._selected = previous
            identity_selection._selected = previous_identity
    try:source = source_identity(root, installed.get('sourceCommit'))
    except (OSError, ValueError, subprocess.SubprocessError):source = dict(status='UNKNOWN', code='SOURCE_NOT_PROVEN')
    return report(observed_at=stamp, source=source, installed=installed, immutable=immutable,
                  operational=operational, off=off,
                  backup=dict(status='UNKNOWN', code='CURRENT_MANAGED_CAPTURE_ELIGIBILITY_NOT_OBSERVED'))
