#!/usr/bin/env python3
"""Prepare pinned archive samples in a disposable source tree, entirely offline."""
import argparse
import binascii
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import tarfile
from contextlib import contextmanager

VERSION = '3.8.9'
SOURCE_SHA256 = '888c934f9d95648ecb9163dc8e23ab80a476ecb81a8f1154704a227b5b676dde'
UPSTREAM = f'https://github.com/libarchive/libarchive/blob/v{VERSION}/libarchive/test/'


def require(condition, message):
    if not condition:
        raise ValueError(message)


@contextmanager
def directory(path):
    # Keep the destination open and refuse redirected parent components.
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open('/', flags)
    try:
        for part in path.absolute().parts[1:]:
            require(part != '..', 'Use a direct directory path')
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def read_file(folder, name, limit):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(name, flags, dir_fd=folder), 'rb') as stream:
        require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), 'Expected a regular file')
        data = stream.read(limit + 1)
        require(len(data) <= limit, 'Oversized input')
        return data


def upstream_files(source, rows):
    wanted = {}
    for name, row in rows.items():
        if 'upstream' in row:
            require(row['upstream'] == UPSTREAM + name + '.uu' and
                    row['sourceArchiveSha256'] == SOURCE_SHA256, 'Invalid upstream provenance')
            wanted[f'libarchive-{VERSION}/libarchive/test/{name}.uu'] = name
    require(len(wanted) == 16, 'Expected 16 upstream samples')
    result = {}
    with tarfile.open(fileobj=io.BytesIO(source), mode='r|xz') as archive:
        for member in archive:
            name = wanted.get(member.name)
            if name is None:
                continue
            require(name not in result and member.type in (tarfile.REGTYPE, tarfile.AREGTYPE)
                    and not member.issparse() and 0 < member.size <= 65536, 'Invalid archive member')
            with archive.extractfile(member) as stream:
                lines = stream.read().splitlines()
            require(len(lines) >= 4 and lines[-2:] == [b'\x60', b'end'] and
                    re.fullmatch(rb'begin [0-7]{3,4} ' + re.escape(name.encode()), lines[0]),
                    'Invalid uuencode header or trailer')
            result[name] = b''.join(binascii.a2b_uu(line) for line in lines[1:-2])
    require(len(result) == len(wanted), 'Missing archive member')
    return result


def synthetic_files():
    """Produce the documented synthetic cases, pinned separately from the historical bytes."""
    import zipfile

    def build(entries):
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
            for name, content, mode in entries:
                info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                info.create_system = 3 if mode else 0
                info.external_attr = mode << 16
                archive.writestr(info, content)
        return output.getvalue()

    files = {f"common-{n}.zip": build((f"file{i:04d}.txt", b"hello", 0) for i in range(n))
             for n in (32, 33, 74, 75, 256, 1000, 1001)}
    for name, mode in (("regular.zip", 0o100644), ("fifo.zip", 0o010644)):
        files[name] = build([("sample.txt", b"SYNTHETIC_TYPE_BOUNDARY", mode)])

    def mixed(size):
        rows = [("document-1.txt", b"USEFUL_DOCUMENT_MARKER\nSynthetic owner-class document 1.\n", 0),
                ("document-2.txt", b"Synthetic owner-class document 2.\n", 0)]
        each, extra = divmod(size, 72)
        for i in range(72):
            length = each + (i < extra)
            payload = b"\x89PNG\r\n\x1a\n"[:length].ljust(length, b"\x00")
            rows.append((f"image-{i:02d}.png", payload, 0))
        return build(rows)

    files["owner-class-74.zip"] = mixed(136661 - len(mixed(0)))
    return files


def prepare(tarball, manifest):
    require(manifest.parts[-4:] == ('server', 'fixtures', 'practicalArchives', 'PROVENANCE.json'),
            'Expected server/fixtures/practicalArchives/PROVENANCE.json')
    with directory(manifest.parents[2]) as server:
        lock = json.loads(read_file(server, 'archiveEngine.lock.json', 16384))
    require(lock['version'] == VERSION and lock['sourceSha256'] == SOURCE_SHA256, 'Archive lock mismatch')
    with directory(tarball.parent) as folder:
        source = read_file(folder, tarball.name, 8 * 1024 * 1024)
    require(hashlib.sha256(source).hexdigest() == lock['sourceSha256'], 'Archive SHA-256 mismatch')

    with directory(manifest.parent) as target:
        entries = json.loads(read_file(target, manifest.name, 65536))
        rows = {row['file']: row for row in entries}
        require(all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(zip|rar)', name)
                    and '..' not in name for name in rows), 'Unsafe sample name')
        require(len(entries) == len({name.casefold() for name in rows}) == 26, 'Invalid manifest entries')
        files = upstream_files(source, rows)
        extra = synthetic_files()
        require(not files.keys() & extra.keys(), 'Duplicate output')
        require(set(files) | set(extra) == set(rows), 'Unexpected sample names')
        # Historical synthetic bytes were not retained. Never relabel new bytes
        # as the old evidence or substitute them for an upstream member.
        recipe = json.loads(read_file(target, 'SYNTHETIC.json', 8192))
        require(set(recipe) == set(extra), 'Synthetic record mismatch')
        rows.update(recipe)
        files.update(extra)
        for name, data in files.items():
            row = rows[name]
            require(type(row['bytes']) is int and len(data) == row['bytes'] and
                    hashlib.sha256(data).hexdigest() == row['sha256'], 'Sample integrity mismatch')
        # Reject all collisions before the first write. O_EXCL also guards late arrivals.
        occupied = {name.casefold() for name in os.listdir(target)}
        require(not any(name.casefold() in occupied for name in files), 'Sample already exists')
        for name, data in files.items():
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            with os.fdopen(os.open(name, flags, 0o600, dir_fd=target), 'wb') as stream:
                stream.write(data)
        return len(files)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tarball', type=Path)
    parser.add_argument('manifest', type=Path)
    args = parser.parse_args()
    try:
        print(f'Prepared {prepare(args.tarball, args.manifest)} verified samples (16 upstream, 10 regenerated synthetic).')
    except (OSError, ValueError, TypeError, KeyError, tarfile.TarError) as exc:
        parser.exit(1, f'Fixture preparation failed: {exc}\n')
