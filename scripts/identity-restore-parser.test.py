"""Pure metadata parser parity; only disposable fixture roots."""
import json
import tempfile
import subprocess
import os
import unittest
from pathlib import Path
import restore_promotion as p

class IdentityParserTests(unittest.TestCase):
    def test_exact_numeric_types_and_bounds(self):
        with tempfile.TemporaryDirectory(prefix='identity-parser-') as tmp:
            root = Path(tmp).resolve(); directory = root / 'identity'; directory.mkdir()
            store = dict(schemaVersion=2, kind='zeroos-identity', storeId='synthetic-store', epoch=1)
            origin = dict(schemaVersion=1,kind='zeroos-identity-restore',storeId=store['storeId'],epoch=0,operationId=None)
            for field,value in [('schemaVersion',True),('schemaVersion',False),('epoch',True),('epoch',-1),('epoch',9007199254740992),('operationId','invalid')]:
                (directory/'store.json').write_text(json.dumps(store))
                (directory/p.IDENTITY_EVIDENCE).write_text(json.dumps(dict(origin,**{field:value})))
                with self.subTest(field=field,value=value), self.assertRaises(p.PromotionError): p.identity_evidence(root)
            (directory/p.IDENTITY_EVIDENCE).write_text(json.dumps(origin))
            self.assertEqual(p.identity_evidence(root),(store,origin))
    def test_typescript_python_parity(self):
        root_source=Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(prefix='identity-parity-') as tmp:
            root=Path(tmp).resolve(); directory=root/'identity';directory.mkdir()
            store=dict(schemaVersion=2,kind='zeroos-identity',storeId='synthetic',epoch=2)
            origin=dict(schemaVersion=1,kind='zeroos-identity-restore',storeId='synthetic',epoch=0,operationId=None)
            operation='00000000-0000-4000-8000-000000000001'
            cases=[(store,origin,True),(store,dict(origin,schemaVersion=1.0,epoch=0.0),True),
                   (store,dict(origin,epoch=1,operationId=operation),True),
                   (store,dict(origin,epoch=2,operationId=operation),True),
                   (dict(store,epoch=9007199254740990),origin,True)]
            for key,value in [('schemaVersion',True),('schemaVersion','1'),('schemaVersion',2),('epoch',True),('epoch',-1),('epoch',1.5),('epoch',3),('epoch',9007199254740992),('kind','wrong'),('storeId','wrong'),('operationId',False),('operationId',operation),('extra',1)]:
                cases.append((store,dict(origin,**{key:value}),False))
            cases += [(store,dict(origin,epoch=1,operationId=value),False) for value in [None,'bad',operation+'\n',operation.upper().replace('0000','AAAA',1)]]
            for key in origin:cases.append((store,{k:v for k,v in origin.items() if k!=key},False))
            for value in [0,True,1.5,9007199254740991]:cases.append((dict(store,epoch=value),origin,False))
            cases.append((dict(store,storeId='😀'*41),dict(origin,storeId='😀'*41),False))
            for index,(header,evidence,expected) in enumerate(cases):
                with self.subTest(index=index,evidence=evidence):
                    (directory/'store.json').write_text(json.dumps(header));(directory/p.IDENTITY_EVIDENCE).write_text(json.dumps(evidence))
                    try:p.identity_evidence(root);python=True
                    except p.PromotionError:python=False
                    result=subprocess.run([os.environ['ZEROOS_TEST_OWNED_NODE'],'--import',str(root_source/'node_modules/tsx/dist/loader.mjs'),str(root_source/'scripts/identity-recovery-probe.ts'),'parse',str(directory)],cwd=root_source,env={**os.environ,'TSX_DISABLE_CACHE':'1'},capture_output=True,text=True,check=True)
                    typescript=json.loads(result.stdout.strip())
                    self.assertEqual((python,typescript),(expected,expected))

if __name__ == '__main__': unittest.main()
