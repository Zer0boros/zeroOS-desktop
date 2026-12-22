"""Synthetic peer for actual Swift pipe -> worker -> selected reader -> promoter.
Only tests call this fixture. No production path imports it.
"""
import importlib.util
import json
import os
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(root/'scripts'))
import offline_recovery
import restore_promotion as rp
spec=importlib.util.spec_from_file_location('checkpoint',root/'scripts/identity-checkpoint-promotion.test.py')
checkpoint=importlib.util.module_from_spec(spec);spec.loader.exec_module(checkpoint)
# Preserve exact raw protocol stdout; fixture subprocess receipts go to stderr.
channel=offline_recovery.Channel(sys.stdin.fileno(),sys.stdout.fileno())
sys.stdout=sys.stderr
checkpoint.CheckpointPromotion.setUpClass()
f=checkpoint.CheckpointPromotion();f.setUp()
Path(os.environ['TMPDIR'],'native-recovery-fixture.json').write_text(json.dumps({'home':str(f.home),'live':str(f.live),'backup':str(f.backups['plain'])}))
def verify(reader,digest):
    for name,value in f.reader_hashes.items():
        if rp.sha(root/name)!=value:raise ValueError('Source reader changed')
    return {'path':str(root),'releaseID':'synthetic-current-source','productCommit':'fixture','inventorySha256':digest}
try:
    offline_recovery.run(channel,home=f.home,reader=root,ports=f.ports,verify_reader=verify)
except (rp.PromotionError,ValueError,OSError,KeyError,TypeError) as error:
    channel.send({'kind':'refused','message':str(error)});sys.exit(1)
