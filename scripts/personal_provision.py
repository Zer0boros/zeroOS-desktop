"""Closed layout transition helper of identity_setup, never an HTTP initializer.

The existing worker owns retirement locks, checkpoint qualification and native
one-use approval. This helper prepares private evidence and publishes only an
empty Personal parent (Owner ruling 21: no content foundation slot). Same-user malicious code is outside pipe custody.
"""
import base64,hashlib,json,os,re,stat,subprocess,uuid,shutil
from pathlib import Path
import content_layout as content
import restore_promotion as rp
from checkpoint_binding import payload

MARKER='.zeroos-layout-incomplete.json'
PROFILE='personal-text-projects-v1'

def encode(value):return (json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False)+'\n').encode()
def digest(data):return hashlib.sha256(data).hexdigest()
def exclusive(file,data,fault=None,label='file'):
    def at(point):
        if fault:fault(label+'-'+point)
    at('before-open')
    fd=os.open(file,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        at('after-open')
        with os.fdopen(fd,'wb',closefd=False) as out:
            at('before-write');out.write(data);out.flush();at('after-write');at('before-file-fsync');os.fsync(fd);at('after-file-fsync')
    finally:os.close(fd)
    at('before-dir-fsync');rp.fsync_dir(Path(file).parent);at('after-dir-fsync')
def corpus(root):
    # Existing capture exclusions only. Identity is separately bound byte-for-byte.
    return [r for r in payload(root) if r[0] not in ('.zeroos-root.json',MARKER,'content-layout.json') and r[0].split('/')[0]!='personal']
def fixed_stage(root,operation):
    if not isinstance(operation,str) or not re.fullmatch('[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}',operation):raise ValueError('Invalid layout operation')
    return Path(root).parent/('.zeroos-layout-'+operation)

def prepare(selected,checkpoint,reader,*,qualify):
    root=Path(selected['root']);config=Path(selected['configurationDirectory'])/'config.json'
    content.read_layout(root,1)
    raw=content.regular(config,8192);value=json.loads(raw)
    if value!={'dataRoot':str(root),'layoutVersion':1}:raise ValueError('Provisioning requires exact layout1 selection')
    current=rp.identity_evidence(root)
    if current is None or current[0]['authRun']['state']!='clean':raise ValueError('Retired existing Identity required')
    if root.stat().st_dev!=root.parent.stat().st_dev:raise ValueError('Personal staging requires the root and its sibling on one filesystem')
    if shutil.disk_usage(root.parent).free<16*1024*1024:raise ValueError('Insufficient staging headroom')
    original_corpus=corpus(root)
    operation=str(uuid.uuid4());stage=fixed_stage(root,operation);stage.mkdir(mode=0o700);rp.fsync_dir(stage.parent)
    (stage/'personal').mkdir(mode=0o700);rp.fsync_dir(stage)
    store=current[0]
    descriptor=encode({'version':1,'kind':'zeroos-content-layout','layoutVersion':2,'storeId':store['storeId'],'revision':1,'partitions':[]})
    exclusive(stage/'content-layout.json',descriptor)
    parser=qualify(root,stage)
    if parser!={'storeId':store['storeId'],'epoch':store['epoch'],'revision':store['revision'],'storeSha256':rp.sha(root/'identity/store.json')}:raise ValueError('Owning parser or Identity changed during staging')
    if corpus(root)!=original_corpus:raise ValueError('Local corpus changed during parser qualification')
    meta=content.regular(root/'.zeroos-root.json',4096);next_meta=encode({**json.loads(meta),'layoutVersion':2});next_config=encode({**value,'layoutVersion':2})
    def bound(data,version):return {'bytes':base64.b64encode(data).decode(),'sha256':digest(data),'layoutVersion':version}
    proposal={'version':1,'kind':'zeroos-layout-transition','operationId':operation,'rootIdentity':rp.identity(root),'root':str(root),
              'config':{'path':str(root),'sha256':digest(raw)},'configFileIdentity':rp.identity(config),
              'layoutConfig':{'version':1,'previous':bound(raw,1),'next':bound(next_config,2),'mode':stat.S_IMODE(config.stat().st_mode)},
              'originalMarker':base64.b64encode(meta).decode(),'nextMarker':base64.b64encode(next_meta).decode(),
              'identity':parser,'evidenceSha256':rp.sha(root/'identity'/rp.IDENTITY_EVIDENCE),
              'personalIdentity':rp.identity(stage/'personal'),'personalInventory':rp.tree_inventory(stage/'personal')['digest'],
              'descriptorSha256':digest(descriptor),'corpus':original_corpus,'checkpoint':checkpoint,'reader':reader}
    exclusive(stage/'preparation.json',encode(proposal));rp.fsync_dir(stage)
    return {'operationId':operation,'preparationSha256':rp.sha(stage/'preparation.json'),'stageIdentity':rp.identity(stage)}

def qualify_with_reader(root,stage,release):
    from owned_runtime import resolve_owned_node
    release=Path(release)
    result=subprocess.run([resolve_owned_node(release),'--import',str(release/'node_modules/tsx/dist/loader.mjs'),str(release/'scripts/personal-provision-qualify.ts'),str(root),str(stage)],cwd=release,check=True,capture_output=True,text=True)
    return json.loads(result.stdout)

def observe(selected,prepared):
    root=Path(selected['root']);stage=fixed_stage(root,prepared['operationId']);config=Path(selected['configurationDirectory'])/'config.json'
    content.directory(root);content.directory(root/'identity');content.directory(config.parent);content.directory(stage)
    if rp.identity(stage)!=prepared['stageIdentity'] or digest(content.regular(stage/'preparation.json',16*1024*1024))!=prepared['preparationSha256']:raise ValueError('Prepared transition changed')
    proposal=content.record(stage/'preparation.json',16*1024*1024)
    if proposal['kind']!='zeroos-layout-transition' or proposal['version']!=1 or proposal['operationId']!=prepared['operationId'] or proposal['root']!=str(root) or rp.identity(root)!=proposal['rootIdentity']:raise ValueError('Transition root changed')
    for which in ('previous','next'):rp.layout_config_bytes(proposal,which)
    if digest(content.regular(root/'identity/store.json'))!=proposal['identity']['storeSha256'] or digest(content.regular(root/'identity'/rp.IDENTITY_EVIDENCE,4096))!=proposal['evidenceSha256']:raise ValueError('Transition Identity changed')
    if corpus(root)!=proposal['corpus']:raise ValueError('Existing local corpus changed')
    cfg=content.regular(config,8192);meta=content.regular(root/'.zeroos-root.json',4096)
    config_new=cfg==rp.layout_config_bytes(proposal,'next');config_old=cfg==rp.layout_config_bytes(proposal,'previous')
    meta_new=meta==base64.b64decode(proposal['nextMarker']);meta_old=meta==base64.b64decode(proposal['originalMarker'])
    if config_old and rp.identity(config)!=proposal['configFileIdentity']:raise ValueError('Original config identity changed')
    if not (config_new or config_old) or not(meta_new or meta_old):raise ValueError('Transition config or metadata differs')
    where=[]
    for label,parent in [('staged',stage),('published',root)]:
        target=parent/'personal'
        if os.path.lexists(target):
            content.directory(target)
            if rp.identity(target)!=proposal['personalIdentity'] or rp.tree_inventory(target)['digest']!=proposal['personalInventory']:raise ValueError('Personal target changed')
            where.append(label)
    if len(where)!=1:raise ValueError('Personal publication identity is ambiguous')
    descriptor=content.regular(stage/'content-layout.json',8192)
    if digest(descriptor)!=proposal['descriptorSha256']:raise ValueError('Prepared descriptor changed')
    published=os.path.lexists(root/'content-layout.json')
    if published and content.regular(root/'content-layout.json',8192)!=descriptor:raise ValueError('Published descriptor changed')
    marker=encode({'version':1,'kind':'zeroos-layout-transition','operationId':prepared['operationId'],'preparationSha256':prepared['preparationSha256'],'stageIdentity':prepared['stageIdentity']})
    pending=os.path.lexists(root/MARKER)
    if pending and content.regular(root/MARKER,4096)!=marker:raise ValueError('Pending transition evidence differs')
    if (where==['published'] and not config_new) or (published and where!=['published']) or (meta_new and not published):raise ValueError('Transition publication order is invalid')
    if not pending and (config_new or meta_new or published or where!=['staged']):raise ValueError('No pending authority for forward transition')
    phase=3 if meta_new else 2 if published else 1 if config_new else 0
    journal_file=stage/'promotion.json';journal_raw=content.regular(journal_file,65536) if os.path.lexists(journal_file) else None
    if journal_raw is not None:
        journal=json.loads(journal_raw)
        if not isinstance(journal,dict):raise ValueError('Invalid transition journal')
        states=['prepared','fenced','partition-published','root-published','completed']
        if journal.get('kind')!='zeroos-layout-transition' or journal.get('version')!=1 or journal.get('operationId')!=prepared['operationId'] or journal.get('preparationSha256')!=prepared['preparationSha256'] or journal.get('state') not in states:
            raise ValueError('Incompatible transition journal; preserve evidence')
        recorded=states.index(journal['state'])
        if not (0<=phase-recorded<=1 or (recorded==4 and phase==3)):
            raise ValueError('Journal phase and exact filesystem prefix disagree')
    elif phase!=0:raise ValueError('Forward effect without transition journal')
    snapshot={'configSha256':digest(cfg),'metadataSha256':digest(meta),'personal':where[0],'descriptorPublished':published,'pending':pending,
              'journalSha256':digest(journal_raw) if journal_raw is not None else None}
    return proposal,snapshot,marker

def publish(selected,prepared,*,assert_before_effect,channel_live,fault=None):
    """Caller must supply fresh native frontier; no proof or automatic retry here."""
    root=Path(selected['root']);stage=fixed_stage(root,prepared['operationId']);proposal,observed,marker=observe(selected,prepared)
    def at(point):
        if fault:fault(point)
    def check():
        channel_live();return observe(selected,prepared)
    def journal(state):
        prior=None;file=stage/'promotion.json';states=['prepared','fenced','partition-published','root-published','completed']
        if os.path.lexists(file):
            prior=content.record(file,65536)
            if states.index(prior['state'])>states.index(state):return
        record={'version':1,'kind':'zeroos-layout-transition','operationId':prepared['operationId'],'history':prior['history'] if prior else [],
                'preparationSha256':prepared['preparationSha256'],'targetLayout':2,
                'originalConfigSha256':proposal['config']['sha256'],'originalMarkerSha256':digest(base64.b64decode(proposal['originalMarker'])),
                'rootIdentity':proposal['rootIdentity'],'storeId':proposal['identity']['storeId'],'epoch':proposal['identity']['epoch'],
                'stagedInventorySha256':proposal['personalInventory'],
                'checkpointManifestSha256':proposal['checkpoint']['manifestSha256'],'readerInventorySha256':proposal['reader']['inventorySha256']}
        at(state+'-before-journal');rp.write_journal(stage,record,state);at(state+'-after-journal')
    assert_before_effect()
    if observe(selected,prepared)[1]!=observed:raise ValueError('Exact transition changed at first effect')
    # First canonical effect follows the exact initial revalidation. Later failures
    # are uncertain, never reported as an untouched root or silently rolled back.
    if not observed['pending']:
        at('intent-before-prepare');check()
        temporary=stage/('intent-'+str(uuid.uuid4())+'.tmp')
        exclusive(temporary,marker,fault,'intent')
        at('intent-before-rename');assert_before_effect();check()
        rp.rename_excl(temporary,root/MARKER);at('intent-after-rename')
        at('intent-before-source-dir-fsync');rp.fsync_dir(stage);at('intent-after-source-dir-fsync')
        at('intent-before-root-dir-fsync');rp.fsync_dir(root);at('intent-durable')
    journal('prepared');check()
    at('fence-before');check();rp.publish_layout_config(Path(selected['home']),proposal,'next',fault);at('fence-after');journal('fenced');check()
    if os.path.lexists(stage/'personal'):
        at('partition-before-rename');check();rp.rename_excl(stage/'personal',root/'personal');at('partition-after-rename');rp.fsync_dir(stage);rp.fsync_dir(root);at('partition-durable')
    check()
    if not os.path.lexists(root/'content-layout.json'):
        temporary=stage/('descriptor-'+str(uuid.uuid4())+'.tmp');exclusive(temporary,content.regular(stage/'content-layout.json',8192),fault,'descriptor-temp')
        at('descriptor-before-rename');check();rp.rename_excl(temporary,root/'content-layout.json');at('descriptor-after-rename');rp.fsync_dir(root);at('descriptor-durable')
    journal('partition-published');check()
    next_meta=base64.b64decode(proposal['nextMarker']);file=root/'.zeroos-root.json'
    if content.regular(file,4096)!=next_meta:
        temporary=stage/('metadata-'+str(uuid.uuid4())+'.tmp');exclusive(temporary,next_meta,fault,'metadata-temp');check()
        at('metadata-before-rename');check();os.replace(temporary,file);at('metadata-after-rename');rp.fsync_dir(root);at('metadata-durable')
    journal('root-published');check();journal('completed');check()
    at('completion-before-unlink')
    if content.regular(root/MARKER,4096)!=marker:raise ValueError('Completion marker changed')
    os.unlink(root/MARKER);at('completion-after-unlink');rp.fsync_dir(root);at('completion-durable')
    content.read_layout(root,2)
    return {'operationId':prepared['operationId'],'state':'completed','layoutVersion':2}
