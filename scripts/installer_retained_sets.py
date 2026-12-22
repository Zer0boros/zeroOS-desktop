"""Issuer-owned dry-run verification of complete retained software and snapshot sets."""
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import uuid

import installer_apply
import installer_checkpoint_set as checkpoints
from installer_checkpoint_walk import _SEGMENT_SIZE
from installer_component_artifacts import fingerprint
import installer_transaction as publication
from installer_cutover import SignedUpdateRequest
from installer_launcher_handoff import immutable_input
from installer_maintenance_engine import CutoverRefusal, assert_no_cutover_marker
from installer_retained_pairs import review_retained_pairs
import native_installation as installer


@dataclass(frozen=True)
class RetainedSetReview:
    hold: str = None
    kept_transaction: str = None
    superseded_transactions: tuple = ()


def _verify_bundle_entries(bundle, inventory):
    """Reject unexpected paths, links and mount points before the existing verifier reads bundle bytes."""
    expected={row['path']:row for row in inventory}
    device=bundle.stat().st_dev
    seen={'.'}
    for parent, directories, files, fd in os.fwalk(bundle,follow_symlinks=False):
        for name in (*directories,*files):
            relative=str((Path(parent)/name).relative_to(bundle))
            row=expected.get(relative)
            item=os.stat(name,dir_fd=fd,follow_symlinks=False)
            kind=stat.S_IFMT(item.st_mode)
            if (row is None or item.st_dev!=device or
                    {'file':stat.S_IFREG,'directory':stat.S_IFDIR,'symlink':stat.S_IFLNK}.get(row['type'])!=kind or
                    kind==stat.S_IFREG and (item.st_nlink!=1 or item.st_size!=row['bytes'])):
                raise CutoverRefusal('The retained bundle contains an unverified entry.')
            seen.add(relative)
    if seen!=set(expected):
        raise CutoverRefusal('The retained bundle is incomplete.')


def _verify_manifest_at(directory_fd,record,check):
    segments=(record['entries']+_SEGMENT_SIZE-1)//_SEGMENT_SIZE
    success=hashlib.sha256()
    for i in range(segments):
        check()
        fd=os.open(f'{i:08x}.ndjson',
                   os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory_fd)
        with os.fdopen(fd,'rb') as stream:
            info=os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_nlink!=1
                    or stat.S_IMODE(info.st_mode)!=0o600 or info.st_size==0):
                raise ValueError('A checkpoint manifest segment is not a private file.')
            digest=hashlib.sha256()
            count=0;remaining=info.st_size
            while remaining:
                check()
                block=stream.read(min(remaining,1024*1024))
                if not block:
                    raise ValueError('A checkpoint manifest segment was truncated.')
                digest.update(block);count+=block.count(b'\n');remaining-=len(block)
            if count!=min(_SEGMENT_SIZE,record['entries']-i*_SEGMENT_SIZE) or fingerprint(info)!=fingerprint(os.fstat(fd)):
                raise ValueError('A checkpoint manifest segment changed.')
        signature_name=f'{i:08x}.sha256'
        fd=os.open(signature_name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory_fd)
        with os.fdopen(fd,'rb') as signature:
            info=os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_size!=65
                    or info.st_uid!=os.getuid() or info.st_mode&0o022):
                raise ValueError('The checkpoint manifest signature changed.')
            recorded=signature.read(66)
            if fingerprint(info)!=fingerprint(os.fstat(fd)):
                raise ValueError('The checkpoint manifest signature changed.')
        if recorded!=digest.hexdigest().encode()+b'\n':
            raise ValueError('A checkpoint manifest segment changed.')
        success.update(digest.digest())
    if success.hexdigest()!=record['manifest']:
        raise ValueError('The checkpoint manifest differs from its sealed digest.')


