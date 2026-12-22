"""Optional, package-bound disposable Personal profile; no activation or store writes."""
import hashlib,ipaddress,json,re
from pathlib import Path

CADDY_SHA='0d746e47f39d9706883b3633bf419feb25973e6caaa8eabbf5b44421d59e3973'
ASSETS=('index.html','personal.js','personal.css')
def sha(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()
def inventory_digest(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def validate(value,identity):
    if not isinstance(value,dict) or set(value) not in ({'schema','address'},{'schema','address','personalReplies'}) or ('personalReplies' in value and value['personalReplies'] is not True) or type(value['schema']) is not int or value['schema']!=1 or identity.get('scope')!='preview':raise ValueError('Personal requires a closed disposable preview profile')
    try:address=ipaddress.IPv4Address(value['address'])
    except (ValueError,TypeError):raise ValueError('Invalid Personal preview address')
    if str(address)!=value['address'] or not any(address in ipaddress.IPv4Network(n) for n in ('127.0.0.1/32','10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')):raise ValueError('Explicit private address required')
    return dict(value)

def assemble(release,profile,binary,build_assets):
    """Called by the existing verified release assembler; only builds browser assets."""
    import shutil
    release=Path(release)
    if profile.get('schema')!=3:raise ValueError('Personal requires required Identity')
    validate(profile.get('personalPreview'),profile.get('identity',{}))
    binary=Path(binary) if binary else None
    if binary is None or binary.is_symlink() or not binary.is_file() or sha(binary)!=CADDY_SHA:raise ValueError('Exact pinned Personal Caddy input required')
    destination=release/'.zeroos-runtime/personal-caddy'
    if destination.exists() or destination.is_symlink() or (release/'personal-preview.json').exists() or (release/'personal-preview.json').is_symlink() or (release/'personal-dist').exists() or (release/'personal-dist').is_symlink():raise ValueError('Fresh Personal package output required')
    shutil.copy2(binary,destination);destination.chmod(0o700)
    if sha(destination)!=CADDY_SHA:raise ValueError('Personal Caddy input changed during copy')
    build_assets()
    marker={**profile['personalPreview'],**{k:profile[k] for k in ('productCommit','productTree','productInventorySha256')},'assets':{name:sha(release/'personal-dist'/name) for name in ASSETS}}
    (release/'personal-preview.json').write_text(json.dumps(marker,sort_keys=True,indent=2)+'\n')

def select(release,identity,backend):
    from identity_selection import read_json
    release=Path(release);file=release/'personal-preview.json';digest=backend.get('personalPreviewSha256')
    if digest is None:
        if file.exists() or file.is_symlink():raise ValueError('Unbound Personal preview profile')
        return None
    if not isinstance(digest,str) or not re.fullmatch('[a-f0-9]{64}',digest):raise ValueError('Invalid Personal preview binding')
    value=read_json(file)
    if sha(file)!=digest or not isinstance(value,dict) or set(value)!=({'schema','address','productCommit','productTree','productInventorySha256','assets'} | ({'personalReplies'} if 'personalReplies' in value else set())):raise ValueError('Personal preview profile changed')
    validate({k:value[k] for k in ('schema','address','personalReplies') if k in value},identity)
    for key in ('productCommit','productTree'):
        if not isinstance(value[key],str) or not re.fullmatch('[a-f0-9]{40}',value[key]):raise ValueError('Personal source identity invalid')
    if inventory_digest(read_json(release/'product-source-inventory.json',limit=2_000_000))!=value['productInventorySha256']:raise ValueError('Personal source inventory changed')
    if not isinstance(value['assets'],dict) or set(value['assets'])!=set(ASSETS):raise ValueError('Personal asset inventory invalid')
    for name,digest_value in value['assets'].items():
        asset=release/'personal-dist'/name
        if asset.is_symlink() or not asset.is_file() or asset.resolve()!=asset or sha(asset)!=digest_value:raise ValueError('Personal asset changed')
    return {**value,'markerSha256':digest,'release':str(release)}

# RB3 phone (installed production, phase 1): the production twin of the preview marker. Closed: loopback address only (route A,
# the stored privateConnection profile selects the real bind), no replies, production Identity scope only. Preview functions above
# are unchanged; a package carries at most one of the two markers.
ACCESS_MARKER='personal-access.json'
def validate_access(value,identity):
    # Frozen schema-3 shape (handoff/rb3-phone/PROFILE-SCHEMA3-FROZEN.md): personalReplies is absent or literal true, nothing else.
    if not isinstance(value,dict) or set(value) not in ({'schema','address'},{'schema','address','personalReplies'}) or ('personalReplies' in value and value['personalReplies'] is not True) or type(value['schema']) is not int or value['schema']!=1 or value['address']!='127.0.0.1' or identity.get('scope')!='production' or identity.get('namespace') is not None:raise ValueError('Personal access requires a closed production profile')
    return dict(value)

def assemble_access(release,profile,binary,build_assets,*,expected_caddy=None):
    """Production twin of assemble(); only builds browser assets."""
    import shutil
    release=Path(release)
    if profile.get('schema')!=3 or 'personalPreview' in profile:raise ValueError('Personal access requires required production Identity')
    pin=CADDY_SHA if expected_caddy is None else expected_caddy
    validate_access(profile.get('personalAccess'),profile.get('identity',{}))
    binary=Path(binary) if binary else None
    if binary is None or binary.is_symlink() or not binary.is_file() or sha(binary)!=pin:raise ValueError('Exact pinned Personal Caddy input required')
    destination=release/'.zeroos-runtime/personal-caddy'
    if any(p.exists() or p.is_symlink() for p in (destination,release/ACCESS_MARKER,release/'personal-preview.json',release/'personal-dist')):raise ValueError('Fresh Personal package output required')
    shutil.copy2(binary,destination);destination.chmod(0o700)
    if sha(destination)!=pin:raise ValueError('Personal Caddy input changed during copy')
    build_assets()
    marker={**profile['personalAccess'],**{k:profile[k] for k in ('productCommit','productTree','productInventorySha256')},'assets':{name:sha(release/'personal-dist'/name) for name in ASSETS}}
    (release/ACCESS_MARKER).write_text(json.dumps(marker,sort_keys=True,indent=2)+'\n')

def select_access(release,identity,backend):
    from identity_selection import read_json
    release=Path(release);file=release/ACCESS_MARKER;digest=backend.get('personalAccessSha256')
    if digest is None:
        if file.exists() or file.is_symlink():raise ValueError('Unbound Personal access profile')
        return None
    if not isinstance(digest,str) or not re.fullmatch('[a-f0-9]{64}',digest):raise ValueError('Invalid Personal access binding')
    if backend.get('personalPreviewSha256') is not None or (release/'personal-preview.json').exists() or (release/'personal-preview.json').is_symlink():raise ValueError('Conflicting Personal package selections')
    value=read_json(file)
    if sha(file)!=digest or not isinstance(value,dict) or set(value)!=({'schema','address','productCommit','productTree','productInventorySha256','assets'} | ({'personalReplies'} if 'personalReplies' in value else set())):raise ValueError('Personal access profile changed')
    validate_access({k:value[k] for k in ('schema','address','personalReplies') if k in value},identity)
    for key in ('productCommit','productTree'):
        if not isinstance(value[key],str) or not re.fullmatch('[a-f0-9]{40}',value[key]):raise ValueError('Personal source identity invalid')
    if inventory_digest(read_json(release/'product-source-inventory.json',limit=2_000_000))!=value['productInventorySha256']:raise ValueError('Personal source inventory changed')
    if not isinstance(value['assets'],dict) or set(value['assets'])!=set(ASSETS):raise ValueError('Personal asset inventory invalid')
    for name,digest_value in value['assets'].items():
        asset=release/'personal-dist'/name
        if asset.is_symlink() or not asset.is_file() or asset.resolve()!=asset or sha(asset)!=digest_value:raise ValueError('Personal asset changed')
    return {**value,**({'nativeInventoryRequired':True} if 'ownedPython' in backend else {}),'markerSha256':digest,'release':str(release)}
