"""ZeroOS's fixed bootstrap for the packaged oMLX 0.8.2 worker."""

import asyncio
from contextvars import ContextVar
import hmac
import json
import logging
import os
import re
import secrets
import signal
import site
import socket
import sys
import threading
from pathlib import Path

VERSION = "0.8.2"
HOST = "127.0.0.1"
MODEL = "zeroos-coding"
MAX_MEMORY_GIB = 1024
ADMISSION_HEADER = b"x-zeroos-omlx-admission"
VERSION_HEADER = b"x-zeroos-omlx-version"
ALLOCATED_BYTES_HEADER = b"x-zeroos-omlx-allocated-bytes"
RESIDENT_ONLY_HEADER = b"x-zeroos-omlx-resident-only"
RESIDENT_REFUSED_SCOPE = "zeroos.omlx.resident-refused"
RESIDENT_ONLY = ContextVar("zeroos_omlx_resident_only", default=False)
PEER_PROOF_HEADER = b"x-zeroos-omlx-proof"
PEER_NONCE_HEADER = b"x-zeroos-omlx-nonce"
PEER_PATH = "/zeroos/local-peer"
MAX_BODY = 192 * 1024
READ_ROUTES = {"/health", "/v1/models"}
WRITE_ROUTES = {
    "/v1/tokenize": {"model", "messages", "return_token_strs"},
    "/v1/chat/completions": {
        "model", "messages", "stream", "stream_options", "max_tokens",
        "temperature", "response_format", "seed",
    },
}


class InheritedListener(socket.socket):
    def listen(self, backlog=0):
        # asyncio repeats listen() for an inherited socket. The launcher has
        # already performed listen() successfully on this exact descriptor.
        return None


class ResidentModelUnavailable(Exception):
    """The discounted request did not acquire a loaded engine."""


def validated_request(route, raw, model):
    try:
        request = json.loads(raw)
    except (ValueError, UnicodeError):
        return False
    if not isinstance(request, dict) or set(request) - WRITE_ROUTES[route]:
        return False
    if request.get("model") != model:
        return False
    messages = request.get("messages")
    if not isinstance(messages, list) or not messages:
        return False
    if any(
        not isinstance(message, dict)
        or set(message) != {"role", "content"}
        or message.get("role") not in ("system", "user", "assistant")
        or not isinstance(message.get("content"), str)
        for message in messages
    ):
        return False
    if route == "/v1/tokenize":
        return request.get("return_token_strs", False) is False
    return request.get("stream") is True


