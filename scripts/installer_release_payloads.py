"""Archive whole enrolled software generations, sharing identical program files losslessly on APFS.

After a verified update, a superseded generation two or more updates old is retired only when the replaced
version is a complete recovery set and that generation's exact kept package still verifies where it was recorded.
"""
import errno
import hashlib
import hmac
import json
import os
import posixpath
import re
import stat
import subprocess
from pathlib import Path

from installer_maintenance_engine import canonical, checked_sha, private_directory, read_object
from installer_retention import RELEASE, TX, RetentionHold, _place, _rename_excl, _sync, replace_record
from installer_retention_custody import hold_reason
from installer_release_clone import DIR, OPEN, Sharing, share_one

TREES = ('node_modules', 'runtime')
MAX_ANCHORS = 4096
MAX_INVENTORY = 32 * 1024 * 1024
MAX_ROWS = 125000
MAX_BYTES = 8 * 1024 ** 3
NOFOLLOW = OPEN
DIRECTORY = DIR
MIN_SHARED_FILE = 256 * 1024
PACKAGE_RECORD = 'package.json'
RETIRED_RECORD = 'retired.json'
SOFTWARE_LIFETIME = 'until-verified-supersession-v1'
RETIRED_APPS = {'controller': 'retired-controller', 'viewer': 'retired-viewer'}
MAX_RETIRED = 2


def require(value, reason='release-payload-unverified'):
    if not value:
        raise RetentionHold(reason)


def tick(budget):
    require(budget.left(), 'release-payload-time-limit')


def namespace(view, create=False):
    """A separate issuer namespace, outside the directory enumerated for launcher locks."""
    top = view.retention / 'used-releases'
    if create and not os.path.lexists(top):
        top.mkdir(mode=0o700)
        _sync(top.parent)
    private_directory(top)
    return top


def verify_record(view, file):
    stat_value = file.lstat()
    require(stat.S_ISREG(stat_value.st_mode) and stat_value.st_uid == os.getuid()
            and stat_value.st_nlink == 1 and stat.S_IMODE(stat_value.st_mode) == 0o600)
    entry = read_object(file)
    body = entry['body']
    expected = hmac.digest(view.mac_key, b'zeroos/materialized-release/v1\0'+canonical(body), 'sha256').hex()
    require(set(entry) == {'body', 'mac'} and hmac.compare_digest(expected, entry['mac'])
            and body['schema'] == 1 and body['transaction'] == file.parent.name)
    return body


def record(view, file, body, new=False):
    entry = {'body': body, 'mac': hmac.digest(view.mac_key, b'zeroos/materialized-release/v1\0'+canonical(body), 'sha256').hex()}
    if new:
        _place(file, entry)
    else:
        replace_record(file, entry)


def pinned_rows(file, expected, budget=None):
    """Only the independently pinned package inventory can identify shipped bytes."""
    fd = os.open(file, NOFOLLOW)
    with os.fdopen(fd, 'rb') as src:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_uid == os.getuid()
                and before.st_size <= MAX_INVENTORY)
        raw = bytearray()
        digest = hashlib.sha256()
        while len(raw) < before.st_size:
            if budget is not None:
                tick(budget)
            block = src.read(min(1024 * 1024, before.st_size - len(raw)))
            require(block)
            raw.extend(block)
            digest.update(block)
        require(not src.read(1) and digest.hexdigest() == checked_sha(expected)
                and os.path.samestat(before, file.lstat()))
    rows = json.loads(raw)['files']
    require(isinstance(rows, list) and len(rows) <= MAX_ROWS)
    return rows


def read_inventory(file, expected):
    rows = pinned_rows(file, expected)
    branches = {name: {} for name in TREES}
    for row in rows:
        key = row['path']
        head, _, rest = key.partition('/')
        if head not in branches:
            continue
        relative = rest or '.'
        require(not rest or all(s not in ('', '.', '..') for s in rest.split('/')))
        require(relative not in branches[head] and row['type'] in ('file','directory','symlink')
                and type(row['mode']) is int and 0 <= row['mode'] <= 0o7777
                and type(row['bytes']) is int and 0 <= row['bytes'] <= MAX_BYTES)
        if row['type'] != 'directory':
            checked_sha(row['sha256'])
        if row['type'] == 'symlink':
            target = row['target']
            dest = posixpath.normpath(posixpath.join(posixpath.dirname(key), target))
            require(isinstance(target, str) and not posixpath.isabs(target)
                    and dest != '..' and not dest.startswith('../'))
        branches[head][relative] = row
    for rows in branches.values():
        require(rows.get('.',{}).get('type') == 'directory'
                and sum(r['bytes'] for r in rows.values()) <= MAX_BYTES)
        for relative in rows:
            if relative != '.':
                require(rows.get(posixpath.dirname(relative) or '.',{}).get('type') == 'directory')
    return branches


def object_bytes(info, row, device):
    require(info.st_uid == os.getuid() and info.st_dev == device
            and stat.S_IMODE(info.st_mode) == row['mode'])
    kind = row['type']
    require((kind == 'directory' and stat.S_ISDIR(info.st_mode))
            or (kind == 'symlink' and stat.S_ISLNK(info.st_mode))
            or (kind == 'file' and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and info.st_size == row['bytes']))
    return info.st_blocks * 512


