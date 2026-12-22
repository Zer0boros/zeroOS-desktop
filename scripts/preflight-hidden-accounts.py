#!/usr/bin/env python3
"""69169 hidden-account purge pre-flight. READ-ONLY: every file is opened for reading only; nothing is written,
renamed, locked or created. Prints short id prefixes, states and counts only; never names, keys, key ids, invite ids,
codes or paths. Usage: preflight-hidden-accounts.py [--config FILE]  (default ~/zeroos-qualification/.zeroos/config.json)

The `estimate=` column mirrors server/accountPurge.ts purgeReason() from stored facts only. Runtime facts such as open
sign-in challenges and in-memory provider confirmations are not visible here."""
import argparse,collections,hashlib,json,os,sys,time

KNOWN=(None,'invite-cancelled-v1','mac-admin-delete-v1:pending','mac-admin-delete-v1:complete')
RECEIPT_MIN_AGE_MS=180_000

def short(x): return (x or '-')[:15]

def receipt_terminal(m):
    return m['stage'] in ('prepared','not-created') or (m['stage']=='person-created' and m['cleanup']=='revoked' and m['reason']!='none')

def receipt_settled(m,now):
    if not receipt_terminal(m) or m['cleanup']=='unknown' or m['admittedAt']+RECEIPT_MIN_AGE_MS>now: return False
    return m['keyId'] is None or m['cleanup']=='revoked'

def estimate(s,a,now):
    if a is s['accounts'][0] or not a['id'].startswith('person_') or 'remote' not in a or a['hold'] or a['lifecycle']!='retired': return 'keep'
    reason={'invite-cancelled-v1':'cancelled','mac-admin-delete-v1:complete':'deleted'}.get(a['reason'],'keep')
    if reason=='keep': return reason
    linked=[m for m in s.get('mobileInvitations',[]) if m['targetId']==a['id'] or (m['actor']['kind']=='phone' and m['actor'].get('accountId')==a['id'])]
    if any(not receipt_settled(m,now) for m in linked): return 'keep'
    if any((x['intent']['actor'].get('accountId')==a['id'] or x['intent']['target'].get('targetId')==a['id']) and x['state']=='reserved' and x['intent']['expiresAt']>now for x in s.get('mobileApprovals',[])): return 'keep'
    return reason

def main(argv=None,out=sys.stdout):
    ap=argparse.ArgumentParser(description='Read-only hidden-account pre-flight.')
    ap.add_argument('--config',default=os.path.expanduser('~/zeroos-qualification/.zeroos/config.json'))
    args=ap.parse_args(argv)
    with open(args.config,'rb') as f: root=json.loads(f.read())['dataRoot']
    def rd(*p):
        with open(os.path.join(root,*p),'rb') as f: return f.read()
    p=lambda *a:print(*a,file=out)
    now=int(time.time()*1000)
    sb=rd('identity','store.json'); s=json.loads(sb)
    lb=rd('content-layout.json'); L=json.loads(lb)
    p('store sha256=%s revision=%s schema=%s authRun=%s gen=%s recovery=%s'%(hashlib.sha256(sb).hexdigest()[:16],s['revision'],s['schemaVersion'],s['authRun']['state'],s['authRun']['generation'],s.get('recovery') is not None))
    p('layout sha256=%s revision=%s partitions=%d'%(hashlib.sha256(lb).hexdigest()[:16],L['revision'],len(L['partitions'])))
    for n in ('.zeroos-layout-incomplete.json','.zeroos-relocation-incomplete.json','CONTENT-INVENTORY.json'): p('root-entry',n,os.path.lexists(os.path.join(root,n)))
    pdir=os.path.join(root,'personal'); p('personal-dirs',len(os.listdir(pdir)) if os.path.isdir(pdir) else 'absent')
    acc=s['accounts']; p('accounts',len(acc),dict(collections.Counter(a['lifecycle'] for a in acc)))
    owner_held=bool(acc and acc[0].get('hold'))
    p('owner-held',owner_held)
    active=set()
    for a in acc:
        for c in a.get('remote',{}).get('credentials',[]):
            if c.get('state')=='active' and c.get('stableId'): active.add(c['stableId'])
    roles={r['id']:r for r in s.get('roles',[])}
    parts={x['principal']:x for x in L['partitions']}
    try: seen=collections.Counter(d['account'] for d in json.loads(rd('devices','last-seen.json'))['devices'])
    except FileNotFoundError: seen=collections.Counter()
    tally=collections.Counter()
    for a in acc[1:]:
        r=a.get('remote',{'credentials':[],'invitations':[],'blocked':False}); cs=r['credentials']; dev=[c for c in cs if c.get('stableId')]
        inv=collections.Counter(('expired' if i['state']=='prepared' and i['expiresAt']<=now else i['state'])+':'+i.get('policy','legacy') for i in r['invitations'])
        part=parts.get(a['id']); pd=os.path.join(root,part['relativePath']) if part else None
        files=sum(len(f) for _,_,f in os.walk(pd)) if pd and os.path.isdir(pd) else -1
        act=sum(1 for e in s['activity'] if e['actor']==a['id'] or a['id'] in e['target'])
        est='keep' if s.get('recovery') is not None or owner_held else estimate(s,a,now)
        tally[est]+=1
        p(short(a['id']),a['lifecycle'],a['reason'] if a['reason'] in KNOWN else 'other','hold=%s'%(a['hold']['kind'] if a['hold'] else '-'),'blocked=%s'%r['blocked'],'roles=%s'%(a['id'] in roles),
          'creds=%s'%dict(collections.Counter(c['state'] for c in cs)),'deviceCreds=%d sharedWithActive=%d'%(len(dev),sum(c['stableId'] in active for c in dev)),
          'invites=%s'%dict(inv),'partition=%s files=%d'%(part is not None,files),'activity=%d'%act,'lastSeen=%d'%seen[a['id']],'estimate=%s'%est)
    ids={a['id'] for a in acc}; mi=s.get('mobileInvitations',[]); p('mobileInvitations',len(mi))
    for m in mi:
        ku=m['keyUntil']; left='none' if ku is None else 'past' if ku<=now else '%dmin'%((ku-now)//60000)
        p(' op=%s actor=%s stage=%s reason=%s cleanup=%s key=%s keyLeft=%s target=%s targetExists=%s settled=%s'%(m['operationId'][:8],m['actor']['kind'],m['stage'],m['reason'],m['cleanup'],'yes' if m['keyId'] else 'no',left,short(m['targetId']) if m['targetId'] else 'null',m['targetId'] in ids,receipt_settled(m,now)))
    ma=s.get('mobileApprovals',[]); p('mobileApprovals',len(ma),dict(collections.Counter(x['state'] for x in ma)))
    p('estimate-summary',dict(tally),'blocked-by-review=%s'%(s.get('recovery') is not None or owner_held))
    return 0

if __name__=='__main__': sys.exit(main())