def guard(app, token, port, model, grammar_refused_scope, verify_model, allocated_bytes=lambda: None):
    """Only the authenticated parent can reach the approved text routes."""
    expected = ("Bearer " + token).encode("ascii")
    peer_key = bytes.fromhex(token)
    authority = f"{HOST}:{port}".encode("ascii")
    proof_prefix = f"zeroos-omlx-peer-v1\n{VERSION}\n{port}\n".encode("ascii")

    async def route(scope, receive, send):
        if scope["type"] == "lifespan":
            await app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] != "http":
            return

        async def reply(status):
            headers = [(ADMISSION_HEADER, b"not-started")] if status in (400, 413, 422) else []
            await send({"type": "http.response.start", "status": status, "headers": headers})
            await send({"type": "http.response.body", "body": b""})

        headers = scope["headers"]
        hosts = [value for name, value in headers if name == b"host"]
        credentials = [value for name, value in headers if name == b"authorization"]
        if (scope.get("client") or (None,))[0] != HOST or hosts != [authority]:
            await reply(403)
            return
        path = scope["path"]
        if scope.get("raw_path") != path.encode("utf-8") or scope.get("query_string"):
            await reply(404)
            return
        if path == PEER_PATH:
            nonce = [value for name, value in headers if name == PEER_NONCE_HEADER]
            lengths = [value for name, value in headers if name == b"content-length"]
            if (scope["method"] != "GET" or credentials or lengths not in ([], [b"0"])
                    or any(name == b"transfer-encoding" for name, _ in headers)
                    or len(nonce) != 1 or not re.fullmatch(b"[0-9a-f]{64}", nonce[0])):
                await reply(404)
                return
            proof = hmac.digest(peer_key, proof_prefix + nonce[0], "sha256").hex().encode("ascii")
            await send({"type": "http.response.start", "status": 204, "headers": [(PEER_PROOF_HEADER, proof)]})
            await send({"type": "http.response.body", "body": b""})
            return
        if len(credentials) != 1 or not hmac.compare_digest(credentials[0], expected):
            await reply(401)
            return
        resident_header = [value for name, value in headers if name == RESIDENT_ONLY_HEADER]
        if resident_header and (resident_header != [b"1"] or scope["method"] != "POST" or path not in WRITE_ROUTES):
            await reply(400)
            return
        resident_only = resident_header == [b"1"]

        async def guarded_send(message):
            if message["type"] == "http.response.start":
                headers = [(name, value) for name, value in message.get("headers", ())
                           if name.lower() not in (ADMISSION_HEADER, VERSION_HEADER, PEER_PROOF_HEADER,
                                                   ALLOCATED_BYTES_HEADER, RESIDENT_ONLY_HEADER)]
                if path == "/health" and message["status"] == 200:
                    headers.append((VERSION_HEADER, VERSION.encode("ascii")))
                    try:
                        amount = allocated_bytes()
                    except Exception:
                        amount = None
                    if type(amount) is int and 0 < amount <= (MAX_MEMORY_GIB << 30):
                        headers.append((ALLOCATED_BYTES_HEADER, str(amount).encode("ascii")))
                        headers.append((RESIDENT_ONLY_HEADER, b"1"))
                if message["status"] == 422 and (
                        path == "/v1/chat/completions" and scope.get(grammar_refused_scope) is True
                        or resident_only and scope.get(RESIDENT_REFUSED_SCOPE) is True):
                    headers.append((ADMISSION_HEADER, b"not-started"))
                message = {**message, "headers": headers}
            await send(message)

        if scope["method"] == "GET" and path in READ_ROUTES:
            await app(scope, receive, guarded_send)
            return
        if scope["method"] != "POST" or path not in WRITE_ROUTES:
            await reply(404)
            return
        content_types = [value for name, value in headers if name == b"content-type"]
        if content_types != [b"application/json"]:
            await reply(400)
            return
        contents = bytearray()
        while True:
            message = await receive()
            if message["type"] != "http.request":
                return
            contents.extend(message.get("body", b""))
            if len(contents) > MAX_BODY:
                await reply(413)
                return
            if not message.get("more_body"):
                break
        if not validated_request(path, contents, model):
            await reply(400)
            return
        if not await asyncio.to_thread(verify_model):
            await reply(422)
            return
        # Preserve every received byte and delegate subsequent disconnect
        # observations to uvicorn's original receive channel.
        original = bytes(contents)

        async def replay():
            nonlocal original
            if original is None:
                return await receive()
            body, original = original, None
            return {"type": "http.request", "body": body, "more_body": False}
        resident_scope = RESIDENT_ONLY.set(resident_only)
        try:
            await app(scope, replay, guarded_send)
        finally:
            RESIDENT_ONLY.reset(resident_scope)

    return route


def watch_parent():
    # The exclusively owned stdin writer closes on Stop, normal exit and killed
    # parent. A watchdog in this same process hard-stops an unresponsive runner.
    try:
        os.read(0, 1)
    finally:
        os.kill(os.getpid(), signal.SIGTERM)
    threading.Event().wait(4)
    os._exit(1)


