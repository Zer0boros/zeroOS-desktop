"""Fixed controller-owned local setup worker; no HTTP or environment-selected target.

The existing native private-pipe custody boundary applies. This does not defend
against malicious same-user code. The initializer remains the Identity owner.
"""
import hashlib,json,os,re,secrets,sys,time,uuid,fcntl,subprocess,stat
from contextlib import contextmanager,ExitStack
from pathlib import Path
import identity_selection as selection
from checkpoint_binding import correspondence
import restore_promotion as rp
from offline_recovery import Channel,encoded,read_preview_journal,unique
import personal_provision as personal

CODING_PRE_EFFECT_EXIT=78
CODING_REFUSALS={'approval-expired','controller-unavailable','reader-unverified','target-unverified'}

class CodingFirstUseRefusal(ValueError):
    """Only raised before dispatch or by an authenticated pre-mkdir callback."""
    def __init__(self,reason):
        if reason not in CODING_REFUSALS:raise ValueError('Unknown first-use refusal')
        super().__init__(reason)
        self.reason=reason

def checked_setup(coding,reason,check,*args):
    if not coding:return check(*args)
    try:return check(*args)
    except (ValueError,OSError,KeyError,TypeError,rp.PromotionError,subprocess.SubprocessError) as error:
        raise CodingFirstUseRefusal(reason) from error

def setup_refusal(coding,reason,legacy):
    if coding:raise CodingFirstUseRefusal(reason)
    raise ValueError(legacy)

def coding_child_refusal(code,out,binding):
    if code!=CODING_PRE_EFFECT_EXIT or len(out)>1024:return None
    try:row=json.loads(out,object_pairs_hook=unique)
    except (ValueError,UnicodeError,rp.PromotionError):return None
    if not isinstance(row,dict):return None
    reason=row.get('reason')
    if not isinstance(reason,str) or reason not in CODING_REFUSALS:return None
    expected={'kind':'coding-first-use-pre-effect','operationId':binding['operationId'],
              'approvalDigest':hashlib.sha256(encoded(binding)).hexdigest(),'reason':reason}
    return reason if row==expected else None

def confirm(channel,describe,effect,*,clock=time.monotonic,wall=time.time,coding=False):
    observed=describe()
    binding={'operationId':observed.get('personalPreparation',{}).get('operationId',str(uuid.uuid4())),'nonce':secrets.token_urlsafe(32),'expiresAt':int((wall()+120)*1000),'monotonicDeadline':clock()+120,'target':observed}
    digest=hashlib.sha256(encoded(binding)).hexdigest();deadline=binding['monotonicDeadline']
    channel.send({'kind':'local-setup-approval','binding':binding,'digest':digest})
    reply=channel.receive(deadline)
    if reply!={'action':'apply','digest':digest,'nonce':binding['nonce']}:raise ValueError('Setup approval denied, stale or unbound')
    start=clock();dispatch=None
    try:
        if start>=deadline:setup_refusal(coding,'approval-expired','Setup approval denied, stale or unbound')
        if describe()!=observed:setup_refusal(coding,'target-unverified','Setup target changed before effect')
        if coding and clock()>=deadline:raise CodingFirstUseRefusal('approval-expired')
        try:channel.live(deadline)
        except (ValueError,OSError,rp.PromotionError) as error:
            if not coding:raise
            raise CodingFirstUseRefusal('approval-expired' if clock()>=deadline else 'controller-unavailable') from error
        dispatch=clock()
        # Once dispatched, only the closed, private pre-mkdir contract can prove a refusal.
        result=effect(binding)
        if not coding:return result
        frame={'kind':'result',**result}
    except CodingFirstUseRefusal as error:
        if not coding:raise
        frame={'kind':'coding-first-use-refused','state':'not-started','reason':error.reason,'operationId':binding['operationId']}
    end=clock()
    def elapsed(a,b):return max(0,min(3_600_000,int((b-a)*1000)))
    frame.update(approvalDigest=digest,recheckMs=elapsed(start,dispatch if dispatch is not None else end),
                 effectMs=elapsed(dispatch,end) if dispatch is not None else 0)
    channel.send(frame)
    return frame

