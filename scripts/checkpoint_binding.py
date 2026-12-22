"""Read-only correspondence with existing Backup capture semantics.

No restore, store write, migration or authority is granted here. The exact reader
must independently verify and reconstruct the complete checkpoint afterward.
"""
import copy,hashlib,json,os,re,stat
from pathlib import Path
import backup_inventory as backup
import restore_promotion as rp

# Connection08 F-R1: the exact temp name the Identity writer uses for store.json (`store.json.tmp-<uuid4>`), which a
# killed writer can leave behind. Excluded only directly in identity/ and only as an unlinked regular file.
IDENTITY_STORE_TEMP=re.compile(r'store\.json\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')

def payload(root,*,omit_capture=False,omit_runtime=False):
    root=Path(root);rows=[]
    for current,dirs,files in os.walk(root,followlinks=False):
        relative=Path(current).relative_to(root)
        dirs[:]=sorted(name for name in dirs if not backup.excluded_data_tree(str(relative/name), True)
                       and str(relative/name)!='biovault/.health-staging'
                       and not (omit_runtime and str(relative/name)=='runtime')
                       and not (omit_capture and str(relative/name)=='coding/managed-capture'))
        for name in sorted(dirs+files):
            item=Path(current)/name;rel=str(item.relative_to(root));info=item.lstat()
            if name=='.DS_Store' or (rel.startswith('biovault/.health-current-') and name.endswith('.tmp')):continue
            if stat.S_ISLNK(info.st_mode):raise ValueError('Checkpoint correspondence refuses symlinks')
            if stat.S_ISDIR(info.st_mode):rows.append([rel,'directory',info.st_mode&0o7777])
            elif stat.S_ISREG(info.st_mode):
                if rel in ('identity/store.json','identity/'+rp.IDENTITY_EVIDENCE):continue
                if omit_runtime and rel=='CONTENT-INVENTORY.json':continue  # Derived inventory is independently verified for schema4.
                if info.st_nlink!=1:raise ValueError('Checkpoint correspondence refuses linked files')
                if str(relative)=='identity' and IDENTITY_STORE_TEMP.fullmatch(name):continue
                rows.append([rel,'file',info.st_mode&0o7777,info.st_size,rp.sha(item)])
            else:raise ValueError('Checkpoint correspondence refuses special entries')
    return sorted(rows)

def configuration_only(captured):
    info=Path(captured).parent/'BACKUP-INFO.txt'
    try: item=info.lstat()
    except FileNotFoundError:return False  # Existing direct/legacy capture callers.
    if not stat.S_ISREG(item.st_mode) or item.st_nlink!=1 or item.st_size>65536:raise ValueError('Unsafe checkpoint metadata')
    lines=info.read_text().splitlines()
    if 'backupSchemaVersion=4' not in lines:return False
    # Do not infer exclusions from an unverified flag. The closed schema4 reader
    # verifies the entire archive, exact config-only policy and content layout.
    verified,_=backup.verify_backup(info.parent,validate_json=True)
    return not verified.include_runtime and '.zeroos/config.json' in verified.payload_files

def correspondence(source,captured,initializing):
    source=Path(source);captured=Path(captured)
    live=rp.identity_evidence(source);saved=rp.identity_evidence(captured)
    if initializing:
        if live is not None or saved is not None:raise ValueError('First setup requires verified Identity absence')
        identity='absent'
    else:
        if (live is None)!=(saved is None):raise ValueError('Checkpoint Identity presence differs')
        identity='absent'
        if live is not None:
            current,origin=live;prior,evidence=saved
            if current['authRun']['state']!='clean':raise ValueError('Current Identity is not cleanly retired')
            comparable=copy.deepcopy(prior);close_delta=False
            if comparable!=current:
                if prior['authRun']['state']!='open' or current['revision']!=prior['revision']+1 or not current['authRun']['closedAt']:raise ValueError('Identity changed beyond clean finalization')
                comparable['revision']=current['revision'];comparable['authRun']['state']='clean';comparable['authRun']['closedAt']=current['authRun']['closedAt'];close_delta=True
            if comparable!=current:raise ValueError('Checkpoint Identity content differs')
            if evidence['storeId']!=current['storeId'] or evidence['epoch']!=current['epoch'] or evidence['operationId'] is None:raise ValueError('Checkpoint lacks existing protected capture evidence')
            identity='protected-capture-plus-one-clean-close' if close_delta else 'protected-capture'
    extra_capture=not (source/'coding/managed-capture').exists() and (captured/'coding/managed-capture').exists()
    omit_runtime=configuration_only(captured)
    left=payload(source,omit_runtime=omit_runtime);right=payload(captured,omit_capture=extra_capture,omit_runtime=omit_runtime)
    if left!=right:raise ValueError('Checkpoint Studio payload differs from the stopped root')
    return {'identity':identity,'payloadEntries':len(left),'payloadSha256':hashlib.sha256(json.dumps(left,separators=(',',':')).encode()).hexdigest(),
            'existingBackupExclusions':True,'managedCaptureRequiresMatchedReader':extra_capture,**({'configurationOnlyRuntimeExcluded':True} if omit_runtime else {})}
