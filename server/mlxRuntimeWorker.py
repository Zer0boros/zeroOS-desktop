import os
import sys
import time
from mlxWorkerProtocol import ReplyText, WorkerProtocol, final_visible_text, preview_disabled, reserve_protocol_stdout

# Reserve the machine pipe before dependency imports. Import-only unit fixtures
# have no process stdio side effects; their subprocess main uses the same setup.
_PROTOCOL_STDOUT = reserve_protocol_stdout() if __name__ == '__main__' else None

_PROCESS_MONOTONIC = time.perf_counter()

import json
from contextvars import ContextVar
from functools import lru_cache


def startup_event(stage, **details):
    """Emit a small, machine-readable timing event on the worker diagnostic pipe."""
    payload = {
        "stage": stage,
        # The worker's monotonic clock is ideal for intervals but cannot be
        # compared directly with the parent process's wall-clock log. Keep a
        # wall-clock sample on each event so an owner can correlate the two
        # sides of a cold-start stall without changing runtime behavior.
        "wall_epoch_ms": time.time_ns() // 1_000_000,
        "elapsed_ms": round((time.perf_counter() - _PROCESS_MONOTONIC) * 1000, 3),
        **details,
    }
    sys.stderr.write("[mlx-startup] " + json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stderr.flush()


startup_event("python_entry_begin")
startup_event("python_stdlib_ready")
startup_event("worker_bootstrap_imports_begin")

_BOOTSTRAP_IMPORTS_MONOTONIC = time.perf_counter()

import base64
import hashlib
import math
import re
import tempfile
from mlxCallerStructured import make_json_object_processor
from mlxBatchScheduler import BatchScheduler, BATCH_CEILING, BATCH_PREFILL_STEP

from mlxModelAdmission import PrivateModelPipe, WorkerModelAdmission, model_loader_closure, verify_current

authority = WorkerModelAdmission(None)
MODEL = "unselected"
MODEL_SNAPSHOT = ""
loader_view = None
_CODING_BENCH_ID = os.environ.get("ZEROOS_CODING_CACHE_BENCH_ID", "")
# Independently approved Vision and Image bindings belong to the separate capability owner.
VISION_MODEL = ''
IMAGE_MODEL = ''
media_files = {}
model = None
tokenizer = None
loaded_model_path = None
coding_model_pin = {}
vision_model = None
vision_processor = None
vision_config = None
image_model = None
image_resident_bytes = 0
vision_backend_available = None
image_backend_available = None

startup_event(
    "worker_bootstrap_imports_end",
    stage_seconds=round(time.perf_counter() - _BOOTSTRAP_IMPORTS_MONOTONIC, 3),
    process_elapsed_seconds=round(time.perf_counter() - _PROCESS_MONOTONIC, 3),
)


def install_startup_import_trace():
    """Observe selected module loader boundaries without pre-importing them."""
    import importlib.machinery

    tracked = frozenset(
        {
            "mlx",
            "mlx.core",
            "mlx.nn",
            "mlx.utils",
            "mlx_lm",
            "mlx_lm.convert",
            "mlx_lm.generate",
            "mlx_lm.models.cache",
            "mlx_lm.sample_utils",
            "mlx_lm.tokenizer_utils",
            "mlx_lm.utils",
            "huggingface_hub",
            "huggingface_hub._snapshot_download",
            "httpx",
            "numpy",
            "safetensors",
            "tokenizers",
            "torch",
            "torch._C",
            "transformers",
            "transformers.configuration_utils",
            "transformers.dependency_versions_check",
            "transformers.generation.configuration_utils",
            "transformers.generation.utils",
            "transformers.models.auto.tokenization_auto",
            "transformers.tokenization_utils_base",
            "transformers.utils",
            "transformers.utils.chat_template_utils",
        }
    )

    class TracingLoader:
        def __init__(self, name, loader):
            self.name = name
            self.loader = loader

        def create_module(self, spec):
            create_module = getattr(self.loader, "create_module", None)
            return create_module(spec) if create_module else None

        def exec_module(self, module):
            started = time.perf_counter()
            startup_event("subimport_begin", module=self.name)
            try:
                self.loader.exec_module(module)
            except BaseException:
                startup_event(
                    "subimport_end",
                    module=self.name,
                    stage_seconds=round(time.perf_counter() - started, 3),
                    outcome="error",
                )
                raise
            startup_event(
                "subimport_end",
                module=self.name,
                stage_seconds=round(time.perf_counter() - started, 3),
                outcome="ok",
            )

    class StartupImportFinder:
        def find_spec(self, fullname, path=None, target=None):
            if fullname not in tracked:
                return None
            spec = importlib.machinery.PathFinder.find_spec(fullname, path, target)
            if spec and spec.loader and hasattr(spec.loader, "exec_module"):
                spec.loader = TracingLoader(fullname, spec.loader)
            return spec

    sys.meta_path.insert(0, StartupImportFinder())
    startup_event("subimport_tracing_ready", module_count=len(tracked))


install_startup_import_trace()


def main_model_identity():
    identity = {'model': MODEL}
    if loaded_model_path is not None:
        identity.update(modelPath=loaded_model_path, modelSnapshot=MODEL_SNAPSHOT)
    return identity


def resident_text_model(req, op):
    authority.require(req, op)
    if model is None or tokenizer is None:
        raise ValueError('The selected model needs an explicit approved load.')


def vision_status():
    """Return the Vision capability only when the adapter is importable.

    A vision-language model requires MLX-VLM and its processor; a text model
    name alone is never treated as proof that image inputs are supported.
    """
    global vision_backend_available
    if vision_backend_available is None:
        try:
            import importlib.util
            vision_backend_available = importlib.util.find_spec("mlx_vlm") is not None
        except Exception:
            vision_backend_available = False
    return bool(vision_backend_available and VISION_MODEL), VISION_MODEL or None


def load_vision_model():
    global vision_model
    if not VISION_MODEL or 'vision' not in media_files:
        raise ValueError('Choose an approved Vision model in Settings → Models.')
    if vision_model is None:
        from mlxVision import QwenVision
        vision_model=QwenVision(media_files['vision'].path)
    return vision_model


def bind_media(request, role):
    global IMAGE_MODEL, VISION_MODEL
    from mlxMediaModel import MediaModelFiles
    selected=authority.require_media(request, role)
    previous=media_files.get(role)
    if previous is not None and previous.selection==selected:
        previous.recheck()
        return previous
    if request.get('op')!='load_capability':
        raise ValueError('The selected media model changed. Load it again.')
    if role=='vision': unload_vision_model()
    else: unload_image_model()
    view=MediaModelFiles(selected)
    if view.profile['role']!=role:
        view.close()
        raise ValueError('The selected model cannot handle this request.')
    media_files[role]=view
    if role=='vision': VISION_MODEL=selected['name']
    else: IMAGE_MODEL=selected['name']
    return view


def image_status():
    """Return Image Generation capability only when mflux is importable."""
    global image_backend_available
    if image_backend_available is None:
        try:
            import importlib.util
            image_backend_available = importlib.util.find_spec("mflux") is not None
        except Exception:
            image_backend_available = False
    return bool(image_backend_available and IMAGE_MODEL), IMAGE_MODEL or None


# mflux invokes its callbacks synchronously on the image owner thread.
# Keep one stateless callback per renderer, never a reference to a past request.
_image_cancel = ContextVar("image_cancel", default=None)


class _ImageCancellation:
    def check(self, **_):
        event = _image_cancel.get()
        if event is not None:
            raise_if_cancelled(event)

    call_before_loop = call_in_loop = call_after_loop = check


def load_image_model():
    if not IMAGE_MODEL:
        raise ValueError('Choose an approved Imagine model in Settings → Models.')
    global image_model, image_resident_bytes
    if image_model is None:
        from mflux.models.common.config.model_config import ModelConfig
        from mflux.models.flux2.variants import Flux2Klein

        import mlx.core as mx
        before_load = mx.get_active_memory()
        view=media_files['image']
        if view.profile['id']=='z-image-turbo-4bit-mflux':
            from mflux.models.z_image.variants.z_image import ZImage
            candidate = ZImage(model_config=ModelConfig.z_image_turbo(),model_path=str(view.path))
        else:
            size = klein_parameters(view.profile['id'])
            config = ModelConfig.flux2_klein_9b() if size == 9 else ModelConfig.flux2_klein_4b()
            candidate = Flux2Klein(model_config=config,model_path=str(view.path))
        candidate.callbacks.register(_ImageCancellation())
        image_model = candidate
        image_resident_bytes = max(0, mx.get_active_memory() - before_load)
    return image_model


def unload_vision_model():
    global vision_model, vision_processor, vision_config, VISION_MODEL
    VISION_MODEL = ''
    view = media_files.pop('vision',None)
    if view is not None: view.close()
    vision_model = None
    vision_processor = None
    vision_config = None
    try:
        import gc
        gc.collect()
        import mlx.core as mx
        mx.clear_cache()
    except Exception:
        pass


def unload_image_model():
    global image_model, image_resident_bytes, IMAGE_MODEL
    IMAGE_MODEL = ''
    view = media_files.pop('image',None)
    if view is not None: view.close()
    image_model = None
    image_resident_bytes = 0
    try:
        import gc
        gc.collect()
        import mlx.core as mx
        mx.clear_cache()
    except Exception:
        pass


def shared_image_data(filename):
    with open(os.path.join(os.path.dirname(__file__), '..', 'shared', filename), encoding='utf-8') as file:
        return json.load(file)


@lru_cache(maxsize=4)
def klein_parameters(profile):
    if profile == 'flux2-klein-4b-4bit-mlx':
        return 4
    for row in shared_image_data('media-model-profiles.json'):
        if row['role'] == 'image' and row['id'] == profile:
            variant = row.get('previewKlein', {})
            size, bits = variant.get('parametersB'), variant.get('bits')
            if size in (4, 9) and bits in (4, 8) and profile == f'flux2-klein-{size}b-{bits}bit-mlx':
                return size
    raise ValueError('Choose a supported Imagine model in Settings → Models.')


@lru_cache(maxsize=6)
def image_size_profile(profile=None):
    if profile == 'z-image-turbo-4bit-mflux':
        return shared_image_data('z-image-turbo-sizes.json')
    sizes = shared_image_data('flux2-klein-image-sizes.json')
    if profile is not None and profile != sizes['profile']:
        klein_parameters(profile)
        sizes['profile'] = profile
        sizes['maxSide'] = sizes['standardMaxSide']
        sizes['presets'] = [p for p in sizes['presets'] if max(p['width'], p['height']) <= sizes['maxSide']]
    return sizes


def check_image_size(width, height, available_bytes):
    binding = media_files.get("image")
    sizes = image_size_profile(binding.profile["id"] if binding else None)
    if any(type(side) is not int or not sizes["minSide"] <= side <= sizes["maxSide"]
           or side % sizes["alignment"] for side in (width, height)):
        raise ValueError("Choose an available Imagine resolution.")
    if max(width, height) > sizes["standardMaxSide"]:
        import mlx.core as mx
        # Rounded up from 13.20 GiB at 1536x1024 and 16.11 GiB at 2048x1152.
        # Admission is an estimate. Existing RAM Police also checks live pressure.
        estimate = math.ceil(sizes["estimatedBaseGiB"] + sizes["estimatedGiBPerMebiPixel"] * width * height / 1024**2)
        budget = mx.device_info().get("max_recommended_working_set_size", 0)
        if available_bytes is not None:
            if type(available_bytes) is not int or available_bytes < 0:
                raise ValueError("Image Generation is unavailable. Memory telemetry could not be read.")
            # RAM Police sampled after model load. Credit only allocations made by that image load.
            budget = min(budget, available_bytes + image_resident_bytes)
        if budget < estimate * 1024**3:
            raise ValueError(f"Image Generation is unavailable at this size. It needs an estimated {estimate} GiB GPU working set. Choose a smaller size.")


def generate_image(req, cancel_event=None):
    available, _ = image_status()
    if not available:
        raise RuntimeError("Image Generation is unavailable: mflux is not installed or no image model is configured.")

    prompt = req.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("Image Generation requires a prompt")

    output_path = req.get("outputPath")
    personal = req.get("personalRgb") is True
    if personal:
        if output_path is not None or image_model is None or (req.get("width"), req.get("height"), req.get("steps")) != (512, 512, 4):
            raise ValueError("Private image generation unavailable")
    elif not isinstance(output_path, str) or not output_path.strip():
        raise ValueError("Image Generation requires a safe output path")

    seed = int(req.get("seed", int(time.time() * 1000) % 2_147_483_647))
    width, height = req.get("width", 512), req.get("height", 512)
    check_image_size(width, height, req.get("availableImageMemoryBytes"))
    steps = max(1, min(8, int(req.get("steps", 4))))

    if cancel_event is not None:
        raise_if_cancelled(cancel_event)
    renderer = load_image_model()
    if cancel_event is not None:
        raise_if_cancelled(cancel_event)
    peak_measured = start_reply_peak()
    t0 = time.perf_counter()
    token = _image_cancel.set(cancel_event)
    try:
        generated = renderer.generate_image(
            seed=seed,
            prompt=prompt.strip(),
            num_inference_steps=steps,
            height=height,
            width=width,
            guidance=0.0 if media_files['image'].profile['id']=='z-image-turbo-4bit-mflux' else float(req.get('guidance',1.0)),
        )
    finally:
        _image_cancel.reset(token)
    if cancel_event is not None:
        raise_if_cancelled(cancel_event)
    if generated.image.size != (width, height):
        raise ValueError("The renderer returned an unexpected image size.")
    if personal:
        image = generated.image
        # Transfer pixels only. Never write a private image or mflux metadata into Studio.
        return {"ok": True, "runtime": "mflux", "mode": "image",
                "rgb": base64.b64encode(image.convert("RGB").tobytes()).decode("ascii")}
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    generated.save(output_path, overwrite=True)
    elapsed = time.perf_counter() - t0

    return {
        "ok": True,
        "text": "The image is ready.",
        "imagePath": output_path,
        "model": IMAGE_MODEL,
        "runtime": "mflux",
        "mode": "image",
        "thinkingHidden": False,
        "seed": seed,
        "width": width,
        "height": height,
        "steps": steps,
        "generationSeconds": round(elapsed, 3),
        **reply_peak_fields(peak_measured),
    }


def generate_vision(req, cancel_event):
    files=bind_media(req,'vision')
    value,prompt,generated=load_vision_model().describe(req.get('messages'),req.get('images'),req.get('maxTokens',256),cancel_event)
    files.recheck()
    return {'ok':True,'text':value,'model':VISION_MODEL,'runtime':'mlx-vlm','mode':'vision','thinkingHidden':False,
            'promptTokens':prompt,'generationTokens':generated}


def load_model(req):
    global model, tokenizer, loaded_model_path, coding_model_pin, loader_view
    descriptor = authority.require(req, 'load')
    if model is not None:
        startup_event('load_request_already_ready')
        return 0.0
    startup_event('load_request_received', model=MODEL)
    started = time.perf_counter()
    closure = model_loader_closure(descriptor)
    view = closure.__enter__()
    try:
        startup_event('provider_import_begin')
        from mlx_lm import load
        startup_event('provider_import_end')
        load_started = time.perf_counter()
        startup_event('mlx_load_begin')
        candidate, candidate_tokenizer = load(str(view.path), tokenizer_config={'trust_remote_code': False}, lazy=False)
        view.recheck()
        startup_event('mlx_load_end', stage_seconds=round(time.perf_counter() - load_started, 3))
    except BaseException:
        # The protocol can retain this traceback while sending the refusal.
        candidate = candidate_tokenizer = None
        closure.__exit__(*sys.exc_info())
        raise
    loader_view = closure
    model, tokenizer = candidate, candidate_tokenizer
    loaded_model_path = descriptor['modelPath']
    coding_model_pin = {'codingSnapshot': {'path':loaded_model_path,'revision':MODEL_SNAPSHOT,
                                         'fingerprint':descriptor['modelFingerprint']}}
    return time.perf_counter() - started


def supports_thinking():
    if tokenizer is None:
        return False
    template = getattr(tokenizer, "chat_template", "") or ""
    return "enable_thinking" in template and "<think>" in template


def context_window_tokens():
    """Return model-declared context capacity when the tokenizer exposes it."""
    candidates = [getattr(tokenizer, "model_max_length", None)]
    config = getattr(model, "config", None)
    if config is not None:
        candidates.extend(
            getattr(config, name, None)
            for name in ("max_position_embeddings", "max_seq_len", "max_context_length")
        )
    for candidate in candidates:
        try:
            value = int(candidate)
        except (TypeError, ValueError, OverflowError):
            continue
        # Hugging Face uses a very large sentinel for an unknown limit.
        if 0 <= value <= 10_000_000:
            return value
    return None


def strip_generated_thinking(text):
    """Remove any complete generated think blocks from ordinary user-visible text."""
    if not text:
        return ""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)
    # A generated opening tag without a closing tag is never safe to expose.
    if re.search(r"<think>", cleaned, flags=re.IGNORECASE):
        return ""
    if "</think>" in cleaned.lower():
        cleaned = re.split(r"</think>", cleaned, maxsplit=1, flags=re.IGNORECASE)[-1]
    return cleaned.strip()


