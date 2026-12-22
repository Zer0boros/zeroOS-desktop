"""Validate the bounded, person-owned gallery when qualifying an offline restore."""
import base64
import hashlib
import json
import re
import struct
import zlib

_IMAGE = 512
_ROW = _IMAGE * 3 + 1
_MAX_FILE = 24 * 1024 * 1024
_MAX_IMAGE = 2 * 1024 * 1024
_UUID = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}')
_HEADER = bytes.fromhex('00000200000002000802000000')


def _require(condition):
    if not condition:
        raise ValueError('Invalid private image gallery')


def _png_size(value):
    _require(isinstance(value, str) and len(value) <= 4 * ((_MAX_IMAGE + 2) // 3))
    data = base64.b64decode(value, validate=True)
    _require(len(data) <= _MAX_IMAGE and base64.b64encode(data).decode('ascii') == value
             and data.startswith(b'\x89PNG\r\n\x1a\n'))
    offset = 8
    for name in (b'IHDR', b'IDAT', b'IEND'):
        _require(offset + 12 <= len(data))
        length = struct.unpack_from('>I', data, offset)[0]
        end = offset + 8 + length
        _require(end + 4 <= len(data) and data[offset + 4:offset + 8] == name
                 and zlib.crc32(data[offset + 4:end]) == struct.unpack_from('>I', data, end)[0])
        chunk = data[offset + 8:end]
        if name == b'IHDR':
            _require(chunk == _HEADER)
        elif name == b'IDAT':
            decoder = zlib.decompressobj()
            pixels = decoder.decompress(chunk, _ROW * _IMAGE + 1)
            _require(len(pixels) == _ROW * _IMAGE and decoder.eof and not decoder.unconsumed_tail
                     and not decoder.unused_data and not any(pixels[::_ROW]))
        else:
            _require(length == 0)
        offset = end + 4
    _require(offset == len(data))
    return len(data)


def personal_imagine_record(target):
    from content_layout import regular
    data = regular(target, _MAX_FILE)
    store = json.loads(data.decode('utf-8'))
    _require(type(store) is dict and set(store) == {'schemaVersion','revision','images'}
             and type(store['schemaVersion']) is int and store['schemaVersion'] in (1, 2)
             and type(store['images']) is list and 1 <= len(store['images']) <= 16
             and type(store['revision']) is int and store['revision'] == len(store['images']))
    ids, requests, total = set(), set(), 0
    for row in store['images']:
        _require(type(row) is dict)
        bound = 'binding' in row
        _require(set(row) == {'id','requestId','createdAt','prompt','contentBase64'} | ({'binding'} if bound else set()))
        _require(all(isinstance(row[k], str) and _UUID.fullmatch(row[k]) for k in ('id','requestId'))
                 and row['id'] not in ids and row['requestId'] not in requests
                 and type(row['createdAt']) is int and 0 <= row['createdAt'] < 2**53)
        if bound:
            binding = row['binding']
            _require(store['schemaVersion'] == 2 and type(binding) is dict
                     and set(binding) == {'conversationId', 'userMessageId', 'contextSha256'}
                     and all(isinstance(binding[k], str) and _UUID.fullmatch(binding[k])
                             for k in ('conversationId', 'userMessageId'))
                     and binding['userMessageId'] == row['requestId']
                     and isinstance(binding['contextSha256'], str)
                     and re.fullmatch(r'[a-f0-9]{64}', binding['contextSha256']) is not None)
        prompt = row['prompt']
        _require(isinstance(prompt, str) and 0 < len(prompt.encode('utf-16-le')) <= 40000
                 and re.search(r'[^\s\ufeff]', prompt) is not None
                 and re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]', prompt) is None)
        ids.add(row['id'])
        requests.add(row['requestId'])
        total += _png_size(row['contentBase64'])
        _require(total <= 16 * 1024 * 1024)
    return data, store


def _valid_prompt(value):
    return (isinstance(value, str) and not re.search(r'[\ud800-\udfff]', value)
            and 0 < len(value.encode('utf-16-le')) <= 40000
            and re.search(r'[^\s\ufeff]', value) is not None
            and re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]', value) is None)


def _conversation_prompt(messages):
    """Exact strict-adjacent Personal builder; never adopt Studio routing changes."""
    current = messages[-1] if messages else None
    if not current or current['role'] != 'user' or not _valid_prompt(current['content']):
        return None
    previous = []
    for index in range(len(messages) - 2, 0, -2):
        result, question = messages[index], messages[index - 1]
        if result['role'] != 'assistant' or not result.get('personalImageId') or question['role'] != 'user':
            break
        if not _valid_prompt(question['content']):
            return None
        previous.insert(0, question['content'])
    if not previous:
        return current['content']
    prompt = ('Previous image requests (oldest first):\n'
              + '\n'.join(str(index + 1) + '. ' + text for index, text in enumerate(previous))
              + '\n\nCurrent image request:\n' + current['content'])
    return prompt if _valid_prompt(prompt) else None


def validate_personal_image_references(workspace, store, inventory_version):
    """Only this partition's committed references must resolve; keep valid image-only orphans.

    Node still validates the complete ordinary chat and lifecycle formats. This
    additional Python check closes the new format/version and cross-file binding.
    """
    _require(type(workspace) is dict and type(workspace.get('conversations')) is list)
    if workspace.get('schemaVersion') == 9:
        _require(set(workspace) == {'schemaVersion', 'revision', 'access', 'currentId', 'conversations', 'savedAt'}
                 and type(workspace['schemaVersion']) is int and workspace['access'] == 'user'
                 and isinstance(workspace['currentId'], str)
                 and all(type(workspace[key]) is int and 0 <= workspace[key] < 2**53
                         for key in ('revision', 'savedAt')))
    if workspace.get('schemaVersion') == 9 or store is not None and store['schemaVersion'] == 2:
        _require(inventory_version >= 9)
    by_id = {row['id']: row for row in store['images']} if store else {}
    for conversation in workspace['conversations']:
        _require(type(conversation) is dict and type(conversation.get('messages')) is list)
        if 'personalKind' not in conversation:
            _require(all(type(message) is dict and 'personalImageId' not in message
                         for message in conversation['messages']))
            continue
        _require(workspace.get('schemaVersion') == 9 and conversation['personalKind'] == 'imagine'
                 and isinstance(conversation.get('id'), str) and _UUID.fullmatch(conversation['id'])
                 and 'projectId' not in conversation)
        messages, seen = conversation['messages'], set()
        for index, message in enumerate(messages):
            _require(type(message) is dict)
            reference = message.get('personalImageId')
            _require(set(message) == {'id', 'role', 'content', 'createdAt'}
                     | ({'personalImageId'} if 'personalImageId' in message else set()))
            _require(message['role'] in ('user', 'assistant')
                     and isinstance(message['id'], str) and message['id'] not in seen
                     and type(message['createdAt']) is int and 0 <= message['createdAt'] < 2**53
                     and isinstance(message['content'], str)
                     and not re.search(r'[\ud800-\udfff]', message['content']))
            seen.add(message['id'])
            if message['role'] == 'user':
                _require(_UUID.fullmatch(message['id']) and 'personalImageId' not in message)
                continue
            _require(isinstance(reference, str) and _UUID.fullmatch(reference)
                     and message['id'] == 'imagine_' + reference and index > 0)
            user, row = messages[index - 1], by_id.get(reference)
            _require(user['role'] == 'user' and row is not None and 'binding' in row)
            binding = row['binding']
            prefix = [{key: item[key] for key in ('id', 'role', 'content', 'createdAt', 'personalImageId')
                       if key in item} for item in messages[:index]]
            value = {'conversationId': conversation['id'], 'userMessageId': user['id'], 'messages': prefix}
            digest = hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest()
            _require(binding['conversationId'] == conversation['id'] and binding['userMessageId'] == user['id']
                     and binding['contextSha256'] == digest and (row.get('state')=='deleted' or row['prompt'] == _conversation_prompt(messages[:index])))
