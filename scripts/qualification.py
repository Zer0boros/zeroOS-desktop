"""Source-bound disposable qualification selection; no credential or service operations.

The optional account argument is for pure unit fixtures. CLI/production callers
always use the actual passwd account and real/effective UID, never HOME as identity.
Same-user malicious code remains outside the existing native custody boundary.
"""
import json
import os
from pathlib import Path
import pwd
import stat
import socket
import re
import sys

ACCOUNT = 'zeroos-qualification'
_selected = None

def actual_account():
    uid=os.getuid();entry=pwd.getpwuid(uid)
    if uid==0 or uid!=os.geteuid() or os.environ.get('HOME')!=entry.pw_dir:
        raise ValueError('Qualification requires the actual non-root login account, not a HOME override')
    return {'uid':uid,'username':entry.pw_name,'home':entry.pw_dir}

def real(path,uid,kind):
    path=Path(path);info=path.lstat()
    if path.resolve(strict=True)!=path or info.st_uid!=uid or (info.st_mode & 0o022):
        raise ValueError('Qualification path must be real, account-owned and not group/world writable')
    if kind=='directory' and not stat.S_ISDIR(info.st_mode):raise ValueError('Qualification directory required')
    if kind=='file' and (not stat.S_ISREG(info.st_mode) or info.st_nlink!=1):raise ValueError('Qualification regular file required')
    return path

def policy(release):
    p=Path(release)/'qualification-build.json'
    if not p.exists() and not p.is_symlink():return None
    if p.is_symlink() or not p.is_file() or p.stat().st_size>4096:raise ValueError('Invalid qualification build binding')
    value=json.loads(p.read_text())
    return validate_policy(value)

def validate_policy(value):
    if not isinstance(value,dict) or type(value.get('schema')) is not int:raise ValueError('Invalid qualification build binding')
    if value['schema']==1:
        valid=set(value)=={'schema','account','excludedUID'} and value['account']==ACCOUNT and type(value['excludedUID']) is int and value['excludedUID']>0
    elif value['schema']==2:
        valid=set(value)=={'schema','account','uid','home'} and type(value['uid']) is int and value['uid']>0 and isinstance(value['account'],str) and bool(re.fullmatch(r'[A-Za-z0-9_-]+',value['account'])) and isinstance(value['home'],str) and value['home'].startswith('/') and '..' not in Path(value['home']).parts and '\0' not in value['home']
    else:valid=False
    if not valid:raise ValueError('Invalid qualification build binding')
    return value

def config_path(home,policy):
    # RB3 phone B1: explicit per schema. Schema 2 is the isolated U28 root; schema 1 is the dedicated 'zeroos-qualification'
    # account (validate_policy pins ACCOUNT, so this home is never the Owner's). Nothing else (e.g. schema-3 Identity) is served.
    if policy['schema']==2:return home/'zeroos-qualification/.zeroos'
    if policy['schema']==1 and policy.get('account')==ACCOUNT:return home/'.zeroos'
    raise ValueError('Qualification configuration location is not defined for this binding')

def installed_identity_release(release=None):
    """True when this runtime is a packaged Identity/Personal release (selection must then come from its binding)."""
    release=Path(__file__).resolve().parents[1] if release is None else Path(release)
    return any(os.path.lexists(release/name) for name in ('identity-build.json','personal-access.json','personal-preview.json'))

def configuration_directory(home):
    from identity_selection import selected_configuration
    required=selected_configuration(home)
    if required is not None:return required
    if _selected and 'configurationDirectory' in _selected:
        if str(home)!=_selected['home']:raise ValueError('Qualification configuration account changed')
        return Path(_selected['configurationDirectory'])
    # RB3 phone B1: an installed Identity release that has not been selected never falls back to ~/.zeroos.
    if installed_identity_release():raise ValueError('Installed Identity release is not selected; no ~/.zeroos default is permitted')
    return Path(home)/'.zeroos'

def excluded_home(uid):
    """Home folder of the excluded (Owner) account from the account database; never a literal path."""
    try:return pwd.getpwuid(uid).pw_dir
    except (KeyError,OverflowError,TypeError,ValueError):return None

def context(release,account=None):
    p=policy(release)
    if p is None:return None
    a=actual_account() if account is None else account
    if p['schema']==1:
        allowed=a['uid']>0 and a['uid']!=p['excludedUID'] and a['username']==ACCOUNT
        h=excluded_home(p['excludedUID'])  # fail closed: no account entry (or an unusable uid) refuses
        allowed=allowed and h is not None and a['home']!=h
    else:
        allowed=a=={'uid':p['uid'],'username':p['account'],'home':p['home']}
    if not allowed:raise ValueError('Only the exact package-bound qualification account may use this package')
    home=real(a['home'],a['uid'],'directory')
    return a,home,home/'zeroos-qualification'