def extract_private_reasoning(text):
    """
    Qwen3.5's chat template puts the opening <think> tag in the PROMPT.
    Therefore generated thinking commonly starts as plain text and only emits
    </think> when it is ready to answer. Everything before that closing tag is
    private, even when the generated text contains no opening <think> tag.
    """
    raw = text or ""
    if "</think>" in raw.lower():
        private = re.split(r"</think>", raw, maxsplit=1, flags=re.IGNORECASE)[0]
    else:
        private = raw
    private = re.sub(r"^\s*<think>\s*", "", private, flags=re.IGNORECASE)
    return private.strip()


def sanitize_reasoning_final(text):
    """Only stage-two final-answer text may cross the worker boundary."""
    if not text:
        return ""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)
    if re.search(r"<think>", cleaned, flags=re.IGNORECASE):
        return ""
    if "</think>" in cleaned.lower():
        cleaned = re.split(r"</think>", cleaned, maxsplit=1, flags=re.IGNORECASE)[-1]
    return cleaned.strip()


def build_prompt(messages, mode):
    enable_thinking = mode == "reasoning"
    kwargs = {
        "add_generation_prompt": True,
        "tokenize": False,
    }
    if supports_thinking():
        kwargs["enable_thinking"] = enable_thinking
    return tokenizer.apply_chat_template(messages, **kwargs)


