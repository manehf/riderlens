"""Per-request aggregate timings, with no media, paths or customer identifiers."""
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
import json
import logging
import time

_profile = ContextVar("capture_performance", default=None)
logger = logging.getLogger("uvicorn.error")


@contextmanager
def stage(name):
    profile = _profile.get()
    if profile is None:
        yield
        return
    started = time.perf_counter()
    try:
        yield
    finally:
        entry = profile.setdefault(name, {"seconds": 0.0, "calls": 0})
        entry["seconds"] += time.perf_counter() - started
        entry["calls"] += 1


@contextmanager
def capture_profile():
    existing = _profile.get()
    if existing is not None:
        yield existing
        return
    profile = {}
    token = _profile.set(profile)
    started = time.perf_counter()
    try:
        yield profile
    finally:
        profile["total"] = {"seconds": time.perf_counter() - started, "calls": 1}
        _profile.reset(token)
        logger.info("capture_performance %s", json.dumps({
            name: {"seconds": round(value["seconds"], 4), "calls": value["calls"]}
            for name, value in profile.items()
        }, sort_keys=True))


def timed(name):
    def decorate(fn):
        @wraps(fn)
        def wrapped(*args, **kwargs):
            with stage(name):
                return fn(*args, **kwargs)
        return wrapped
    return decorate


def profiled(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        with capture_profile():
            return fn(*args, **kwargs)
    return wrapped
