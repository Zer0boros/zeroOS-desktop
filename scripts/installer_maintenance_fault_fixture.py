"""Journal interruption controls for the signed disposable launcher test."""
import hmac
import os
from pathlib import Path
import signal
from unittest.mock import patch

import installer_maintenance_engine as journal
from installer_launcher_handoff import group_gone, listener_absent, listener_owned, wait_for
from installer_maintenance_transport import Process, ProofError, inspect_process


STAMP_BEFORE_REPLY = 'stamp-before-ack'
FRONTIERS = (*journal.FORWARD, STAMP_BEFORE_REPLY, *journal.REVERSE)
COMMITTED_FRONTIERS = (STAMP_BEFORE_REPLY, 'doors-open', 'committed')
PROCESS_RECEIPTS = ('matrix-prior-owners.json', 'matrix-candidate-owners.json')


def crash_frontier(fault):
    if not fault.startswith('crash:'):
        return None
    frontier = fault.removeprefix('crash:')
    if frontier not in FRONTIERS:
        raise ValueError('Unknown disposable journal fault.')
    return frontier


def stage_fault(fault):
    frontier = crash_frontier(fault)
    if frontier in journal.REVERSE:
        return 'broken-target'
    if frontier == STAMP_BEFORE_REPLY:
        return 'crash-stamp-before-ack'
    return 'opened' if frontier else fault


def run_until_interrupted(engine, plan, grant, key, frontier):
    if not frontier or frontier == STAMP_BEFORE_REPLY:
        return engine.run(plan,grant,key)
    if frontier not in FRONTIERS:
        raise ValueError('Unknown disposable journal frontier.')
    advance,place = engine._advance,journal.place_record
    receipt = engine._path(plan.transaction)

    def after_advance(record,stage,*args,**kwargs):
        advance(record,stage,*args,**kwargs)
        if stage==frontier:
            os.kill(os.getpid(),signal.SIGKILL)

    def after_create(path,record):
        place(path,record)
        if path==receipt and frontier=='approved':
            os.kill(os.getpid(),signal.SIGKILL)

    with patch.object(engine,'_advance',after_advance), patch.object(journal,'place_record',after_create):
        return engine.run(plan,grant,key)


def process_record(process,port=None):
    return {'pid':process.pid,'uid':process.uid,'start':list(process.start),
            'executable':process.executable,'group':process.group,'session':process.session,'port':port}


def _process_record(row):
    if (not isinstance(row,dict) or set(row)!={'pid','uid','start','executable','group','session','port'}
            or type(row['pid']) is not int or row['pid']<=1 or type(row['uid']) is not int or row['uid']!=os.getuid()
            or type(row['group']) is not int or row['group']!=row['pid']
            # launchd may put the signed job in the system session. Recovery
            # compares the observed session exactly instead of requiring a new one.
            or type(row['session']) is not int or row['session']<0
            or not isinstance(row['start'],list) or len(row['start'])!=2
            or any(type(value) is not int or value<0 for value in row['start'])
            or not isinstance(row['executable'],str) or not Path(row['executable']).is_absolute()
            or row['port'] is not None and (type(row['port']) is not int
                    or not 1024<=row['port']<=65535 or row['port'] in (8080,8090,8787))):
        raise journal.CutoverRefusal('The interrupted process proof is invalid.')
    process = Process(row['pid'],row['uid'],tuple(row['start']),row['executable'],row['group'],row['session'])
    return process,row['port']


def _record_mac(key,payload):
    return hmac.digest(key,b'disposable-fault-processes\0'+journal.canonical(payload),'sha256').hex()


def keep_processes(root,name,transaction,key,**rows):
    root = journal.fixture_root(root)
    if name not in PROCESS_RECEIPTS or len(key)!=32:
        raise journal.CutoverRefusal('The disposable process receipt cannot be created.')
    roles = {'old','writer'} if name==PROCESS_RECEIPTS[0] else {'launcher','candidate'}
    if set(rows)!=roles:
        raise journal.CutoverRefusal('The exact disposable roles are required.')
    for row in rows.values():
        _process_record(row)
    payload = {'schema':1,'scope':journal.private_directory(root),'transaction':journal.checked_transaction(transaction),
               'name':name,'roles':rows}
    journal.place_record(root/name,{'body':payload,'mac':_record_mac(key,payload)})


def read_processes(root,name,transaction,key):
    root = journal.fixture_root(root)
    if name not in PROCESS_RECEIPTS or len(key)!=32:
        raise journal.CutoverRefusal('The disposable process receipt is invalid.')
    doc = journal.read_object(root/name)
    body = doc.get('body')
    roles = {'old','writer'} if name==PROCESS_RECEIPTS[0] else {'launcher','candidate'}
    if (set(doc)!={'body','mac'} or not isinstance(body,dict) or type(doc['mac']) is not str
            or not journal.SHA.fullmatch(doc['mac'])
            or set(body)!={'schema','scope','transaction','name','roles'} or body['schema']!=1
            or body['scope']!=journal.private_directory(root) or body['name']!=name
            or body['transaction']!=journal.checked_transaction(transaction) or not isinstance(body['roles'],dict)
            or set(body['roles'])!=roles or not hmac.compare_digest(doc['mac'],_record_mac(key,body))):
        raise journal.CutoverRefusal('The interrupted process receipt could not be authenticated.')
    return {role:_process_record(row) for role,row in body['roles'].items()}


def retire_prior(process,port):
    """Stop an attributed prior copy only. An unrelated PID/listener refuses."""
    if process.pid==os.getpid():
        raise journal.CutoverRefusal('The recovery owner is not the prior process.')
    if group_gone(process.group):
        if port is not None and not listener_absent(port):
            raise journal.CutoverRefusal('The old listener was replaced.')
        return
    try:
        actual = inspect_process(process.pid)
    except ProofError:
        actual = None
    if actual!=process or (port is not None and not listener_owned(process,port)):
        # The child's pipe or listener can finish closing concurrently.
        if group_gone(process.group) and (port is None or listener_absent(port)):
            return
        raise journal.CutoverRefusal('The previous disposable process changed identity.')
    try:
        if inspect_process(process.pid)!=process:
            raise journal.CutoverRefusal('The previous disposable process changed before retirement.')
        os.killpg(process.group,signal.SIGKILL)
    except ProofError:
        if not group_gone(process.group) or port is not None and not listener_absent(port):
            raise journal.CutoverRefusal('The previous disposable process cannot be attributed.') from None
    except ProcessLookupError:
        pass
    wait_for(lambda:True if group_gone(process.group) and (port is None or listener_absent(port)) else None,seconds=10)