@contextmanager
def exclusive_operation(config,release,root=None):
    # Reuse the existing launcher/promotion lock *paths*. Open each once so an
    # installed selected release cannot conflict with its own lock. Pass every
    # descriptor to the effect child: parent loss cannot free another launcher.
    installed=Path(rp.owner_home())/rp.SUPPORT/'releases'
    existing=list(installed.glob('*/.zeroos-runtime/launcher.lock')) if installed.is_dir() else []
    paths={Path(config)/'identity-maintenance.lock',Path(release)/'.zeroos-runtime/launcher.lock',*existing}
    if root is not None:paths.add(Path(root).parent/'.zeroos-promotion.lock')
    with ExitStack() as stack:
        held=[]
        for p in sorted(paths):
            fd=os.open(p,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);stack.callback(os.close,fd)
            held.append(fd);info=os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_nlink!=1:raise ValueError('Maintenance lock ownership changed')
            if info.st_mode & 0o022:os.fchmod(fd,0o600)  # C08 N1: repair an own writable lock (as the launcher), never refuse it
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:raise ValueError('Another launcher or maintenance operation owns the target')
        yield held

def target_observation(value):
    target=Path(value)
    if not target.is_absolute() or str(target.resolve())!=str(target):raise ValueError('Target must be an exact real absolute path')
    parent=target
    while not parent.exists():parent=parent.parent
    selection.real(parent,os.getuid(),'directory')
    present=target.exists()
    inventory=rp.tree_inventory(target) if present else None
    return {'path':str(target),'existingParent':str(parent),'parentIdentity':rp.identity(parent),
            'present':present,'inventory':None if inventory is None else {k:inventory[k] for k in ('entries','digest')}}

def coding_first_use(selected):
    from preview_identity import PLAIN_SLOTS
    return (selected.get('scope')=='preview' and any(selected.get('namespace') == slot.namespace for slot in PLAIN_SLOTS)
            and selected.get('personalPreview') is None and selected.get('personalAccess') is None)

def require_blank_coding_root(selected):
    from preview_identity import PLAIN_SLOTS
    slot=next((slot for slot in PLAIN_SLOTS if slot.namespace == selected.get('namespace')), None)
    if slot is None: raise ValueError('Unknown Coding preview namespace')
    base=Path(selected['home'])/slot.namespace
    config=base/'.zeroos'/'config.json'
    root=base/'data'
    if (base!=Path(selected['workspaceParent']) or root!=Path(selected['root'])
            or config.parent!=Path(selected['configurationDirectory'])):
        raise ValueError('Coding first use requires its fixed workspace')
    uid=os.getuid()
    for directory in (base,config.parent,root):
        selection.real(directory,uid,'directory')
    selection.real(config,uid,'file')
    value=selection.read_json(config)
    if value!={'dataRoot':str(root),'layoutVersion':1} or type(value['layoutVersion']) is not int:
        raise ValueError('Coding first use requires its original configuration')
    require_blank_coding_contents(root,uid)