def inspect_tree(view, path, identity, rows, budget, *, operational=False):
    """An exact inventory check for these two program trees. Never visit any operational folder."""
    from installer_release_clone import checked_file
    require(view.volume.identity_at(path) == identity)
    children = {}
    for relative in rows:
        tick(budget)
        if relative != '.':
            children.setdefault(posixpath.dirname(relative) or '.', set()).add(posixpath.basename(relative))
    root = os.open(path, DIRECTORY)
    device = os.fstat(root).st_dev

    def visit(fd, relative):
        tick(budget)
        object_bytes(os.fstat(fd), rows[relative], device)
        wanted = children.get(relative, set())
        if operational and (relative == '.zeroos-runtime' or relative.startswith('.zeroos-runtime/')):
            # Only look up the shipped helpers. Raw log folders and their filenames stay opaque.
            seen = wanted
        else:
            seen = set()
            with os.scandir(fd) as scan:
                for entry in scan:
                    tick(budget)
                    if operational and relative == 'server' and entry.name == '__pycache__' and entry.name not in wanted:
                        continue
                    require(entry.name in wanted)
                    seen.add(entry.name)
            require(seen == wanted)
        for name in sorted(seen):
            tick(budget)
            child = name if relative == '.' else relative+'/'+name
            row = rows[child]
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            object_bytes(info, row, device)
            if row['type'] == 'symlink':
                require(os.readlink(name, dir_fd=fd) == row['target'])
                continue
            opened = os.open(name, DIRECTORY if row['type'] == 'directory' else NOFOLLOW, dir_fd=fd)
            try:
                require(os.path.samestat(info, os.fstat(opened)))
                if row['type'] == 'directory':
                    visit(opened, child)
                else:
                    checked_file(opened, row, budget)
            finally:
                os.close(opened)
    try:
        require(view.volume.identity(root) == identity)
        visit(root,'.')
    finally:
        os.close(root)


def inventory_tree(rows, budget=None):
    table = {}
    for row in rows:
        if budget is not None:
            tick(budget)
        table[row['path']] = row
    require(len(table) == len(rows) and table.get('.',{}).get('type') == 'directory')
    for key,row in table.items():
        if budget is not None:
            tick(budget)
        require(key == '.' or all(part not in ('','.','..') for part in key.split('/')))
        if key != '.':
            require(table.get(posixpath.dirname(key) or '.',{}).get('type') == 'directory')
        require(row['type'] in ('directory','file','symlink') and type(row['bytes']) is int
                and 0 <= row['bytes'] <= MAX_BYTES and type(row['mode']) is int)
        if row['type'] != 'directory':
            checked_sha(row['sha256'])
    return table


def verify_materialized(view, shell, anchor, proof, budget):
    rows = inventory_tree(pinned_rows(proof,anchor['proof'],budget),budget)
    inspect_tree(view,shell,anchor['root'],rows,budget,operational=True)


def verify_app(view,role,path,identity,anchor,budget):
    view.verify('retain-'+role,path)
    inspect_tree(view,path,identity,inventory_tree(anchor['appFiles'][role],budget),budget)


def anchors(view):
    top = view.retention/'used-releases'
    if not os.path.lexists(top):
        return {}
    top = namespace(view)
    result = {}
    with os.scandir(top) as entries:
        for entry in entries:
            require(len(result) < MAX_ANCHORS and TX.fullmatch(entry.name) and entry.is_dir(follow_symlinks=False))
            job = Path(entry.path)
            private_directory(job)
            result[entry.name] = job
    return result


def job_files(job):
    """Only these installer-private names are expected; a crash scratch never authorizes a move."""
    entries = os.listdir(job)
    require(len(entries) <= 24)
    for name in entries:
        if name in {'anchor.json', 'state.json', 'sweep.json', 'shell', 'inventory.json', 'clone-candidate',
                    PACKAGE_RECORD, RETIRED_RECORD, *RETIRED_APPS.values()}:
            continue
        require(re.fullmatch(r'(anchor|state|sweep|package|retired)\.json\.tmp-[a-f0-9]{32}', name))
        info = (job/name).lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid())


