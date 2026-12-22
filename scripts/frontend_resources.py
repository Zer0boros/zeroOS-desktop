"""Immutable frontend resource identity; production always uses the shared native helper."""
import hashlib
import json
from pathlib import Path
import re
import urllib.request

_DIGEST = re.compile(r'[0-9a-f]{64}')

def resource_inventory(files):
    if not isinstance(files, dict) or not files or not {'index.html', 'zer0.html'} <= files.keys():
        raise ValueError('Frontend entries unavailable')
    lines = []
    for path, item in sorted(files.items()):
        if (not isinstance(path, str) or not path or path.startswith('/') or
                any(part in ('', '.', '..') for part in path.split('/')) or
                any(c.isspace() or c in '?%#\\' for c in path)):
            raise ValueError('Frontend resource path invalid')
        if (not isinstance(item, dict) or set(item) != {'sha256','size','mime'} or
                not isinstance(item['sha256'], str) or not _DIGEST.fullmatch(item['sha256']) or
                type(item['size']) is not int or item['size'] < 0 or
                item['mime'] not in MIME.values()):
            raise ValueError('Frontend resource identity invalid')
        lines.append(f"{item['sha256']} {item['size']} {item['mime']} {path}\n")
    return ''.join(lines).encode('utf-8')

MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
      '.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg',
      '.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.webp':'image/webp',
      '.gif':'image/gif','.txt':'text/plain; charset=utf-8','.map':'application/json'}

def verify_frontend(manifest, expected_digest):
    manifest=Path(manifest)
    if manifest.resolve(strict=True) != manifest or manifest.is_symlink():
        raise ValueError('Frontend manifest must be release-owned')
    value=json.loads(manifest.read_text())
    if not isinstance(value,dict) or set(value) != {'schema','protocol','digest','files'} or value['schema'] != 1 or value['protocol'] != 1:
        raise ValueError('Frontend manifest invalid')
    digest=hashlib.sha256(resource_inventory(value['files'])).hexdigest()
    if not isinstance(expected_digest,str) or not _DIGEST.fullmatch(expected_digest) or digest != expected_digest or value['digest'] != digest:
        raise ValueError('Frontend digest mismatch')
    root=manifest.parent
    actual=set()
    for file in root.rglob('*'):
        if file.is_symlink(): raise ValueError('Frontend symlink forbidden')
        if file.is_file() and file != manifest: actual.add(file.relative_to(root).as_posix())
    if actual != set(value['files']): raise ValueError('Frontend inventory mismatch')
    for path,item in value['files'].items():
        data=(root/path).read_bytes()
        if len(data)!=item['size'] or hashlib.sha256(data).hexdigest()!=item['sha256']:
            raise ValueError('Frontend resource digest mismatch')
    return value

def resolve_frontend(root):
    root=Path(root).resolve(strict=True)
    value=json.loads((root/'frontend-service.json').read_text())
    if (not isinstance(value,dict) or set(value) != {'schema','digest','helperSha256'} or value['schema'] != 1 or
            not all(isinstance(value[k],str) and _DIGEST.fullmatch(value[k]) for k in ('digest','helperSha256'))):
        raise ValueError('Frontend service manifest invalid')
    helper=root/'native/frontend/zeroos-frontend'
    if helper.resolve(strict=True)!=helper or hashlib.sha256(helper.read_bytes()).hexdigest()!=value['helperSha256']:
        raise ValueError('Frontend helper identity mismatch')
    manifest=root/'frontend/manifest.json'
    verify_frontend(manifest,value['digest'])
    return dict(helper=helper,manifest=manifest,digest=value['digest'])

class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args): return None

def frontend_ready(frontend, *, timeout=None):
    if frontend is None: return False
    try:
        opener=urllib.request.build_opener(_NoRedirects)
        with opener.open('http://127.0.0.1:8080/__zeroos_frontend',timeout=1 if timeout is None else timeout) as response:
            data=response.read(4097)
            if response.status != 200 or len(data)>4096: return False
            return json.loads(data) == {'service':'zeroos-static-frontend','protocol':1,'digest':frontend['digest']}
    except (OSError, ValueError): return False

def write_manifest(root):
    """Build-time only: inventory an already-built frontend; never run Vite or install."""
    root=Path(root).resolve(strict=True)
    files={}
    for path in sorted(root.rglob('*')):
        if path.is_symlink(): raise ValueError('Frontend symlink forbidden')
        if not path.is_file() or path.name == 'manifest.json' and path.parent == root: continue
        mime=MIME.get(path.suffix.lower())
        if mime is None: raise ValueError('Frontend resource MIME unavailable: '+path.name)
        data=path.read_bytes()
        files[path.relative_to(root).as_posix()]=dict(sha256=hashlib.sha256(data).hexdigest(),size=len(data),mime=mime)
    digest=hashlib.sha256(resource_inventory(files)).hexdigest()
    value=dict(schema=1,protocol=1,digest=digest,files=files)
    manifest=root/'manifest.json'
    if manifest.is_symlink(): raise ValueError('Frontend manifest symlink forbidden')
    manifest.write_text(json.dumps(value,sort_keys=True,indent=2)+'\n')
    verify_frontend(manifest,digest)
    return value

if __name__ == '__main__':
    import argparse
    parser=argparse.ArgumentParser(description='Manifest already-built immutable frontend resources; no release assembly.')
    parser.add_argument('--frontend',type=Path,required=True)
    args=parser.parse_args()
    print(write_manifest(args.frontend)['digest'])
