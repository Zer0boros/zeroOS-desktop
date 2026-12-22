from pathlib import Path
import base64
import hashlib
import json
import re

from personal_imagine_content import _UUID, _png_size, _valid_prompt

NAMESPACES={'library-items-v1':'library','imagine-items-v1':'imagine'}
MAX_ENTRIES=65536
MAX_METADATA=64*1024
DIGEST=re.compile(r'[a-f0-9]{64}')


def require(value):
    if not value:
        raise ValueError('Invalid Personal media custody')


def read_namespace(base, namespace):
    from content_layout import regular, directory
    kind=NAMESPACES[namespace]
    root=base/namespace
    directory(root)
    names=sorted(root.iterdir())
    require(len(names)<=MAX_ENTRIES)
    result=[]
    for folder in names:
        require(_UUID.fullmatch(folder.name))
        directory(folder)
        data=regular(folder/'record.json',MAX_METADATA)
        record=json.loads(data)
        require(type(record) is dict and type(record.get('version')) is int and record['version']==1
                and record.get('kind')==kind and record.get('id')==folder.name and record.get('state') in ('live','deleted'))
        keys={'version','kind','id','state'}
        active=record['state']=='live'
        if active:
            keys|={'bytes','sha256'}
            cap=2*1024*1024 if kind=='imagine' else 512*1024
            require(type(record.get('bytes')) is int and (1 if kind=='imagine' else 0)<=record['bytes']<=cap
                    and isinstance(record.get('sha256'),str) and DIGEST.fullmatch(record['sha256']))
            payload=regular(folder/'payload',cap)
            require(len(payload)==record['bytes'] and hashlib.sha256(payload).hexdigest()==record['sha256'])
            if kind=='imagine':require(_png_size(base64.b64encode(payload).decode('ascii'))==len(payload))
        if kind=='library' and active:
            keys.add('name')
            value=record.get('name')
            import unicodedata
            require(isinstance(value,str) and value.strip() and value not in ('.','..') and len(value.encode())<=255
                    and not any(c in '/\\' or unicodedata.category(c) in ('Cc','Cf','Cs') for c in value))
        if kind=='imagine':
            keys.add('requestId')
            if 'sequence' in record:
                keys.add('sequence')
                require(type(record['sequence']) is int and 1<=record['sequence']<2**53)
            require(isinstance(record.get('requestId'),str) and _UUID.fullmatch(record['requestId']))
            if active:
                keys|={'prompt','createdAt'}
                require(_valid_prompt(record.get('prompt')) and type(record.get('createdAt')) is int and 0<=record['createdAt']<2**53)
            if 'binding' in record:
                keys.add('binding')
                binding=record['binding']
                require(type(binding) is dict and set(binding)=={'conversationId','userMessageId','contextSha256'}
                        and isinstance(binding['conversationId'],str) and _UUID.fullmatch(binding['conversationId'])
                        and binding['userMessageId']==record['requestId'] and isinstance(binding['contextSha256'],str) and DIGEST.fullmatch(binding['contextSha256']))
        require(set(record)==keys and {p.name for p in folder.iterdir()}==({'record.json','payload'} if active else {'record.json'}))
        result.append((record,{'path':f'{namespace}/{folder.name}/record.json','state':'present','sha256':hashlib.sha256(data).hexdigest(),'schemaVersion':1,'revision':1}))
    return result