def remember(view, chain, jobs):
    """Bind today's fresh package's own manifest, while the enclosing issuer still has custody."""
    from installer_retention import _publication, _scope
    driver = view.engine.driver
    incoming = getattr(driver, 'incoming', None)
    if not isinstance(incoming, dict) or 'runtimeInventorySha256' not in incoming:
        raise RetentionHold('package-inventory-unavailable')
    tx = driver.tx
    require(chain[0].transaction == tx)
    name = incoming['releaseID']
    require(RELEASE.fullmatch(name))
    if tx not in jobs:
        require(len(jobs) < MAX_ANCHORS, 'release-payload-count-limit')
        top = namespace(view, create=True)
        job = top/tx
        job.mkdir(mode=0o700)
        _sync(top)
        jobs[tx] = job
    job = jobs[tx]
    job_files(job)
    slot, steps = _publication(view, tx, _scope(view.engine, tx), {tx:[name]})
    require(slot == name and chain[0].target == driver.new_hash)
    runtime, rootid = steps['publish-runtime']
    inventory, invid = steps['publish-inventory']
    where = runtime.destination
    require(where == view.releases_folder()/name and view.volume.identity_at(where) == rootid
            and inventory.destination == view.releases_folder()/(name+'.inventory.json')
            and view.volume.identity_at(inventory.destination) == invid)
    digest = checked_sha(incoming['runtimeInventorySha256'])
    read_inventory(inventory.destination, digest)
    ids = {n:view.volume.identity_at(where/n) for n in TREES}
    require(all(value is not None for value in ids.values()))
    require('publish-zvid' not in steps,'archive-optional-app-unclassified')
    app_files = {role:incoming['apps'][name] for role,name in (('controller','zeroOS.app'),('viewer','ZER0.app'))}
    require(len(canonical(app_files)) <= 40*1024,'archive-app-inventory-limit')
    for rows in app_files.values():
        inventory_tree(rows)
    body = dict(schema=1,appFiles=app_files,transaction=tx,package=driver.new_hash,release=name,proof=digest,
                root=rootid,inventory=invid,trees=ids,
                apps={step[8:]:identity for step, (_,identity) in steps.items()
                      if step in ('publish-controller','publish-viewer','publish-zvid')})
    prospective = {**body, 'softwareLifetime': SOFTWARE_LIFETIME}
    if os.path.lexists(job/'anchor.json'):
        # The old issuer also authenticated anchors. A later visit cannot reclassify one.
        require(verify_record(view, job/'anchor.json') in (body, prospective))
    else:
        record(view, job/'anchor.json', prospective, new=True)


def inspect_shell(view, job, anchor, budget):
    """Only the two approved subtrees are read. Every other entry remains opaque and moves intact."""
    tick(budget)
    releases = view.releases_folder()
    origin, proof = releases/anchor['release'], releases/(anchor['release']+'.inventory.json')
    saved_proof = job/'inventory.json'
    at_source, at_shelf = view.volume.identity_at(proof), view.volume.identity_at(saved_proof)
    require((at_source == anchor['inventory'] and at_shelf is None)
            or (at_source is None and at_shelf == anchor['inventory']))
    rows = read_inventory(proof if at_source else saved_proof, anchor['proof'])
    shell = job/'shell'
    present = view.volume.identity_at(origin)
    archived = view.volume.identity_at(shell)
    require((present == anchor['root'] and archived is None)
            or (present is None and archived == anchor['root']))
    return origin, shell, rows, bool(archived)



def subtree_digest(rows):
    # Signed inventories include the full relative names, type, mode, size and file or link digests.
    digest = hashlib.sha256()
    for name in sorted(rows):
        digest.update(canonical(rows[name]))
    return digest.hexdigest()


def pair_at_retained_slots(view, plan, successor, anchor, known, budget):
    """Prove both immutable birth IDs and the exact pair the ordinary successor retained."""
    from installer_retention import _latest_app_publication, _publication, _scope
    require(successor.action == 'update' and successor.previous == plan.target, 'retained-pair-unavailable')
    _, original = _publication(view, plan.transaction, _scope(view.engine, plan.transaction), known)
    born = {step[8:]: identity for step, (_, identity) in original.items()
            if step in ('publish-controller', 'publish-viewer', 'publish-zvid')}
    require(set(born) == {'controller', 'viewer'} and born == anchor['apps'])
    expected = _latest_app_publication(view, plan, successor, {'publish-'+role: identity for role, identity in born.items()})
    _, slots = _publication(view, successor.transaction, _scope(view.engine, successor.transaction), known)
    pair = {}
    for role in born:
        move, retained = slots['retain-'+role]
        require(expected['publish-'+role] == retained == view.volume.identity_at(move.destination))
        verify_app(view,role,move.destination,retained,anchor,budget)
        pair[role] = [str(move.destination), retained]
    return pair


def canonical_sources(view, jobs, budget):
    sources = {}
    for tx, folder in sorted(jobs.items()):
        tick(budget)
        if not os.path.lexists(folder/'state.json') or os.path.lexists(folder/RETIRED_RECORD):
            continue
        state = verify_record(view, folder/'state.json')
        if state['phase'] == 'complete':
            # Only original, whole, independently retained trees may supply another archive.
            for name in TREES:
                if state['refs'][name] is None:
                    sources.setdefault((name,state['programs'][name]),tx)
    return sources


def checked_reference(view, jobs, name, tx, expected, budget):
    tick(budget)
    folder = jobs[tx]
    require(not os.path.lexists(folder/RETIRED_RECORD), 'release-retired')
    anchor = verify_record(view,folder/'anchor.json')
    state = verify_record(view,folder/'state.json')
    require(state['phase'] == 'complete' and state['refs'][name] is None
            and state['programs'][name] == expected)
    _, shell, rows, archived = inspect_shell(view,folder,anchor,budget)
    require(archived and subtree_digest(rows[name]) == expected
            and view.volume.identity_at(shell/name) == anchor['trees'][name])
    return shell


