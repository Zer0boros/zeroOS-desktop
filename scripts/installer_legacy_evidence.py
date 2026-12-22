"""Read-only evidence for the single-user upgrade. Legacy receipts never supply paths for an action."""
import hashlib
import json
import os
import re
import stat
import uuid

import installer_apply
import installer_checkpoint_set
import installer_transaction as publication
import native_installation as installer
from installer_maintenance_engine import CutoverRefusal, TX, private_directory, read_file
from installer_volume_identity import system_data_volume


def _refuse():
    raise CutoverRefusal('Earlier installer records do not match the verified update history.')


def _names(directory, pattern):
    private_directory(directory)
    with os.scandir(directory) as entries:
        names = set()
        for entry in entries:
            if len(names) >= 4096 or pattern.fullmatch(entry.name) is None:
                _refuse()
            names.add(entry.name)
    return names


def _hash(raw):
    return hashlib.sha256(raw).hexdigest()


def _tree_snapshot(driver, volume):
    apps = driver.root.parent/'installer-history'
    checkpoints = driver.root/'checkpoints'
    paths = [apps,checkpoints]
    app_names = _names(apps,publication.RECEIPT_NAME)
    paths.extend(apps/name for name in app_names)
    cp_names = _names(checkpoints,TX)
    cp_leaves = {}
    for tx in cp_names:
        folder = checkpoints/tx
        paths.append(folder)
        cp_leaves[tx] = bool(_names(folder,re.compile(r'receipt\.json')))
        if cp_leaves[tx]:
            paths.append(folder/'receipt.json')
    identities = {}
    for path in paths:
        info = path.lstat()
        if volume is not None:
            stable = volume.identity_at(path)
            if stable is None or stable[1] != info.st_ino:
                _refuse()
        identities[path] = (info.st_dev,info.st_ino,info.st_size,info.st_ctime_ns)
    return app_names,cp_leaves,identities


def _metadata(driver, volume=None, *, hash_only=False):
    apps = driver.root.parent/'installer-history'
    checkpoints = driver.root/'checkpoints'
    before = _tree_snapshot(driver,volume)
    app_names,cp_leaves,_ = before
    reports, receipts = {}, {}
    hashes = {'apps':{}, 'checkpoints':{}}
    for name in sorted(app_names):
        tx = uuid.UUID(name[:-5]).hex
        path = apps/name
        raw = read_file(path,8192)
        observed = json.loads(raw)
        if hash_only and type(observed) is dict and observed.get('version') == 3:
            from installer_fresh_runtime_receipt import committed_archive_record

            record = committed_archive_record(raw)
        else:
            record = publication._record(path)
        if observed != record or record['state'] not in publication.TERMINAL_STATES:
            _refuse()
        reports[tx] = record
        hashes['apps'][tx] = _hash(raw)
    for tx,has_receipt in cp_leaves.items():
        raw = read_file(checkpoints/tx/'receipt.json',65536) if has_receipt else None
        receipts[tx] = json.loads(raw) if raw is not None else None
        hashes['checkpoints'][tx] = _hash(raw) if raw is not None else None
    if before != _tree_snapshot(driver,volume):
        _refuse()
    return hashes,reports,receipts


def read_legacy_artifact_hashes(driver):
    """Compare this complete map to the approved seal under the common install lock."""
    with driver.require_custody():
        hashes, _, _ = _metadata(driver, hash_only=True)
        return hashes


def _check_checkpoint(tx, journal, selected, receipt):
    expected = journal['checkpoint']
    if expected is None:
        if receipt is not None or journal['events'][-1] != 'aborted':
            _refuse()
        return
    if (not isinstance(receipt,dict) or set(receipt) != {'schema','transaction','root','witness','slots'}
            or type(receipt['schema']) is not int or receipt['schema'] != 1
            or receipt['transaction'] != tx or receipt['root'] != journal['root']
            or not isinstance(receipt['slots'],dict) or set(receipt['slots']) != {'data','config'}):
        _refuse()
    settled = 'restored' if journal['events'][-1] == 'rolled-back' else 'sealed'
    for role,slot in receipt['slots'].items():
        if not isinstance(slot,dict) or set(slot) != installer_checkpoint_set._SLOT_FIELDS:
            _refuse()
        live = selected[role]
        operation = os.path.join(os.path.dirname(live),f'.zeroos-maintenance-{tx}-{role}')
        if (slot['live'] != _hash(os.fsencode(live)) or slot['operation'] != _hash(os.fsencode(operation))
                or slot['state'] != settled or slot['originalID'] != journal['scope'][role]):
            _refuse()
    if installer_checkpoint_set.checkpoint_binding_digest(receipt) != expected:
        _refuse()


