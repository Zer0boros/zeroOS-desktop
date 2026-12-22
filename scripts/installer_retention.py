"""Default retirement of obsolete payloads from the signed installer's enrolled update history.

Only the signed issuer calls the writer, under the complete installation lock set, after its own
authenticated committed handoff with zeroOS OFF. Eligibility comes only from MAC-authenticated
enrolled journals, scopes and app publication records. Payloads are located by durable volume
identity at their recorded destination, never by a name pattern. Checkpoint snapshots, receipts,
journals, stamps, legacy material and anything unproven stay in place. A failure here never
changes the committed update; see docs/architecture-gates/2026-11-29-installer-default-retention.md.
"""
from dataclasses import dataclass
import hmac
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import time

import installer_transaction as publication
from installer_maintenance_engine import (APPS_ONLY_FORWARD, FORWARD, TERMINAL, TX, CutoverRefusal, assert_no_cutover_marker,
                                         canonical, checked_sha, private_directory, read_object)

from installer_retention_custody import (RetentionHold, check_name, check_parent, held_leaf, hold_reason, identity, move as _rename_excl,
                                         open_parent, sync_parent, write_bytes)

RETAINED = ('retain-controller', 'retain-viewer', 'retain-zvid')
# 205 lead decision A2: a superseded content-addressed AI runtime folder ``runtimes/mlx/<digest>``.
AI_RUNTIME = 'retire-ai-runtime'
DIGEST = re.compile(r'[0-9a-f]{64}\Z')
PUBLISHED = ('publish-runtime', 'publish-inventory')
# A retained object is installer-authored only when the previous enrolled update published that same object.
AUTHOR = {'retain-controller': 'publish-controller', 'retain-viewer': 'publish-viewer', 'retain-zvid': 'publish-zvid'}
MAX_ITEMS = 32
TIME_BUDGET = 240.0
CODESIGN_SECONDS = 120
# A retiring runtime may hold only its own launcher lock; raw launch logs and helpers have other owners.
RUNTIME_RECORDS = frozenset({'launcher.lock'})
RELEASE = re.compile(r'[A-Za-z0-9_-]{1,80}\Z')
RECORD = re.compile(r'([0-9a-f]{32})\.json\Z')
SCRATCH = re.compile(r'(?:[0-9a-f]{32}\.json|register\.json|last\.json)\.tmp-[0-9a-f]{32}\Z')
IGNORED = frozenset({'.DS_Store'})
PHASES = ('planned', 'quarantined', 'complete')
ITEM_STATES = ('planned', 'quarantined', 'retired', 'kept')
class Budget:
    """Bound verification and move work while every installation lock is still held."""

    def __init__(self, seconds=TIME_BUDGET):
        self.deadline = time.monotonic() + seconds

    def left(self):
        return time.monotonic() < self.deadline


def _place(path, value):
    write_bytes(path, canonical(value))


def replace_record(path, value):
    write_bytes(path, canonical(value), replace=True)


@dataclass(frozen=True)
class Item:
    transaction: str
    step: str
    path: str
    identity: tuple
    kind: str
    bytes: int


@dataclass(frozen=True)
class Review:
    hold: str = None
    current: str = None
    items: tuple = ()
    kept: tuple = ()
    releases: tuple = ()

    @property
    def predicted_bytes(self):
        return sum(item.bytes for item in self.items)


REGISTER_FIELDS = {'schema', 'version', 'enrollment', 'initializedBy', 'pinned', 'holds'}


def _register_mac(view, body):
    return hmac.new(view.mac_key, b'zeroos-installer-retention-register-v1\0' + canonical(body), 'sha256').hexdigest()


def read_register(view):
    """The issuer-owned hold register, or None before initialization. Anything unverifiable holds retirement."""
    path = view.retention/'register.json'
    if not os.path.lexists(view.retention) or not os.path.lexists(path):
        return None
    try:
        private_directory(view.retention)
        info = path.lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o600):
            raise ValueError()
        value = read_object(path)
        body = value['body']
        if (set(value) != {'body', 'mac'} or not isinstance(value['mac'], str)
                or not hmac.compare_digest(value['mac'], _register_mac(view, body))
                or set(body) != REGISTER_FIELDS or body['schema'] != 1 or type(body['version']) is not int
                or body['version'] < 1 or body['enrollment'] != view.enrollment or not TX.fullmatch(body['initializedBy'])
                or any(not isinstance(body[name], list) or len(body[name]) > 4096 for name in ('pinned', 'holds'))):
            raise ValueError()
        for name in ('pinned', 'holds'):
            if body[name] != sorted({checked_sha(value) for value in body[name]}):
                raise ValueError()
        return body
    except (OSError, ValueError, TypeError, KeyError, CutoverRefusal):
        raise RetentionHold('retention-register-unverified') from None


def _write_register(view, body):
    path = view.retention/'register.json'
    value = {'body': body, 'mac': _register_mac(view, body)}
    (replace_record if os.path.lexists(path) else _place)(path, value)