def archive(view, folder, anchor, apps, jobs, sources, budget, *, fault=None):
    job_files(folder)
    state_file = folder/'state.json'
    state = verify_record(view,state_file) if os.path.lexists(state_file) else None
    if state and state['phase'] == 'complete':
        return state
    original, shell, rows, archived = inspect_shell(view,folder,anchor,budget)

    def point(name):
        if fault:
            fault(name)

    if state is None:
        require(not archived and not os.path.lexists(folder/'clone-candidate'))
        verify_materialized(view,original,anchor,view.releases_folder()/(anchor['release']+'.inventory.json'),budget)
        programs = {name:subtree_digest(rows[name]) for name in TREES}
        refs = {name:sources.get((name,programs[name])) for name in TREES}
        state = dict(schema=1,transaction=anchor['transaction'],phase='intent',next=0,copy=None,
                     programs=programs,refs=refs,apps=apps,sharedBytes=0,keptFiles=0)
        record(view,state_file,state,new=True)
        point('archive-intent')
    require(state['apps'] == apps)
    def save():
        record(view,state_file,state)
    if not archived:
        require(state['phase'] == 'intent' and view.volume.identity_at(original) == anchor['root'])
        _rename_excl(original,shell,view.volume,anchor['root'])
        point('shell-moved')
    else:
        _rename_excl(original,shell,view.volume,anchor['root'],moved=True)
    require(view.volume.identity_at(shell) == anchor['root'])
    proof = view.releases_folder()/(anchor['release']+'.inventory.json')
    if view.volume.identity_at(folder/'inventory.json') is None:
        require(view.volume.identity_at(proof) == anchor['inventory'])
        _rename_excl(proof,folder/'inventory.json',view.volume,anchor['inventory'])
        point('inventory-moved')
    else:
        _rename_excl(proof,folder/'inventory.json',view.volume,anchor['inventory'],moved=True)
    require(view.volume.identity_at(folder/'inventory.json') == anchor['inventory'])
    state['phase'] = 'archiving'
    save()
    candidates = []
    for name in TREES:
        require(subtree_digest(rows[name]) == state['programs'][name]
                and view.volume.identity_at(shell/name) == anchor['trees'][name])
        tx = state['refs'][name]
        if tx is None:
            continue
        reference = checked_reference(view,jobs,name,tx,state['programs'][name],budget)
        for key, row in sorted(rows[name].items()):
            if row['type'] == 'file' and row['bytes'] >= MIN_SHARED_FILE:
                candidates.append((row,reference))
    require(0 <= state['next'] <= len(candidates))
    sharing = Sharing() if candidates else None
    for idx in range(state['next'],len(candidates)):
        tick(budget)
        row, reference = candidates[idx]
        shared = share_one(view,folder,shell/row['path'],reference/row['path'],row,state,save,budget,sharing,fault)
        if shared:
            state['sharedBytes'] += row['bytes']
        else:
            state['keptFiles'] += 1
        state['copy'] = None
        state['next'] = idx+1
        save()
        point('file-recorded')
    verify_materialized(view,shell,anchor,folder/'inventory.json',budget)
    require(not os.path.lexists(folder/'clone-candidate'))
    state['phase'] = 'complete'
    save()
    point('archive-complete')
    return state


def checked_lookup(view, package):
    """Resolve a fully materialized manual recovery set using enrolled identities; no installation or restore."""
    from installer_retention import _lineage
    chain, _ = _lineage(view.engine)
    jobs = anchors(view)
    results = [p for p in chain if p.target == checked_sha(package)]
    require(len(results) == 1 and results[0].transaction in jobs)
    job = jobs[results[0].transaction]
    if os.path.lexists(job/RETIRED_RECORD):
        # An authenticated, explicit outcome rather than a lookup failure.
        done = verify_record(view, job/RETIRED_RECORD)['phase'] == 'retired'
        raise RetentionHold('release-retired' if done else 'release-retiring')
    anchor = verify_record(view,job/'anchor.json')
    state = verify_record(view,job/'state.json')
    require(state['phase'] == 'complete' and anchor['package'] == package)
    from installer_retention import Budget
    budget = Budget()
    _, shell, _, kept = inspect_shell(view,job,anchor,budget)
    require(kept and view.volume.identity_at(job/'inventory.json') == anchor['inventory'])
    verify_materialized(view,shell,anchor,job/'inventory.json',budget)
    position = chain.index(results[0])
    require(position > 0)
    known = {tx: [verify_record(view, folder/'anchor.json')['release']] for tx, folder in jobs.items()
             if os.path.lexists(folder/'anchor.json')}
    pair = pair_at_retained_slots(view, results[0], chain[position-1], anchor, known, budget)
    require(pair == state['apps'])
    locations = {'runtime':shell,'inventory':job/'inventory.json'}
    locations.update({role: Path(path) for role, (path, _) in pair.items()})
    return locations