def is_build_caller(req):
    schema = req.get('callerResponseSchema')
    branches = schema.get('anyOf') if isinstance(schema, dict) else None
    return (req.get('op') == 'chat' and req.get('mode') == 'coding'
            and req.get('callerResponseFormat') == 'json-object'
            and isinstance(branches, list) and bool(branches)
            and all(isinstance(b, dict) and isinstance(b.get('properties'), dict)
                    and isinstance(b['properties'].get('kind'), dict)
                    and b['properties']['kind'].get('const') == 'zeroos.build-action' for b in branches))


def build_progress_observer(req, max_tokens):
    """Best-effort numeric observation only; same-worker sequence, never request text."""
    if not is_build_caller(req):
        return None
    request_id = req.get('id')
    identity = re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:([1-9][0-9]{0,11})', request_id) if isinstance(request_id, str) else None
    if identity is None:
        return None
    op = int(identity.group(1))
    started = time.perf_counter()
    last = 0
    disabled = False

    def observe(response):
        nonlocal last, disabled
        if disabled:
            return
        try:
            gen, prompt = response.generation_tokens, response.prompt_tokens
            if (type(gen) is not int or type(prompt) is not int or not 0 <= prompt <= 999999999
                    or not last < gen <= min(max_tokens, 4096) or not (gen == 1 or gen % 256 == 0)):
                return
            elapsed = max(0, int((time.perf_counter() - started) * 1000))
            if elapsed > 999999999:
                disabled = True
                return
            # One write per frame; pipe errors cannot change generation/settlement.
            sys.stderr.write(f'[mlx-progress] op={op} prompt={prompt} gen={gen} elapsedMs={elapsed}\n')
            sys.stderr.flush()
            last = gen
        except Exception:
            disabled = True
    return observe


