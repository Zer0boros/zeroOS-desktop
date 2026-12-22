"""Closed nonsecret host profile reader; no activation, credentials or file creation."""
import re
from urllib.parse import urlsplit

def profile(v):
    if not isinstance(v,dict) or set(v)-{'listenPort','routeBinding'} not in ({'version','origin','rpId','bindAddress','serviceMode','certificate','storeId'},{'version','origin','rpId','bindAddress','serviceMode','certificate','storeId','associatedApps'}) or type(v['version']) is not int or v['version']!=(2 if 'routeBinding' in v else 1) or v['serviceMode'] not in ('personal-text-projects','personal-granted-tools-v1'):raise ValueError('Unsupported private connection profile')
    origin,rp,bind,c=v['origin'],v['rpId'],v['bindAddress'],v['certificate']
    if not isinstance(origin,str) or len(origin)>320 or not re.fullmatch(r'[\x21-\x7e]+',origin) or not isinstance(rp,str) or len(rp)>253 or '.' not in rp or not all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',n) for n in rp.split('.')) or re.fullmatch(r'\d+(\.\d+){3}',rp) or re.fullmatch(r'\d+|0x[0-9a-f]*',rp.rsplit('.',1)[-1]):raise ValueError('Invalid DNS origin/RP')
    u=urlsplit(origin);port=u.port
    canonical='https://'+rp+(':'+str(port) if port not in (None,443) else '')
    if u.scheme!='https' or u.hostname!=rp or u.username or u.password or u.path or u.query or u.fragment or origin!=canonical or port is not None and not 1<=port<=65535:raise ValueError('Origin/RP mismatch')
    if not isinstance(bind,str) or not all(re.fullmatch(r'(0|[1-9][0-9]{0,2})',x) and int(x)<=255 for x in bind.split('.')):raise ValueError('Invalid bind')
    ip=list(map(int,bind.split('.')))
    if len(ip)!=4 or ip[3] in (0,255) or not (bind=='127.0.0.1' or ip[0]==10 or ip[0]==172 and 16<=ip[1]<=31 or ip[0]==192 and ip[1]==168 or ip[0]==100 and 64<=ip[1]<=127):raise ValueError('Public bind refused')
    if 'routeBinding' in v:
        route_binding(v['routeBinding'])
        if bind!='127.0.0.1' or 'listenPort' not in v:raise ValueError('Route requires selected loopback listen port')
    if 'listenPort' in v:listen_port(bind,v['listenPort'],port)
    # RB3-NP C1: twin of the TS stored reader; caddy-internal (exact keys) selects Caddy internal TLS, no PEM references.
    if c=={'provider':'caddy-internal'}:pass
    elif not isinstance(c,dict) or set(c)!={'provider','certificate','privateKey'} or c['provider']!='external-pem' or not all(isinstance(c[n],str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.pem',c[n]) for n in ('certificate','privateKey')) or c['certificate'].lower()==c['privateKey'].lower():raise ValueError('Invalid PEM reference')
    if not isinstance(v['storeId'],str) or not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',v['storeId']):raise ValueError('Invalid store binding')
    if 'associatedApps' in v:associated_apps(v['associatedApps'])
    return v

def route_binding(v):
    if not isinstance(v,dict) or set(v)!={'version','nodeId','tailnetDnsName','ipv4'} or type(v['version']) is not int or v['version']!=1:raise ValueError('Invalid route binding')
    if not isinstance(v['nodeId'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',v['nodeId']):raise ValueError('Invalid node identity')
    suffix=v['tailnetDnsName']
    if not isinstance(suffix,str) or len(suffix)>253 or not suffix.endswith('.ts.net') or not all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',x) for x in suffix.split('.')):raise ValueError('Invalid tailnet identity')
    ip=v['ipv4']
    if not isinstance(ip,str) or not re.fullmatch(r'100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.(?:0|[1-9][0-9]{0,2})\.(?:[1-9][0-9]{0,2})',ip):raise ValueError('Invalid own tailnet IPv4')
    parts=list(map(int,ip.split('.')))
    if parts[2]>255 or parts[3]>=255:raise ValueError('Invalid own tailnet IPv4')
    return dict(v)

def listen_port(bind,n,origin_port):
    """Twin of shared/contracts/privateConnection.ts assertProfileListenPort: integer 1024..65535, bind 127.0.0.1, portless (443) origin."""
    if type(n) is not int or not 1024<=n<=65535:raise ValueError('Invalid listen port')
    if bind!='127.0.0.1':raise ValueError('Listen port requires loopback bind')
    if origin_port not in (None,443):raise ValueError('Listen port requires portless origin')

def associated_apps(v):
    """Connection09 W61 twin of shared/contracts/associatedDomains.ts parseAssociatedApps (stored host slot only)."""
    if not isinstance(v,dict) or set(v)!={'webcredentials'}:raise ValueError('Associated apps are invalid')
    apps=v['webcredentials']
    if not isinstance(apps,list) or not 1<=len(apps)<=8 or not all(isinstance(a,str) and len(a)<=160 and re.fullmatch(r'[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+',a,re.ASCII) for a in apps) or len(set(apps))!=len(apps):raise ValueError('Associated apps are invalid')
    return v

def configuration(v):
    required={'dataRoot','layoutVersion'}
    if not isinstance(v,dict) or not required<=set(v)<=required|{'privateConnection','externalRoot'} or type(v['layoutVersion']) is not int or v['layoutVersion'] not in (1,2) or not isinstance(v['dataRoot'],str):raise ValueError('Invalid selected configuration')
    if 'externalRoot' in v:
        from external_data_root import validate_binding, target_path
        if v['layoutVersion']!=2 or str(target_path(v['dataRoot']))!=v['dataRoot']:raise ValueError('Invalid external data root selection')
        validate_binding(v['externalRoot'])
    if 'privateConnection' in v:profile(v['privateConnection'])
    return v

LEGACY=('https://zeroos.home.arpa:8443','zeroos.home.arpa')

def _remote_envelopes(store):
    out=[store.get('remote')]
    accounts=store.get('accounts')
    if isinstance(accounts,list):out+=[a.get('remote') for a in accounts if isinstance(a,dict)]
    return [e for e in out if isinstance(e,dict)]

def enrolled(store):
    """Enrolled Personal authority recorded by Identity; any credential (any state) or invitation without a record is legacy."""
    if not isinstance(store,dict):raise ValueError('Invalid Identity store')
    if 'enrolledAuthority' in store:
        a=store['enrolledAuthority']
        if store.get('schemaVersion') not in (3,4,5,6,7,8,9,10,11,12,13) or not isinstance(a,dict) or set(a)!={'origin','rpId'}:raise ValueError('Invalid enrolled authority')
        profile({'version':1,'origin':a['origin'],'rpId':a['rpId'],'bindAddress':'127.0.0.1','serviceMode':'personal-text-projects','certificate':{'provider':'external-pem','certificate':'c.pem','privateKey':'k.pem'},'storeId':'00000000-0000-4000-8000-000000000000'})
        return (a['origin'],a['rpId'])
    for e in _remote_envelopes(store):
        if any(not isinstance(c,dict) or c.get('kind') not in ('device-key-v1','device-key-v2') for c in e.get('credentials',[])) or any(not isinstance(i,dict) or i.get('policy') not in ('p3-add-device-v1','p3-new-person-v1') for i in e.get('invitations',[])):return LEGACY
    return None

def binding(v,root):
    import json
    from content_layout import regular
    path=root/'identity'/'store.json'
    if 'privateConnection' in v:store=json.loads(regular(path,8388608))
    else:
        try:store=json.loads(regular(path,8388608))
        except FileNotFoundError:return
    if 'privateConnection' in v and store['storeId']!=v['privateConnection']['storeId']:raise ValueError('Profile store differs')
    expected=(v['privateConnection']['origin'],v['privateConnection']['rpId']) if 'privateConnection' in v else LEGACY
    e=enrolled(store)
    if e is not None and e!=expected:raise ValueError('Enrolled Personal authority differs')