def _verify_checkpoint(checkpoint, expected_binding, originals, scratch, *, enrolled=False, check=None):
    """Check the two sealed snapshots. The issuer owns custody and independent temporary scratch."""
    poll=check or (lambda: None)
    expected_history=checkpoint.root/('v2/checkpoints' if enrolled else 'checkpoints')/checkpoint.transaction
    if checkpoint.history!=expected_history:
        raise ValueError('Unexpected checkpoint history.')
    storage=checkpoint.storage
    record=checkpoint._load()
    if (set(record['slots'])!={'data','config'} or checkpoints.checkpoint_binding_digest(record)!=expected_binding
            or any(slot['state']!='sealed' or slot['originalID']!=originals.get(role)
                   or checkpoint._frontier(slot,role)!=0 for role,slot in record['slots'].items())):
        raise ValueError('The retained checkpoint is unbound or has entered recovery.')
    scratch_id=storage.identity(scratch,private=True)
    for role,slot in record['slots'].items():
        operation=checkpoint._operation(role)
        protected=(checkpoint.root,checkpoint.locations[role],operation)
        if any(path==scratch or path in scratch.parents or scratch in path.parents for path in protected):
            raise ValueError('Separate temporary inventory scratch is required.')
    for role,slot in record['slots'].items():
        operation=checkpoint._operation(role)
        manifest=operation/'manifest'
        manifest_id=storage.identity(manifest,private=True)
        proof=slot['proof']
        segments=(proof['entries']+_SEGMENT_SIZE-1)//_SEGMENT_SIZE
        with storage.folder(operation,slot['operationID']) as folder, storage.folder(manifest,manifest_id) as entries:
            seen=set()
            with os.scandir(folder) as scan:
                for item in scan:
                    poll()
                    if item.name not in ('snapshot','manifest'):
                        raise ValueError('The retained checkpoint has unrecognized contents.')
                    seen.add(item.name)
            count=0
            with os.scandir(entries) as scan:
                for _ in scan:
                    poll()
                    count+=1
                    if count>2*segments:
                        raise ValueError('The retained manifest has unrecognized contents.')
            if seen!={'snapshot','manifest'} or count!=2*segments:
                raise ValueError('The retained checkpoint has unrecognized contents.')
            _verify_manifest_at(entries,proof,poll)
        observed=storage.scan(operation/'snapshot',scratch,identity=slot['snapshotID'],operation_id=scratch_id,
                              **({'check':check} if check is not None else {}))
        if (observed['digest']!=proof['digest'] or observed['entries']!=proof['entries']-proof['excluded']
                or checkpoint._frontier(slot,role)!=0 or storage.identity(manifest,private=True)!=manifest_id):
            raise ValueError('The retained checkpoint no longer matches its sealed inventory.')
    if checkpoint._load()!=record:
        raise ValueError('The retained checkpoint receipt changed during inspection.')


def _verify_legacy_checkpoint(checkpoint, expected_binding, originals, scratch):
    return _verify_checkpoint(checkpoint, expected_binding, originals, scratch)