class GenerationCancelled(Exception):
    """Private control flow: cancellation observed at a prefill/tokenization boundary."""


def raise_if_cancelled(cancel_event):
    if cancel_event.is_set():
        raise GenerationCancelled()


def cancelled_result():
    return {"ok": False, "cancelled": True, "error": "Generation cancelled", "completionReason": "cancelled"}


def completion_fields(last):
    """Explicit completion reason from mlx-lm 0.32.2's final GenerationResponse.finish_reason
    ("stop" when the last token is EOS, "length" when max_tokens ended generation). Never
    inferred from token counts: EOS exactly at the cap is still "eos". No final signal means
    no reason; the Personal runtime then refuses the reply as unconfirmed."""
    finish = getattr(last, "finish_reason", None) if last is not None else None
    if finish == "stop":
        return {"completionReason": "eos"}
    if finish == "length":
        return {"completionReason": "length"}
    return {}


def admit_cancellable(prompt, output_tokens, cancel_event):
    """Cancel checks immediately before and after the prompt tokenization pass."""
    raise_if_cancelled(cancel_event)
    tokens = admit_chat_prompt(prompt, output_tokens)
    raise_if_cancelled(cancel_event)
    return tokens


GENERATION_SEED_LIMIT = 2 ** 32


def request_seed(req):
    """B1: optional per-request sampling seed (integer, 0 <= seed < 2**32). None when absent."""
    if 'seed' not in req:
        return None
    seed = req['seed']
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed < GENERATION_SEED_LIMIT:
        raise ValueError('Invalid generation seed')
    return seed


class MlxKeyRandom:
    """Explicit-key MLX random functions; never reads or advances the process-global mx.random state."""

    def __init__(self, mx):
        self.mx = mx

    def key(self, seed):
        return self.mx.random.key(seed)

    def split(self, key):
        pair = self.mx.random.split(key)
        return pair[0], pair[1]

    def categorical(self, logits, key):
        return self.mx.random.categorical(logits, key=key)


def make_seeded_sampler(temperature, seed, rng=None):
    """B1: per-request seeded sampler, distribution-equal to make_sampler(temp=temperature) with no top-p/min-p/top-k/XTC.

    It owns its key chain (key(seed), then one split per sampled token), so concurrent or later requests never share
    or leak RNG state, and it is not mx.compile'd (mlx-lm 0.32.2's compiled categorical_sampling captures the
    importing thread's mx.random.state). `rng` is injectable for model-free tests."""
    if rng is None:
        import mlx.core as mx
        rng = MlxKeyRandom(mx)
    if temperature <= 0:
        raise ValueError('Seeded sampling requires a positive temperature')
    scale = 1.0 / temperature
    state = {'key': rng.key(seed)}

    def sampler(logprobs):
        state['key'], sub = rng.split(state['key'])
        return rng.categorical(logprobs * scale, sub)

    return sampler


def stream_text(prompt, max_tokens, temperature, cancel_event, logits_processors=None, progress=None, prompt_tick=None,
                seed=None, bench_turn=None, bench_started=None):
    if cancel_event.is_set():
        return None, None, True
    from mlx_lm import stream_generate
    from mlx_lm.sample_utils import make_sampler

    def prompt_progress(_processed, _total):
        # mlx-lm 0.32.2 generate_step calls this before prefill, after every
        # prefill chunk and once after the first token is evaluated; raising
        # here propagates out of stream_generate (no except, only finally).
        raise_if_cancelled(cancel_event)
        if bench_turn is not None:
            bench_turn.capture(_processed, _total)
            if _processed == _total and bench_started is not None:
                bench_turn.prefill_ms = round((time.perf_counter() - bench_started) * 1000)
        if prompt_tick is not None:
            prompt_tick()  # parallel-gen-1: a long prompt read still counts as progress for the stall limit.

    sampler = make_sampler(temp=temperature) if seed is None else make_seeded_sampler(temperature, seed)
    parts = []
    last = None
    try:
        for response in stream_generate(
            model,
            tokenizer,
            prompt=prompt if bench_turn is None else prompt[bench_turn.reused:],
            max_tokens=max_tokens,
            sampler=sampler,
            prompt_cache=None if bench_turn is None else bench_turn.layers,
            prompt_progress_callback=prompt_progress,
            **({"prefill_step_size": bench_turn.chunk_size} if bench_turn is not None else {}),
            **({"logits_processors": logits_processors} if logits_processors is not None else {}),
        ):
            if cancel_event.is_set():
                return None, None, True
            if progress is not None:
                progress(response)
            parts.append(response.text)
            last = response
    except GenerationCancelled:
        return None, None, True
    return "".join(parts), last, False