def prepare(release,*,account=None):
    if policy(release) is None and production_policy(release) is not None:return prepare_production(release,account=account)
    c=context(release,account)
    if c is None:raise ValueError('An explicitly bound qualification package is required')
    a,home,parent=c;config=config_path(home,policy(release))
    # Any partial setup is retained and refuses; no cleanup or implicit retries.
    if parent.exists() or parent.is_symlink() or config.exists() or config.is_symlink():
        raise ValueError('Setup requires new synthetic root and new configuration; nothing reset')
    parent.mkdir(mode=0o700);(parent/'data').mkdir(mode=0o700);config.mkdir(mode=0o700)
    return str(parent/'data')

def finish(release,*,account=None):
    if policy(release) is None and production_policy(release) is not None:return finish_production(release,account=account)
    a,home,parent=context(release,account);uid=a['uid']
    config=config_path(home,policy(release))
    for p in [parent,parent/'data',config]:real(p,uid,'directory')
    record={'schema':1,'uid':uid,'account':a['username'],'home':str(home),'root':str(parent/'data'),'parentDevice':parent.stat().st_dev,'parentInode':parent.stat().st_ino}
    if policy(release)['schema']==2:record['configurationDirectory']=str(config)
    for p,v in [(config/'config.json',{'dataRoot':record['root'],'layoutVersion':1}),(config/'qualification.json',record)]:
        fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as f:json.dump(v,f);f.flush();os.fsync(f.fileno())
    return record

# RB3 phone B1 (FIX-B1, lead binding spec 22:05 CET): a schema-3 PRODUCTION release (identity-build.json scope production,
# no qualification-build.json) gets its personal data FRESH at layout 2 in this same create step. No transition, no migration
# (Ruling 19): an existing workspace is never reused or converted. Schema 1/2 above stay exactly layout 1 (:101, :134).
FRESH_FILES=('.zeroos-root','.zeroos-root.json','identity/store.json','identity/restore-promotion.json')
FRESH_STORE_KEYS={'schemaVersion','kind','storeId','epoch','revision','accounts','authRun','recovery','activity'}

def production_policy(release):
    """The schema-3 production Identity profile, else None. Preview and qualification packages are not served here."""
    from identity_selection import policy as identity_policy
    p=identity_policy(release)
    return p if p is not None and p['scope']=='production' else None

def production_context(release,account=None):
    from identity_selection import bound_account

    policy = production_policy(release)
    if policy is None:
        raise ValueError('This release is not the installed production build')
    login = bound_account(policy, account=account)
    home = real(login['home'], login['uid'], 'directory')
    workspace = policy['workspace']
    return login, home, home/workspace, workspace


def zeroos_workspace_present(home):
    # Check names without following links and without depending on APFS case sensitivity.
    from identity_selection import DATA_FOLDER
    name = DATA_FOLDER.casefold()
    return any(entry.casefold() == name for entry in os.listdir(home))


def setup_context(release, account=None):
    from identity_selection import DATA_FOLDER

    context = production_context(release, account)
    _, home, workspace, name = context
    if (zeroos_workspace_present(home) if name == DATA_FOLDER else os.path.lexists(workspace)):
        raise ValueError('The workspace ~/'+context[3]+' already exists; a fresh layout-2 setup never reuses or converts an existing workspace or data root (move it aside first)')
    return context


def prepare_production(release,*,account=None):
    a,home,parent,workspace=setup_context(release,account)
    parent.mkdir(mode=0o700);(parent/'data').mkdir(mode=0o700);(parent/'.zeroos').mkdir(mode=0o700)
    return str(parent/'data')

def personal_access_release(release):
    """205 S8-a D1: the release carries the Personal package marker as a regular file (qualification-setup.mjs uses the same rule)."""
    try:return stat.S_ISREG(os.lstat(Path(release)/'personal-access.json').st_mode)
    except FileNotFoundError:return False

def fresh_remote(value):
    """The empty remote section initializeIdentityStore(..., {remotePreview:true}) writes, and nothing else.
    version and revision are the integer 1: True == 1 in Python, so the type is checked too (seed gate F2)."""
    return isinstance(value,dict) and set(value)=={'version','revision','blocked','userHandle','credentials','invitations'} \
        and type(value['version']) is int and value['version']==1 and type(value['revision']) is int and value['revision']==1 \
        and value['blocked'] is False and isinstance(value['userHandle'],str) \
        and re.fullmatch('[A-Za-z0-9_-]{43}',value['userHandle']) is not None and value['credentials']==[] and value['invitations']==[]

