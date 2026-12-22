"""Read-only closed layout contract. Owning Node parsers qualify content; no initializer."""
import base64,hashlib,json,os,stat,re,unicodedata
from datetime import datetime
from pathlib import Path
BASE=Path(__file__).resolve().parents[1]
CONTRACT_PATH='shared/contracts/contentLayout.json'
RAW=__loader__.get_data(CONTRACT_PATH) if __file__.startswith('/embedded/') else (BASE/CONTRACT_PATH).read_bytes()
if hashlib.sha256(RAW).hexdigest()!='f870f17168a09468591f758bf12173360b553167163b72218b4fdc9dfc974458':raise ValueError('Content reader contract changed')
CONTRACT=json.loads(RAW)
def regular(p,limit=8*1024*1024):
    p=Path(p);fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_size>limit:raise ValueError('Unsafe content record')
        data=bytearray()
        while True:
            part=os.read(fd,65536)
            if not part:break
            data.extend(part)
            if len(data)>limit:raise ValueError('Content record too large')
        a=os.fstat(fd);n=p.lstat()
        if (s.st_dev,s.st_ino)!=(n.st_dev,n.st_ino) or (s.st_size,s.st_mtime_ns,s.st_ctime_ns)!=(a.st_size,a.st_mtime_ns,a.st_ctime_ns):raise ValueError('Content changed')
        return bytes(data)
    finally:os.close(fd)
def record(p,limit=8192):return json.loads(regular(p,limit))
def directory(p):
    p=Path(p);s=p.lstat()
    if not stat.S_ISDIR(s.st_mode) or p.resolve()!=p:raise ValueError('Unsafe content directory')
def exact(v,keys):return isinstance(v,dict) and set(v)==set(keys)
def read_layout(root,expected=None):
    root=Path(root);directory(root);meta=record(root/'.zeroos-root.json')
    if not isinstance(meta,dict) or meta.get('product')!='zeroOS' or type(meta.get('layoutVersion')) is not int or meta['layoutVersion'] not in (1,2) or not isinstance(meta.get('createdAt'),str) or (expected is not None and meta['layoutVersion']!=expected):raise ValueError('Layout mismatch')
    try:datetime.fromisoformat(meta['createdAt'].replace('Z','+00:00'))
    except ValueError:raise ValueError('Invalid creation time')
    for n in ('.zeroos-layout-incomplete.json','.zeroos-relocation-incomplete.json'):
        if os.path.lexists(root/n):raise ValueError('Incomplete transition')
    if meta['layoutVersion']==1:
        if any(os.path.lexists(root/n) for n in ['content-layout.json','personal','CONTENT-INVENTORY.json']):raise ValueError('Forward content under legacy layout')
        return {'layoutVersion':1}
    if regular(root/'.zeroos-root',1)!=b'':raise ValueError('Invalid marker')
    v=record(root/'content-layout.json',CONTRACT['registeredLimits']['descriptorBytes'])
    registered=isinstance(v,dict) and type(v.get('version')) is int and v['version']==2
    if not exact(v,['version','kind','layoutVersion','storeId','revision','partitions']) or type(v['version']) is not int or v['version'] not in (1,2) or v['kind']!='zeroos-content-layout' or type(v['layoutVersion']) is not int or v['layoutVersion']!=2 or type(v['revision']) is not int or v['revision']<1 or (not registered and v['revision']!=1) or not isinstance(v['partitions'],list) or not (len(v['partitions'])<CONTRACT['registeredLimits']['accounts']) or (not registered and len(v['partitions'])!=0):raise ValueError('Invalid descriptor')
    directory(root/'personal');directory(root/'identity')
    s=record(root/'identity/store.json',CONTRACT['registeredLimits']['identityBytes'])
    if not isinstance(s,dict) or type(s.get('schemaVersion')) is not int or s.get('schemaVersion') not in (2,3,4,5,6,7,8,9,10,11,12,13) or s.get('kind')!='zeroos-identity' or not isinstance(s.get('storeId'),str) or type(s.get('epoch')) is not int or s['epoch']<0 or s['epoch']>9007199254740991 or v['storeId']!=s['storeId'] or registered!=(s['schemaVersion']==4 or s['schemaVersion'] in (5,6,7,8,9,10,11,12,13) and 'management' in s):raise ValueError('Invalid Identity metadata')  # Connection08: at 5+ registered is the management shape
    accounts={}
    if registered:
        rows=s.get('accounts')
        if not isinstance(rows,list) or not (1<=len(rows)<=CONTRACT['registeredLimits']['accounts']) or not isinstance(rows[0],dict) or rows[0].get('id')!='studio':raise ValueError('Invalid registered accounts')
        # partitions = registered people only (ruling 21: no foundation slot; ruling 19: no migration)
        if len(rows)!=1+len(v['partitions']):raise ValueError('Invalid registered accounts')
        for i,row in enumerate(rows):
            if not isinstance(row,dict) or not isinstance(row.get('id'),str) or row['id'] in accounts:raise ValueError('Duplicate account')
            if i>=1 and (not exact(row,['id','template','displayName','lifecycle','reason','hold','revision','partitionId','remote']) or not re.fullmatch('person_[a-f0-9]{32}',row['id']) or row['template']!='User'):raise ValueError('Invalid ordinary account')
            accounts[row['id']]=row
    principals=set();partitions=set();paths=set()
    for p in v['partitions']:
        if not exact(p,['principal','relativePath','partitionId','profile']) or p['profile']!=CONTRACT['profile'] or not isinstance(p['partitionId'],str) or not re.fullmatch(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}',p['partitionId']):raise ValueError('Unknown content profile')
        if not registered or not isinstance(p['principal'],str) or not re.fullmatch('person_[a-f0-9]{32}',p['principal']) or not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}',p['partitionId']) or p['relativePath']!='personal/'+p['partitionId'] or accounts.get(p['principal'],{}).get('partitionId')!=p['partitionId']:raise ValueError('Registered binding differs')
        if p['principal'] in principals or p['partitionId'] in partitions or p['relativePath'] in paths:raise ValueError('Duplicate content binding')
        principals.add(p['principal']);partitions.add(p['partitionId']);paths.add(p['relativePath'])
        directory(root/p['relativePath']);m=record(root/p['relativePath']/'partition.json')
        if not exact(m,['version','kind','principal','storeId','partitionId']) or type(m['version']) is not int or m['version']!=2 or m['kind']!='zeroos-content-partition' or m['principal']!=p['principal'] or m['partitionId']!=p['partitionId'] or m['storeId']!=s['storeId']:raise ValueError('Identity correspondence mismatch')
    if set('personal/'+name for name in os.listdir(root/'personal'))!=paths:raise ValueError('Undeclared Personal partition')
    return {'layoutVersion':2,'descriptorVersion':v['version'],'storeId':s['storeId'],'epoch':s['epoch'],'partitions':v['partitions'],'descriptorDigest':hashlib.sha256(regular(root/'content-layout.json',CONTRACT['registeredLimits']['descriptorBytes'])).hexdigest()}