def start_reply_peak():
    """Start this run's MLX peak-memory window. Without a reset, MLX (and mlx_lm's
    `peak_memory`, in decimal GB) reports the highest value since the worker started."""
    try:
        import mlx.core as mx
        mx.reset_peak_memory()
        return True
    except Exception:
        return False


def reply_peak_fields(measured):
    """This worker's MLX peak memory since start_reply_peak, in GiB. Omitted when that
    window could not be started or read: never a lifetime or whole-Mac figure."""
    if not measured:
        return {}
    try:
        import mlx.core as mx
        peak = float(mx.get_peak_memory()) / (1024 ** 3)
    except Exception:
        return {}
    return {"peakMemoryGb": round(peak, 3)} if math.isfinite(peak) and peak > 0 else {}


def response_metrics(last):
    if last is None:
        return {}
    context_tokens = context_window_tokens()
    return {
        "promptTokens": int(last.prompt_tokens),
        "generationTokens": int(last.generation_tokens),
        "promptTps": round(float(last.prompt_tps), 3),
        "generationTps": round(float(last.generation_tps), 3),
        "finishReason": last.finish_reason or "unknown",
        **({"contextWindowTokens": context_tokens} if context_tokens is not None else {}),
    }


def admit_chat_prompt(prompt, output_tokens):
    """Count the final serialized prompt. Unknown/failed admission never generates."""
    capacity = context_window_tokens()
    if capacity is None:
        raw = os.environ.get("ZEROOS_CONTEXT_WINDOW_TOKENS", "").strip()
        if raw.isdecimal() and 0 < int(raw) <= 10_000_000:
            capacity = int(raw)
    if capacity is None:
        raise RuntimeError("Model context capacity is unknown; verified metadata or configuration is required.")
    if (type(capacity) is not int or type(output_tokens) is not int
            or output_tokens < 1 or capacity < output_tokens):
        raise RuntimeError("Model context capacity is unusable for the required output reserve.")
    try:
        tokens = tokenizer.encode(prompt, add_special_tokens=False)
        if not isinstance(tokens, list) or any(type(token) is not int or token < 0 for token in tokens):
            raise ValueError("Invalid token sequence")
        prompt_tokens = len(tokens)
    except Exception:
        raise RuntimeError("Context token counting failed; generation was not started.") from None
    if prompt_tokens + output_tokens > capacity:
        raise RuntimeError("Conversation context is too large for this generation pass; shorten the request or continue in a new chat.")
    return tokens


def generate_reasoning(messages, answer_max_tokens, thinking_budget, cancel_event):
    """
    Bounded two-stage Reasoning.

    Stage 1 is private thinking only. Stage 2 explicitly closes the template's
    prompt-side <think> block and generates a fresh user-visible final answer.
    The stage-1 text is never returned, even if it hits its token budget.
    """
    try:
        return _generate_reasoning(messages, answer_max_tokens, thinking_budget, cancel_event)
    except GenerationCancelled:
        return cancelled_result()


def _generate_reasoning(messages, answer_max_tokens, thinking_budget, cancel_event):
    raise_if_cancelled(cancel_event)
    # One window covers both private thinking and the final answer.
    peak_measured = start_reply_peak()
    prompt = build_prompt(messages, "reasoning")

    admitted_prompt = admit_cancellable(prompt, thinking_budget, cancel_event)
    private_raw, thinking_last, cancelled = stream_text(
        admitted_prompt,
        max_tokens=thinking_budget,
        temperature=0.6,
        cancel_event=cancel_event,
    )
    if cancelled:
        return cancelled_result()

    private_reasoning = extract_private_reasoning(private_raw or "")
    thinking_finish = thinking_last.finish_reason if thinking_last is not None else None
    thinking_truncated = (
        thinking_last is not None
        and (thinking_last.finish_reason or "") == "length"
    ) or ("</think>" not in (private_raw or "").lower())

    # Qwen's published thinking-budget pattern is to preserve the bounded
    # private reasoning, close the think section, then continue with the final
    # answer. A short instruction is kept inside the private section when the
    # budget was exhausted so the model commits to an answer rather than
    # continuing to deliberate indefinitely.
    force_final = ""
    if thinking_truncated:
        force_final = (
            "\n\nThe private thinking budget is exhausted. "
            "Give the best final answer now using the reasoning above."
        )

    final_prompt = (
        prompt
        + private_reasoning
        + force_final
        + "\n</think>\n\n"
    )

    admitted_final = admit_cancellable(final_prompt, answer_max_tokens, cancel_event)
    final_raw, answer_last, cancelled = stream_text(
        admitted_final,
        max_tokens=answer_max_tokens,
        temperature=0.7,
        cancel_event=cancel_event,
    )
    if cancelled:
        return cancelled_result()

    final_text = sanitize_reasoning_final(final_raw or "")
    if not final_text:
        raise RuntimeError(
            "Reasoning did not produce a safe final answer after its private thinking budget. "
            "Try again or use a larger Reasoning budget."
        )

    think_tokens = int(thinking_last.generation_tokens) if thinking_last is not None else 0
    answer_tokens = int(answer_last.generation_tokens) if answer_last is not None else 0

    result = {
        "ok": True,
        "text": final_text,
        **main_model_identity(),
        "runtime": "mlx-lm",
        "mode": "reasoning",
        "thinkingHidden": True,
        "thinkingBudget": thinking_budget,
        "thinkingTokens": think_tokens,
        "answerTokens": answer_tokens,
        "generationTokens": think_tokens + answer_tokens,
        "thinkingTruncated": bool(thinking_truncated),
        "thinkingFinishReason": thinking_finish or "unknown",
        **reply_peak_fields(peak_measured),
    }
    if thinking_last is not None and answer_last is not None:
        result["usagePromptTokens"] = int(thinking_last.prompt_tokens) + int(answer_last.prompt_tokens)
    if answer_last is not None:
        result.update({
            "promptTokens": int(answer_last.prompt_tokens),
            "promptTps": round(float(answer_last.prompt_tps), 3),
            "generationTps": round(float(answer_last.generation_tps), 3),
            "finishReason": answer_last.finish_reason or "unknown",
        })
    result.update(completion_fields(answer_last))
    return result