def fresh_identity(root,uid,remote=False):
    """Non-empty, part 2: the data root must hold only what this create step made (directories, the root marker and metadata,
    the new Identity store and its restore evidence) and the store must be exactly as initializeIdentityStore wrote it.
    remote (205 S8-a D1): a Personal access release births the store with the empty remote section (schema 3)."""
    import restore_promotion as rp
    root=Path(root)
    for directory,folders,files in os.walk(root):
        for name in folders+files:
            path=Path(directory)/name;info=path.lstat();rel=str(path.relative_to(root))
            if info.st_uid!=uid or stat.S_ISLNK(info.st_mode):raise ValueError('The new data root is not empty (unexpected entry '+rel+')')
            if not stat.S_ISDIR(info.st_mode) and rel not in FRESH_FILES:raise ValueError('The new data root is not empty (unexpected entry '+rel+')')
    if os.path.lexists(root/'personal') or os.path.lexists(root/'content-layout.json'):raise ValueError('The new data root is not empty (layout-2 content already present)')
    try:found=rp.identity_evidence(root)
    except rp.PromotionError as error:raise ValueError('The Identity store is not the empty store this step just created ('+str(error)+'); nothing is converted')
    if found is None:raise ValueError('The new Identity store is missing')
    store,evidence=found[0],found[1]
    accounts=store.get('accounts');activity=store.get('activity')
    if set(store)!=(FRESH_STORE_KEYS|{'remote'} if remote else FRESH_STORE_KEYS) or store['schemaVersion']!=(3 if remote else 2) \
            or (remote and not fresh_remote(store['remote'])) or store['epoch']!=1 or store['revision']!=1 \
            or not isinstance(accounts,list) or len(accounts)!=1 or not isinstance(accounts[0],dict) or accounts[0].get('lifecycle')!='active' or accounts[0].get('hold') is not None \
            or store['authRun']!={'generation':0,'state':'clean','openedAt':None,'closedAt':None} or store['recovery'] is not None \
            or not isinstance(activity,list) or len(activity)!=1 or not isinstance(activity[0],dict) or activity[0].get('kind')!='store-initialized' \
            or evidence['epoch']!=0 or evidence['operationId'] is not None:
        raise ValueError('The Identity store is not the empty store this step just created; nothing is converted')
    return store

def finish_production(release,*,account=None):
    import content_layout as content
    import restore_promotion as rp
    from personal_provision import encode,exclusive
    a,home,parent,workspace=production_context(release,account);uid=a['uid']
    root=parent/'data';config=parent/'.zeroos'
    for p in [parent,root,config]:real(p,uid,'directory')
    if any(os.path.lexists(config/n) for n in ('config.json','qualification.json')):raise ValueError('The new configuration is not empty; nothing reset')
    store=fresh_identity(root,uid,remote=personal_access_release(release))
    content.read_layout(root,1)  # the layout-1 metadata dataRoot.create wrote moments ago, nothing forward
    # Product formats (scripts/personal_provision.py:49 and :54): descriptor version 1, layoutVersion 2, the new storeId,
    # revision 1, no partitions (Ruling 21); root metadata with layoutVersion 2; an empty personal/ parent.
    descriptor=encode({'version':1,'kind':'zeroos-content-layout','layoutVersion':2,'storeId':store['storeId'],'revision':1,'partitions':[]})
    meta=json.loads(content.regular(root/'.zeroos-root.json',4096))
    (root/'personal').mkdir(mode=0o700);rp.fsync_dir(root)
    exclusive(root/'content-layout.json',descriptor)
    temporary=root/('.zeroos-root.json.fresh-'+os.urandom(8).hex())
    exclusive(temporary,encode({**meta,'layoutVersion':2}))
    os.replace(temporary,root/'.zeroos-root.json');rp.fsync_dir(root)
    layout=content.read_layout(root,2)
    if layout['storeId']!=store['storeId'] or layout['epoch']!=store['epoch'] or layout['partitions']!=[]:raise ValueError('The fresh layout does not read back bound to the new Identity store')
    # The configuration is written last, so a stop before here leaves no selectable workspace (a rerun refuses; nothing reset).
    fd=os.open(config/'config.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,'w') as f:json.dump({'dataRoot':str(root),'layoutVersion':2},f);f.flush();os.fsync(f.fileno())
    rp.fsync_dir(config)
    content.assert_selected_layout(root,2)
    return {'schema':3,'workspace':workspace,'root':str(root),'configurationDirectory':str(config),'layoutVersion':2}

def plan(release,*,account=None):
    """Read-only: where the create step would put the workspace, and at which layout. Changes nothing."""
    if policy(release) is None and production_policy(release) is not None:
        a,home,parent,workspace=production_context(release,account)
        return {'schema':3,'workspace':workspace,'parent':str(parent),'root':str(parent/'data'),'configurationDirectory':str(parent/'.zeroos'),'layoutVersion':2}
    c=context(release,account)
    if c is None:raise ValueError('An explicitly bound qualification package is required')
    a,home,parent=c
    return {'schema':policy(release)['schema'],'workspace':'zeroos-qualification','parent':str(parent),'root':str(parent/'data'),'configurationDirectory':str(config_path(home,policy(release))),'layoutVersion':1}

def rebind(path,expected,uid):
    """Owner t519u: the same folder (same inode, same paths) on the same volume may get a
    new device number after a reboot or remount. Re-bind it instead of refusing.
    Anything else that differs still refuses. Same record format."""
    try:
        file=real(path,uid,'file')
        if file.stat().st_size>4096:return False
        stored=json.loads(file.read_text())
    except (OSError,ValueError):return False
    if not isinstance(stored,dict) or stored==expected or set(stored)!=set(expected):return False
    if any(stored[k]!=expected[k] for k in expected if k!='parentDevice') or type(stored.get('parentDevice')) is not int:return False
    temporary=path.with_name(path.name+'.rebind')
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,'w') as f:json.dump(expected,f);f.flush();os.fsync(f.fileno())
    os.replace(temporary,path)
    return True