def library_record(target):
    # Independent parser for the immutable per-person document and its filename binding.
    if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json',target.name):
        raise ValueError('Bad Personal Library filename')
    data=regular(target,4*((512*1024+2)//3)+2048)
    value=json.loads(data.decode('utf-8'))
    if not exact(value,['schemaVersion','revision','id','name','contentBase64']) or value['id']!=target.stem:
        raise ValueError('Bad Personal Library record')
    if any(type(value[key]) is not int or value[key]!=1 for key in ('schemaVersion','revision')):
        raise ValueError('Bad Personal Library version')
    label=value['name'];encoded=value['contentBase64']
    if not isinstance(label,str) or not label.strip() or label in ('.','..') or any(
            ch in '/\\' or unicodedata.category(ch) in ('Cc','Cf','Cs') for ch in label) or len(label.encode('utf-8'))>255:
        raise ValueError('Bad Personal Library name')
    if not isinstance(encoded,str):raise ValueError('Bad Personal Library bytes')
    raw=base64.b64decode(encoded,validate=True)
    if len(raw)>512*1024 or base64.b64encode(raw).decode('ascii')!=encoded:
        raise ValueError('Bad Personal Library bytes')
    return data,value,len(raw)

def personal_memory_record(target):
    data=regular(target,1024*1024)
    value=json.loads(data.decode('utf-8'))
    def integer(n):
        return type(n) is int and 0<=n<=9007199254740991
    def text(s,limit):
        # ECMAScript trim set (Unicode space separators, line terminators and BOM).
        whitespace='\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
        return isinstance(s,str) and s==s.strip(whitespace) and 0<len(s.encode('utf-16-le'))<=limit*2
    if (not exact(value,['schemaVersion','revision','savedAt','memories']) or not integer(value['schemaVersion']) or value['schemaVersion']!=1
            or not integer(value['revision']) or not integer(value['savedAt']) or not isinstance(value['memories'],list)
            or not 0<len(value['memories'])<=min(256,value['revision'])):
        raise ValueError('Invalid Personal Memory store')
    ids=set()
    for note in value['memories']:
        if (not exact(note,['id','title','body','class','kind','scope','status','createdAt','updatedAt','tags','provenance'])
                or not isinstance(note['id'],str) or not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',note['id'])
                or note['id'] in ids or not text(note['title'],240) or not text(note['body'],20000)
                or (note['class'],note['kind'],note['scope'])!=('E','fact','personal') or note['tags']!=[]
                or note['provenance']!={'sourceType':'manual','createdBy':'user'} or note['status'] not in ('active','archived')
                or not integer(note['createdAt']) or not integer(note['updatedAt']) or not note['createdAt']<=note['updatedAt']<=value['savedAt']):
            raise ValueError('Invalid Personal Memory note')
        ids.add(note['id'])
    return data,value

def personal_biovault_record(target):
    data=regular(target,1024*1024)
    v=json.loads(data.decode('utf-8'))
    def natural(n):
        return type(n) is int and 0<=n<=9007199254740991
    def quantity(n):
        return type(n) in (int,float) and 0<n<=1000
    if (not exact(v,['schemaVersion','revision','heightCm','measurements'])
            or not natural(v['schemaVersion']) or v['schemaVersion']!=1
            or not natural(v['revision']) or v['revision']<1
            or (v['heightCm'] is not None and not quantity(v['heightCm']))
            or not isinstance(v['measurements'],list) or len(v['measurements'])>min(512,v['revision'])):
        raise ValueError('Invalid Personal BioVault')
    ids=set()
    for m in v['measurements']:
        if (not isinstance(m,dict) or not exact(m,['id','kg','date','createdAt']+(['time'] if 'time' in m else []))
                or not isinstance(m['id'],str) or not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',m['id'])
                or m['id'] in ids or not quantity(m['kg']) or not natural(m['createdAt'])
                or not isinstance(m['date'],str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}',m['date'])
                or ('time' in m and (not isinstance(m['time'],str) or not re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]',m['time'])))):
            raise ValueError('Invalid Personal BioVault measurement')
        datetime.fromisoformat(m['date']) # Validate the actual calendar date, including leap days.
        ids.add(m['id'])
    return data,v

def validate_inventory(root):
    root=Path(root);layout=read_layout(root,2);v=record(root/'CONTENT-INVENTORY.json',16*1024*1024)
    if not exact(v,['objects','version','kind','captureId','layoutVersion','storeId','epoch','descriptorDigest','local','partitions','exclusions']) or type(v['version']) is not int or v['version'] not in (layout['descriptorVersion'],3,4,5,6,7,8,9,10) or v['kind']!='zeroos-content-inventory':raise ValueError('Invalid content inventory')
    if not isinstance(v['captureId'],str) or not re.fullmatch(r'[0-9a-f-]{36}',v['captureId']):raise ValueError('Invalid capture identity')
    for key in ['layoutVersion','storeId','epoch','descriptorDigest']:
        if v[key]!=layout[key]:raise ValueError('Inventory authority differs')
    if v['exclusions']!=['models','runtime-unless-requested','machine-local-session','private-import-staging']:raise ValueError('Invalid exclusions')
    names=CONTRACT['requiredLocalStores']+CONTRACT['optionalLocalStores']
    if not isinstance(v['local'],list) or len(v['local'])!=len(names):raise ValueError('Invalid local inventory')
    for name,row in zip(names,v['local']):
        if (root/name).parent.exists():directory((root/name).parent)
        if not os.path.lexists(root/name):
            lazy=v['version']>=3 and name in CONTRACT['lazyLocalStores']
            if (name in CONTRACT['requiredLocalStores'] and not lazy) or row!={'path':name,'state':'absent','reason':'absent-at-capture' if lazy else 'not-initialized'}:raise ValueError('Required local store absent')
        else:
            data=regular(root/name);item=json.loads(data)
            expected={'path':name,'state':'present','sha256':hashlib.sha256(data).hexdigest(),'schemaVersion':item.get('schemaVersion')}
            if 'revision' in item:expected['revision']=item['revision']
            if row!=expected:raise ValueError('Local inventory differs')
    if not isinstance(v['partitions'],list) or len(v['partitions'])!=len(layout['partitions']):raise ValueError('Invalid partition inventory')
    for part,declared in zip(v['partitions'],layout['partitions']):
        if not exact(part,['principal','partitionId','relativePath','profile','stores']) or any(part[k]!=declared[k] for k in ['principal','partitionId','relativePath','profile']):raise ValueError('Partition inventory differs')
        base=root/declared['relativePath']
        entries=set(os.listdir(base));expected={'partition.json','conversations','projects'}
        documents=[]
        if 'library' in entries and v['version']>=4:
            expected.add('library');directory(base/'library')
            documents=sorted(os.listdir(base/'library'))
            if len(documents)>32:raise ValueError('Too many Personal Library records')
        memory='memory.json' in entries and v['version']>=5
        if memory:expected.add('memory.json')
        vault='biovault.json' in entries and v['version']>=6
        if vault:expected.add('biovault.json')
        gallery='imagine.json' in entries and v['version']>=7
        if gallery:expected.add('imagine.json')
        from personal_media_content import NAMESPACES, read_namespace
        forward=[]
        if v['version']>=10:
            for namespace in NAMESPACES:
                if namespace in entries:
                    expected.add(namespace)
                    forward.extend(read_namespace(base,namespace))
        if entries!=expected:raise ValueError('Unknown Personal content')
        names=CONTRACT['requiredStores']+['library/'+name for name in documents]+(['memory.json'] if memory else [])+(['biovault.json'] if vault else [])+(['imagine.json'] if gallery else [])
        if not isinstance(part['stores'],list) or len(part['stores'])!=len(names)+len(forward):raise ValueError('Invalid stores')
        total=0
        workspace_value=None;gallery_value=None
        for name,row in zip(names,part['stores']):
            target=base/name;directory(target.parent)
            if name in CONTRACT['requiredStores']:
                if os.listdir(target.parent)!=[target.name]:raise ValueError('Unsettled Personal files')
                limit=CONTRACT['personalConversationBytes'] if name=='conversations/user.json' and v['version']>=8 else 8*1024*1024
                data=regular(target,limit);value=json.loads(data)
                if name=='conversations/user.json':workspace_value=value
            elif name=='imagine.json':
                from personal_imagine_content import personal_imagine_record
                data,value=personal_imagine_record(target)
                gallery_value=value
            elif name=='biovault.json':
                data,value=personal_biovault_record(target)
            elif name=='memory.json':
                data,value=personal_memory_record(target)
            else:
                data,value,size=library_record(target)
                total+=size
                if total>8*1024*1024:raise ValueError('Personal Library storage limit exceeded')
            expected={'path':name,'state':'present','sha256':hashlib.sha256(data).hexdigest(),'schemaVersion':value.get('schemaVersion'),'revision':value.get('revision')}
            if row!=expected or (name not in CONTRACT['requiredStores'] and
                    (type(row.get('schemaVersion')) is not int or type(row.get('revision')) is not int)):
                raise ValueError('Personal inventory differs')
        if part['stores'][len(names):]!=[row for _,row in forward]:raise ValueError('Personal media inventory differs')
        if forward:
            images={row['id']:row for row in (gallery_value or {}).get('images',[])}
            for row,_ in forward:
                if row['kind']=='imagine':images[row['id']]=row
            if len({row['requestId'] for row in images.values()})!=len(images):raise ValueError('Personal image request identity differs')
            gallery_value={'schemaVersion':2,'images':list(images.values())}
        from personal_imagine_content import validate_personal_image_references
        validate_personal_image_references(workspace_value,gallery_value,v['version'])
    objects={}
    def visit(parent):
        directory(parent)
        for target in parent.iterdir():
            relative=target.relative_to(root).as_posix()
            if relative=='CONTENT-INVENTORY.json':continue
            if target.is_symlink():raise ValueError('Linked inventory object')
            if target.is_dir():
                objects[relative]={'type':'directory'};visit(target)
            else:
                fd=os.open(target,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
                try:
                    before=os.fstat(fd);h=hashlib.sha256();size=0
                    if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1:raise ValueError('Unsafe inventory object')
                    while True:
                        chunk=os.read(fd,1024*1024)
                        if not chunk:break
                        size+=len(chunk);h.update(chunk)
                    after=os.fstat(fd);named=target.lstat()
                    if (before.st_dev,before.st_ino)!=(named.st_dev,named.st_ino) or (before.st_size,before.st_mtime_ns,before.st_ctime_ns)!=(size,after.st_mtime_ns,after.st_ctime_ns):raise ValueError('Inventory object changed')
                    objects[relative]={'type':'file','bytes':size,'sha256':h.hexdigest()}
                finally:os.close(fd)
    visit(root)
    if v['objects']!=objects:raise ValueError('Captured object inventory differs')
    # Content formats/references still require the existing Node owner parsers.
    return layout

def assert_selected_layout(root,version):
    root=Path(root)
    if version==2:return read_layout(root,2)
    if version!=1:raise ValueError('Unsupported selected layout')
    if any(os.path.lexists(root/n) for n in ['personal','content-layout.json','CONTENT-INVENTORY.json','.zeroos-layout-incomplete.json']):raise ValueError('Forward content under legacy selection')
    if os.path.lexists(root/'.zeroos-root.json'):read_layout(root,1)


def reader_capability(release):
    """Call only after release inventory verification, or for source-only tests.

    Metadata advertises support; the immutable inventory and independently computed
    owner-source fingerprint bind it. A checkpoint cannot select its reader sources.
    """
    release=Path(release)
    metadata=release/'content-layout-capabilities.json'
    # Historical artifact recognition is distinct from this process's reader
    # support. Each accepted target contract has an exact paired capability;
    # target owner bytes still determine the fingerprint used by promotion.
    contracts={
        '02123b1575c0636a9569ca909df2b9855a4472750b8f3d1c80fd8f568f0ad85d':
            {'version':1,'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        'd34ead95a121dd8745293bc53b33db14cb4f34f526910dabe0be2e0ee730dc2a':
            {'version':2,'inventoryVersions':[1,2,3],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '1e1bbc7750209bcc4bb5c25f79f6256f19934eaa2c8eee72364cec51797e501a':
            {'version':3,'inventoryVersions':[1,2,3,4],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '1c5669628731735bccfbc412fde5900b91be3683d6b03b91c430382f4ab374df':
            {'version':4,'inventoryVersions':[1,2,3,4,5],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '5a570adcde27097bfdf481ed7ee7e1fbe5085f8baf753f60063d55e16a31cd13':
            {'version':5,'inventoryVersions':[1,2,3,4,5,6],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '5bdbe2f10488bffe7464694d415965692b0507b3b15033bb47a5a220ea307ece':
            {'version':6,'inventoryVersions':[1,2,3,4,5,6,7],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '19fe1af46baacacd80841ed8351efd9bdf2be2cf67c6a5689e6b8be213dcceb3':
            {'version':7,'inventoryVersions':[1,2,3,4,5,6,7,8],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '859e13b551a953f7d4e15df2d392ce83fb49c1e9fe459d81f1d3c484913965e4':
            {'version':8,'inventoryVersions':[1,2,3,4,5,6,7,8,9],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '4795ebae5f4f04eb14adc1cf7e104f54a534d8aaedbe1ef2d6374652798a89c7':
            {'version':8,'inventoryVersions':[1,2,3,4,5,6,7,8,9],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '43e012bcb84d63195aee278d84c44add4242b02e02053ac102334ce6ca66fed5':
            {'version':8,'inventoryVersions':[1,2,3,4,5,6,7,8,9],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        '1c6aefc33e2c04007afe7a88036e6ff648f1e5a18f6b3dd273783166cb377c5a':
            {'version':8,'inventoryVersions':[1,2,3,4,5,6,7,8,9],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        'c0b055e4e93cbddc44057a24cc564ba19987b0779f6b1c84aae735f9158ca29f':
            {'version':8,'inventoryVersions':[1,2,3,4,5,6,7,8,9],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
        'f870f17168a09468591f758bf12173360b553167163b72218b4fdc9dfc974458':
            {'version':9,'inventoryVersions':[1,2,3,4,5,6,7,8,9,10],'layouts':[1,2],'descriptorVersions':[1,2],'profiles':['personal-text-projects-v1'],
             'backupSchemas':[2,3,4],'promotionContracts':['zeroos-protected-checkpoint-v1','zeroos-protected-checkpoint-v2']},
    }
    contract=regular(release/'shared/contracts/contentLayout.json',8192)
    expected=contracts.get(hashlib.sha256(contract).hexdigest())
    if expected is None:raise ValueError('Unknown reader contract')
    raw=regular(metadata,8192)
    # JSON canonical equality alone would admit bools as integers in Python.
    if json.dumps(json.loads(raw),sort_keys=True,separators=(',',':'))!=json.dumps(expected,sort_keys=True,separators=(',',':')):
        raise ValueError('Unsupported reader capability')
    # Parse this file list only after the complete contract matches a known pin.
    hashes=[[name,hashlib.sha256(regular(release/name,16*1024*1024)).hexdigest()] for name in json.loads(contract)['readerFiles']]
    fingerprint=hashlib.sha256(json.dumps(hashes,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
    return {'capabilitySha256':hashlib.sha256(raw).hexdigest(),'readerFingerprint':fingerprint}