def install_attested_model_loader(pool, model, verify_model, retire=os._exit):
    """Pin the 0.8.2 lazy loader before it can lend a newly loaded engine."""
    load_engine = pool._load_engine
    get_engine = pool.get_engine
    existing_engine = pool._acquire_loaded_engine
    loading = False

    def load_refused():
        retire(1)
        raise ValueError("Selected model no longer matches the verified snapshot")

    def acquire(*args, **kwargs):
        # get_engine's fast path is outside its load lock. An engine staged
        # by the pinned upstream loader must wait for the after-load check.
        return None if loading else existing_engine(*args, **kwargs)

    async def load(model_id, force_lm=False, runtime_settings=None):
        nonlocal loading
        if RESIDENT_ONLY.get():
            raise ResidentModelUnavailable()
        if model_id != model or not verify_model():
            load_refused()
        loading = True
        try:
            return await load_engine(model_id, force_lm, runtime_settings)
        finally:
            if not verify_model():
                load_refused()
            loading = False

    async def get(model_id, force_lm=False, _lease=False, runtime_settings=None):
        if not RESIDENT_ONLY.get():
            return await get_engine(model_id, force_lm, _lease, runtime_settings)
        if model_id != model or not _lease or runtime_settings is not None:
            raise ResidentModelUnavailable()
        # The vendor's synchronous fast path atomically lends an existing
        # engine. The lease prevents eviction until this request releases it.
        loaded = acquire(model_id, force_lm, _lease, runtime_settings)
        if loaded is None:
            raise ResidentModelUnavailable()
        return loaded

    pool.get_engine = get
    pool._load_engine = load
    pool._acquire_loaded_engine = acquire


def idle_model_allocation(pool, model, entry, active_memory, limit_bytes):
    engine = entry.engine
    if (pool.get_entry(model) is not entry or engine is None or entry.is_loading
            or pool.model_count != 1 or pool.loaded_model_count != 1
            or entry.in_use > 0 or engine.has_active_requests()):
        return None
    amount = active_memory()
    return amount if type(amount) is int and 0 < amount <= limit_bytes else None