def _known_packages(view):
    """Every package digest the authenticated enrolled history and enrollment seal name, for a conservative pin."""
    from installer_enrollment import read_enrollment
    from installer_maintenance_engine import digest
    engine = view.engine
    body, _ = read_enrollment(engine.root, view.key, view.volume)
    if digest(canonical(body)) != view.enrollment:
        raise RetentionHold('enrollment-changed')
    packages = {checked_sha(body['installed'])}
    for path in engine.history.iterdir():
        if not TX.fullmatch(path.stem):
            continue
        if path.suffix == '.scope' and not engine._path(path.stem).exists():
            row = _scope(engine, path.stem)
            packages.update(checked_sha(pin[0]) for pin in row['packages'])
        elif path.suffix == '.json':
            row, plan, _ = engine.read_history_journal(path.stem)
            if plan.action in ('place-apps', 'update-apps-absent') and row['events'] == ['approved','aborted']:
                continue
            packages.update((plan.previous, plan.target))
    return packages


def initialize_register(view):
    """Signed-issuer initialization at its first housekeeping run: pin every set that already existed.

    No Owner-PASS or manual hold is inferred, and a missing historical list is never treated as empty: all
    packages named by the enrollment seal or any authenticated journal or scope stay pinned. Only software that
    the current update just installed, and later generations, can ever become eligible.
    """
    engine = view.engine
    if not os.path.lexists(view.retention):
        view.retention.mkdir(mode=0o700)
    private_directory(view.retention)
    if os.path.lexists(view.retention/'register.json'):
        raise RetentionHold('retention-register-exists')
    pinned = _known_packages(view) - {engine.driver.new_hash}
    body = {'schema': 1, 'version': 1, 'enrollment': view.enrollment, 'initializedBy': engine.driver.tx,
            'pinned': sorted(pinned), 'holds': []}
    _write_register(view, body)
    return body


def add_holds(view, packages):
    """Additive manual holds through the issuer's own key. Nothing here can release a pin or a hold."""
    with view.engine.driver.require_custody():
        body = read_register(view)
        if body is None:
            raise RetentionHold('retention-register-unset')
        holds = sorted(set(body['holds']) | {checked_sha(value) for value in packages})
        if holds != body['holds']:
            body = {**body, 'version': body['version'] + 1, 'holds': holds}
            _write_register(view, body)
        return body


class EnrolledHistory:
    """Production view of an enrolled installation: real Applications/support layout and signed verifiers."""

    def __init__(self, engine, key, volume, enrollment, applications, home):
        from installer_enrolled_cutover import derived_key
        self.engine, self.key, self.volume, self.enrollment = engine, key, volume, enrollment
        self.applications, self.home = Path(applications), Path(home)
        self.root = engine.root
        self.retention = self.root/'retention'
        self.mac_key = derived_key(key, volume, engine.root, enrollment, 'retention')

    def releases_folder(self):
        import native_installation as installer
        return self.home/installer.SUPPORT/'releases'

    def moves(self, tx, release, selected):
        import uuid
        import installer_apply
        import native_installation as installer
        slots = installer.targets(self.applications, self.home, release)
        staged = installer.staging_slots(self.home/installer.SUPPORT, self.applications, release, str(uuid.UUID(hex=tx)))
        slots['zvid'] = self.applications/installer.ZVID_APP
        staged['zvid'] = staged['controller'].parent/installer.ZVID_APP
        publish_zvid, prior_zvid = selected['zvid']
        return tuple(installer_apply._moves(slots, staged, slots, publish_zvid=publish_zvid,
                                            retain_zvid=prior_zvid is not None))

    def verify_package(self, path, digest, helper):
        """The full check an update applies to the previous package it is given, runtime included."""
        import installer_apply
        return installer_apply._open_package((Path(path), digest, helper))

    def verify(self, step, path):
        """Signed content check without the old package: sealed bundle, or runtime against its own inventory."""
        import native_installation as installer
        if step in RETAINED:
            subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--deep', str(path)], check=True,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=CODESIGN_SECONDS)
        elif step == 'publish-runtime':
            installer.immutable_runtime(path, Path(str(path)+'.inventory.json'), parallel_files=True)
        elif step == AI_RUNTIME:
            # The caller already matched the authenticated file ID; only the content-addressed place is accepted.
            if Path(path).parent != self.home/installer.SUPPORT/'runtimes'/'mlx' or not DIGEST.fullmatch(Path(path).name):
                raise ValueError('Unsupported retention step.')
        elif step != 'publish-inventory':
            raise ValueError('Unsupported retention step.')


def _tree(path, kind):
    """Allocated bytes of one owned, single-volume tree with no hard-linked file or mount point."""
    top = os.lstat(path)
    if (top.st_uid != os.getuid() or kind == 'directory' and not stat.S_ISDIR(top.st_mode)
            or kind == 'file' and not (stat.S_ISREG(top.st_mode) and top.st_nlink == 1)):
        raise ValueError('A retirement candidate has an unexpected type.')
    seen = {(top.st_dev, top.st_ino)}
    total = top.st_blocks*512
    if kind == 'file':
        return total
    for parent, directories, files, fd in os.fwalk(path, follow_symlinks=False):
        for name in (*directories, *files):
            item = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if (item.st_dev != top.st_dev or item.st_uid != os.getuid()
                    or stat.S_ISREG(item.st_mode) and item.st_nlink != 1):
                raise ValueError('A retirement candidate crosses ownership, volume or link boundaries.')
            if (item.st_dev, item.st_ino) not in seen:
                seen.add((item.st_dev, item.st_ino))
                total += item.st_blocks*512
    return total