def _versions(driver, volume):
    releases = installer.directory(driver.root.parent/'releases')
    versions = {}
    with os.scandir(releases) as entries:
        for number,entry in enumerate(entries):
            if number >= 8192:
                _refuse()
            if not entry.is_dir(follow_symlinks=False) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',entry.name):
                continue
            folder = releases/entry.name
            inventory = releases/(entry.name+'.inventory.json')
            if not os.path.lexists(inventory):
                continue
            inv = inventory.lstat()
            if not stat.S_ISREG(inv.st_mode) or inv.st_nlink != 1:
                _refuse()
            pair = (volume.identity_at(folder)[1],volume.identity_at(inventory)[1])
            if pair in versions:
                _refuse()
            versions[pair] = entry.name
    return versions


def _software(driver, tx, app, selected, packages, device, versions, volume):
    if (app['state'] != 'committed' or app['version'] != 2 or tuple(app['steps']) != publication.STEPS
            or any(identity[0] != device for identity in app['identities'])):
        _refuse()
    ids = dict(zip(app['steps'],app['identities']))
    version = versions.get((ids['publish-runtime'][1],ids['publish-inventory'][1]))
    if version is None:
        _refuse()
    slots = installer.targets(driver.applications,driver.home,version)
    staged = installer.staging_slots(driver.root.parent,driver.applications,version,str(uuid.UUID(hex=tx)))
    moves = installer_apply._moves(slots,staged,slots,publish_zvid=False,retain_zvid=False)
    kept = []
    for move in moves[:2]:
        observed = volume.identity_at(move.destination)
        if observed is None or observed[1] != ids[move.step][1] or not move.destination.is_dir():
            _refuse()
        kept.append(tuple(ids[move.step]))
    if packages is not None and app['binding'] != publication._bound(moves,[*packages,os.getuid(),tx,selected]):
        _refuse()
    return tuple(kept),tuple(tuple(ids['publish-'+r]) for r in installer_apply.APPS_TO_RETAIN)


def observe_legacy_artifacts(driver, maintenance_records):
    """Join the authenticated journal and scope to the original software and checkpoint evidence.

    The caller authenticates maintenance_records and the installed package and binds this
    observation into the normal update approval. This function supplies no recovery authority.
    """
    with driver.require_custody(), system_data_volume() as volume:
        hashes,apps,checkpoints = _metadata(driver,volume)
        if set(checkpoints)-set(maintenance_records):
            _refuse()
        committed = {}
        for tx,item in maintenance_records.items():
            journal = item['journal']
            selected = item['scope']['selected']
            if selected != {'data':str(driver.data),'config':str(driver.config),'zvid':[False,None]}:
                _refuse()
            _check_checkpoint(tx,journal,selected,checkpoints.get(tx))
            state = journal['events'][-1]
            if state == 'committed':
                if tx not in apps:
                    _refuse()
                committed[tx] = item
            elif state == 'aborted':
                if tx in apps:
                    _refuse()
            else:
                # A historical reversal needs matching reversed publication slots in a separate port.
                _refuse()
        if not committed:
            _refuse()
        versions = _versions(driver,volume)
        predecessors,targets = {},{}
        for tx,item in committed.items():
            journal = item['journal']
            kept,published = _software(driver,tx,apps[tx],item['scope']['selected'],item['scope']['packages'],
                                       journal['root'][0],versions,volume)
            prev,offer = journal['plan']['previous'],journal['plan']['target']
            if prev in predecessors or offer in targets:
                _refuse()
            predecessors[prev] = kept
            targets[offer] = published
        if any(predecessors[p] != targets[p] for p in predecessors.keys() & targets.keys()):
            _refuse()
        tips = targets.keys()-predecessors.keys()
        if tips != {driver.old_hash}:
            _refuse()
        tip = targets[driver.old_hash]
        for name, prior_id in zip(installer.APPS, tip):
            bundle = driver.applications/name
            observed = volume.identity_at(bundle)
            if observed is None or observed[1] != prior_id[1] or not bundle.is_dir():
                _refuse()
        extras = set(apps)-set(maintenance_records)
        if extras:
            # A pre-maintenance receipt is an observed terminal baseline, never a signed v1 record.
            roots = predecessors.keys()-targets.keys()
            if len(extras) != 1 or len(roots) != 1:
                _refuse()
            tx = next(iter(extras))
            first = predecessors[next(iter(roots))]
            _,published = _software(driver,tx,apps[tx],None,None,first[0][0],versions,volume)
            if published != first:
                _refuse()
        if hashes != read_legacy_artifact_hashes(driver):
            _refuse()
        return hashes