def main():
    logging.disable(logging.CRITICAL)
    resources, raw_state = map(Path, sys.argv[1:])
    state = raw_state.resolve(strict=True)
    control = sys.stdin.buffer.readline(16 * 1024)
    if not control.endswith(b"\n"):
        raise ValueError("Missing setup record")
    threading.Thread(target=watch_parent, daemon=True).start()
    data = json.loads(control)
    keys = {"apiKey", "modelPath", "modelFingerprint", "slots", "memoryGiB"}
    if set(data) != keys and not (set(data) == keys | {"approvedDirectory"} and data["approvedDirectory"] is True):
        raise ValueError("Bad setup record")
    key = data["apiKey"]
    model_path = Path(data["modelPath"]).resolve(strict=True)
    model_fingerprint = data["modelFingerprint"]
    model_id = MODEL
    if (
        not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{64}", key)
        or not isinstance(model_fingerprint, str) or not re.fullmatch(r"[a-f0-9]{64}", model_fingerprint)
        or not state.is_dir() or not model_path.is_dir()
        or type(data["slots"]) is not int or not 1 <= data["slots"] <= 3
        or type(data["memoryGiB"]) is not int or not 1 <= data["memoryGiB"] <= MAX_MEMORY_GIB
    ):
        raise ValueError("Bad setup parameters")

    # Isolated startup bypasses Python's automatic user/site configuration.
    # The only additional import roots come from the verified release closure.
    os.environ["OMLX_HEADLESS"] = "1"
    site.addsitedir(str(resources / "Python/framework-mlx-base/lib/python3.11/site-packages"))
    sys.path[:0] = [str(Path(__file__).resolve().parent), str(resources)]
    from managedGrammar import GRAMMAR_REFUSED_SCOPE, install
    from modelPin import snapshot_fingerprint
    from omlx._version import __version__
    from omlx.settings import GlobalSettings
    from omlx.model_settings import ModelSettingsManager
    from omlx.server import app, get_engine_pool, init_server
    import mlx.core as mx
    import uvicorn
    from starlette.responses import Response

    if __version__ != VERSION:
        raise ValueError("Unexpected oMLX version")

    def verify_model():
        try:
            return hmac.compare_digest(model_fingerprint, snapshot_fingerprint(model_path, approved_directory=data.get("approvedDirectory", False)))
        except (OSError, ValueError):
            return False

    if not verify_model():
        raise ValueError("Selected model no longer matches the verified snapshot")
    settings = GlobalSettings(base_path=state)
    settings.server.host = HOST
    settings.server.cors_origins = []
    settings.server.distributed_inference_enabled = False
    settings.server.sse_keepalive_mode = "comment"
    link_root = state / "selected-model"
    link_root.mkdir(exist_ok=True, mode=0o700)
    link = link_root / model_id
    if not link.exists():
        link.symlink_to(model_path, target_is_directory=True)
    if link.resolve(strict=True) != model_path:
        raise ValueError("Selected model link does not match")
    settings.model.model_dirs = [str(link_root)]
    settings.huggingface.hf_cache_enabled = False
    manager = ModelSettingsManager(state)
    model_settings = manager.get_settings(model_id)
    model_settings.model_type_override = "llm"
    model_settings.top_p = 1.0
    model_settings.top_k = 0
    model_settings.min_p = 0.0
    model_settings.repetition_penalty = 1.0
    model_settings.enable_thinking = False
    manager.set_settings(model_id, model_settings)
    settings.model.model_fallback = False
    settings.scheduler.max_concurrent_requests = data["slots"]
    settings.cache.enabled = True
    settings.cache.hot_cache_only = True
    settings.cache.hot_cache_max_size = "256MB"
    settings.cache.ssd_cache_dir = str(state / "cache")
    settings.cache.ssd_cache_max_size = "256MB"
    settings.memory.prefill_memory_guard = True
    settings.memory.memory_guard_tier = "custom"
    settings.memory.memory_guard_custom_ceiling_gb = data["memoryGiB"]
    settings.idle_timeout.idle_timeout_seconds = 120
    settings.usage.usage_history = False
    settings.auth.secret_key = secrets.token_hex(32)
    settings.auth.skip_api_key_verification = False
    settings.auth.allow_unauthenticated_inference = False
    settings.mcp.config_path = None
    settings.mcp.expose_tools = False

    # The parent-owned API key is passed to in-memory server state only. The
    # upstream auth settings object's serializable api_key remains None.
    install()
    init_server(settings.model.model_dirs, settings.to_scheduler_config(), key, settings)
    pool = get_engine_pool()
    entry = pool.get_entry(model_id)
    if entry is None:
        raise ValueError("Local model was not discovered")
    if Path(entry.model_path).resolve(strict=True) != model_path or str(getattr(entry.engine_type, "value", entry.engine_type)) not in ("batched", "llm"):
        raise ValueError("Selected local model was not discovered as a text model")
    install_attested_model_loader(pool, model_id, verify_model)

    async def resident_refused(request, _error):
        request.scope[RESIDENT_REFUSED_SCOPE] = True
        return Response(status_code=422)

    app.add_exception_handler(ResidentModelUnavailable, resident_refused)

    def occupied_model_bytes():
        return idle_model_allocation(pool, model_id, entry, mx.get_active_memory, data["memoryGiB"] << 30)

    with InheritedListener(fileno=int(os.environ.pop("ZEROOS_OMLX_LISTENER_FD"))) as listener:
        bound_host, port = listener.getsockname()
        os.set_inheritable(listener.fileno(), False)
        if listener.family != socket.AF_INET or bound_host != HOST or not 1024 <= port <= 65535:
            raise ValueError("Invalid inherited listener")

        guarded = guard(app, key, port, model_id, GRAMMAR_REFUSED_SCOPE, verify_model, occupied_model_bytes)
        server = uvicorn.Server(uvicorn.Config(guarded,
            host=HOST, port=port, proxy_headers=False, access_log=False,
            log_config=None, lifespan="on", timeout_keep_alive=5, timeout_graceful_shutdown=2))
        print(json.dumps({"host": HOST, "port": port, "version": VERSION}), flush=True)
        asyncio.run(server.serve(sockets=[listener]))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Exit is the startup failure signal. Upstream exceptions and all raw
        # process output are excluded from product diagnostics.
        sys.exit(1)
