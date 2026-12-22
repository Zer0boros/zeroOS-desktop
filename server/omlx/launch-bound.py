"""Open the exact loopback listener, then replace this process with the sandbox."""

import hashlib
import os
from pathlib import Path
import socket
import sys


PROFILE_SHA256 = "916751402893230352c0d6cb251e2cc170d56687417b004519860e98b111675a"


def sandbox_string(value):
    # The paths become literal filters, never caller-supplied profile syntax.
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        raise ValueError("Unsupported oMLX path")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def selected_path(value, directory):
    path = Path(value)
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError("oMLX path is not canonical")
    if not (path.is_dir() if directory else path.is_file()):
        raise ValueError("oMLX path has the wrong type")
    return path


def scoped_profile(template, state, resources, service, model, blobs):
    roots = (state, resources, service.parent, model, *blobs)
    ancestors = sorted({str(parent) for root in roots for parent in root.parents})
    lines = [template]
    lines.extend(f"(allow file-read-metadata (literal {sandbox_string(parent)}))" for parent in ancestors)
    lines.extend(f"(allow file-read* (literal {sandbox_string(str(blob))}))" for blob in blobs)
    profile = "\n".join(lines)
    if len(profile.encode("utf-8")) > 96 * 1024:
        raise ValueError("oMLX file scope is too large")
    return profile


def main():
    raw_state, raw_resources, raw_service, template, raw_model, *raw_blobs = sys.argv[1:]
    state = selected_path(raw_state, True)
    resources = selected_path(raw_resources, True)
    service = selected_path(raw_service, False)
    model = selected_path(raw_model, True)
    if len(raw_blobs) > 2048 or len(set(raw_blobs)) != len(raw_blobs):
        raise ValueError("oMLX file scope is invalid")
    blobs = [selected_path(blob, False) for blob in raw_blobs]
    interpreter = resources / "Python/cpython-3.11/bin/python3.11"
    selected_path(str(interpreter), False)
    with selected_path(template, False).open("rb") as source:
        template_bytes = source.read(64 * 1024)
    if hashlib.sha256(template_bytes).hexdigest() != PROFILE_SHA256:
        raise ValueError("The oMLX sandbox profile changed")
    profile = scoped_profile(template_bytes.decode("utf-8"), state, resources, service, model, blobs)
    command = [
        "/usr/bin/sandbox-exec",
        "-D", "OMLX_STATE=" + str(state),
        "-D", "OMLX_RESOURCES=" + str(resources),
        "-D", "OMLX_SERVICE=" + str(service.parent),
        "-D", "OMLX_MODEL=" + str(model),
        "-D", "OMLX_INTERPRETER=" + str(interpreter),
        "-p", profile,
        str(interpreter), "-I", "-S", "-B", str(service), str(resources), str(state),
    ]
    # A host descriptor outside stdin/stdout/stderr must never reach the
    # worker, even if the parent accidentally marks it inheritable.
    for entry in os.listdir("/dev/fd"):
        if entry.isdecimal() and int(entry) > 2:
            try:
                os.close(int(entry))
            except OSError:
                pass
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        os.set_inheritable(listener.fileno(), True)
        os.environ["ZEROOS_OMLX_LISTENER_FD"] = str(listener.fileno())
        os.execv(command[0], command)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
