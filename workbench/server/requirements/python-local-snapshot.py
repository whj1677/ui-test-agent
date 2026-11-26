"""Read the explicitly selected original path, without modifying the source.

The native parent is intentional: some enterprise file filters authorize this
process tree while uploaded bytes remain an encrypted view of the same file.
Archive validation and text extraction happen later in the existing parsers.
"""
import base64
import hashlib
import json
import os
import sys

MAX_BYTES = 10 * 1024 * 1024


def main():
    request = json.loads(sys.stdin.buffer.read(64 * 1024 + 1))
    original = request.get("originalPath")
    if not isinstance(original, str) or not os.path.isabs(original):
        raise ValueError("REQUIREMENT_LOCAL_PATH_INVALID")
    with open(original, "rb") as source:
        before = os.fstat(source.fileno())
        body = source.read(MAX_BYTES + 1)
        after = os.fstat(source.fileno())
    if not body or len(body) > MAX_BYTES:
        raise ValueError("REQUIREMENT_SOURCE_SIZE_INVALID")
    if (before.st_size, before.st_mtime_ns, before.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino):
        raise ValueError("REQUIREMENT_LOCAL_SOURCE_CHANGED")
    return {"status": "OK", "body_base64": base64.b64encode(body).decode("ascii"),
            "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()}


try:
    result = main()
except Exception as error:
    code = str(error) if isinstance(error, ValueError) and str(error).startswith("REQUIREMENT_") else "REQUIREMENT_LOCAL_PYTHON_READ_FAILED"
    result = {"status": "ERROR", "code": code, "error_type": type(error).__name__}
sys.stdout.write(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
