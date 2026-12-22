"""Disposable guard and native Seatbelt proofs without loading a model."""

import asyncio
import errno
import hmac
import json
import os
from pathlib import Path
import selectors
import shutil
import socket
import subprocess
import sys
import tempfile
import textwrap
from types import SimpleNamespace
import unittest

import managedService as service

ROOT = Path(__file__).resolve().parent
KEY = "a" * 64
PORT = 49152
SCOPE = "zeroos.omlx.grammar-refused"


class GuardTests(unittest.IsolatedAsyncioTestCase):
    async def request(self, path="/v1/chat/completions", method="POST", body=None,
                      host=b"127.0.0.1:49152", credential=KEY, raw_path=None,
                      upstream_status=200, grammar_refused=False, content_type=b"application/json",
                      extra_headers=(), model_ready=True, allocated=lambda: None):
        if body is None:
            body = json.dumps(dict(model=service.MODEL, messages=[dict(role="user", content="fixture")],
                                   stream=True)).encode()
        wanted = []
        observed = []

        async def upstream(scope, receive, send):
            if method == "POST":
                observed.append((await receive())["body"])
            if grammar_refused:
                scope[SCOPE] = True
            if upstream_status == 422 and service.RESIDENT_ONLY.get():
                scope[service.RESIDENT_REFUSED_SCOPE] = True
            await send({"type": "http.response.start", "status": upstream_status, "headers": [
                (b"X-ZeroOS-oMLX-Admission", b"not-started"),
                (b"X-ZeroOS-oMLX-Version", b"pretend"),
                (b"X-ZeroOS-oMLX-Proof", b"pretend"),
                (b"X-ZeroOS-oMLX-Allocated-Bytes", b"999"),
                (b"X-ZeroOS-oMLX-Resident-Only", b"pretend"),
            ]})
            await send({"type": "http.response.body", "body": b""})

        async def receive():
            return {"type": "http.request", "body": body, "more_body": False}

        async def send(message):
            wanted.append(message)

        headers = [(b"host", host), (b"content-type", content_type), *extra_headers]
        if credential is not None:
            headers.append((b"authorization", ("Bearer " + credential).encode()))
        await service.guard(upstream, KEY, PORT, service.MODEL, SCOPE, lambda: model_ready, allocated)({
            "type": "http", "method": method, "path": path, "raw_path": raw_path or path.encode(),
            "query_string": b"", "client": ("127.0.0.1", 40000),
            "headers": headers,
        }, receive, send)
        return wanted[0]["status"], wanted[0]["headers"], observed

    async def test_only_authenticated_closed_loopback_routes_reach_upstream(self):
        for kwargs, status in (
            (dict(credential="wrong"), 401), (dict(host=b"remote.example"), 403),
            (dict(path="/admin"), 404), (dict(raw_path=b"/v1/chat/%63ompletions"), 404),
        ):
            self.assertEqual((status, [], []), await self.request(**kwargs))
        self.assertEqual((200, [(service.VERSION_HEADER, b"0.8.2")], []),
                         await self.request(method="GET", path="/health"))

    async def test_exact_admission_and_single_unmodified_body_forward(self):
        marker = [(service.ADMISSION_HEADER, b"not-started")]
        self.assertEqual((400, marker, []), await self.request(body=b"{"))
        self.assertEqual((400, marker, []), await self.request(content_type=b"text/plain"))
        self.assertEqual((413, marker, []),
                         await self.request(body=b"x" * (service.MAX_BODY + 1)))
        payload = b'{"model":"zeroos-coding", "messages":[{"role":"user","content":"a"}], "stream":true}'
        self.assertEqual((200, [], [payload]), await self.request(body=payload))
        self.assertEqual((422, [], [payload]), await self.request(body=payload, upstream_status=422))
        self.assertEqual((422, marker, [payload]),
                         await self.request(body=payload, upstream_status=422, grammar_refused=True))
        self.assertEqual((500, [], [payload]),
                         await self.request(body=payload, upstream_status=500, grammar_refused=True))

    async def test_peer_proof_never_requires_a_bearer_or_touches_inference(self):
        challenge = (b"x-zeroos-omlx-nonce", b"b" * 64)
        options = dict(path="/zeroos/local-peer", method="GET", credential=None)
        expected = hmac.digest(bytes.fromhex(KEY), b"zeroos-omlx-peer-v1\n0.8.2\n49152\n" + challenge[1], "sha256")
        self.assertEqual((204, [(b"x-zeroos-omlx-proof", expected.hex().encode())], []),
                         await self.request(**options, extra_headers=(challenge,)))
        for invalid in ((), (challenge, challenge), ((challenge[0], b"B" * 64),),
                        (challenge, (b"content-length", b"1")),
                        (challenge, (b"transfer-encoding", b"chunked"))):
            self.assertEqual((404, [], []), await self.request(**options, extra_headers=invalid))
        self.assertEqual((404, [], []), await self.request(path=options["path"], method="GET", extra_headers=(challenge,)))

    async def test_changed_model_cannot_reach_either_data_route(self):
        for path, options in (("/v1/chat/completions", {"stream": True}),
                              ("/v1/tokenize", {"return_token_strs": False})):
            body = json.dumps(dict(model=service.MODEL, messages=[dict(role="user", content="fixture")],
                                   **options)).encode()
            self.assertEqual((422, [(service.ADMISSION_HEADER, b"not-started")], []),
                             await self.request(path=path, body=body, model_ready=False))

    async def test_only_healthy_authenticated_responses_carry_verified_allocation(self):
        options = dict(method="GET", path="/health")
        version = [(service.VERSION_HEADER, b"0.8.2")]
        positive = lambda: 5 << 30
        header = (service.ALLOCATED_BYTES_HEADER, str(5 << 30).encode())
        resident_capability = (service.RESIDENT_ONLY_HEADER, b"1")
        self.assertEqual((200, version + [header, resident_capability], []), await self.request(**options, allocated=positive))
        self.assertEqual((401, [], []), await self.request(**options, allocated=positive, credential=None))
        self.assertEqual((503, [], []), await self.request(**options, allocated=positive, upstream_status=503))
        self.assertEqual((200, [], []), await self.request(method="GET", path="/v1/models", allocated=positive))
        for invalid in (True, 0, -1, (service.MAX_MEMORY_GIB + 1) << 30, "unexpected"):
            self.assertEqual((200, version, []), await self.request(**options, allocated=lambda: invalid))

    async def test_only_authenticated_resident_writes_get_private_refusal(self):
        marker = (service.RESIDENT_ONLY_HEADER, b"1")
        for path in service.WRITE_ROUTES:
            body = json.dumps(dict(model=service.MODEL, messages=[dict(role="user", content="fixture")],
                                   **({"stream": True} if path.endswith("completions") else {}))).encode()
            options = dict(path=path, upstream_status=422, body=body)
            self.assertEqual((422, [(service.ADMISSION_HEADER, b"not-started")], [body]),
                             await self.request(**options, extra_headers=(marker,)))
            self.assertFalse(service.RESIDENT_ONLY.get())
            self.assertEqual((422, [], [body]), await self.request(**options))
            self.assertEqual((401, [], []), await self.request(**options, extra_headers=(marker,), credential=None))
            for invalid in ((marker, marker), ((service.RESIDENT_ONLY_HEADER, b"0"),)):
                self.assertEqual((400, [(service.ADMISSION_HEADER, b"not-started")], []),
                                 await self.request(**options, extra_headers=invalid))

    def test_active_or_loading_model_does_not_query_the_mlx_allocator(self):
        engine = SimpleNamespace(has_active_requests=lambda: False)
        entry = SimpleNamespace(engine=engine, is_loading=False, in_use=0)
        pool = SimpleNamespace(get_entry=lambda _: entry, model_count=1, loaded_model_count=1)
        sizes = []

        def active_memory():
            sizes.append(5 << 30)
            return sizes[-1]

        def observe():
            return service.idle_model_allocation(pool, service.MODEL, entry, active_memory, 14 << 30)

        self.assertEqual(5 << 30, observe())
        entry.in_use = 1
        self.assertIsNone(observe())
        entry.in_use = 0
        engine.has_active_requests = lambda: True
        self.assertIsNone(observe())
        engine.has_active_requests = lambda: False
        entry.is_loading = True
        self.assertIsNone(observe())
        self.assertEqual([5 << 30], sizes)

    async def test_lazy_model_load_attests_at_both_boundaries_and_hides_unverified_engine(self):
        checks = []
        retirements = []
        pin_matches = True

        class Pool:
            def _acquire_loaded_engine(self):
                return "warm"

            async def get_engine(self, *_args):
                return "normal"

            async def _load_engine(self, model, force_lm, settings):
                nonlocal pin_matches
                checks.append((model, force_lm, settings, self._acquire_loaded_engine()))
                if settings == "change while loading":
                    pin_matches = False
                return "loaded"

        def verified():
            checks.append(pin_matches)
            return pin_matches

        pool = Pool()
        service.install_attested_model_loader(pool, service.MODEL, verified, retirements.append)
        self.assertEqual("loaded", await pool._load_engine(service.MODEL))
        self.assertEqual("warm", pool._acquire_loaded_engine())
        self.assertEqual([True, (service.MODEL, False, None, None), True], checks)
        with self.assertRaises(ValueError):
            await pool._load_engine(service.MODEL, True, "change while loading")
        self.assertEqual([1], retirements)
        self.assertIsNone(pool._acquire_loaded_engine())
        self.assertEqual([True, (service.MODEL, True, "change while loading", None), False], checks[-3:])

    async def test_resident_request_only_acquires_an_already_loaded_engine(self):
        calls = []
        entry = object()
        pool = SimpleNamespace(
            get_engine=lambda *args: self.fail("A discounted request tried normal admission"),
            _load_engine=lambda *args: self.fail("A discounted request tried loading"),
            _acquire_loaded_engine=lambda *args: calls.append(args) or entry,
        )
        service.install_attested_model_loader(pool, service.MODEL, lambda: True)
        guard = service.RESIDENT_ONLY.set(True)
        try:
            self.assertIs(entry, await pool.get_engine(service.MODEL, _lease=True))
            self.assertEqual([(service.MODEL, False, True, None)], calls)
            with self.assertRaises(service.ResidentModelUnavailable):
                await pool.get_engine(service.MODEL)
            with self.assertRaises(service.ResidentModelUnavailable):
                await pool._load_engine(service.MODEL)
            empty = SimpleNamespace(get_engine=pool.get_engine, _load_engine=pool._load_engine,
                                    _acquire_loaded_engine=lambda *args: None)
            service.install_attested_model_loader(empty, service.MODEL, lambda: True)
            with self.assertRaises(service.ResidentModelUnavailable):
                await empty.get_engine(service.MODEL, _lease=True)
        finally:
            service.RESIDENT_ONLY.reset(guard)