def _scope(engine, tx):
    from installer_production_issuer import _verified_scope
    row = _verified_scope(read_object(engine.history/(tx+'.scope')), tx, engine.scope_key, allow_missing_apps=True,
                          allow_apps_only=True)
    packages, selected = row['packages'], row['selected']
    # D10 N1: apps-only rows name the data folder by identity token; legacy rows keep the path check.
    same_data = (selected['dataIdentity'] == engine.volume.identity_at(engine.data) if row['schema'] == 4
                 else selected['data'] == str(engine.data))
    if (not isinstance(packages, list) or len(packages) != 2
            or not same_data or selected['config'] != str(engine.driver.config)
            or not isinstance(selected['zvid'], list) or len(selected['zvid']) != 2):
        raise RetentionHold('selection-changed')
    return row


def _bound_selection(row):
    """The selection a publication binds: InstalledDriver anchors only {data, config, zvid}, also for v4 rows."""
    selected = row['selected']
    return {key: selected[key] for key in ('data', 'config', 'zvid')} if row['schema'] == 4 else selected


def _publication(view, tx, row, known):
    """Rebuild the exact authenticated move plan: one release ID must reproduce the MAC-bound binding."""
    engine = view.engine
    if row['schema'] == 3:
        from installer_missing_apps_history import read_placement_retention
        from installer_update_scope import read_enrolled_scope
        scope = read_enrolled_scope(engine.history, tx, engine.scope_key, allow_missing_apps=True)
        return read_placement_retention(engine, scope, view.key, view.volume, view.enrollment)
    records = publication.EnrolledReceipts(engine.root, tx, view.key, view.enrollment, view.volume)
    selected = _bound_selection(row)
    anchors = [row['packages'][0], row['packages'][1], os.getuid(), tx, selected]
    names = set(known.get(tx, ()))
    folder = view.releases_folder()
    with os.scandir(folder) as entries:
        for entry in entries:
            if RELEASE.fullmatch(entry.name) and entry.is_dir(follow_symlinks=False):
                names.add(entry.name)
    body, matches = None, []
    for name in sorted(names):
        moves = view.moves(tx, name, selected)
        if body is None:
            body = records.publication(moves).read(records.publication_path)
        if body['steps'] == [move.step for move in moves] and body['binding'] == publication._bound(moves, anchors):
            matches.append((name, moves))
    if body is None or len(matches) != 1 or body['state'] != 'committed':
        raise RetentionHold('publication-unmatched')
    name, moves = matches[0]
    return name, dict(zip((move.step for move in moves), zip(moves, body['identities'])))


def _latest_app_publication(view, generation, successor, original):
    """Select the last authenticated placement in this exact generation's bounded receipt namespace."""
    import uuid
    from installer_finder import MAX_ATTEMPTS, receipt_for
    from installer_missing_apps_history import read_terminal_placement
    from installer_update_scope import read_enrolled_scope

    engine = view.engine
    source = _scope(engine, generation.transaction)
    pins = source['packages'][0]
    if successor.action not in ('update', 'update-apps') or generation.target != successor.previous:
        raise RetentionHold('publication-unmatched')
    selected_ids = None
    package = (None, *pins)
    published = original
    gap = False
    for ordinal in range(MAX_ATTEMPTS):
        tx = uuid.UUID(receipt_for(package, package, ordinal)[:-5]).hex
        scoped = os.path.lexists(engine.history/(tx+'.scope'))
        journalled = os.path.lexists(engine._path(tx))
        if not (scoped or journalled):
            gap = True
            continue
        if gap or not (scoped and journalled):
            raise RetentionHold('placement-unverified')
        scope = read_enrolled_scope(engine.history, tx, engine.scope_key, allow_missing_apps=True)
        if scope.action != 'place-apps' or scope.incoming_pins != tuple(pins) or scope.prior_pins != tuple(pins):
            raise RetentionHold('placement-unverified')
        row, _, publication = read_terminal_placement(engine, scope, view.key, view.volume, view.enrollment)
        if publication is None:
            continue  # The reader proves the exact no-effects abort.
        if selected_ids is None:
            birth, born_plan, _ = engine.read_history_journal(generation.transaction)
            later, retaining_plan, following = engine.read_history_journal(successor.transaction)
            selected_ids = birth['scope']
            if (born_plan != generation or retaining_plan != successor or selected_ids != later['scope']
                    or following['packages'][1] != pins or _bound_selection(source) != _bound_selection(following)):
                raise RetentionHold('placement-selection-changed')
        if row['scope'] != selected_ids:
            raise RetentionHold('placement-selection-changed')
        if row['warnings'] or set(publication['steps']) != {'publish-controller', 'publish-viewer'}:
            raise RetentionHold('placement-unverified')
        published = dict(zip(publication['steps'], publication['identities']))
    return published