def valid_coding_cache_id(value):
    return isinstance(value, str) and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', value) is not None


def generate_chat(req, cancel_event):
    resident_text_model(req, 'chat')
    result = _generate_bound_chat(req, cancel_event)
    if result.get('ok') is True:
        result['modelReceipt'] = authority.require(req,'chat')['modelFingerprint']
    return result


def _generate_bound_chat(req, cancel_event):
    bench = req.get('benchPromptCache')
    scope = req.get('codingPromptCacheId')
    if 'codingPromptCacheId' in req and (not valid_coding_cache_id(scope) or 'benchPromptCache' in req or not is_build_caller(req)):
        raise ValueError('Invalid Coding prompt cache scope')
    if 'benchPromptCache' in req and (not isinstance(bench, dict) or set(bench) != {'id', 'mode'}
            or not valid_coding_cache_id(_CODING_BENCH_ID)
            or bench['id'] != _CODING_BENCH_ID
            or bench['mode'] not in ('fresh', 'reuse') or not is_build_caller(req)):
        raise ValueError('Invalid Coding prompt-cache experiment request')
    cache_module = sys.modules.get('mlxCodingPromptCache')
    if cache_module is not None and bench is None and scope is None:
        cache_module.CODING_PROMPT_CACHE.discard()
    messages = req.get("messages") or []
    max_tokens = int(req.get("maxTokens", 768))
    mode = req.get("mode") if req.get("mode") in ("chat", "reasoning", "coding") else "chat"
    structured = 'callerResponseFormat' in req
    if structured and (req['callerResponseFormat'] != 'json-object' or mode != 'coding'
                       or req.get('requireContextAdmission') is not True):
        raise ValueError('Invalid caller structured generation request')

    response_schema = req.get('callerResponseSchema')
    if 'callerResponseSchema' in req and (not structured or not isinstance(response_schema, dict)
                                        or len(json.dumps(response_schema).encode('utf-8')) > 16384):
        raise ValueError('Invalid caller structured response schema')
    seed = request_seed(req)
    if seed is not None and not structured:
        raise ValueError('A generation seed is accepted only on caller structured coding requests')
    if mode == "reasoning" and not supports_thinking():
        raise RuntimeError("Loaded model does not support zeroOS thinking-mode Reasoning.")

    if mode == "reasoning":
        thinking_budget = int(req.get("thinkingBudget", 128))
        thinking_budget = max(32, min(1024, thinking_budget))
        return generate_reasoning(messages, max_tokens, thinking_budget, cancel_event)

    peak_measured = start_reply_peak()
    try:
        raise_if_cancelled(cancel_event)
        prompt = chat_prompt = build_prompt(messages, "chat")
        prompt = admit_cancellable(prompt, max_tokens, cancel_event)
    except GenerationCancelled:
        return cancelled_result()
    bench_turn = None
    bench_started = None
    if bench is not None or scope is not None:
        bench_started = time.perf_counter()
        if bench is not None and (seed is None or not re.fullmatch(r'[a-f0-9]{40}', MODEL_SNAPSHOT)):
            raise ValueError('The Coding prompt-cache experiment needs a pinned model and seed')
        from mlx_lm.models.cache import make_prompt_cache
        from mlxCodingPromptCache import CODING_PROMPT_CACHE
        # A resident model has one immutable load in this worker. Explicit
        # benchmark pins add a repository revision. The normal loader's resolved
        # model path and exact resident model/tokenizer identify its load.
        identity = (scope if scope is not None else bench['id'], 'build' if scope is not None else 'bench',
                    seed, loaded_model_path, MODEL_SNAPSHOT, id(model), id(tokenizer),
                    hashlib.sha256((chat_template() or '').encode()).digest())
        reuse_mode = 'reuse' if scope is not None else bench['mode']
        bench_turn = CODING_PROMPT_CACHE.begin(reuse_mode, identity, prompt, lambda: make_prompt_cache(model))
    processor = None
    if structured:
        processor = make_json_object_processor(model, tokenizer, response_schema, build_caller=is_build_caller(req))
    progress = build_progress_observer(req, max_tokens) if structured else None
    # parallel-gen-1: phone replies ask for throttled progress frames (token counts only) for Node's 60 s stall limit.
    frame = req.get('_progress_frame') if not structured else None
    if not callable(frame):
        frame = None
    if frame is not None:
        # live-typing-1: the frames also carry the reply's visible text (stream_generate's detokenizer yields
        # complete characters only, so a multi-byte character is never split).
        seen = []
        # R-2: the preview uses the Mac side's think rule (the final reply below keeps strip_generated_thinking).
        # (12) BA N-1 option 2: no preview (so no kept partial) when the reply may start inside reasoning.
        reply_text = ReplyText(final_visible_text, lambda: ''.join(seen),
                               disabled=preview_disabled(chat_prompt, chat_template()))

        def progress(response):
            seen.append(response.text or '')
            frame(int(response.generation_tokens), text=reply_text)
    temperature = float(req.get("temperature", 0.2 if mode == "coding" else 0.7))
    raw_text, last, cancelled = stream_text(
        prompt,
        max_tokens=max_tokens,
        temperature=temperature,
        cancel_event=cancel_event,
        **({"seed": seed} if seed is not None else {}),
        **({"logits_processors": [processor]} if structured else {}),
        **({"progress": progress} if progress is not None else {}),
        **({"prompt_tick": lambda: frame(0)} if frame is not None else {}),
        **({"bench_turn": bench_turn, "bench_started": bench_started} if bench_turn is not None else {}),
    )
    if cancelled:
        return cancelled_result()

    if structured:
        processor.assert_complete()
    # The syntax-constrained caller text must reach its strict decoder unchanged.
    text = raw_text if structured else strip_generated_thinking(raw_text or "")
    if not text:
        raise RuntimeError("Main Assistant produced no safe user-visible answer.")

    result = {
        "ok": True,
        "text": text,
        **main_model_identity(),
        "runtime": "mlx-lm",
        "mode": mode,
        "thinkingHidden": False,
    }
    result.update(response_metrics(last))
    result.update(reply_peak_fields(peak_measured))
    result.update(completion_fields(last))
    if structured:
        result['callerResponseFormat'] = 'json-object'
    if seed is not None:
        # B1: echo the applied sampling settings so the caller can prove the seed was honoured.
        result['seed'] = seed
        result['temperature'] = temperature
    if bench_turn is not None:
        if cancel_event.is_set():
            return cancelled_result()
        if bench_turn.prefill_ms is not None:
            key = 'codingPromptMetrics' if scope is not None else 'benchPromptMetrics'
            result[key] = bench_turn.metrics(bench_turn.prefill_ms)
            CODING_PROMPT_CACHE.commit(bench_turn, cancel_event)
    return result