def _verify_set(engine, tx, packages, manifests, scratch):
    from installer_production_issuer import InstalledDriver, _authenticated_context
    current=engine.driver
    record,plan=engine._read(tx)
    incoming,previous=packages[plan.target],packages[plan.previous]
    if incoming[1]!=plan.target or previous[1]!=plan.previous:
        raise CutoverRefusal('A rollback package differs from its maintenance journal.')
    request=SignedUpdateRequest('update',str(uuid.UUID(hex=tx))+'.json',incoming,previous)
    scope=_authenticated_context(engine.root,request,engine.receipt_key)
    if scope['data']!=str(current.data) or scope['config']!=str(current.config) or record['scope']!=engine._directory_scope():
        raise CutoverRefusal('The selected rollback folders changed.')
    for package in (incoming,previous):
        if package[1] not in manifests:
            manifests[package[1]]=installer_apply._open_package(package)
    driver=InstalledDriver(request,current.home,current.applications,manifests[plan.target],manifests[plan.previous],
                           scope,current.authority,engine.receipt_key)
    app_record=publication._verify_binding(driver.receipt,driver.moves,driver.anchors)
    if app_record['state']!='committed' or driver.prior_zvid is not None:
        raise CutoverRefusal('The retained software set is outside the paired-app scope.')
    for move,expected in zip(driver.moves,app_record['identities']):
        if move.step in ('publish-runtime','publish-inventory') or tx==current.tx and move.step.startswith('publish-'):
            if publication._identity(move.destination)!=expected:
                raise CutoverRefusal('An installed publication slot was replaced.')
    retained=installer.directory(driver.retained)
    if set(os.listdir(retained))!=set(installer.APPS):
        raise CutoverRefusal('The retained folder has unrecognized contents.')
    originals=publication.owned_originals(driver.receipt,driver.moves,anchors=driver.anchors)
    for role,name in zip(installer_apply.APPS_TO_RETAIN,installer.APPS):
        if originals['retain-'+role]!=installer.directory(retained/name):
            raise CutoverRefusal('A retained bundle is outside its recorded slot.')
        _verify_bundle_entries(retained/name,driver.prior['apps'][name])
    driver.verify_retained()
    runtime=installer.directory(driver.old_slots['runtime'])
    proof=installer.regular(driver.old_slots['inventory'])
    raw=immutable_input(proof,limit=16*1024*1024)
    if hashlib.sha256(raw).hexdigest()!=driver.prior['runtimeInventorySha256']:
        raise CutoverRefusal('The retained runtime proof differs from its package.')
    # The runtime verifier reads only the exact inventory bytes authenticated above.
    pinned_proof=scratch/(tx+'.inventory.json')
    with pinned_proof.open('xb') as output:
        output.write(raw)
    installer.immutable_runtime(runtime,pinned_proof,parallel_files=True)
    _verify_legacy_checkpoint(driver.checkpoint(engine.root,tx),record['checkpoint'],record['scope'],scratch)


def review_retained_sets(engine, packages, protected_packages):
    """Run under the current signed issuer's install lock. Return IDs, never file paths or delete authority."""
    driver=engine.driver
    try:
        with driver.require_custody():
            holds=None if protected_packages is None else tuple(protected_packages)
            lineage=review_retained_pairs(engine,driver.tx,driver.new_hash,holds)
            if lineage.hold:
                return RetainedSetReview(hold=lineage.hold)
            publication.assert_no_pending(driver.receipt.parent)
            assert_no_cutover_marker(engine.root,driver.data)
            record,plan=engine._read(driver.tx)
            if not engine._has_stamp(record,plan):
                return RetainedSetReview(hold='current-handoff-unconfirmed')
            driver.verify_candidate()
            # Never place the temporary SQLite spool on a selected or installer-owned tree.
            temporary_parent=Path('/private/tmp')
            protected=(engine.root,driver.data,driver.config,driver.applications)
            if any(tree==temporary_parent or tree in temporary_parent.parents for tree in protected):
                return RetainedSetReview(hold='separate-inventory-scratch-unavailable')
            manifests={}
            with tempfile.TemporaryDirectory(prefix='zeroos-rollback-inventory-',dir=temporary_parent) as temporary:
                for tx in (driver.tx,*lineage.inspect_transactions):
                    _verify_set(engine,tx,packages,manifests,Path(temporary))
            publication.assert_no_pending(driver.receipt.parent)
            assert_no_cutover_marker(engine.root,driver.data)
            if (review_retained_pairs(engine,driver.tx,driver.new_hash,holds)!=lineage or
                    not engine._has_stamp(record,plan)):
                return RetainedSetReview(hold='history-changed')
            return RetainedSetReview(kept_transaction=driver.tx,superseded_transactions=lineage.inspect_transactions)
    except (OSError,ValueError,KeyError,TypeError,RuntimeError,subprocess.SubprocessError):
        return RetainedSetReview(hold='complete-rollback-unverified')