@unittest.skipUnless(sys.platform == "darwin" and "--seatbelt" in sys.argv, "explicit native loopback proof")
class NativeSandboxTests(unittest.TestCase):
    def test_inherited_loopback_and_parent_eof_without_new_sockets_forks_or_external_writes(self):
        resource_path = os.environ.get("ZEROOS_TEST_OMLX_RESOURCES")
        self.assertTrue(resource_path, "provide the verified external app Resources for the native proof")
        resources = Path(resource_path).resolve(strict=True)
        with tempfile.TemporaryDirectory(prefix="zeroos-omlx-proof-") as raw_root, socket.socket() as blocked:
            root = Path(raw_root).resolve()
            state = root / "state"
            state.mkdir(mode=0o700)
            interpreter = resources / "Python/cpython-3.11/bin/python3.11"
            helpers = root / "helpers"
            helpers.mkdir(mode=0o700)
            shutil.copyfile(ROOT / "managedService.py", helpers / "managedService.py")
            proof = helpers / "probe.py"
            approved = root / "selected-model"
            approved.mkdir(mode=0o700)
            (approved / "config.json").write_text("{}")
            blobs = root / "model-blobs"
            blobs.mkdir(mode=0o700)
            # Include profile metacharacters in a genuine filename to test quoting.
            allowed_blob = blobs / 'approved "scope".safetensors'
            allowed_blob.write_text("approved")
            (approved / "weights.safetensors").symlink_to(allowed_blob)
            denied_blob = blobs / "unapproved.safetensors"
            denied_blob.write_text("outside")
            (approved / "escape.safetensors").symlink_to(denied_blob)
            home = root / "host-home"
            home.mkdir(mode=0o700)
            (home / "private.txt").write_text("outside")
            (state / "outside-home").symlink_to(home, target_is_directory=True)
            alias = Path("/System/Volumes/Data") / (home / "private.txt").relative_to("/")
            has_data_alias = alias.is_file()
            blocked.bind(("127.0.0.1", 0))
            blocked.listen()
            blocked_port = blocked.getsockname()[1]
            unrelated = root / "parent-descriptor"
            unrelated.touch(mode=0o600)
            inherited = unrelated.open("rb")
            self.addCleanup(inherited.close)
            expected_inode = os.fstat(inherited.fileno()).st_ino
            proof.write_text(textwrap.dedent(f"""
                import errno, json, os, signal, socket, sys, threading
                from pathlib import Path
                sys.path.insert(0, {str(helpers)!r})
                from managedService import watch_parent

                def denied(operation):
                    try:
                        operation()
                    except OSError as error:
                        return error.errno in (errno.EPERM, errno.EACCES)
                    return False

                def unrelated_descriptor_is_closed():
                    try:
                        return os.fstat({inherited.fileno()}).st_ino != {expected_inode}
                    except OSError as error:
                        return error.errno == errno.EBADF

                listener = socket.socket(fileno=int(os.environ.pop("ZEROOS_OMLX_LISTENER_FD")))
                os.set_inheritable(listener.fileno(), False)
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                threading.Thread(target=watch_parent, daemon=True).start()
                with socket.socket() as new_tcp, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as new_udp:
                    new_tcp.settimeout(1)
                    output = {{
                        "host": listener.getsockname()[0],
                        "port": listener.getsockname()[1],
                        "pid": os.getpid(),
                        "tcpDenied": denied(lambda: new_tcp.connect(("127.0.0.1", {blocked_port}))),
                        "udpDenied": denied(lambda: new_udp.sendto(b"fixture", ("127.0.0.1", {blocked_port}))),
                        "bindDenied": denied(lambda: new_tcp.bind(("0.0.0.0", 0))),
                        "forkDenied": denied(lambda: os.posix_spawn("/usr/bin/true", ["true"], {{}})),
                        "outsideWriteDenied": denied(lambda: Path({str(home / "escaped")!r}).write_text("fixture")),
                        "homeReadDenied": denied(lambda: Path({str(home / "private.txt")!r}).read_text()),
                        "dataAliasDenied": not {has_data_alias!r} or denied(lambda: Path({str(alias)!r}).read_text()),
                        "symlinkWriteDenied": denied(lambda: Path(sys.argv[2]).joinpath("outside-home/escaped").write_text("fixture")),
                        "unapprovedModelDenied": denied(lambda: Path({str(denied_blob)!r}).read_text()),
                        "unapprovedModelSymlinkDenied": denied(lambda: Path({str(approved / "escape.safetensors")!r}).read_text()),
                        "approvedModelRead": Path({str(approved / "config.json")!r}).read_text() == "{{}}",
                        "approvedBlobRead": Path({str(approved / "weights.safetensors")!r}).read_text() == "approved",
                        "unrelatedDescriptorClosed": unrelated_descriptor_is_closed(),
                    }}
                    Path(sys.argv[2]).joinpath("private").write_text("fixture")
                    print(json.dumps(output), flush=True)
                    client, peer = listener.accept()
                    with client:
                        assert peer[0] == "127.0.0.1" and client.recv(1) == b"a"
                        client.sendall(b"b")
                    threading.Event().wait(6)
                    sys.exit(1)
            """))
            self.assertTrue(interpreter.is_file(), "verified interpreter is unavailable")
            args = [str(Path(sys.executable).resolve()), "-I", "-S", "-B", str(ROOT / "launch-bound.py"), str(state),
                    str(resources), str(proof), str(ROOT / "managedService.sb"), str(approved), str(allowed_blob)]
            with subprocess.Popen(args, cwd=state, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  env={"HOME": str(state), "TMPDIR": str(state), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"},
                                  pass_fds=(inherited.fileno(),)) as worker:
                try:
                    with selectors.DefaultSelector() as selector:
                        selector.register(worker.stdout, selectors.EVENT_READ)
                        self.assertTrue(selector.select(8), "isolation probe did not report readiness")
                    raw = worker.stdout.readline(1024)
                    if not raw:
                        status = worker.wait(timeout=1)
                        self.fail(f"isolation probe exited before readiness ({status}): "
                                  + worker.stderr.read(2048).decode(errors="replace").replace(str(resources), "<app resources>"))
                    observed = json.loads(raw)
                    self.assertEqual("127.0.0.1", observed["host"])
                    self.assertEqual(worker.pid, observed["pid"])
                    for key in ("tcpDenied", "udpDenied", "bindDenied", "forkDenied", "outsideWriteDenied",
                                "homeReadDenied", "dataAliasDenied", "symlinkWriteDenied", "unapprovedModelDenied",
                                "unapprovedModelSymlinkDenied", "approvedModelRead", "approvedBlobRead",
                                "unrelatedDescriptorClosed"):
                        self.assertIs(observed[key], True, key)
                    with socket.create_connection(("127.0.0.1", observed["port"]), timeout=3) as client:
                        client.sendall(b"a")
                        self.assertEqual(client.recv(1), b"b")
                    self.assertFalse((home / "escaped").exists())
                    self.assertEqual((state / "private").read_text(), "fixture")
                    worker.stdin.close()
                    self.assertEqual(worker.wait(timeout=6), 1, "parent EOF must hard-stop an unresponsive worker")
                    with self.assertRaises(OSError) as retired:
                        socket.create_connection(("127.0.0.1", observed["port"]), timeout=1)
                    self.assertEqual(retired.exception.errno, errno.ECONNREFUSED)
                finally:
                    if worker.poll() is None:
                        worker.kill()


if __name__ == "__main__":
    if "--seatbelt" in sys.argv:
        sys.argv.remove("--seatbelt")
    unittest.main()
