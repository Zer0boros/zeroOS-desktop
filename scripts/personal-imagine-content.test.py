"""Synthetic cross-format vectors for the matched Personal Imagine reader."""
import base64
import copy
import hashlib
import json
import struct
import tempfile
import unittest
import uuid
import zlib
from pathlib import Path

import personal_imagine_content as images
from content_layout import CONTRACT, validate_inventory


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def png():
    def chunk(name, data):
        return struct.pack('>I', len(data)) + name + data + struct.pack('>I', zlib.crc32(name + data))
    return base64.b64encode(b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', bytes.fromhex('00000200000002000802000000'))
        + chunk(b'IDAT', zlib.compress(bytes(512 * (512 * 3 + 1))))
        + chunk(b'IEND', b'')).decode('ascii')


def fixture():
    chat, user, image = (str(uuid.uuid4()) for _ in range(3))
    message = {'id': user, 'role': 'user', 'content': 'A blue bird 🐦', 'createdAt': 1}
    context = {'conversationId': chat, 'userMessageId': user, 'messages': [message]}
    row = {'id': image, 'requestId': user, 'createdAt': 2, 'prompt': message['content'],
           'contentBase64': png(), 'binding': {'conversationId': chat, 'userMessageId': user,
           'contextSha256': hashlib.sha256(encoded(context)).hexdigest()}}
    assistant = {'id': 'imagine_' + image, 'role': 'assistant', 'content': 'The image is ready.',
                 'createdAt': 2, 'personalImageId': image}
    workspace = {'schemaVersion': 9, 'revision': 2, 'access': 'user', 'currentId': chat,
                 'conversations': [{'id': chat, 'title': 'Synthetic image', 'createdAt': 1,
                 'updatedAt': 2, 'personalKind': 'imagine', 'messages': [message, assistant]}], 'savedAt': 2}
    return workspace, {'schemaVersion': 2, 'revision': 1, 'images': [row]}


class PersonalImagineReaderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='personal-image-reader-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.workspace, self.gallery = fixture()

    def read_gallery(self, value):
        target = self.root / 'imagine.json'
        target.write_bytes(encoded(value))
        return images.personal_imagine_record(target)[1]

    def check(self, workspace=None, gallery=None, version=9):
        images.validate_personal_image_references(
            self.workspace if workspace is None else workspace,
            self.gallery if gallery is None else gallery, version)

    def test_new_gallery_and_reference_read(self):
        self.assertEqual(self.read_gallery(self.gallery), self.gallery)
        self.check()

    def test_old_gallery_remains_readable_and_new_schema_may_mix_rows(self):
        old = copy.deepcopy(self.gallery)
        old['schemaVersion'] = 1
        del old['images'][0]['binding']
        self.assertEqual(self.read_gallery(old), old)
        mixed = copy.deepcopy(self.gallery)
        legacy = copy.deepcopy(old['images'][0])
        legacy.update(id=str(uuid.uuid4()), requestId=str(uuid.uuid4()))
        mixed['images'].append(legacy)
        mixed['revision'] = 2
        self.assertEqual(self.read_gallery(mixed), mixed)

    def test_binding_is_closed_and_schema_one_cannot_carry_it(self):
        for edit in (
            lambda g: g.update(schemaVersion=1),
            lambda g: g['images'][0]['binding'].update(extra='no'),
            lambda g: g['images'][0]['binding'].update(userMessageId=str(uuid.uuid4())),
            lambda g: g['images'][0]['binding'].update(contextSha256='X' * 64),
            lambda g: g['images'][0]['binding'].update(conversationId='other'),
        ):
            with self.subTest(edit=edit):
                value = copy.deepcopy(self.gallery)
                edit(value)
                with self.assertRaises(ValueError): self.read_gallery(value)

    def test_orphan_image_is_preserved_without_inventing_a_chat(self):
        workspace = dict(self.workspace, conversations=[], currentId='')
        self.check(workspace)
        self.assertEqual(self.read_gallery(self.gallery), self.gallery)

    def test_foreign_missing_or_changed_reference_is_refused(self):
        for edit in (
            lambda g: g.update(images=[]),
            lambda g: g['images'][0]['binding'].update(conversationId=str(uuid.uuid4())),
            lambda g: g['images'][0]['binding'].update(contextSha256='a' * 64),
            lambda g: g['images'][0].update(prompt='Other prompt'),
        ):
            value = copy.deepcopy(self.gallery)
            edit(value)
            with self.assertRaises(ValueError): self.check(gallery=value)
        with self.assertRaises(ValueError):
            images.validate_personal_image_references(self.workspace, None, 9)

    def test_marked_turns_are_exact_and_do_not_enter_old_schema(self):
        for edit in (
            lambda w: w.update(schemaVersion=7),
            lambda w: w['conversations'][0].update(projectId=None),
            lambda w: w['conversations'][0]['messages'][0].update(createdAt=True),
            lambda w: w['conversations'][0]['messages'][0].update(content='bad\ud800'),
            lambda w: w['conversations'][0]['messages'][0].update(extra='no'),
            lambda w: w['conversations'][0]['messages'][1].update(id='wrong'),
            lambda w: w['conversations'][0]['messages'].reverse(),
        ):
            value = copy.deepcopy(self.workspace)
            edit(value)
            with self.assertRaises(ValueError): self.check(workspace=value)

    def test_new_workspace_header_is_closed_and_old_rows_remain_untouched(self):
        ordinary = {'id': 'legacy', 'title': 'Retained ordinary chat', 'createdAt': 0, 'updatedAt': 0, 'messages': []}
        self.workspace['conversations'].append(ordinary)
        before = copy.deepcopy(self.workspace)
        self.check()
        self.assertEqual(self.workspace, before)
        for key, value in [('access', 'admin'), ('revision', True), ('savedAt', -1), ('currentId', None), ('extra', 1)]:
            changed = dict(self.workspace, **{key: value})
            with self.subTest(key=key), self.assertRaises(ValueError): self.check(workspace=changed)

    def test_adjacent_followup_digest_and_prompt_use_same_order_as_node(self):
        messages = self.workspace['conversations'][0]['messages']
        user, image = str(uuid.uuid4()), str(uuid.uuid4())
        question = {'id': user, 'role': 'user', 'content': 'Make it larger\nplease', 'createdAt': 3}
        messages.append(question)
        row = {'id': image, 'requestId': user, 'createdAt': 4,
               'prompt': 'Previous image requests (oldest first):\n1. A blue bird 🐦\n\nCurrent image request:\nMake it larger\nplease',
               'contentBase64': png(), 'binding': {'conversationId': self.workspace['currentId'], 'userMessageId': user,
               'contextSha256': hashlib.sha256(encoded({'conversationId': self.workspace['currentId'],
               'userMessageId': user, 'messages': messages})).hexdigest()}}
        self.gallery['images'].append(row)
        self.gallery['revision'] = 2
        messages.append({'id': 'imagine_' + image, 'role': 'assistant', 'content': 'The image is ready.',
                         'createdAt': 4, 'personalImageId': image})
        self.check()
        row['prompt'] = question['content']
        with self.assertRaises(ValueError): self.check()

    def inventory_fixture(self, version):
        root = self.root / ('capture-' + str(version) + '-' + str(uuid.uuid4()))
        root.mkdir()
        def put(relative, value):
            target = root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(encoded(value))
        store_id, partition = str(uuid.uuid4()), str(uuid.uuid4())
        principal = 'person_' + 'a' * 32
        part = {'principal': principal, 'relativePath': 'personal/' + partition,
                'partitionId': partition, 'profile': CONTRACT['profile']}
        descriptor = {'version': 2, 'kind': 'zeroos-content-layout', 'layoutVersion': 2,
                      'storeId': store_id, 'revision': 1, 'partitions': [part]}
        put('.zeroos-root.json', {'product': 'zeroOS', 'layoutVersion': 2, 'createdAt': '2026-11-04T00:00:00Z'})
        (root / '.zeroos-root').write_bytes(b'')
        put('content-layout.json', descriptor)
        put('identity/store.json', {'schemaVersion': 4, 'kind': 'zeroos-identity', 'storeId': store_id, 'epoch': 1,
            'accounts': [{'id': 'studio'}, {'id': principal, 'template': 'User', 'displayName': 'Synthetic',
            'lifecycle': 'active', 'reason': None, 'hold': None, 'revision': 1, 'partitionId': partition, 'remote': {}}]})
        put(part['relativePath'] + '/partition.json', {'version': 2, 'kind': 'zeroos-content-partition',
            'principal': principal, 'storeId': store_id, 'partitionId': partition})
        local, stores = [], []
        def inventory_row(name, value):
            return {'path': name, 'state': 'present', 'sha256': hashlib.sha256(encoded(value)).hexdigest(),
                    'schemaVersion': value['schemaVersion'], 'revision': value['revision']}
        for name in CONTRACT['requiredLocalStores'] + CONTRACT['optionalLocalStores']:
            if name == 'memory/memories.json':
                value = {'schemaVersion': 1, 'revision': 0}
                put(name, value)
                local.append(inventory_row(name, value))
            else:
                local.append({'path': name, 'state': 'absent', 'reason': 'absent-at-capture' if name in CONTRACT['lazyLocalStores'] else 'not-initialized'})
        for name, value in [('conversations/user.json', self.workspace), ('projects/index.json', {'schemaVersion': 1, 'revision': 0, 'projects': []}), ('imagine.json', self.gallery)]:
            put(part['relativePath'] + '/' + name, value)
            stores.append(inventory_row(name, value))
        objects = {}
        for target in root.rglob('*'):
            relative = target.relative_to(root).as_posix()
            objects[relative] = {'type': 'directory'} if target.is_dir() else {
                'type': 'file', 'bytes': target.stat().st_size, 'sha256': hashlib.sha256(target.read_bytes()).hexdigest()}
        put('CONTENT-INVENTORY.json', {'version': version, 'kind': 'zeroos-content-inventory', 'captureId': str(uuid.uuid4()),
            'layoutVersion': 2, 'storeId': store_id, 'epoch': 1, 'descriptorDigest': hashlib.sha256(encoded(descriptor)).hexdigest(),
            'local': local, 'partitions': [dict(part, stores=stores)], 'objects': objects,
            'exclusions': ['models', 'runtime-unless-requested', 'machine-local-session', 'private-import-staging']})
        return root

    def test_real_inventory_gate_and_cross_reference(self):
        validate_inventory(self.inventory_fixture(9))
        with self.assertRaises(ValueError): validate_inventory(self.inventory_fixture(8))
        self.gallery['images'][0]['binding']['conversationId'] = str(uuid.uuid4())
        with self.assertRaises(ValueError): validate_inventory(self.inventory_fixture(9))

    def test_legacy_inventory_and_unbound_gallery_still_pass(self):
        self.workspace.update(schemaVersion=7, conversations=[], currentId='')
        self.gallery['schemaVersion'] = 1
        del self.gallery['images'][0]['binding']
        validate_inventory(self.inventory_fixture(8))
        validate_inventory(self.inventory_fixture(7))

    def test_bound_orphan_alone_requires_new_inventory(self):
        self.workspace.update(schemaVersion=7, conversations=[], currentId='')
        validate_inventory(self.inventory_fixture(9))
        with self.assertRaises(ValueError): validate_inventory(self.inventory_fixture(8))


if __name__ == '__main__':
    unittest.main()
