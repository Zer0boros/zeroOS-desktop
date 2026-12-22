"""Closed intent channel inherited only by the native controller's owned launcher.

Credentials and HTTP stay in the launcher. EOF does nothing. No content or process
adoption crosses this channel; generic launcher signals keep their old meaning.
"""
import json
import re
import threading
import time


class LauncherLifecycleOrder:
    """One launcher process orders its one-shot Start and private Shutdown."""
    def __init__(self):
        self.lock = threading.RLock()
        self.shutdown_committed = False


class ControllerIntents:
    def __init__(self, request, owned_api, incoming, outgoing, *, start_reader=True, shutdown_requested=lambda: None, order=None, on_disconnect=lambda: None):
        self.on_disconnect = on_disconnect
        self.request = request
        self.owned_api = owned_api
        self.incoming = incoming
        self.outgoing = outgoing
        self.shutdown_requested = shutdown_requested
        self.order = order if order is not None else LauncherLifecycleOrder()
        self.deadline = None
        self.stop_requested = False
        self.stop_reply = None
        self.committed_target = None
        if start_reader:
            threading.Thread(target=self.read, name='zeroos-controller-intent', daemon=True).start()

    def read(self):
        try:
            while True:
                line = self.incoming.readline(4097)
                if not line or len(line) > 4096 or not line.endswith('\n'):
                    return  # Controller exit/EOF never stops its services.
                try:
                    command = json.loads(line)
                    # Readiness can take 30 seconds. Explicit intent must remain
                    # responsive during it; the main loop still owns process cleanup.
                    if self.handle(command):
                        return
                except (ValueError, TypeError):
                    return
        finally:
            self.on_disconnect()  # Authority loss only; never request service Stop.

    def reply(self, nonce, **fields):
        try:
            self.outgoing.write(json.dumps(dict(nonce=nonce, **fields), separators=(',', ':')) + '\n')
            self.outgoing.flush()
        except (OSError, ValueError):
            pass  # A confirmed shutdown still belongs to the launcher.

    def handle(self, command):
        if not isinstance(command, dict):
            return False
        nonce = command.get('nonce')
        if not isinstance(nonce, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', nonce):
            return False
        action = command.get('action')
        if action == 'observe' and set(command) == {'action', 'nonce'}:
            if not self.owned_api():
                # Unknown/unavailable API never grants cancellation. A null
                # commit uses the existing ordinary graceful cleanup contract.
                self.reply(nonce, ok=True, target=None)
                return False
            state = self.request('/ai-runtime/requests', timeout=2, limit=1024*1024)
            if state.get('ok') is not True or not isinstance(state.get('sessionId'), str) or not isinstance(state.get('requests'), list):
                if self.request('/lifecycle/status', timeout=2, limit=65536).get('lifecycle') in ('off', 'starting', 'startup_failed'):
                    self.reply(nonce, ok=True, target=None)
                    return False
                self.reply(nonce, ok=False)
                return False
            target = None
            for row in state['requests']:
                origin = row.get('origin', {})
                # Match ordinary Research in shared/contracts/chatShutdown.ts. The
                # controller still confirms and the server rechecks the exact target.
                if (row.get('status') in ('admitting', 'running')
                        and origin.get('mode') in ('chat', 'reasoning', 'vision')
                        and origin.get('capability') in ('auto', 'chat', 'reasoning', 'vision', 'research')):
                    target = dict(requestId=origin.get('id'), sessionId=state['sessionId'])
                    break
            self.reply(nonce, ok=True, target=target)
            return False
        if action != 'shutdown' or set(command) != {'action', 'nonce', 'target'}:
            self.reply(nonce, ok=False)
            return False
        target = command['target']
        if target is not None and (not isinstance(target, dict) or set(target) != {'requestId', 'sessionId'} or not all(isinstance(value, str) and re.fullmatch(r'[a-zA-Z0-9_-]{1,200}', value) for value in target.values())):
            self.reply(nonce, ok=False)
            return False
        deadline = time.monotonic() + 90  # Includes cancellation preparation.
        with self.order.lock:
            if self.order.shutdown_committed:
                # Retain the first flight's target, deadline and stop delivery.
                same_target = target == self.committed_target
                self.reply(nonce, ok=same_target)
                return same_target
            if not self.owned_api():
                if target is not None:
                    self.reply(nonce, ok=False)
                    return False
                accepted = True  # Existing ordinary cleanup; no cancellation.
            else:
                result = self.request('/lifecycle/stop', 'POST', body={'chatShutdown': target}, timeout=7, limit=65536)
                accepted = (result.get('lifecycle') in ('stopping', 'off') and result.get('ok') is not False
                            and (target is None or result.get('chatShutdown') == target))
                if accepted:
                    self.stop_requested = True
                    # An 'off' reply is an accepted commit, never a completed stop: the Supervisor also
                    # reports 'off' during OFF maintenance. The launcher proves OFF before reporting clean.
                    self.stop_reply = result.get('lifecycle')
            if accepted:
                self.deadline = deadline
                self.committed_target = target
                self.order.shutdown_committed = True
                self.shutdown_requested()
            self.reply(nonce, ok=accepted)
            return accepted