def _lineage(engine):
    """Authenticated committed chain, newest first, plus packages protected by non-committed outcomes."""
    by_target, previous, protected, current = {}, set(), set(), engine.driver.tx
    placements = {}
    for path in engine.history.iterdir():
        if path.suffix != '.json' or not TX.fullmatch(path.stem):
            continue
        record, plan, _ = engine.read_history_journal(path.stem)
        state = record['events'][-1]
        if state not in TERMINAL:
            raise RetentionHold('unfinished-update')
        if state != 'committed':
            if plan.action in ('place-apps', 'update-apps-absent') and record['events'] == ['approved','aborted']:
                continue
            protected.update((plan.previous, plan.target))
            continue
        grammar = APPS_ONLY_FORWARD if plan.action == 'update-apps' else FORWARD
        if plan.action not in ('update', 'update-apps', 'place-apps', 'update-apps-absent') or record['events'] != list(grammar):
            raise RetentionHold('unverified-update')
        if record['reason'] != 'handoff' or record['warnings']:
            raise RetentionHold('committed-recovery-required')
        if plan.action == 'place-apps':
            placements[plan.transaction] = plan
            continue
        if plan.target in by_target or plan.previous in previous:
            raise RetentionHold('ambiguous-history')
        by_target[plan.target] = (plan, record)
        previous.add(plan.previous)
    head = [entry for entry in by_target.values() if entry[0].transaction == current]
    if any(plan.previous != plan.target or plan.target not in previous | set(by_target)
           for plan in placements.values()):
        raise RetentionHold('disconnected-history')
    if current in placements and placements[current].target in by_target:
        head = [by_target[placements[current].target]]
    if len(head) != 1 or head[0][0].target in previous or head[0][0].target != engine.driver.new_hash:
        raise RetentionHold('active-update-unconfirmed')
    if not engine._has_stamp(head[0][1], head[0][0]):
        raise RetentionHold('current-handoff-unconfirmed')
    if engine._directory_scope() != head[0][1]['scope']:
        # The live data, settings and release folders must be the ones the committed journal authenticated.
        raise RetentionHold('selection-changed')
    chain, seen, entry = [], set(), head[0]
    while entry is not None:
        if entry[0].transaction in seen:
            raise RetentionHold('ambiguous-history')
        seen.add(entry[0].transaction)
        chain.append(entry[0])
        entry = by_target.get(entry[0].previous)
    if len(chain) != len(by_target):
        raise RetentionHold('disconnected-history')
    return chain, protected


def _operational_records(path):
    """True when a runtime holds anything beyond its launcher lock: those records belong to other owners."""
    runtime = Path(path)/'.zeroos-runtime'
    if not os.path.lexists(runtime):
        return False
    if not stat.S_ISDIR(os.lstat(runtime).st_mode):
        return True
    return any(name not in RUNTIME_RECORDS for name in os.listdir(runtime))


def _locate(view, step, path, identity, kind):
    found = view.volume.identity_at(path)
    if found is None:
        return None
    if list(found) != list(identity):
        raise ValueError('replaced')
    if step == 'publish-runtime' and _operational_records(path):
        raise ValueError('operational')
    view.verify(step, path)
    return _tree(path, kind)


REASONS = {'replaced': 'replaced or renamed', 'operational': 'operational records present'}