def kept_package_location(view, path):
    """A package kept for this account: inside its home, outside installer-managed, cache and Trash folders,
    on the held volume. The location comes only from the verified update request; none is assumed."""
    import native_installation as installer
    reason = 'retained-package-location-untrusted'
    require(isinstance(path, (str, os.PathLike)), reason)
    path = Path(path)
    require(path.is_absolute() and Path(os.path.realpath(path)) == path, reason)
    home = Path(os.path.realpath(view.home))
    managed = (home/'.Trash', home/'Library'/'Caches', home/installer.SUPPORT, Path(os.path.realpath(view.applications)))
    require(home in path.parents and not any(path == folder or folder in path.parents for folder in managed), reason)
    try:
        identity = view.volume.identity_at(path)
    except (OSError, ValueError):
        identity = None
    require(identity is not None, reason)
    return path, json.loads(json.dumps(identity))


def remember_package(view, chain, jobs):
    """When a generation becomes the immediate rollback, bind the package this update verified for it."""
    if len(chain) < 2 or chain[1].transaction not in jobs:
        return None
    previous = getattr(getattr(view.engine.driver, 'request', None), 'previous', None)
    require(isinstance(previous, (tuple, list)) and len(previous) == 3 and previous[0] is not None,
            'retained-package-unnamed')
    require(checked_sha(previous[1]) == chain[1].target == chain[0].previous
            and (previous[2] is None or isinstance(previous[2], str)))
    folder = jobs[chain[1].transaction]
    job_files(folder)
    prior_anchor = verify_record(view, folder/'anchor.json')
    require(prior_anchor['package'] == chain[1].target)
    if prior_anchor.get('softwareLifetime') != SOFTWARE_LIFETIME:
        return None
    path, identity = kept_package_location(view, previous[0])
    body = dict(schema=1, transaction=chain[1].transaction, package=chain[1].target, helper=previous[2],
                path=str(path), identity=identity)
    if os.path.lexists(folder/PACKAGE_RECORD):
        require(verify_record(view, folder/PACKAGE_RECORD) == body, 'retained-package-record-changed')
    else:
        record(view, folder/PACKAGE_RECORD, body, new=True)
    return body


def verify_kept_package(view, folder, anchor, plan):
    """This generation's exact package, runtime included, must still verify at the recorded folder."""
    try:
        require(os.path.lexists(folder/PACKAGE_RECORD))
        body = verify_record(view, folder/PACKAGE_RECORD)
        require(body['package'] == plan.target == anchor['package'])
        path, identity = kept_package_location(view, body['path'])
        require(identity == body['identity'])
        value = view.verify_package(path, body['package'], body['helper'])
        apps = {role: value['apps'][name] for role, name in (('controller', 'zeroOS.app'), ('viewer', 'ZER0.app'))}
        require(value['releaseID'] == anchor['release'] and value['runtimeInventorySha256'] == anchor['proof']
                and apps == anchor['appFiles'])
    except Exception:
        raise RetentionHold('retained-package-unproven') from None


def verify_newest_rollback(view, chain, jobs, known, budget):
    """The replaced version must be a complete recovery set before anything older leaves."""
    try:
        require(len(chain) >= 2 and chain[1].transaction in jobs)
        anchor = verify_record(view, jobs[chain[1].transaction]/'anchor.json')
        require(anchor['package'] == chain[1].target == chain[0].previous)
        releases = view.releases_folder()
        root, proof = releases/anchor['release'], releases/(anchor['release']+'.inventory.json')
        require(view.volume.identity_at(root) == anchor['root'] and view.volume.identity_at(proof) == anchor['inventory'])
        verify_materialized(view, root, anchor, proof, budget)
        pair_at_retained_slots(view, chain[1], chain[0], anchor, known, budget)
        verify_newest_checkpoint(view, chain[0].transaction, budget)
    except Exception:
        raise RetentionHold('latest-rollback-unverified') from None


def verify_newest_checkpoint(view, tx, budget):
    """Both sealed data and settings snapshots of this update, bound to its authenticated journal, read in full."""
    import tempfile
    from installer_retained_sets import _verify_checkpoint
    engine = view.engine
    journal, _, _ = engine.read_history_journal(tx)
    # As the retained-set inspector does: the scan spool never sits on a selected or installer-owned tree.
    scratch_parent = Path('/private/tmp')
    protected = (engine.root, engine.driver.data, engine.driver.config, view.applications)
    require(not any(tree == scratch_parent or tree in scratch_parent.parents for tree in protected))
    tick(budget)
    with tempfile.TemporaryDirectory(prefix='zeroos-retirement-inventory-', dir=scratch_parent) as scratch:
        _verify_checkpoint(engine.driver.checkpoint(engine.root, tx), journal['checkpoint'], journal['scope'],
                           Path(scratch), enrolled=True, check=lambda: tick(budget))
    tick(budget)


def listed_allocation(root, rows):
    total = 0
    for relative, row in rows.items():
        if row['type'] == 'file' and os.path.lexists(root/relative):
            total += (root/relative).lstat().st_blocks * 512
    return total


CHANGED = 'retirement-content-changed'


def _children(rows):
    children = {}
    for relative in rows:
        if relative != '.':
            children.setdefault(posixpath.dirname(relative) or '.', set()).add(posixpath.basename(relative))
    return children


