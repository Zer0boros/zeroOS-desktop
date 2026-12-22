"""Read-only S9 decision for an already pending official notarization submission."""
from hashlib import sha256
import re


_ARTIFACTS = {'x2-probe', 'controller-app-zip', 'viewer-app-zip', 'outer-app-zip', 'signed-image'}
_IDENTIFIER = re.compile(r'[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}')


def resume_submission(record, expected_artifact, source):
    """Caller verifies receipt custody, complete stage context, seals and a stable held input.

    A lookup retrieves a result for the recorded ID. Neither result here
    authorizes a submission, acceptance, stapling, or further release stages.
    """
    refusal = 'The pending submission could not be verified.'
    if (type(record) is not dict or set(record) != {'version','artifact','sha256','status','submissionID'}
            or type(record['version']) is not int or record['version'] != 1
            or type(expected_artifact) is not str or expected_artifact not in _ARTIFACTS
            or record['artifact'] != expected_artifact or record['status'] != 'pending'
            or type(record['sha256']) is not str or not re.fullmatch('[a-f0-9]{64}', record['sha256'])):
        raise ValueError(refusal)
    number = record['submissionID']
    if number is not None and (type(number) is not str or not _IDENTIFIER.fullmatch(number)):
        raise ValueError(refusal)
    digest = sha256()
    try:
        source.seek(0)
        while True:
            block = source.read(1024*1024)
            if type(block) is not bytes:
                raise ValueError(refusal)
            if not block:
                break
            digest.update(block)
    except OSError:
        raise ValueError(refusal) from None
    if digest.hexdigest() != record['sha256']:
        raise ValueError(refusal)
    return ('owner-reconciliation', None) if number is None else ('lookup', number)