def batch_prepare(req):
    """parallel-gen-1: admit one phone reply for the batch (same prompt, admission and sampler as generate_chat)."""
    resident_text_model(req, 'chat')
    if (req.get('mode', 'chat') != 'chat' or 'callerResponseFormat' in req or 'callerResponseSchema' in req
            or 'seed' in req or req.get('requireContextAdmission') is not True):
        raise ValueError('Invalid batch generation request')
    if model is None or tokenizer is None:
        raise RuntimeError('Main Assistant model is not loaded.')
    max_tokens = int(req.get('maxTokens', 768))
    rendered = build_prompt(req.get('messages') or [], 'chat')
    # rb3-69183 (14), BA 081cf6e note 1: the preview gate reads this reply's REAL rendered prompt (as generate_chat
    # does); batch_reply_text picks the answer up from the request, like '_progress_frame' on the exclusive path.
    req['_preview_disabled'] = preview_disabled(rendered, chat_template())
    prompt = admit_chat_prompt(rendered, max_tokens)
    from mlx_lm.sample_utils import make_sampler
    return prompt, max_tokens, make_sampler(temp=float(req.get('temperature', 0.7)))


def batch_finish(member, finish_reason):
    """Same visible-text rule and completion mapping as generate_chat."""
    text = strip_generated_thinking(tokenizer.decode(member.tokens) or '')
    if not text:
        raise RuntimeError('Main Assistant produced no safe user-visible answer.')
    result = {
        'ok': True,
        'text': text,
        **main_model_identity(),
        'runtime': 'mlx-lm',
        'mode': 'chat',
        'thinkingHidden': False,
        'promptTokens': member.prompt_tokens,
        'generationTokens': member.generated,
        'finishReason': finish_reason or 'unknown',
    }
    context_tokens = context_window_tokens()
    if context_tokens is not None:
        result['contextWindowTokens'] = context_tokens
    result.update(completion_fields(type('Final', (), {'finish_reason': finish_reason})()))
    result['modelReceipt'] = authority.require(member.request,'chat')['modelFingerprint']
    return result


def complete_characters(text):
    """Decoded text of a token prefix without a trailing, still incomplete UTF-8 sequence (decoded as U+FFFD
    until its last byte arrives), so a multi-byte character is never split in a preview."""
    return (text or '').rstrip('\ufffd')


def chat_template():
    """The loaded tokenizer's chat template string, or None (preview_disabled reads None as '', like supports_thinking)."""
    template = getattr(tokenizer, "chat_template", None) if tokenizer is not None else None
    return template if isinstance(template, str) else None


def batch_preview_disabled():
    """(12) BA N-1 option 2, now only the fallback for a batch reply without the real-prompt answer from batch_prepare:
    render the chat generation prompt for a fixed probe message. A render failure turns the preview off."""
    try:
        return preview_disabled(build_prompt([{"role": "user", "content": "x"}], "chat"), chat_template())
    except Exception:
        return True


def batch_reply_text(tokens, request=None):
    """live-typing-1: per-reply visible text for the batch path, decoded from that reply's own kept tokens only.
    rb3-69183 (14): the gate is the one batch_prepare computed on this reply's real prompt; the probe is used only
    when that answer is missing."""
    disabled = request.get('_preview_disabled') if isinstance(request, dict) else None
    if not isinstance(disabled, bool):
        disabled = batch_preview_disabled()
    return ReplyText(final_visible_text, lambda: complete_characters(tokenizer.decode(tokens)), disabled=disabled)


def make_batch_engine():
    """mlx-lm 0.32.2 continuous batching on the resident model (R22: no new model, no download).
    One prompt is read at a time (prefill batch 1), BATCH_PREFILL_STEP tokens per step, so a Stop or a new
    join is handled between chunks; up to 32 replies decode together."""
    from mlx_lm.generate import BatchGenerator
    return BatchGenerator(model, stop_tokens=[[t] for t in tokenizer.eos_token_ids],
                          prefill_batch_size=1, completion_batch_size=BATCH_CEILING,
                          prefill_step_size=BATCH_PREFILL_STEP)


def batch_factory(protocol):
    # batch-failure-2: a scheduler that stopped ends the worker (protocol.batch_stopped) so Node respawns it.
    return BatchScheduler(make_batch_engine, batch_prepare, batch_finish, protocol.batch_settle, protocol.batch_progress,
                          text=batch_reply_text, on_stopped=protocol.batch_stopped)


def run_generation(req, cancel_event):
    if req.get("op") == "vision":
        return generate_vision(req,cancel_event)
    if req.get("op") == "image":
        files=bind_media(req,'image')
        result=generate_image(req, cancel_event)
        files.recheck()
        return result
    return generate_chat(req, cancel_event)



