"""Read-only signed update lineage for the installer's retained app-pair review.

The issuer supplies its authenticated Cutover reader, an independently verified
live package/transaction and its complete Owner/manual package holds under
installer custody. Returned IDs require separate physical ownership and usable
rollback verification. This module has no cleanup entry point.
"""
from dataclasses import dataclass
import os
import stat

from installer_enrollment import seal_path
from installer_maintenance_engine import (CutoverRefusal, FORWARD, TERMINAL, TX,
                                         checked_sha, checked_transaction, private_directory)


@dataclass(frozen=True)
class RetainedPairReview:
    hold: str = None
    predecessor_transaction: str = None
    inspect_transactions: tuple = ()


def _history_entries(engine):
    if engine.journal_schema != 1 or engine.history != engine.root/'maintenance-history':
        raise CutoverRefusal('Rollback inspection requires a legacy history.')
    for marker in (engine.root/'v2', seal_path(engine.root)):
        try:
            marker.lstat()
        except FileNotFoundError:
            continue
        raise CutoverRefusal('Enrolled rollback inspection is unavailable.')
    if os.path.lexists(engine.pending):
        raise CutoverRefusal('Pending update.')
    private_directory(engine.history)
    files = {}
    transactions = set()
    scopes = set()
    for entry in engine.history.iterdir():
        info = entry.lstat()
        if (not TX.fullmatch(entry.stem) or entry.suffix not in ('.json','.scope','.controller','.api')
                or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o600):
            raise CutoverRefusal('Unrecognized installer history.')
        files[entry.name] = (info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns)
        if entry.suffix == '.json':
            transactions.add(entry.stem)
        if entry.suffix == '.scope':
            scopes.add(entry.stem)
    if scopes != transactions or any(name.split('.')[0] not in transactions for name in files):
        raise CutoverRefusal('Incomplete installer history.')
    return files, transactions


def review_retained_pairs(engine, current_transaction, live_package, protected_packages):
    if protected_packages is None:
        return RetainedPairReview(hold='package-holds-unknown')
    try:
        checked_transaction(current_transaction)
        checked_sha(live_package)
        protected = {checked_sha(item) for item in protected_packages}
        entries, transactions = _history_entries(engine)
        by_target = {}
        previous_packages = set()
        selected_scope = None
        for transaction in transactions:
            record, plan = engine._read(transaction)
            state = record['events'][-1]
            if state not in TERMINAL:
                return RetainedPairReview(hold='unfinished-update')
            if state != 'committed':
                protected.update((plan.previous,plan.target))
                continue
            if (plan.action != 'update' or record['events'] != list(FORWARD)
                    or record['reason'] != 'handoff' or record['warnings']):
                return RetainedPairReview(hold='unverified-update')
            scope = tuple(record['scope'][name] for name in ('data','config','releases'))
            if any(not isinstance(pair,list) or len(pair) != 2 or
                   any(type(value) is not int or value <= 0 for value in pair) for pair in scope):
                return RetainedPairReview(hold='unverified-selection')
            if selected_scope is not None and scope != selected_scope:
                return RetainedPairReview(hold='selection-changed')
            selected_scope = scope
            if plan.target in by_target or plan.previous in previous_packages:
                return RetainedPairReview(hold='ambiguous-history')
            by_target[plan.target] = plan
            previous_packages.add(plan.previous)
        if _history_entries(engine)[0] != entries:
            return RetainedPairReview(hold='history-changed')
    except (OSError,ValueError,TypeError,KeyError,RuntimeError):
        return RetainedPairReview(hold='unverified-history')

    head = by_target.get(live_package)
    if head is None or head.transaction != current_transaction or live_package in previous_packages:
        return RetainedPairReview(hold='active-update-unconfirmed')
    older = []
    seen = set()
    plan = head
    while plan is not None:
        if plan.transaction in seen:
            return RetainedPairReview(hold='ambiguous-history')
        seen.add(plan.transaction)
        if plan is not head and plan.previous not in protected:
            older.append(plan.transaction)
        plan = by_target.get(plan.previous)
    if len(seen) != len(by_target):
        return RetainedPairReview(hold='disconnected-history')
    return RetainedPairReview(predecessor_transaction=current_transaction, inspect_transactions=tuple(older))
