"""Dump and restore a notebook kernel namespace for Make Kernel Robust.

The VS Code extension executes these helpers inside the live kernel. A CLI
self-test is also provided for unit tests that do not launch VS Code.
"""
from __future__ import annotations

import base64
import importlib
import json
import os
import sys
import types
from typing import Any, Dict, Iterable, List, Mapping, MutableMapping, Optional, Tuple

SENTINEL = "_pho_robust_kernel"
SKIP_NAMES = {
    "In",
    "Out",
    "get_ipython",
    "exit",
    "quit",
    "open",
    SENTINEL,
    "SKIP_NAMES",
    "pick_serializer",
    "probe_kernel",
    "dump_namespace",
    "restore_namespace",
    "mark_robust",
    "selftest",
    "main",
}


def pick_serializer() -> Tuple[str, Any]:
    for name in ("dill", "cloudpickle", "pickle"):
        try:
            return name, importlib.import_module(name)
        except Exception:
            continue
    raise RuntimeError("No serializer available (dill, cloudpickle, or pickle).")


def _user_namespace(ns: Optional[Mapping[str, Any]] = None) -> Mapping[str, Any]:
    if ns is not None:
        return ns
    try:
        ip = get_ipython()  # type: ignore[name-defined]
        return ip.user_ns
    except Exception:
        return globals()


def probe_kernel(ns: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    connection_file = None
    try:
        from ipykernel import get_connection_file

        connection_file = get_connection_file()
    except Exception:
        connection_file = None
    namespace = _user_namespace(ns)
    return {
        "pid": os.getpid(),
        "connectionFile": connection_file,
        "robust": bool(namespace.get(SENTINEL)),
        "executable": sys.executable,
    }


def dump_namespace(
    path: str,
    ns: Optional[Mapping[str, Any]] = None,
) -> Dict[str, Any]:
    serializer_name, serializer = pick_serializer()
    namespace = _user_namespace(ns)
    imports: List[Dict[str, str]] = []
    values: Dict[str, str] = {}
    skipped: List[Dict[str, str]] = []

    for name, value in list(namespace.items()):
        if name.startswith("_") or name in SKIP_NAMES:
            continue
        if isinstance(value, types.ModuleType):
            module_name = getattr(value, "__name__", None)
            if module_name:
                imports.append({"alias": name, "module": module_name})
            continue
        try:
            blob = serializer.dumps(value)
            values[name] = base64.b64encode(blob).decode("ascii")
        except Exception as err:
            skipped.append({"name": name, "reason": str(err)})

    payload = {
        "serializer": serializer_name,
        "imports": imports,
        "values": values,
        "skipped": skipped,
    }
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
    return {
        "dumped": sorted(values.keys()),
        "skipped": [item["name"] for item in skipped],
        "serializer": serializer_name,
        "imports": [item["alias"] for item in imports],
        "path": path,
    }


def restore_namespace(
    path: str,
    ns: Optional[MutableMapping[str, Any]] = None,
) -> Dict[str, Any]:
    if ns is None:
        try:
            ip = get_ipython()  # type: ignore[name-defined]
            ns = ip.user_ns
        except Exception:
            ns = globals()

    with open(path, "r", encoding="utf-8") as handle:
        payload = json.load(handle)

    serializer = importlib.import_module(payload.get("serializer") or "pickle")
    restored: List[str] = []
    failed: List[Dict[str, str]] = []

    for item in payload.get("imports") or []:
        alias = item.get("alias")
        module_name = item.get("module")
        if not alias or not module_name:
            continue
        try:
            ns[alias] = importlib.import_module(module_name)
            restored.append(alias)
        except Exception as err:
            failed.append({"name": alias, "reason": str(err)})

    for name, encoded in (payload.get("values") or {}).items():
        try:
            ns[name] = serializer.loads(base64.b64decode(encoded.encode("ascii")))
            restored.append(name)
        except Exception as err:
            failed.append({"name": name, "reason": str(err)})

    ns[SENTINEL] = True
    skipped = [item.get("name") for item in (payload.get("skipped") or []) if item.get("name")]
    return {
        "restored": restored,
        "failed": failed,
        "skipped": skipped,
        "serializer": payload.get("serializer") or "pickle",
    }


def mark_robust(ns: Optional[MutableMapping[str, Any]] = None) -> Dict[str, Any]:
    if ns is None:
        ns = _user_namespace()  # type: ignore[assignment]
        if not isinstance(ns, dict):
            ns = dict(ns)
    ns[SENTINEL] = True
    return {"robust": True}


def _print_json(payload: Mapping[str, Any]) -> None:
    print(json.dumps(payload))


def selftest() -> Dict[str, Any]:
    import tempfile

    source: Dict[str, Any] = {"x": 1, "label": "robust", "items": [1, 2, 3]}
    target: Dict[str, Any] = {}
    fd, path = tempfile.mkstemp(prefix="pho-robust-", suffix=".json")
    os.close(fd)
    try:
        dumped = dump_namespace(path, source)
        restored = restore_namespace(path, target)
        ok = target.get("x") == 1 and target.get("label") == "robust" and target.get("items") == [1, 2, 3]
        return {
            "ok": ok,
            "dumped": dumped,
            "restored": restored,
            "target": {"x": target.get("x"), "label": target.get("label"), "items": target.get("items")},
        }
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


def main(argv: Optional[Iterable[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] == "selftest":
        result = selftest()
        _print_json(result)
        return 0 if result.get("ok") else 1
    raise SystemExit("Usage: checkpointNamespace.py selftest")


if __name__ == "__main__":
    raise SystemExit(main())