def require_blank_coding_contents(root,uid):
    directories={'conversations','library','projects','biovault','memory','assets','models',
                 'coding','continuity','deployment','knowledge','permissions'}
    if {entry.name for entry in root.iterdir()}!=directories|{'.zeroos-root','.zeroos-root.json'}:
        raise ValueError('Coding first use requires the empty product layout')
    required={'conversations':('admin.json',{'schemaVersion':1,'revision':0,'access':'admin','currentId':'','conversations':[],'savedAt':0}),
              'memory':('memories.json',{'schemaVersion':1,'memories':[],'savedAt':0})}
    for name in directories:
        entry=selection.real(root/name,uid,'directory')
        names={child.name for child in entry.iterdir()}
        if name in required:
            file,empty=required[name]
            if names!={file}:raise ValueError('Coding first-use store inventory changed')
            value=selection.read_json(selection.real(entry/file,uid,'file'))
            if json.dumps(value,sort_keys=True)!=json.dumps(empty,sort_keys=True):
                raise ValueError('Coding first-use store contains data')
        elif names:raise ValueError('Coding first-use directory is occupied')
    marker=selection.real(root/'.zeroos-root',uid,'file')
    meta=selection.read_json(selection.real(root/'.zeroos-root.json',uid,'file'))
    if (marker.stat().st_size!=0 or not isinstance(meta,dict) or set(meta)!={'product','layoutVersion','createdAt'}
            or meta['product']!='zeroOS' or type(meta['layoutVersion']) is not int or meta['layoutVersion']!=1
            or not isinstance(meta['createdAt'],str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z',meta['createdAt'])):
        raise ValueError('Coding first-use root markers differ')

def setup_lifecycle(selected,action):
    """Read-only first-use evidence, never a manufactured clean-shutdown receipt."""
    marker=Path(selected['configurationDirectory'])/'last-session.json'
    try:info=marker.lstat()
    except FileNotFoundError:
        if action=='initialize-local-identity' and coding_first_use(selected):
            require_blank_coding_root(selected)
            return {'kind':'coding-preview-first-use','markerAbsent':True}
        identity=Path(selected['root'])/'identity'
        # RB3 phone phase 1: the installed production Personal package has the same fresh first use (no marker yet, no Identity, layout 1).
        personal=(selected['scope']=='preview' and selected.get('personalPreview') is not None and selected.get('personalAccess') is None) \
                 or (selected['scope']=='production' and selected.get('personalAccess') is not None and selected.get('personalPreview') is None)
        if action=='initialize-local-identity' and personal \
                and not os.path.lexists(identity) and selection.read_json(marker.parent/'config.json').get('layoutVersion')==1:
            return {'kind':'first-use','markerAbsent':True}
        raise ValueError('A clean OFF is required outside fresh Personal preview initialization')
    if not stat.S_ISREG(info.st_mode):raise ValueError('Setup lifecycle marker must be a real regular file')
    selection.real(marker,os.getuid(),'file')
    return {'kind':'clean',**rp.require_clean_off(rp.owner_home())}

def setup_environment(selected,action):
    if action=='initialize-local-identity':
        setup_lifecycle(selected,action)
        rp.require_services_absent((8080,8787,8090))
    else:
        rp.environment_guard(rp.owner_home(),(8080,8787,8090))

def setup_reader(selected,action,release,digest):
    if action=='initialize-local-identity' and coding_first_use(selected):
        return rp.verify_reader_release(release,digest,parallel_files=True)
    return rp.verify_reader_release(release,digest)

def verify_bound_frontier(binding,release,*,coding=False):
    if time.monotonic()>=binding['monotonicDeadline'] or time.time()*1000>=binding['expiresAt']:
        setup_refusal(coding,'approval-expired','Native approval expired before effect')
    target=binding['target'];selected=checked_setup(coding,'target-unverified',selection.select,release)
    if coding and (target['action']!='initialize-local-identity' or not coding_first_use(selected)):
        raise ValueError('Coding first-use frontier requires its selected preview')
    request={'action':target['action'],'change':target.get('change'),'checkpoint':target['checkpoint']}
    reader=checked_setup(coding,'reader-unverified',setup_reader,selected,request['action'],release,target['verifiedCheckpoint']['readerInventorySha256'])
    current=checked_setup(coding,'target-unverified',observation,selected,request,reader)
    if current!={k:v for k,v in target.items() if k!='verifiedCheckpoint'}:
        setup_refusal(coding,'target-unverified','Approved setup or root target changed before effect')
    if time.monotonic()>=binding['monotonicDeadline']:
        setup_refusal(coding,'approval-expired','Native approval expired during revalidation')

def coding_checkpoint(selected,checkpoint):
    expected=Path(selected['workspaceParent'])/'first-use-checkpoint'
    if checkpoint!=str(expected):raise ValueError('Coding first use requires the prepared checkpoint')
    selection.real(expected,os.getuid(),'directory')
    # Inventory performs a descriptor-relative no-follow scan. Admit only the
    # exact files produced for zero records before any digest or content read.
    import backup_inventory
    dirs={'.zeroos','ZeroOS',*('ZeroOS/'+name for name in backup_inventory.REQUIRED_DIRECTORIES)}
    files={'MANIFEST.sha256','BACKUP-INFO.txt','.zeroos/config.json',*backup_inventory.REQUIRED_FILES}
    def allowed(relative):
        if relative not in dirs|files:raise ValueError('Unexpected first-use checkpoint entry')
    try:
        scan=backup_inventory._scan(expected,allowed)
    except backup_inventory.InventoryError as error:
        raise ValueError('Unsafe first-use checkpoint entry') from error
    if set(scan.directories)!=dirs or set(scan.files)!=files:raise ValueError('Incomplete first-use checkpoint')
    for name in scan.directories:selection.real(expected/name,os.getuid(),'directory')
    for name in scan.files:
        if selection.real(expected/name,os.getuid(),'file').stat().st_size>65536:
            raise ValueError('Oversized first-use checkpoint record')

def observation(selected,request,reader):
    if request['action']=='initialize-local-identity' and coding_first_use(selected):
        coding_checkpoint(selected,request['checkpoint'])
    root=Path(selected['root']);config=Path(selected['configurationDirectory'])/'config.json'
    selection.real(root,os.getuid(),'directory');selection.real(config,os.getuid(),'file')
    identity=root/'identity'
    initializing=request['action']=='initialize-local-identity'
    if initializing and (identity.exists() or identity.is_symlink()):raise ValueError('Identity target already exists or is partial; no reset or retry')
    present=rp.identity_evidence(root)
    identity_state=None if present is None else {'storeId':present[0]['storeId'],'epoch':present[0]['epoch'],'revision':present[0]['revision'],'storeSha256':rp.sha(identity/'store.json'),'evidenceSha256':rp.sha(identity/rp.IDENTITY_EVIDENCE)}
    return {**({'setupLifecycle':setup_lifecycle(selected,request['action'])} if initializing else {}),'personalPreview':selected.get('personalPreview'),**({'personalAccess':selected['personalAccess']} if selected.get('personalAccess') is not None else {}),'identityState':identity_state,'action':request['action'],'change':request.get('change'),'uid':os.getuid(),'account':selected['account'],'home':selected['home'],
            'scope':selected['scope'],'root':rp.identity(root),'config':{'path':str(config),'sha256':rp.sha(config),'identity':rp.identity(config)},
            'identityTarget':str(identity),'identityAbsent':not (identity.exists() or identity.is_symlink()),'reader':reader,'checkpoint':request['checkpoint'],
            'checkpointManifestSha256':rp.sha(Path(request['checkpoint'])/'MANIFEST.sha256'),
            'checkpointInventory':rp.tree_inventory(Path(request['checkpoint']))['digest'],
            'correspondence':correspondence(root,Path(request['checkpoint'])/'ZeroOS',initializing),
            'destination':None if initializing else target_observation(request['change'].get('to') if request['change']['action']=='move' else request['change'].get('path',selected['root']))}

def checkpoint_selection(selected,checkpoint,digest,initializing=True,transition=None):
    """Read-only exact selection/correspondence frontier; grants no reader approval."""
    if initializing and coding_first_use(selected):coding_checkpoint(selected,checkpoint)
    backup=rp.real_directory(checkpoint,'Setup checkpoint')
    if selected['scope']=='preview' and Path(selected['workspaceParent']) not in backup.parents:raise ValueError('Preview checkpoint escapes its namespace')
    config=Path(selected['configurationDirectory'])/'config.json'
    copied=backup/'.zeroos/config.json'
    if not copied.is_file() or copied.is_symlink() or copied.read_bytes()!=(rp.layout_config_bytes(transition,'previous') if transition else config.read_bytes()):raise ValueError('Checkpoint must include the exact selected config')
    if initializing and ((backup/'ZeroOS/identity').exists() or (backup/'ZeroOS/identity').is_symlink()):raise ValueError('First setup checkpoint must prove Identity absence')
    if transition and (rp.sha(backup/'MANIFEST.sha256')!=transition['checkpoint']['manifestSha256'] or digest!=transition['reader']['inventorySha256']):raise ValueError('Recovery checkpoint or reader differs')
    coverage=transition['checkpoint']['correspondence'] if transition else correspondence(Path(selected['root']),backup/'ZeroOS',initializing)
    return backup,coverage

def qualify_checkpoint(selected,checkpoint,reader,digest,initializing=True,transition=None):
    """Existing full verify + temporary reconstruction, before the short human proof."""
    backup,coverage=checkpoint_selection(selected,checkpoint,digest,initializing,transition)
    import tempfile
    temporary=tempfile.mkdtemp(prefix='zeroos-setup-reader-',dir=selected['workspaceParent'] if selected['scope']=='preview' else None)
    if True:
        reader_home=selected['workspaceParent'] if coding_first_use(selected) else rp.owner_home()
        rp.run_reader(reader,'verify-zeroos-data-backup.sh',[backup],reader_home,temporary)
        output=rp.run_reader(reader,'restore-zeroos-data.sh',[backup],reader_home,temporary)
        report=rp.reader_report(output);restored=Path(report.get('temporary',''))
        if not restored.is_absolute() or Path(temporary) not in restored.parents:raise ValueError('Reader did not report a safe temporary reconstruction')
        receipt=selection.read_json(Path(report.get('qualification_receipt','')))
        rp.accept_qualification(receipt,report.get('qualification_overall'))
        rp.compatible_checkpoint(restored/'ZeroOS',receipt,reader=rp.verify_reader_release(reader,digest),manifest_sha=rp.sha(backup/'MANIFEST.sha256'))
        if initializing and (restored/'ZeroOS/identity').exists():raise ValueError('Reader manufactured Identity state')
        return {'path':str(backup),'manifestSha256':rp.sha(backup/'MANIFEST.sha256'),'readerInventorySha256':digest,'qualification':report['qualification_overall'],'correspondence':coverage,'retainedTemporary':str(restored)}

def run(channel,*,release):
    release=Path(release);request=channel.receive(time.monotonic()+30)
    action=request.get('action');initializing=action=='initialize-local-identity'
    keys={'version','action','readerInventorySha256','checkpoint'} | ({'change'} if action=='change-data-root' else set())
    if set(request)!=keys or type(request['version']) is not int or request['version']!=1 or action not in ('initialize-local-identity','change-data-root') or not isinstance(request['checkpoint'],str):raise ValueError('Unsupported setup request')
    selected=selection.select(release)
    if selected['mode']!='production-required':raise ValueError('This operation requires the explicit production-required profile')
    # Preview pending gate reads journals only under PR-F1 custody (namespace identity bound at selection).
    custody=None
    if selected['scope']=='preview':
        namespace=Path(selected['workspaceParent']);namespace_identity=rp.identity(namespace)
        custody=lambda path:read_preview_journal(namespace,path,namespace_identity)
    if action=='change-data-root':
        change=request['change']
        if not isinstance(change,dict) or set(change)-{'action','path','from','to','expectedConfiguredIdentity'} or change.get('action') not in ('select','create','adopt','repair','move'):raise ValueError('Unsupported root operation')
        for key in ('path','from','to'):
            if key in change and (not isinstance(change[key],str) or not change[key].startswith('/') or len(change[key])>4096 or '..' in Path(change[key]).parts):raise ValueError('Invalid exact root argument')
        if change['action']=='move':change.setdefault('from',selected['root'])
        change['expectedConfiguredIdentity']=hashlib.sha256(json.dumps([selected['root'],selected['root'],*rp.identity(selected['root'])],ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf-8')).hexdigest()
    digest=request['readerInventorySha256']
    reader=setup_reader(selected,action,release,digest)
    with exclusive_operation(selected['configurationDirectory'],release,selected['root']) as held:
        setup_environment(selected,action)
        observation(selected,request,reader)
        rp.require_no_pending(Path(selected['root']).parent,custody)
        transition=None
        checkpoint=qualify_checkpoint(selected,request['checkpoint'],release,digest,initializing,transition)
        coding=initializing and coding_first_use(selected)
        def describe():
            current=checked_setup(coding,'target-unverified',selection.select,release)
            if current!=selected:setup_refusal(coding,'target-unverified','Required selection changed')
            checked_setup(coding,'target-unverified',setup_environment,current,action)
            if checked_setup(coding,'reader-unverified',setup_reader,selected,action,release,digest)!=reader:
                setup_refusal(coding,'reader-unverified','Exact reader changed')
            return {**checked_setup(coding,'target-unverified',observation,selected,request,reader),'verifiedCheckpoint':checkpoint}
        def effect(binding):
            # Controller input is inherited for a final nonblocking EOF/cancellation check
            # at the Node effect frontier. Request bytes use a separate owned pipe.
            incoming=os.dup(channel.incoming);os.set_blocking(incoming,False)
            from owned_runtime import resolve_owned_node
            process=subprocess.Popen([resolve_owned_node(release),'--import',str(release/'node_modules/tsx/dist/loader.mjs'),str(release/'scripts/identity-setup-effect.mjs'),str(incoming)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,pass_fds=tuple([incoming,*held]),cwd=release)
            try:out,err=process.communicate(encoded(binding))
            finally:os.close(incoming)
            if process.returncode:
                reason=coding_child_refusal(process.returncode,out,binding) if coding else None
                if reason:raise CodingFirstUseRefusal(reason)
                if coding:raise ValueError('Coding setup outcome unconfirmed')
                raise ValueError('Setup outcome unconfirmed; preserve partial state: '+err.decode(errors='replace')[-1000:])
            result=json.loads(out)
            if result.get('operationId')!=binding['operationId'] or result.get('state')!='completed':raise ValueError('Setup completion unconfirmed')
            if not coding:channel.send({'kind':'result',**result})
            return result
        return confirm(channel,describe,effect,coding=coding)

def main():
    channel=None
    try:
        if sys.argv[1:] in (['--verify-bound-frontier'],['--verify-coding-first-use-frontier']):
            raw=sys.stdin.buffer.read(65537)
            if len(raw)>65536:raise ValueError('Bound frontier frame too large')
            binding=json.loads(raw,object_pairs_hook=unique)
            coding=sys.argv[1]=='--verify-coding-first-use-frontier'
            try:verify_bound_frontier(binding,Path(__file__).resolve().parents[1],coding=coding)
            except CodingFirstUseRefusal as error:
                if not coding:raise
                sys.stdout.buffer.write(encoded({'kind':'coding-first-use-pre-effect','operationId':binding['operationId'],
                    'approvalDigest':hashlib.sha256(raw).hexdigest(),'reason':error.reason}))
                return CODING_PRE_EFFECT_EXIT
            return 0
        if len(sys.argv)!=1:raise ValueError('No command-line setup overrides supported')
        channel=Channel(sys.stdin.fileno(),sys.stdout.fileno())
        run(channel,release=Path(__file__).resolve().parents[1]);return 0
    except (ValueError,OSError,KeyError,TypeError,rp.PromotionError,subprocess.SubprocessError) as error:
        if channel:
            try:channel.send({'kind':'refused','message':str(error)})
            except (OSError,ValueError):pass
        return 1
if __name__=='__main__':sys.exit(main())