def select(release,*,account=None):
    global _selected
    if account is None:_selected=None
    c=context(release,account)
    if c is None:return None
    a,home,parent=c;uid=a['uid']
    config=config_path(home,policy(release))
    for p in [parent,config]:real(p,uid,'directory')
    expected={'schema':1,'uid':uid,'account':a['username'],'home':str(home),'root':str(parent/'data'),'parentDevice':parent.stat().st_dev,'parentInode':parent.stat().st_ino}
    if policy(release)['schema']==2:expected['configurationDirectory']=str(config)
    rebind(config/'qualification.json',expected,uid)
    for name,want in [('qualification.json',expected),('config.json',{'dataRoot':expected['root'],'layoutVersion':1})]:
        file=real(config/name,uid,'file')
        if file.stat().st_size>4096 or json.loads(file.read_text())!=want:raise ValueError('Qualification configuration/root binding differs')
    live=parent/'data'
    if live.exists() or live.is_symlink():real(live,uid,'directory')
    # Missing root may be an interrupted existing promotion; only recovery owns repair.
    if account is None:_selected=expected
    return expected

def require_free_ports():
    """Qualification preflight only; never connect, adopt or stop another owner.

    Released before startup; normal exclusive binds still arbitrate later races.
    Unsupported/unavailable address families fail closed, never silently skip.
    """
    held=[]
    try:
        for port in (8080,8090,8787):
            # With address reuse, loopback alone can overlook a wildcard owner.
            # Bind its overlapping address too; these probes never listen.
            for family,host in ((socket.AF_INET,'127.0.0.1'),(socket.AF_INET,'0.0.0.0'),
                                (socket.AF_INET6,'::1'),(socket.AF_INET6,'::')):
                sock=socket.socket(family,socket.SOCK_STREAM);held.append(sock)
                # A cleanly stopped server may leave TCP TIME_WAIT, not a live owner.
                sock.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
                if family==socket.AF_INET6:sock.setsockopt(socket.IPPROTO_IPV6,socket.IPV6_V6ONLY,1)
                sock.bind((host,port))
    except OSError as error:
        raise ValueError('Shared qualification port unavailable; stop through its existing owner') from error
    finally:
        for sock in held:sock.close()

if __name__=='__main__':
    try:
        if len(sys.argv)!=2 or sys.argv[1] not in ('check','prepare','finish','plan'):raise ValueError('Expected check, prepare, finish or plan')
        root=Path(__file__).resolve().parents[1]
        result={'check':select,'prepare':prepare,'finish':finish,'plan':plan}[sys.argv[1]](root)
        print(json.dumps(result))
    except (OSError,ValueError,KeyError,TypeError) as e:
        print('Qualification refused: '+str(e),file=sys.stderr);sys.exit(1)
