"""Bounded-state multi-pattern matcher shared by the exact and Unicode release checks."""
from collections import deque


def required_byte(patterns):
    """One byte every exact term contains, or None. Never use for decoded text."""
    if not patterns:
        return None
    for unit in b'@/!_#%$-~':
        if all(unit in term for term in patterns):
            return bytes([unit])
    ends = {term[-1:] for term in patterns}
    return ends.pop() if len(ends) == 1 else None


class ReleaseTerms:
    def __init__(self, patterns):
        edges = [{}]
        failure = [0]
        matched = [False]
        for term in patterns:
            state = 0
            for unit in term:
                child = edges[state].get(unit)
                if child is None:
                    child = len(edges)
                    edges[state][unit] = child
                    edges.append({})
                    failure.append(0)
                    matched.append(False)
                state = child
            matched[state] = True
        pending = deque(edges[0].values())
        while pending:
            state = pending.popleft()
            for unit, child in edges[state].items():
                fallback = failure[state]
                while fallback and unit not in edges[fallback]:
                    fallback = failure[fallback]
                failure[child] = edges[fallback].get(unit, 0)
                matched[child] |= matched[failure[child]]
                pending.append(child)
        self._edges = edges
        self._failure = failure
        self._matched = matched

    def advance(self, units, state=0):
        """Return the next suffix state, or -1 if a complete term was seen."""
        edges, failure, matched = self._edges, self._failure, self._matched
        for unit in units:
            while state and unit not in edges[state]:
                state = failure[state]
            state = edges[state].get(unit, 0)
            if matched[state]:
                return -1
        return state
