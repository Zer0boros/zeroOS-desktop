"""Release-process checks for the official file. Consumed by the S9 release command."""
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
import json
import os
import re
import stat
from pathlib import PurePosixPath
from typing import Optional

from installer_release_description import DESCRIPTION_MEMBER, DESCRIPTION_RESOURCE, decode
from installer_release_engine import inspect_engine


PRIVATE_69203_SHA256 = '95843ed0298af15237157f86282a35297bc8e95d51e7f0dd22621c8aa090e73f'
ENGINE_CHECKS = ('P3', 'P4', 'P5-rollback', 'remount', 'interruption', '16', '17')
_BLOCK = 64*1024


@dataclass(frozen=True)
class Inspection:
    """From S9's verified final-image inspection: build inputs and complete expanded inventory."""
    image: str
    program: str
    authority_inputs: dict
    expanded: dict


@dataclass(frozen=True)
class Candidate:
    image: str
    closure: str
    authority: str
    start_rows: tuple


@dataclass(frozen=True)
class Result:
    """Facts from a trusted matrix runner result; report is the retained report's digest."""
    name: str
    image: str
    status: str
    report: str
    start: Optional[str] = None


@dataclass(frozen=True)
class EngineQualification:
    image: str
    results: list


def _digest(value):
    return type(value) is str and re.fullmatch('[a-f0-9]{64}', value) is not None


def _private_terms(raw):
    if type(raw) is not bytes or sha256(raw).hexdigest() != PRIVATE_69203_SHA256:
        raise ValueError('The private reference manifest could not be verified.')
    manifest = json.loads(raw)
    identity = manifest['releaseProfile']['identity']
    account = identity['account']
    uid = identity['uid']
    home = identity['home']
    cert = manifest['localSigning']['certificateSHA1']
    helper = manifest['keyHelper']
    if (manifest['releaseProfile']['buildVersion'] != '69203' or not account or type(uid) is not int
            or not home.startswith('/') or not re.fullmatch('[0-9a-fA-F]{40}', cert)
            or not _digest(helper['sha256']) or not re.fullmatch('[0-9a-f]{40}', helper['cdhash'])):
        raise ValueError('Incomplete private reference manifest.')
    account_path = ('/Users/'+account).encode()
    terms = [json.dumps(home).encode(),
             cert.upper().encode(), cert.lower().encode(), (helper['sha256']+':'+helper['cdhash']).encode()]
    for key in ('account', 'username'):
        terms.extend((json.dumps(key)+sep+json.dumps(account)).encode() for sep in (':', ': '))
    fixed = [re.escape(value) for value in terms]
    # Check the numeric boundary, including when the next digit is in the next block.
    uid_value = str(uid).encode()
    fixed.append(re.escape(account_path)+rb'(?![a-zA-Z0-9._-])')
    pattern = re.compile(b'|'.join(fixed+[b'"uid": ?'+uid_value+rb'(?![0-9.eE])']))
    return pattern, max(max(map(len,terms)), len(account_path), 7+len(uid_value))+2


def _scan(stream, terms):
    pattern, overlap = terms
    digest = sha256()
    tail = b''
    while True:
        block = stream.read(_BLOCK)
        if type(block) is not bytes:
            raise ValueError('Invalid release content stream.')
        digest.update(block)
        window = tail+block
        match = pattern.search(window)
        if match and (not block or match.end() < len(window)):
            raise ValueError('Private installer data found.')
        if not block:
            return digest.hexdigest()
        tail = window[-overlap:]


def _snapshot(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def inspect_qualification(image, inspection, open_expanded, private_manifest):
    """Measure without publishing. S9 authenticates the final opened image and inventories all
    expanded members (including nested payloads, names, link targets and other distributed data).
    open_expanded reads those same verified objects. No evidence or signing key is needed here.
    """
    terms = _private_terms(private_manifest)
    fd = os.open(image, os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size <= 0:
            raise ValueError('A regular final image is required.')
        measured = _scan(stream, terms)
        if measured != inspection.image:
            raise ValueError('Final image differs from the inspected image.')
        if type(inspection.expanded) is not dict or not inspection.expanded:
            raise ValueError('Missing expanded image inventory.')
        for name, pin in inspection.expanded.items():
            _scan(BytesIO(name.encode('utf-8')), terms)
            with open_expanded(name) as member:
                if _scan(member, terms) != pin:
                    raise ValueError('Expanded image member differs from the inspection.')
        identity, release_data, code = inspect_engine(inspection.program, inspection.authority_inputs)
        for members in (release_data, code):
            for name, raw in members.items():
                _scan(BytesIO(name.encode('utf-8')), terms)
                _scan(BytesIO(raw), terms)
        description = release_data[DESCRIPTION_MEMBER]
        description_pin = sha256(description).hexdigest()
        resource = DESCRIPTION_RESOURCE.parts
        description_pins = [pin for name, pin in inspection.expanded.items()
                            if PurePosixPath(name).parts[-len(resource):] == resource]
        if not description_pins or any(pin != description_pin for pin in description_pins):
            raise ValueError('The expanded issuer description must match the sealed program.')
        starts = decode(description)['starts']
        requirements = []
        for start in starts:
            pin = start['manifestSHA256']
            if start['manifest'] == 'mac' and pin != PRIVATE_69203_SHA256:
                raise ValueError('Unrecognised private starting release.')
            rows = ('2a', '2b') if start['manifest'] == 'mac' else ('update',)
            requirements.extend((pin, row) for row in rows)
        if _snapshot(info) != _snapshot(os.fstat(fd)) or _snapshot(info) != _snapshot(os.lstat(image)):
            raise ValueError('Final image changed during inspection.')
    return Candidate(measured, identity['closureSHA256'], identity['authoritySHA256'], tuple(requirements))


def _passing(result, image):
    return (type(result) is Result and result.image == image and result.status == 'PASS'
            and _digest(result.report))


def check_publication(candidate, engine_candidate, engine, starts):
    """Return the sole eligible file SHA. No upload or activation. S9 collects retained
    results from the qualification owners and publishes only these exact bytes.
    """
    if (type(candidate) is not Candidate or type(engine_candidate) is not Candidate
            or type(engine) is not EngineQualification or not _digest(engine.image)
            or engine_candidate.image != engine.image or engine_candidate.closure != candidate.closure
            or engine_candidate.authority != candidate.authority):
        raise ValueError('Passing engine qualification is required for these build inputs.')
    rows = []
    for result in engine.results:
        if not _passing(result, engine.image) or result.start is not None:
            raise ValueError('Engine qualification must pass on one exact file.')
        rows.append(result.name)
    if sorted(rows) != sorted(ENGINE_CHECKS):
        raise ValueError('Engine qualification is incomplete or ambiguous.')
    observed = []
    used_reports = set()
    for start, result in starts:
        if not _passing(result, candidate.image) or result.start != start:
            raise ValueError('Each start must pass on the final image.')
        if result.report in used_reports:
            raise ValueError('Each starting-release test row needs its own report.')
        used_reports.add(result.report)
        observed.append((start, result.name))
    if sorted(observed) != sorted(candidate.start_rows):
        raise ValueError('The passing start rows differ from the signed description.')
    return candidate.image
