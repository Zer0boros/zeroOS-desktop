"""Authenticate earlier enrolled missing-apps placements without invoking recovery."""
import json
import os
import uuid

import native_installation as installation
from installer_checkpoint_set import CheckpointSet, checkpoint_binding_digest
from installer_enrolled_cutover import MISSING_APPS_HOLD, _require_missing_apps_absence, _validate_missing_apps_events
from installer_finder import MAX_ATTEMPTS, receipt_for
from installer_maintenance_engine import CutoverRefusal, MARKER, Plan, read_object
from installer_production_issuer import missing_apps_moves
from installer_starting_release import _read_kept
from installer_transaction import EnrolledReceipts, _verify_binding
from installer_update_scope import read_enrolled_scope


def _verify_ordinal_prefix(engine, scope):
    """Finder names bind manifest digests. Verify both helper pins for every occupied predecessor."""
    package, prior = (None, *scope.incoming_pins), (None, *scope.prior_pins)
    for ordinal in range(MAX_ATTEMPTS):
        name = receipt_for(package, prior, ordinal)
        tx = uuid.UUID(name[:-5]).hex
        if tx == scope.transaction:
            return
        earlier = read_enrolled_scope(engine.history, tx, engine.scope_key, allow_missing_apps=True)
        if ((earlier.incoming_pins, earlier.prior_pins, earlier.data, earlier.config) !=
                (scope.incoming_pins, scope.prior_pins, scope.data, scope.config)):
            raise CutoverRefusal(MISSING_APPS_HOLD)
    raise CutoverRefusal(MISSING_APPS_HOLD)


def _read_placement(engine, scope, key, volume, enrollment):
    """Prove the historical event. The floor and current selection remain the chain readers' jobs."""
    tx, driver = scope.transaction, engine.driver
    try:
        with driver.require_custody():
            sealed = read_enrolled_scope(engine.history, tx, engine.scope_key, allow_missing_apps=True)
            if (scope != sealed or scope.action not in ('place-apps', 'update-apps-absent')
                    or (scope.data, scope.config) != (str(engine.data), str(driver.config))):
                raise CutoverRefusal(MISSING_APPS_HOLD)
            _verify_ordinal_prefix(engine, scope)
            row, plan = engine._decode_authenticated_journal(tx, read_object(engine._path(tx)),
                                                            Plan.validate_missing_apps, _validate_missing_apps_events)
            if ((plan.action, plan.previous, plan.target) != (scope.action, scope.prior_pins[0], scope.incoming_pins[0])
                    or row['root'] != engine._root_identity() or row['scope']['releases'] != engine._release_scope()):
                raise CutoverRefusal(MISSING_APPS_HOLD)
            for marker in (engine.pending, engine.data/MARKER):
                try:
                    current = read_object(marker)
                except FileNotFoundError:
                    continue
                if current.get('transaction') == tx:
                    raise CutoverRefusal(MISSING_APPS_HOLD)
            records = EnrolledReceipts(engine.root, tx, key, enrollment, volume)
            if row['events'] == ['approved', 'aborted']:
                attempt = str(uuid.UUID(hex=tx))
                if row['reason'] not in ('space', 'interrupted', 'stop') or row['checkpoint'] is not None:
                    raise CutoverRefusal(MISSING_APPS_HOLD)
                _require_missing_apps_absence((
                    records.publication_path, engine.root.parent/'installer-history'/(attempt+'.json'),
                    engine._stamp_path(plan), engine.history.parent/'checkpoints'/tx,
                    engine.history/(tx+'.api'), engine.history/(tx+'.controller'),
                    engine.data.parent/('.zeroos-maintenance-'+tx+'-data'),
                    driver.config.parent/('.zeroos-maintenance-'+tx+'-config'),
                    driver.applications/('.zeroos-stage-'+attempt), engine.root.parent/('.zeroos-stage-'+attempt),
                ))
                return row, plan, None, None, ()
            if row['events'][-1] != 'committed' or row['reason'] != 'handoff' or not engine._has_stamp(row, plan):
                raise CutoverRefusal(MISSING_APPS_HOLD)
            manifest = _read_kept(driver.home, plan.target)
            if manifest is None:
                raise CutoverRefusal(MISSING_APPS_HOLD)
            release = installation.release_id(json.loads(manifest, object_pairs_hook=installation._unique_manifest_object)['releaseID'])
            staged = installation.staging_slots(engine.root.parent, driver.applications, release, str(uuid.UUID(hex=tx)))
            slots = installation.targets(driver.applications, driver.home, release)
            moves = missing_apps_moves(scope.action, staged, slots)
            selection = {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}
            anchors = [list(scope.incoming_pins), list(scope.prior_pins), os.getuid(), tx, selection,
                       ['missing-apps-v1', scope.action]]
            publication = _verify_binding(records.publication_path, moves, anchors,
                                          records=records.missing_apps_publication(moves, scope.action, anchors))
            checkpoint = CheckpointSet.for_installed_selection(engine.root.parent, tx, data=engine.data,
                                                                configuration=driver.config, records=records)._load()
            if (publication['state'] != 'committed' or checkpoint_binding_digest(checkpoint) != row['checkpoint']
                    or checkpoint['witness'] != plan.witness or any(slot['originalID'] != row['scope'][role]
                    or slot['state'] != 'sealed' for role, slot in checkpoint['slots'].items())):
                raise CutoverRefusal(MISSING_APPS_HOLD)
            return row, plan, publication, release, moves
    except (OSError, ValueError, TypeError, KeyError, RecursionError) as error:
        raise CutoverRefusal(MISSING_APPS_HOLD) from error

def read_terminal_placement(engine, scope, key, volume, enrollment):
    row, plan, publication, _, _ = _read_placement(engine, scope, key, volume, enrollment)
    return row, plan, publication


def read_placement_retention(engine, scope, key, volume, enrollment):
    """Reuse the exact signed move set and its publication IDs checked under original custody."""
    _, _, publication, release, moves = _read_placement(engine, scope, key, volume, enrollment)
    if publication is None:
        raise CutoverRefusal(MISSING_APPS_HOLD)
    return release, {move.step: (move, identity) for move, identity in zip(moves, publication['identities'])}


def read_committed_placement(engine, scope, key, volume, enrollment):
    row, plan, publication = read_terminal_placement(engine, scope, key, volume, enrollment)
    if publication is None:
        raise CutoverRefusal(MISSING_APPS_HOLD)
    return row, plan, publication
