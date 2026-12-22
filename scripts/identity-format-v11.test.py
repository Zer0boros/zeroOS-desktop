"""205 S8-c (gate docs/architecture-gates/2026-12-07-205-add-iphone-mint.md section 5): the Identity readers that allow-list
schemaVersion accept 11 through 13 and refuse 14. Synthetic roots only; nothing is promoted."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import content_layout  # noqa: E402
import private_connection  # noqa: E402
import restore_promotion as rp  # noqa: E402

STORE_ID = '00000000-0000-4000-8000-0000000000aa'


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value) if not isinstance(value, str) else value)


def store(version):
    return {'schemaVersion': version, 'kind': 'zeroos-identity', 'storeId': STORE_ID, 'epoch': 1, 'revision': 3,
            'management': {}, 'accounts': [{'id': 'studio'}]}


class IdentityFormatV11(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()

    def tearDown(self):
        self.tmp.cleanup()

    def staged(self, version):
        base = self.root / ('v%d' % version)
        write(base / 'identity/store.json', store(version))
        write(base / 'identity' / rp.IDENTITY_EVIDENCE, {'schemaVersion': 1, 'kind': 'zeroos-identity-restore', 'storeId': STORE_ID, 'epoch': 1,
                                                       'operationId': '01234567-89ab-4cde-8f01-23456789abcd'})
        return base

    def layout(self, version):
        base = self.root / ('layout-v%d' % version)
        base.mkdir()
        write(base / '.zeroos-root.json', {'product': 'zeroOS', 'layoutVersion': 2, 'createdAt': '2026-12-07T14:00:00Z'})
        (base / '.zeroos-root').write_bytes(b'')
        write(base / 'content-layout.json', {'version': 2, 'kind': 'zeroos-content-layout', 'layoutVersion': 2, 'storeId': STORE_ID,
                                             'revision': 2, 'partitions': []})
        (base / 'personal').mkdir()
        write(base / 'identity/store.json', store(version))
        return base

    def test_restore_promotion_reads_v11_through_v13_identity_evidence(self):
        self.assertEqual(rp.identity_evidence(self.staged(13))[0]['schemaVersion'], 13)
        self.assertEqual(rp.identity_evidence(self.staged(12))[0]['schemaVersion'], 12)
        observed, evidence = rp.identity_evidence(self.staged(11))
        self.assertEqual(observed['schemaVersion'], 11)
        self.assertEqual(evidence['operationId'], '01234567-89ab-4cde-8f01-23456789abcd')
        self.assertEqual(rp.identity_evidence(self.staged(10))[0]['schemaVersion'], 10)

    def test_restore_promotion_refuses_v14(self):
        with self.assertRaises(rp.PromotionError) as raised:
            rp.identity_evidence(self.staged(14))
        self.assertIn('unsupported', str(raised.exception))

    def test_restore_promotion_protected_capability_names_through_v13(self):
        # The checkpoint capability is 'protected-v<schemaVersion>' for 7..13 (the same expression as restore_promotion.py).
        source = (HERE / 'restore_promotion.py').read_text()
        self.assertTrue("if store['schemaVersion'] in (7,8,9,10,11,12,13) else" in source, 'protected-v13 capability')
        self.assertEqual(source.count("store.get('schemaVersion') not in (2,3,4,5,6,7,8,9,10,11,12,13)"), 1)

    def test_content_layout_reads_v11_through_v13_registered_store(self):
        base = self.layout(13)
        self.assertEqual(content_layout.read_layout(base)['storeId'], STORE_ID)
        # A newer Identity version cannot substitute for the registration marker.
        unregistered = store(13)
        del unregistered['management']
        write(base / 'identity/store.json', unregistered)
        with self.assertRaisesRegex(ValueError, 'Invalid Identity metadata'):
            content_layout.read_layout(base)
        descriptor = base / 'content-layout.json'
        write(descriptor, dict(json.loads(descriptor.read_text()), version=1, revision=1))
        self.assertEqual(content_layout.read_layout(base)['storeId'], STORE_ID)
        self.assertEqual(content_layout.read_layout(self.layout(12))['storeId'], STORE_ID)
        self.assertEqual(content_layout.read_layout(self.layout(11))['storeId'], STORE_ID)
        self.assertEqual(content_layout.read_layout(self.layout(10))['storeId'], STORE_ID)

    def test_content_layout_refuses_v14(self):
        with self.assertRaises(ValueError):
            content_layout.read_layout(self.layout(14))

    def test_private_connection_enrolled_authority_v11_through_v13_and_not_v14(self):
        authority = {'origin': 'https://zeroos.home.arpa', 'rpId': 'zeroos.home.arpa'}
        self.assertEqual(private_connection.enrolled({'schemaVersion': 13, 'enrolledAuthority': authority}), (authority['origin'], authority['rpId']))
        self.assertEqual(private_connection.enrolled({'schemaVersion': 12, 'enrolledAuthority': authority}), (authority['origin'], authority['rpId']))
        self.assertEqual(private_connection.enrolled({'schemaVersion': 11, 'enrolledAuthority': authority}), (authority['origin'], authority['rpId']))
        with self.assertRaises(ValueError):
            private_connection.enrolled({'schemaVersion': 14, 'enrolledAuthority': authority})

    def test_portable_restore_requires_phone_custody_for_mint_records(self):
        source = (HERE / 'portable_restore.py').read_text()
        self.assertTrue("(saved.get('mobileInvitations') or saved.get('deviceKeyMints') or saved.get('deviceService'))" in source, 'mint rows need phone custody')


if __name__ == '__main__':
    unittest.main()