def review_history(view, pinned, holds=frozenset(), known=None, budget=None):
    """Read-only plan. Returns item paths only to the writer in this module; callers receive counts and IDs."""
    engine = view.engine
    known = known or {}
    budget = budget or Budget()
    try:
        assert_no_cutover_marker(engine.root, engine.data)
        engine.assert_normal_start_allowed()
        chain, outcomes = _lineage(engine)
    except RetentionHold as hold:
        return Review(hold=hold.reason)
    except (OSError, ValueError, TypeError, KeyError, CutoverRefusal):
        return Review(hold='unverified-history')
    reasons = {package: 'pinned when cleanup began' for package in pinned}
    reasons.update({package: 'kept for a rolled-back or aborted update' for package in outcomes})
    reasons.update({package: 'held package' for package in holds})
    items, kept, releases, published = [], [(chain[0].transaction, '*', 'current update')], [], {}
    for plan in chain[1:]:
        tx = plan.transaction
        try:
            name, slots = _publication(view, tx, _scope(engine, tx), known)
        except RetentionHold as hold:
            kept.append((tx, '*', hold.reason))
            continue
        except (OSError, ValueError, TypeError, KeyError, CutoverRefusal):
            kept.append((tx, '*', 'publication-unverified'))
            continue
        published[tx] = slots
        releases.append((tx, name))
    for index, plan in enumerate(chain):
        tx = plan.transaction
        slots = published.get(tx)
        if index == 0 or slots is None:
            continue
        author = {}
        if plan.action in ('update', 'update-apps') and index + 1 < len(chain) and chain[index+1].transaction in published:
            predecessor = chain[index+1]
            original = {step: identity for step, (_, identity) in published[predecessor.transaction].items()}
            try:
                author = _latest_app_publication(view, predecessor, plan, original)
            except (OSError, ValueError, TypeError, KeyError, RetentionHold):
                pass  # Each retained role below remains ineligible without its authenticated publisher.
        for step in (*RETAINED, *PUBLISHED):
            if step not in slots:
                continue
            move, identity = slots[step]
            if step == 'publish-inventory' and not any(item.transaction == tx and item.step == 'publish-runtime'
                                                       for item in items):
                # The runtime check reads this inventory: retire it only together with, and after, its runtime.
                if view.volume.identity_at(slots['publish-runtime'][0].destination) is not None:
                    kept.append((tx, step, 'kept with its runtime'))
                    continue
            if step in RETAINED:
                reason = reasons.get(plan.previous)
                origin = author.get(AUTHOR[step])
                if reason is None and (origin is None or list(origin) != list(identity)):
                    reason = 'not published by an earlier enrolled update'
            else:
                reason = 'previous release kept for manual recovery' if index == 1 else reasons.get(plan.target)
            if reason is not None:
                kept.append((tx, step, reason))
                continue
            if len(items) >= MAX_ITEMS or not budget.left():
                kept.append((tx, step, 'deferred to the next update'))
                continue
            kind = 'file' if step == 'publish-inventory' else 'directory'
            try:
                if view.volume.identity_at(move.source) == identity:
                    kept.append((tx, step, 'in use at its live location'))
                    continue
                size = _locate(view, step, move.destination, identity, kind)
            except (OSError, ValueError, TypeError, subprocess.SubprocessError, RuntimeError) as error:
                kept.append((tx, step, REASONS.get(str(error), 'unverified content')))
                continue
            if size is None:
                kept.append((tx, step, 'absent at its recorded location'))
                continue
            items.append(Item(tx, step, str(move.destination), tuple(identity), kind, size))
    if chain[0].action == 'update-apps':
        # Review F3: a failed attempt's packages do not keep AI runtimes; pinned and held ones do.
        runtime_reasons = {package: 'pinned or held' for package in (*pinned, *holds)}
        runtime_items, runtime_kept = _ai_runtime_items(view, chain, runtime_reasons, len(items), budget)
        items.extend(runtime_items)
        kept.extend(runtime_kept)
    kept.append(('*', 'checkpoints', 'data and settings snapshots are owner-data copies outside default retention'))
    kept.append(('*', 'legacy', 'pre-enrollment installs, receipts and releases are outside default retention'))
    return Review(current=chain[0].transaction, items=tuple(items), kept=tuple(kept), releases=tuple(releases))


def _ai_runtime_items(view, chain, reasons, count, budget):
    """Lead decision A2: retire a superseded AI runtime folder only after the next successful Update.

    Every digest the current Update names (its target and the previous release), every digest an
    attempt without a terminal journal names, every digest a failed attempt newer than the current
    Update names (it started from the current release), and every digest of a pinned or held package
    stays. The target of an aborted or rolled-back attempt older than the current Update is superseded
    like an earlier committed generation (review F3). Only a folder that an authenticated v4 scope
    placed, found at ``runtimes/mlx/<digest>`` by its recorded file IDs, can be a candidate; no directory
    listing supplies one.
    """
    from installer_production_issuer import _verified_scope
    engine = view.engine
    committed = {plan.transaction for plan in chain}
    keep, candidates = set(), {}
    try:
        for path in engine.history.iterdir():
            if path.suffix != '.scope' or not TX.fullmatch(path.stem):
                continue
            row = _verified_scope(read_object(path), path.stem, engine.scope_key, allow_missing_apps=True,
                                  allow_apps_only=True)
            if row['schema'] != 4:
                continue
            _scope(engine, path.stem)
            sides = (row['runtime']['prior'], row['runtime']['target'])
            if path.stem == chain[0].transaction:
                keep.update(side['installedDigest'] for side in sides)
                continue
            if path.stem not in committed:
                try:
                    record, plan, _ = engine.read_history_journal(path.stem)
                    state = record['events'][-1]
                except FileNotFoundError:
                    state = plan = None
                # A failed attempt from an earlier release is older than the current Update: its
                # target is superseded. Anything unsettled, committed outside the chain or newer stays.
                if (state not in TERMINAL or state == 'committed' or plan.action != 'update-apps'
                        or plan.previous == chain[0].target):
                    keep.update(side['installedDigest'] for side in sides)
                    continue
                sides = (row['runtime']['target'],)
            for side in sides:
                if side['manifestSHA256'] in reasons:
                    keep.add(side['installedDigest'])
                candidates.setdefault(side['installedDigest'], []).append((path.stem, side))
    except (OSError, ValueError, TypeError, KeyError, RetentionHold, CutoverRefusal):
        return [], [('*', AI_RUNTIME, 'runtime history unverified')]
    import native_installation as installer
    parent = view.home/installer.SUPPORT/'runtimes'/'mlx'
    items, kept = [], []
    for digest, sources in sorted(candidates.items()):
        tx = sources[0][0]
        if digest in keep:
            continue
        places = {(side['volumeUUID'], side['parentFileID'], side['digestFileID']) for _, side in sources}
        if len(places) != 1 or not DIGEST.fullmatch(digest):
            kept.append((tx, AI_RUNTIME, 'conflicting runtime placements'))
            continue
        volume_uuid, parent_id, child_id = places.pop()
        if count + len(items) >= MAX_ITEMS or not budget.left():
            kept.append((tx, AI_RUNTIME, 'deferred to the next update'))
            continue
        try:
            if view.volume.identity_at(parent) != [volume_uuid, parent_id]:
                raise ValueError('replaced')
            size = _locate(view, AI_RUNTIME, parent/digest, [volume_uuid, child_id], 'directory')
        except (OSError, ValueError, TypeError, subprocess.SubprocessError, RuntimeError) as error:
            kept.append((tx, AI_RUNTIME, REASONS.get(str(error), 'unverified content')))
            continue
        if size is None:
            kept.append((tx, AI_RUNTIME, 'absent at its recorded location'))
            continue
        items.append(Item(tx, AI_RUNTIME, str(parent/digest), (volume_uuid, child_id), 'directory', size))
    return items, kept