def _signature(info, row):
    """Same object since the survey: a directory keeps its identity; a file or link also its size and times."""
    head = (info.st_dev, info.st_ino, info.st_mode, info.st_uid)
    return head if row['type'] == 'directory' else head + (info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def survey(view, root, identity, rows, budget):
    """Before any removal in a run, every surviving listed object must still be exactly the expected object:
    file contents by digest, link targets, type, mode, owner and volume. Unlisted entries are never read."""
    from installer_release_clone import checked_file
    if not os.path.lexists(root):
        return {}, 0
    require(view.volume.identity_at(root) == identity, CHANGED)
    children, seen, remaining = _children(rows), {}, 0
    top = os.open(root, DIRECTORY)
    device = os.fstat(top).st_dev

    def visit(fd, relative):
        nonlocal remaining
        tick(budget)
        for name in sorted(children.get(relative, ())):
            child = name if relative == '.' else relative+'/'+name
            row = rows[child]
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            try:
                object_bytes(info, row, device)
                if row['type'] == 'symlink':
                    require(os.readlink(name, dir_fd=fd) == row['target'], CHANGED)
                else:
                    opened = os.open(name, DIRECTORY if row['type'] == 'directory' else NOFOLLOW, dir_fd=fd)
                    try:
                        require(os.path.samestat(info, os.fstat(opened)), CHANGED)
                        if row['type'] == 'directory':
                            visit(opened, child)
                        else:
                            checked_file(opened, row, budget)
                            remaining += info.st_blocks * 512
                    finally:
                        os.close(opened)
            except RetentionHold as exc:
                raise RetentionHold(exc.reason if 'time-limit' in exc.reason else CHANGED) from None
            seen[child] = _signature(info, row)
    try:
        require(view.volume.identity(top) == identity, CHANGED)
        visit(top, '.')
    finally:
        os.close(top)
    return seen, remaining


def discard(view, root, identity, rows, seen, budget, point):
    """Descriptor-relative removal of exactly the surveyed listed objects; anything unlisted stays."""
    children = _children(rows)
    removed = kept = 0

    def visit(fd, relative):
        nonlocal removed, kept
        tick(budget)
        for name in sorted(children.get(relative, ())):
            tick(budget)
            child = name if relative == '.' else relative+'/'+name
            row = rows[child]
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            require(seen.get(child) == _signature(info, row), CHANGED)
            if row['type'] != 'directory':
                os.unlink(name, dir_fd=fd)
                removed += info.st_blocks * 512 if row['type'] == 'file' else 0
                point('object-removed')
                continue
            opened = os.open(name, DIRECTORY, dir_fd=fd)
            try:
                require(os.path.samestat(info, os.fstat(opened)), CHANGED)
                visit(opened, child)
                require(os.path.samestat(os.fstat(opened), os.stat(name, dir_fd=fd, follow_symlinks=False)), CHANGED)
            finally:
                os.close(opened)
            try:
                os.rmdir(name, dir_fd=fd)
            except OSError as exc:
                require(exc.errno in (errno.ENOTEMPTY, errno.EEXIST))
                kept += 1
        # Flush also on a retry or when opaque third-party entries keep this directory in place.
        os.fsync(fd)

    parent = os.open(root.parent, DIRECTORY)
    try:
        try:
            top = os.open(root.name, DIRECTORY, dir_fd=parent)
        except FileNotFoundError:
            os.fsync(parent)  # A prior rmdir can be visible before its parent was flushed.
            return 0, 0
        try:
            require(view.volume.identity(top) == identity, CHANGED)
            visit(top, '.')
            require(os.path.samestat(os.fstat(top), os.stat(root.name, dir_fd=parent, follow_symlinks=False)), CHANGED)
            try:
                os.rmdir(root.name, dir_fd=parent)
            except OSError as exc:
                require(exc.errno in (errno.ENOTEMPTY, errno.EEXIST))
                kept += 1
        finally:
            os.close(top)
        os.fsync(parent)
        return removed, kept
    finally:
        os.close(parent)


def retire(view, folder, anchor, state, budget, *, fault=None):
    """Remove one superseded generation's verified program bytes and retained apps; opaque files stay."""
    def point(name):
        if fault:
            fault(name)
    job_files(folder)
    require(anchor.get('softwareLifetime') == SOFTWARE_LIFETIME
            and verify_record(view, folder/'anchor.json') == anchor, 'software-lifetime-unverified')
    file = folder/RETIRED_RECORD
    body = verify_record(view, file) if os.path.lexists(file) else None
    if body is not None and body['phase'] == 'retired':
        return body
    apps = state['apps']
    require(set(apps) == set(RETIRED_APPS) and state['phase'] == 'complete')
    shell, proof = folder/'shell', folder/'inventory.json'
    rows = inventory_tree(pinned_rows(proof, anchor['proof']))
    if body is None or body['phase'] == 'intent':
        require(view.volume.identity_at(shell) == anchor['root'] and view.volume.identity_at(proof) == anchor['inventory'])
        verify_materialized(view, shell, anchor, proof, budget)
        located = {}
        for role, (path, identity) in sorted(apps.items()):
            origin, held = Path(path), folder/RETIRED_APPS[role]
            where = origin if view.volume.identity_at(origin) == identity else held
            require(view.volume.identity_at(where) == identity and (body is not None or where == origin))
            verify_app(view, role, where, identity, anchor, budget)
            located[role] = where
        if body is None:
            predicted = listed_allocation(shell, rows) + sum(
                listed_allocation(located[role], inventory_tree(anchor['appFiles'][role])) for role in apps)
            body = dict(schema=1, transaction=anchor['transaction'], phase='intent', package=anchor['package'],
                        apps=apps, root=anchor['root'], predictedBytes=predicted, resumedBytes=0, removedThisRun=0,
                        retiredBytes=0, keptEntries=0)
            record(view, file, body, new=True)
            point('retire-intent')
        for role, (path, identity) in sorted(apps.items()):
            origin, held = Path(path), folder/RETIRED_APPS[role]
            if view.volume.identity_at(origin) == identity:
                require(view.volume.identity_at(held) is None)
                _rename_excl(origin, held, view.volume, identity)
            else:
                _rename_excl(origin, held, view.volume, identity, moved=True)
            require(view.volume.identity_at(origin) is None and view.volume.identity_at(held) == identity)
            point('app-moved')
        body['phase'] = 'deleting'
        record(view, file, body)
        point('retire-moved')
    require(body['phase'] == 'deleting')
    trees = [(shell, anchor['root'], rows)] + [
        (folder/RETIRED_APPS[role], identity, inventory_tree(anchor['appFiles'][role]))
        for role, (_, identity) in sorted(apps.items())]
    # Every surviving object is proven to be the expected one before this run removes anything.
    surveyed = [survey(view, root, identity, listed, budget) for root, identity, listed in trees]
    remaining = sum(left for _, left in surveyed)
    resumed = body['predictedBytes'] - remaining  # removed by an interrupted earlier run of this retirement
    require(resumed >= 0, CHANGED)
    removed = kept = 0
    for (root, identity, listed), (seen, _) in zip(trees, surveyed):
        more, left = discard(view, root, identity, listed, seen, budget, point)
        removed, kept = removed + more, kept + left
    point('retire-deleted')
    remaining_shell = view.volume.identity_at(shell)
    require(remaining_shell is None or remaining_shell == anchor['root'], CHANGED)
    body.update(phase='retired', resumedBytes=resumed, removedThisRun=removed, retiredBytes=resumed+removed,
                keptEntries=kept, shellKept=remaining_shell is not None)
    record(view, file, body)
    point('retire-complete')
    return body


def referenced_by_unfinished(view, jobs, tx):
    for other, folder in jobs.items():
        if other != tx and os.path.lexists(folder/'state.json'):
            state = verify_record(view, folder/'state.json')
            if state['phase'] != 'complete' and tx in state['refs'].values():
                return True
    return False


def retire_superseded(view, chain, jobs, known, protected, budget, fault=None, verify_latest=None):
    """The cap: verified superseded software leaves once the newest set and its own kept package verify."""
    done, held, ready = [], [], []
    for plan in reversed(chain[2:]):  # oldest first
        folder = jobs.get(plan.transaction)
        if plan.target in protected or folder is None or plan.transaction not in known:
            continue
        anchor = verify_record(view, folder/'anchor.json')
        require(anchor['package'] == plan.target)
        if anchor.get('softwareLifetime') != SOFTWARE_LIFETIME:
            continue
        if os.path.lexists(folder/RETIRED_RECORD) and verify_record(view, folder/RETIRED_RECORD)['phase'] == 'retired':
            continue
        if not os.path.lexists(folder/'state.json') or verify_record(view, folder/'state.json')['phase'] != 'complete':
            continue  # the lossless archive settles first
        if not os.path.lexists(folder/PACKAGE_RECORD):
            held.append('retained-package-unproven')
            continue
        ready.append((plan, folder))
    if not ready:
        return done, held
    try:
        if verify_latest is None:
            verify_newest_rollback(view, chain, jobs, known, budget)
        else:
            verify_latest()
    except RetentionHold as exc:
        return done, held + [exc.reason]
    for plan, folder in ready:
        if len(done) >= MAX_RETIRED or not budget.left():
            held.append('retirement-deferred')
            break
        try:
            anchor = verify_record(view, folder/'anchor.json')
            require(anchor['package'] == plan.target and RELEASE.fullmatch(anchor['release']))
            require(not referenced_by_unfinished(view, jobs, plan.transaction), 'retirement-source-in-use')
            verify_kept_package(view, folder, anchor, plan)
            body = retire(view, folder, anchor, verify_record(view, folder/'state.json'), budget, fault=fault)
            done.append({'release': anchor['release'], 'predictedBytes': body['predictedBytes'],
                         'retiredBytes': body['retiredBytes'], 'removedThisRun': body['removedThisRun'],
                         'keptEntries': body['keptEntries'], 'shellKept': body['shellKept']})
        except (RetentionHold, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
            held.append(hold_reason(exc, 'retirement-unverified'))
    return done, held


def after_commit(view, *, budget=None, fault=None, completed=None):
    from installer_maintenance_engine import assert_no_cutover_marker
    from installer_retention import Budget, _free, _lineage, initialize_register, read_register
    budget = budget or Budget()
    with view.engine.driver.require_custody():
        assert_no_cutover_marker(view.engine.root,view.engine.data)
        view.engine.assert_normal_start_allowed()
        chain, failed = _lineage(view.engine)
        register = read_register(view)
        if register is None:
            if os.path.lexists(view.retention) and os.listdir(view.retention):
                raise RetentionHold('retention-register-unset')
            register = initialize_register(view)
        jobs = anchors(view)
        remember(view,chain,jobs)
        notes = []
        try:
            remember_package(view,chain,jobs)
        except (RetentionHold, OSError, ValueError, KeyError, TypeError) as exc:
            notes.append(hold_reason(exc, 'retained-package-unrecorded'))
        protected = set(register['pinned']) | set(register['holds']) | failed | {chain[0].target,chain[0].previous}
        known = {tx:[verify_record(view,folder/'anchor.json')['release']] for tx,folder in jobs.items()
                 if os.path.lexists(folder/'anchor.json')}
        sources = canonical_sources(view,jobs,budget)
        # Continuously changing or unverifiable generations must not monopolize the bounded
        # check. The authenticated cursor advances before work, including on time-limit or crash.
        order = list(reversed(range(2,len(chain))))
        current_job = jobs[chain[0].transaction]
        for entry in chain:
            previous_job = jobs.get(entry.transaction)
            if previous_job is None or not os.path.lexists(previous_job/'sweep.json'):
                continue
            cursor = verify_record(view,previous_job/'sweep.json')['after']
            require(TX.fullmatch(cursor))
            offset = next((i+1 for i,idx in enumerate(order) if chain[idx].transaction == cursor),0)
            order = order[offset:]+order[:offset]
            break
        deferred = []
        total_shared = archived = attempts = 0
        before = _free(view.retention)
        for idx in order:
            if not budget.left() or attempts >= 8 or archived >= 2:
                break
            plan = chain[idx]
            if plan.target in protected or plan.transaction not in known:
                continue
            folder = jobs[plan.transaction]
            if os.path.lexists(folder/'state.json') and verify_record(view,folder/'state.json')['phase'] == 'complete':
                continue
            anchor = verify_record(view,folder/'anchor.json')
            require(anchor['package'] == plan.target and RELEASE.fullmatch(anchor['release']))
            sweep = current_job/'sweep.json'
            record(view,sweep,dict(schema=1,transaction=chain[0].transaction,after=plan.transaction),
                   new=not os.path.lexists(sweep))
            attempts += 1
            try:
                apps = pair_at_retained_slots(view,plan,chain[idx-1],anchor,known,budget)
                state = archive(view,folder,anchor,apps,jobs,sources,budget,fault=fault)
                archived += 1
                total_shared += state['sharedBytes']
                for name in TREES:
                    if state['refs'][name] is None:
                        sources.setdefault((name,state['programs'][name]),plan.transaction)
            except (RetentionHold, OSError, ValueError, KeyError, TypeError) as exc:
                deferred.append(hold_reason(exc, 'generation-unverified'))
        # Both maintenance policies need the same immediate recovery set. Verify it at most once
        # under this handoff's custody; a refusal also applies to both policies.
        latest_state = None
        def verify_latest():
            nonlocal latest_state
            tick(budget)
            if latest_state is None:
                latest_state = False
                verify_newest_rollback(view, chain, jobs, known, budget)
                latest_state = True
            require(latest_state, 'latest-rollback-unverified')

        retired, held = retire_superseded(view,chain,jobs,known,protected,budget,fault,verify_latest)
        snapshots = {}
        if completed is not None:
            from installer_checkpoint_expiry import after_verified_update
            snapshots = after_verified_update(view, completed, verify_latest=verify_latest, budget=budget, fault=fault)
        deferred = notes + deferred + sorted(set(held))
        return {'archived':archived,'sharedLogicalBytes':total_shared,'retired':len(retired),
                'retiredReleases':[item['release'] for item in retired],
                'retiredShellsKept':sum(item['shellKept'] for item in retired),
                'retiredPredictedBytes':sum(item['predictedBytes'] for item in retired),
                'retiredBytes':sum(item['retiredBytes'] for item in retired),
                'retiredRemovedThisRun':sum(item['removedThisRun'] for item in retired),'retirementHeld':len(held),
                'observedFreeChange':_free(view.retention)-before,'deferred':deferred,
                **({'checkpointRetention':snapshots} if snapshots else {})}


def post_success(engine,key,volume,enrollment,applications,home,result):
    """Only an already successful signed enrolled update can enter housekeeping. No outcome is rewritten."""
    from installer_retention import EnrolledHistory, _record_hold, _summary
    view = None
    try:
        if (not isinstance(result,dict) or result.get('state') != 'committed' or result.get('reason') != 'handoff'
                or result.get('stamped') is not True or result.get('transaction') != engine.driver.tx or volume is None):
            return {'hold':'update-not-committed'}
        view = EnrolledHistory(engine,key,volume,enrollment,applications,home)
        summary = after_commit(view, completed=result)
        _summary(view,dict(schema=1,phase='complete',retirement='0'*32,items=[],current=engine.driver.tx,**summary))
        return summary
    except Exception as exc:
        reason = hold_reason(exc, 'archive-verification-failed')
        if view is not None:
            _record_hold(view,reason)
        return {'hold':reason}