def mlx_runtime_versions():
    """Prefer importlib.metadata — mlx core often has no ``__version__`` attr."""
    mlx_v = "unknown"
    mlx_lm_v = "unknown"
    try:
        import importlib.metadata as md
        try:
            mlx_v = md.version("mlx")
        except md.PackageNotFoundError:
            pass
        try:
            mlx_lm_v = md.version("mlx-lm")
        except md.PackageNotFoundError:
            try:
                mlx_lm_v = md.version("mlx_lm")
            except md.PackageNotFoundError:
                pass
    except Exception:
        pass
    if mlx_v == "unknown":
        try:
            import mlx
            mlx_v = getattr(mlx, "__version__", "unknown") or "unknown"
        except Exception:
            pass
    if mlx_lm_v == "unknown":
        try:
            import mlx_lm
            mlx_lm_v = getattr(mlx_lm, "__version__", "unknown") or "unknown"
        except Exception:
            pass
    return str(mlx_v), str(mlx_lm_v)


def handle_sync(req):
    op = req.get("op")
    if op == "health":
        if loaded_model_path is not None:
            verify_current(authority.descriptor)
        startup_event("health_request_received")
        startup_event("mlx_core_import_begin")
        import mlx.core as mx
        startup_event("mlx_core_import_end")
        vision_available, vision_model = vision_status()
        image_available, image_model_name = image_status()
        mlx_v, mlx_lm_v = mlx_runtime_versions()
        result = {
            "ok": True,
            "runtime": "mlx-lm",
            **main_model_identity(),
            "device": str(mx.default_device()),
            "loaded": model is not None,
            "reasoningAvailable": supports_thinking() if model is not None else False,
            "visionAvailable": vision_available,
            # An unapproved optional binding is omitted; the channel accepts only a name.
            **({"visionModel": vision_model} if vision_model else {}),
            "visionLoaded": globals().get("vision_model") is not None,
            "imageAvailable": image_available,
            **({"imageModel": image_model_name} if image_model_name else {}),
            "imageLoaded": image_model is not None,
            "mlxVersion": mlx_v,
            "mlxLmVersion": mlx_lm_v,
        }
        context_tokens = context_window_tokens()
        if context_tokens is not None:
            result["contextWindowTokens"] = context_tokens
        startup_event("health_response_ready")
        return result
    if op == "load":
        secs = load_model(req)
        vision_available, vision_model = vision_status()
        image_available, image_model_name = image_status()
        mlx_v, mlx_lm_v = mlx_runtime_versions()
        result = {
            "ok": True,
            "loaded": True,
            "loadSeconds": round(secs, 3),
            "runtime": "mlx-lm",
            **main_model_identity(),
            **coding_model_pin,
            "reasoningAvailable": supports_thinking(),
            "visionAvailable": vision_available,
            # An unapproved optional binding is omitted; the channel accepts only a name.
            **({"visionModel": vision_model} if vision_model else {}),
            "visionLoaded": globals().get("vision_model") is not None,
            "imageAvailable": image_available,
            **({"imageModel": image_model_name} if image_model_name else {}),
            "imageLoaded": image_model is not None,
            "mlxVersion": mlx_v,
            "mlxLmVersion": mlx_lm_v,
        }
        context_tokens = context_window_tokens()
        if context_tokens is not None:
            result["contextWindowTokens"] = context_tokens
        startup_event('worker_ready')
        return result
    if op == "drop_coding_prompt_cache":
        scope = req.get('codingPromptCacheId')
        if not valid_coding_cache_id(scope):
            raise ValueError('Invalid Coding cache cleanup scope')
        from mlxCodingPromptCache import CODING_PROMPT_CACHE
        CODING_PROMPT_CACHE.drop(scope)
        return {"ok": True, "codingPromptCacheId": scope, "cleared": True}
    if op == "count_tokens":
        resident_text_model(req, op)
        messages = req.get("messages") or []
        mode = req.get("mode") if req.get("mode") in ("chat", "reasoning", "coding") else "chat"
        prompt = build_prompt(messages, mode)
        token_ids = tokenizer.encode(prompt, add_special_tokens=False)
        result = {"ok": True, "promptTokens": len(token_ids)}
        context_tokens = context_window_tokens()
        if context_tokens is not None:
            result["contextWindowTokens"] = context_tokens
        result['modelReceipt'] = authority.require(req,op)['modelFingerprint']
        return result
    if op == "load_capability":
        capability = req.get("capability")
        files=bind_media(req,capability)
        if capability == "vision":
            available, _ = vision_status()
            if not available:
                raise RuntimeError("Vision is unavailable: mlx-vlm is not installed or no vision model is configured.")
            load_vision_model()
            files.recheck()
            return {"ok": True, "capability": "vision", "loaded": True, "model": VISION_MODEL}
        if capability == "image":
            available, _ = image_status()
            if not available:
                raise RuntimeError("Image Generation is unavailable: mflux is not installed or no image model is configured.")
            load_image_model()
            files.recheck()
            return {"ok": True, "capability": "image", "loaded": True, "model": IMAGE_MODEL}
        raise ValueError(f"Unknown optional capability: {capability}")
    if op == "unload_capability":
        capability = req.get("capability")
        if capability == "vision":
            unload_vision_model()
            return {"ok": True, "capability": "vision", "loaded": False, "model": VISION_MODEL}
        if capability == "image":
            unload_image_model()
            return {"ok": True, "capability": "image", "loaded": False, "model": IMAGE_MODEL}
        raise ValueError(f"Unknown optional capability: {capability}")
    raise ValueError(f"Unknown op: {op}")


def main():
    global _PROTOCOL_STDOUT, authority, MODEL, MODEL_SNAPSHOT
    if sys.argv[1:] == ['--private-model-channel']:
        authority = WorkerModelAdmission(PrivateModelPipe(3))
        if authority.descriptor is not None:
            MODEL = authority.descriptor['model']
            MODEL_SNAPSHOT = authority.descriptor['modelSnapshot']
    if _PROTOCOL_STDOUT is None:
        _PROTOCOL_STDOUT = reserve_protocol_stdout()
    startup_event("worker_process_started", python=sys.executable, model=MODEL)
    try:
        WorkerProtocol(_PROTOCOL_STDOUT, handle_sync, run_generation, batch_factory=batch_factory, admit=authority.admit).serve(sys.stdin)
    finally:
        if loader_view is not None:
            loader_view.__exit__(None,None,None)
        for view in media_files.values(): view.close()
        _PROTOCOL_STDOUT.close()


if __name__ == "__main__":
    main()
