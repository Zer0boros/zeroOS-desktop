"""Compile the verified 3.12 standard library into the issuer's signed read-only section."""
import json
import marshal
from pathlib import Path
import sys


_EXCLUDED = {'test','tests','site-packages','idlelib','tkinter','turtledemo','config-3.12-darwin'}


def freeze(stdlib, archive, header):
    modules = []
    offset = 0
    with archive.open('xb') as data:
        for source in sorted(stdlib.rglob('*.py')):
            parts = source.relative_to(stdlib).parts
            if any(part in _EXCLUDED for part in parts):
                continue
            if source.is_symlink() or not source.is_file():
                raise ValueError('An issuer Python module is not a packaged file.')
            package = source.name=='__init__.py'
            name = '.'.join(parts[:-1] if package else (*parts[:-1],source.stem))
            if not name or any(not part.isidentifier() for part in name.split('.')):
                raise ValueError('An issuer Python module has an unsupported name.')
            code = marshal.dumps(compile(source.read_bytes(),f'<frozen {name}>','exec',dont_inherit=True))
            data.write(code)
            modules.append((name,offset,len(code),int(package)))
            offset += len(code)
    if not 500<len(modules)<1500 or not 0<offset<24*1024*1024:
        raise ValueError('The frozen Python standard library is out of bounds.')
    with header.open('x',encoding='ascii') as output:
        output.write('extern const unsigned char zeroos_installer_stdlib[];\n')
        output.write('static const FrozenModule installerFrozenModules[] = {\n')
        for name,offset,size,package in modules:
            output.write('{'+json.dumps(name)+f',zeroos_installer_stdlib+{offset},{size},{package},NULL'+ '},\n')
        output.write('{NULL,NULL,0,0,NULL}};\n')


if __name__=='__main__':
    if sys.version_info[:3]!=(3,12,14) or len(sys.argv)!=4:
        raise SystemExit(2)
    freeze(*map(Path,sys.argv[1:]))
