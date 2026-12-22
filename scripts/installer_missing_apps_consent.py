"""Reconstruct the native approval pin under the original enrolled selection and locks."""
import os

from installer_enrollment import read_enrollment
from installer_floor_paths import FLOOR
from installer_launcher_handoff import immutable_input
from installer_maintenance_engine import CutoverRefusal, canonical, checked_sha, digest, read_file
from installer_missing_apps_admission import SAME_RELEASE
from installer_starting_release import verify_absent_runtime
from restore_promotion import require_clean_off


REFUSAL = 'The installation selection or its approval changed. Keep zeroOS closed.'


def _model_library(config):
    path = config/'model-library.json'
    try:
        path.lstat()
    except FileNotFoundError:
        return None
    # Match the canonical Model Library reader's two MiB limit.
    return digest(immutable_input(path, limit=2*1024*1024))


def consent_digest(driver, volume, key, admission, plan, stamp_pin):
    """Check current observations and bind only their digests and durable IDs to consent."""
    from installer_missing_apps_admission import _classify

    with driver.require_custody():
        plan.validate_missing_apps()
        request = driver.request
        action = 'place-apps' if admission.kind == SAME_RELEASE else 'update-apps-absent'
        if ((plan.transaction, plan.action, plan.previous, plan.target) !=
                (driver.tx, action, driver.old_hash, driver.new_hash)
                or request.action != action or (request.incoming[1:], request.previous[1:])
                != (admission.incoming, admission.previous)
                or (str(driver.data), str(driver.config)) != (admission.data, admission.config)):
            raise CutoverRefusal(REFUSAL)
        driver.verify_offer(plan.target)
        seal, seal_digest = read_enrollment(driver.root, key, volume)
        floor_path = driver.root.parent/FLOOR
        if digest(canonical(seal)) != admission.enrollment or digest(read_file(floor_path, 8192)) != admission.floor:
            raise CutoverRefusal(REFUSAL)
        kind, start = _classify(driver.delivery, request.incoming, driver.incoming, admission.tip)
        if kind != admission.kind or start.previous != request.previous or start.manifest != driver.prior:
            raise CutoverRefusal(REFUSAL)
        selected = {'applications': seal['folders']['applications'], 'data': volume.identity_at(driver.data),
                    'config': volume.identity_at(driver.config)}
        paths = (driver.old_slots['runtime'], driver.old_slots['inventory'],
                 driver.old_slots['runtime']/'scripts/native_installation.py', floor_path, driver.root)
        def identities():
            ids = [volume.identity_at(path) for path in paths]
            if any(not value or value[0] != selected['applications'][0] for value in ids):
                raise CutoverRefusal(REFUSAL)
            return ids

        originals = identities()
        runtime = verify_absent_runtime(driver.home, driver.applications, start, expected_signing=driver.expected_signing,
                                        volume=volume, settled_folders=selected)
        if runtime != driver.old_slots['runtime'] or driver.facts(previous=True) != plan.facts:
            raise CutoverRefusal(REFUSAL)
        driver.assert_quiet()
        clean = require_clean_off(driver.home)
        library = _model_library(driver.config)
        settings = digest(immutable_input(driver.config/'config.json', limit=65536))
        if (identities() != originals or digest(read_file(floor_path, 8192)) != admission.floor
                or volume.identity_at(driver.data) != selected['data'] or volume.identity_at(driver.config) != selected['config']
                or volume.identity_at(driver.applications) != selected['applications']):
            raise CutoverRefusal(REFUSAL)
        return digest(canonical({'purpose': 'missing-apps-install-v1', 'plan': plan.__dict__,
                                 'attempt': checked_sha(stamp_pin), 'account': os.getuid(),
                                 'incoming': request.incoming[1:], 'previous': request.previous[1:],
                                 'enrollment': seal_digest, 'floor': admission.floor, 'selected': selected,
                                 'paths': [str(path) for path in (driver.applications, driver.data, driver.config)],
                                 'originals': originals, 'modelLibrary': library, 'configuration': settings,
                                 'cleanSession': checked_sha(clean['sha256'])}))