# ---------------------------------------------------------------------------------------------- writer

def _mac(view, body):
    return hmac.new(view.mac_key, b'zeroos-installer-retention-v1\0' + canonical(body), 'sha256').hexdigest()


def _save(view, path, body, *, new=False):
    value = {'body': body, 'mac': _mac(view, body)}
    (_place if new else replace_record)(path, value)


def _load(view, path):
    value = read_object(path)
    if (set(value) != {'body', 'mac'} or not isinstance(value['mac'], str)
            or not hmac.compare_digest(value['mac'], _mac(view, value['body']))):
        raise RetentionHold('retention-record-unverified')
    body = value['body']
    if (not isinstance(body, dict) or body.get('schema') != 1 or body.get('phase') not in PHASES
            or RECORD.fullmatch(body.get('retirement', '') + '.json') is None
            or not all(item.get('state') in ITEM_STATES for item in body.get('items', ()))):
        raise RetentionHold('retention-record-unverified')
    return body


def _sync(path):
    with open_parent(path) as fd:
        sync_parent(fd)


def _remove(parent_fd, name, device, *, held=None):
    """Descriptor-relative removal that never follows a link or crosses a volume."""
    item = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    if held is not None:
        check_name(parent_fd, name, held)
    if item.st_dev != device:
        raise ValueError('A retiring tree crosses a volume.')
    if not stat.S_ISDIR(item.st_mode):
        os.unlink(name, dir_fd=parent_fd)
        if held is not None and os.fstat(held).st_nlink != 0:
            raise RetentionHold('retention-delete-unverified')
        return
    fd = os.dup(held) if held is not None else os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
    try:
        if not os.path.samestat(os.fstat(fd), item):
            raise ValueError('A retiring folder changed.')
        if item.st_uid == os.getuid() and not item.st_mode & stat.S_IWUSR:
            # A read-only installed tree (AI runtime) needs owner write access to remove its members.
            os.fchmod(fd, stat.S_IMODE(item.st_mode) | stat.S_IWUSR)
        for child in os.listdir(fd):
            _remove(fd, child, device)
        check_name(parent_fd, name, fd)
    finally:
        os.close(fd)
    os.rmdir(name, dir_fd=parent_fd)


def _free(path):
    info = os.statvfs(path)
    return info.f_bavail*info.f_frsize


def _records(view, *, clean=False):
    """Retirement records. The issuer's own interrupted scratch files are tolerated (and removed by the writer)."""
    if not os.path.lexists(view.retention):
        return []
    private_directory(view.retention)
    found = []
    with open_parent(view.retention) as parent:
        for entry in sorted(os.listdir(parent)):
            match = RECORD.fullmatch(entry)
            if match:
                found.append((match.group(1), view.retention/entry))
            elif SCRATCH.fullmatch(entry):
                with held_leaf(parent, entry) as scratch:
                    info = os.fstat(scratch)
                    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
                        raise RetentionHold('retention-namespace-unrecognized')
                    if clean:
                        check_parent(view.retention, parent)
                        check_name(parent, entry, scratch)
                        os.unlink(entry, dir_fd=parent)
                        if os.fstat(scratch).st_nlink != 0:
                            raise RetentionHold('retention-delete-unverified')
                        sync_parent(parent)
            elif entry not in IGNORED and entry not in ('register.json', 'quarantine', 'last.json'):
                raise RetentionHold('retention-namespace-unrecognized')
        check_parent(view.retention, parent)
    return found


def _quarantine(view, retirement, *, create=False):
    base = view.retention/'quarantine'
    folder = base/retirement
    if create:
        with open_parent(view.retention) as parent:
            check_parent(view.retention, parent)
            try:
                os.mkdir(base.name, mode=0o700, dir_fd=parent)
            except FileExistsError:
                pass
            sync_parent(parent)
            with open_parent(base) as quarantine:
                check_name(parent, base.name, quarantine)
                os.mkdir(retirement, mode=0o700, dir_fd=quarantine)
                sync_parent(quarantine)
                check_parent(base, quarantine)
    private_directory(base)
    private_directory(folder)
    return folder


