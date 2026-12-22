"""Bound synthetic qualification hook. No payload/environment dump or workload stub.
Installed only into the copied framework; validates isolated paths and records
actual interpreter/import/dyld evidence when an explicit fixture log is supplied.
"""
import atexit
import ctypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

framework=next(p for p in Path(__file__).resolve().parents if p.name=='Python3.framework')
area=framework.parent;root=area.parent.parent
lib=ctypes.CDLL(None)
lib._dyld_image_count.restype=ctypes.c_uint32
lib._dyld_get_image_name.argtypes=[ctypes.c_uint32]
lib._dyld_get_image_name.restype=ctypes.c_char_p

def receipt(phase):
    try:
        images=[lib._dyld_get_image_name(i).decode() for i in range(lib._dyld_image_count())]
        modules={name:str(Path(module.__file__).resolve()) for name,module in sys.modules.items() if getattr(module,'__file__',None)}
        if not sys.flags.isolated or not sys.flags.no_user_site or not sys.dont_write_bytecode:
            raise RuntimeError('required isolated/no-user-site/no-bytecode flags absent')
        for p in [sys.executable,sys.prefix,sys.base_prefix]+sys.path:
            if not Path(p).resolve().is_relative_to(area):raise RuntimeError('interpreter path outside runtime')
        for p in modules.values():
            if not Path(p).is_relative_to(root):raise RuntimeError('import path outside kit')
        for p in images:
            if not p.startswith(('/System/Library/','/usr/lib/')) and not Path(p).resolve().is_relative_to(area):
                raise RuntimeError('loaded image outside runtime')
        log=os.environ.get('ZEROOS_R23_PYTHON_LOG')
        if not log:return
        if not log.startswith('/private/tmp/zer0-run17.run21-run23.'):
            raise RuntimeError('role log outside synthetic fixture')
        observer=os.environ['ZEROOS_R23_OBSERVER']
        observed=json.loads(subprocess.check_output([observer,'observe-complete',str(os.getpid()),str(os.getpid())],text=True))
        own=next(p for p in observed['identities'] if p['pid']==os.getpid())
        data={'kind':'R23_PYTHON_ROLE','phase':phase,'identity':own,'pid':os.getpid(),'executable':sys.executable,
              'executableSha256':hashlib.sha256(Path(sys.executable).read_bytes()).hexdigest(),
              'version':sys.version,'prefix':sys.prefix,'base_prefix':sys.base_prefix,'path':sys.path,
              'isolated':sys.flags.isolated,'noUserSite':sys.flags.no_user_site,'dontWriteBytecode':sys.dont_write_bytecode,
              'argv':sys.argv,'images':images,'moduleFiles':modules}
        with open(log,'a') as out:out.write(json.dumps(data,sort_keys=True)+'\n')
    except Exception as error:
        print('Owned rollback Python validation failed: '+str(error),file=sys.stderr)
        os._exit(91)

receipt('start')
atexit.register(receipt,'exit')