def _advance(view, path, body, fault, frontier):
    _save(view, path, body)
    if fault is not None:
        fault(frontier)


def _restore_read_only(origin, expected, volume):
    """Review F2: a kept AI runtime folder left owner-writable by a crash before its custody move
    is made read-only (0o555) again. Best effort; it never widens access."""
    try:
        fd = os.open(origin, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        return
    try:
        info = os.fstat(fd)
        if (info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o755
                and identity(volume, fd) == list(expected)):
            os.fchmod(fd, 0o555)
    except (OSError, ValueError, RetentionHold):
        pass
    finally:
        os.close(fd)


def _drive(view, path, body, fault, budget):
    """Carry one recorded retirement from its durable phase to completion; ambiguity raises a hold."""
    retirement = body['retirement']
    if body['phase'] == 'planned':
        folder = _quarantine(view, retirement, create=not os.path.lexists(view.retention/'quarantine'/retirement))
        for number, item in enumerate(body['items']):
            if item['state'] != 'planned':
                continue
            origin, target = Path(item['origin']), folder/item['quarantine']
            at_origin = view.volume.identity_at(origin)
            in_quarantine = view.volume.identity_at(target)
            if in_quarantine is not None:
                if list(in_quarantine) != item['identity'] or at_origin is not None and list(at_origin) == item['identity']:
                    raise RetentionHold('retention-quarantine-ambiguous')
                _rename_excl(origin, target, view.volume, item['identity'], moved=True)
                item['state'] = 'quarantined'
            elif at_origin is None or list(at_origin) != item['identity']:
                raise RetentionHold('retention-location-unverified')
            elif body.get('resumed') or not budget.left():
                # The confirmed original stays where it is for a later review.
                item['state'] = 'kept'
                if item['step'] == AI_RUNTIME:
                    _restore_read_only(origin, item['identity'], view.volume)
            else:
                # Recompute eligibility immediately before the move under the same locks.
                try:
                    changed = item['step'] == 'publish-runtime' and _operational_records(origin)
                    if not changed:
                        view.verify(item['step'], origin)
                        changed = _tree(origin, item['kind']) != item['bytes']
                except (OSError, ValueError, TypeError, subprocess.SubprocessError, RuntimeError):
                    changed = True
                if changed:
                    item['state'] = 'kept'
                else:
                    if item['step'] == AI_RUNTIME:
                        _rename_excl(origin, target, view.volume, item['identity'], writable=True)
                    else:
                        _rename_excl(origin, target, view.volume, item['identity'])
                    if fault is not None:
                        fault('renamed-%d' % number)
                    item['state'] = 'quarantined'
            _advance(view, path, body, fault, 'moved-%d' % number)
        body['phase'] = 'quarantined'
        _advance(view, path, body, fault, 'quarantined')
    if body['phase'] == 'quarantined':
        folder = view.retention/'quarantine'/retirement
        if os.path.lexists(folder):
            folder = _quarantine(view, retirement)
            expected = {item['quarantine'] for item in body['items'] if item['state'] == 'quarantined'}
            before = _free(view.retention)
            with open_parent(folder.parent) as base, open_parent(folder) as fd:
                check_name(base, folder.name, fd)
                device = os.fstat(fd).st_dev
                if not set(os.listdir(fd)) - IGNORED <= expected:
                    raise RetentionHold('retention-quarantine-ambiguous')
                for number, item in enumerate(body['items']):
                    if item['state'] != 'quarantined':
                        continue
                    name = item['quarantine']
                    check_parent(folder, fd)
                    try:
                        os.stat(name, dir_fd=fd, follow_symlinks=False)
                    except FileNotFoundError:
                        sync_parent(fd)
                    else:
                        with held_leaf(fd, name) as payload:
                            if identity(view.volume, payload) != item['identity']:
                                raise RetentionHold('retention-quarantine-ambiguous')
                            _remove(fd, name, device, held=payload)
                        sync_parent(fd)
                        if fault is not None:
                            fault('deleted-%d' % number)
                    check_parent(folder, fd)
                    item['state'] = 'retired'
                    _advance(view, path, body, fault, 'retired-%d' % number)
                for name in IGNORED & set(os.listdir(fd)):
                    with held_leaf(fd, name) as metadata:
                        if not stat.S_ISREG(os.fstat(metadata).st_mode):
                            raise RetentionHold('retention-namespace-unrecognized')
                        check_name(fd, name, metadata)
                        os.unlink(name, dir_fd=fd)
                        if os.fstat(metadata).st_nlink != 0:
                            raise RetentionHold('retention-delete-unverified')
                check_parent(folder.parent, base)
                check_name(base, folder.name, fd)
                os.rmdir(folder.name, dir_fd=base)
                sync_parent(base)
            # Signed: APFS clones, snapshots and other activity can make this differ from the prediction.
            body['observedFreeChange'] = body.get('observedFreeChange', 0) + _free(view.retention) - before
        else:
            if any(item['state'] == 'quarantined' for item in body['items']):
                raise RetentionHold('retention-location-unverified')
            with open_parent(folder.parent) as base:
                check_parent(folder.parent, base)
                sync_parent(base)
        body['phase'] = 'complete'
        _advance(view, path, body, fault, 'complete')
    return body


def resume_retirements(view, fault=None, budget=None):
    """Finish or settle every unfinished retirement before planning. Returns completed record bodies."""
    finished = []
    for retirement, path in _records(view, clean=True):
        body = _load(view, path)
        if body['retirement'] != retirement:
            raise RetentionHold('retention-record-unverified')
        if body['phase'] != 'complete':
            body['resumed'] = True
            finished.append(_drive(view, path, body, fault, budget or Budget()))
    return finished


def _known_releases(view):
    known = {}
    for _, path in _records(view):
        for tx, name in _load(view, path).get('releases', ()):
            if TX.fullmatch(tx) and RELEASE.fullmatch(name):
                known.setdefault(tx, set()).add(name)
    return known


def _summary(view, outcome):
    path = view.retention/'last.json'
    _save(view, path, outcome, new=not os.path.lexists(path))


def _record_hold(view, reason):
    """Leave the deferral reason beside the register when the retention folder exists. Never raises."""
    try:
        if os.path.lexists(view.retention):
            private_directory(view.retention)
            _summary(view, {'schema': 1, 'phase': 'complete', 'retirement': '0'*32, 'items': [],
                            'hold': reason, 'current': view.engine.driver.tx})
    except Exception:
        pass


def _kept_summary(kept):
    """Bounded record of kept items: settled absences are counted, not listed."""
    shown = [list(entry) for entry in kept if entry[2] != 'absent at its recorded location']
    return {'kept': shown[:200], 'keptTotal': len(shown), 'absent': len(kept) - len(shown)}


def retire_obsolete(view, *, dry_run=False, fault=None, budget=None):
    """Run under the issuer's held custody. Returns a summary without file paths."""
    with view.engine.driver.require_custody():
        try:
            return _retire(view, dry_run, fault, budget or Budget())
        except (RetentionHold, OSError) as error:
            reason = hold_reason(error)
            if not dry_run:
                _record_hold(view, reason)
            if isinstance(error, OSError):
                raise RetentionHold(reason) from error
            raise


def _retire(view, dry_run, fault, budget):
    engine = view.engine
    register = read_register(view)
    if register is None:
        if dry_run:
            raise RetentionHold('retention-register-unset')
        register = initialize_register(view)
        summary = {'schema': 1, 'phase': 'complete', 'retirement': '0'*32, 'items': [], 'hold': None,
                   'current': engine.driver.tx, 'kept': [], 'predictedBytes': 0, 'candidates': 0,
                   'dryRun': False, 'register': 'initialized', 'pinned': len(register['pinned'])}
        _summary(view, summary)
        return summary
    if not dry_run:
        resume_retirements(view, fault, budget)
    review = review_history(view, register['pinned'], register['holds'], _known_releases(view), budget)
    summary = {'schema': 1, 'phase': 'complete', 'retirement': '0'*32, 'items': [], 'hold': review.hold,
               'current': review.current, 'predictedBytes': review.predicted_bytes,
               'candidates': len(review.items), 'dryRun': bool(dry_run), 'register': register['version'],
               **_kept_summary(review.kept)}
    if review.hold or dry_run or not review.items:
        if not dry_run:
            _summary(view, summary)
        return summary
    retirement = secrets.token_hex(16)
    involved = {item.transaction for item in review.items}
    body = {'schema': 1, 'phase': 'planned', 'retirement': retirement, 'current': review.current,
            'releases': [list(entry) for entry in review.releases if entry[0] in involved],
            'predictedBytes': review.predicted_bytes, 'observedFreeChange': 0,
            'items': [{'transaction': item.transaction, 'step': item.step, 'origin': item.path,
                       'identity': list(item.identity), 'kind': item.kind, 'bytes': item.bytes,
                       'quarantine': '%02d' % number, 'state': 'planned'}
                      for number, item in enumerate(review.items)]}
    path = view.retention/(retirement+'.json')
    _save(view, path, body, new=True)
    if fault is not None:
        fault('intent')
    body = _drive(view, path, body, fault, budget)
    retired = [item for item in body['items'] if item['state'] == 'retired']
    summary.update(retirement=retirement, retired=len(retired),
                   predictedRetiredBytes=sum(item['bytes'] for item in retired),
                   observedFreeChange=body['observedFreeChange'])
    _summary(view, summary)
    return summary


def post_success(engine, key, volume, enrollment, applications, home, result):
    """Best effort after the issuer's own committed handoff. Never raises and never alters the update."""
    try:
        if (not isinstance(result, dict) or result.get('state') != 'committed' or result.get('reason') != 'handoff'
                or result.get('stamped') is not True or result.get('transaction') != engine.driver.tx
                or volume is None):
            return {'hold': 'update-not-committed'}
        return retire_obsolete(EnrolledHistory(engine, key, volume, enrollment, applications, home))
    except RetentionHold as hold:
        return {'hold': hold.reason}
    except Exception:
        return {'hold': 'retention-failed'}
