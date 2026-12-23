import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import numpy as np
import pytest

from app import pose_engine as module
from app.pose_engine import RTMPoseEngine


@pytest.fixture(autouse=True)
def isolated_cache(monkeypatch):
    monkeypatch.setattr(module, "_models", None)
    monkeypatch.setattr(module, "_models_key", None)
    monkeypatch.setenv("RIDERLENS_REUSE_POSE_MODELS", "1")


def install_factory(monkeypatch, factory):
    monkeypatch.setitem(sys.modules, "rtmlib", SimpleNamespace(BodyWithFeet=factory))


def test_concurrent_initialization_loads_once(monkeypatch):
    calls = []

    def factory(**kwargs):
        calls.append(kwargs)
        time.sleep(0.02)
        return SimpleNamespace(det_model=object(), pose_model=object())

    install_factory(monkeypatch, factory)
    barrier = threading.Barrier(4)

    def create(_):
        barrier.wait(timeout=5)
        return RTMPoseEngine()

    with ThreadPoolExecutor(max_workers=4) as pool:
        engines = list(pool.map(create, range(4)))
    assert len(calls) == 1
    assert all(engine._models is engines[0]._models for engine in engines)


def test_shared_models_keep_a_b_a_tracking_independent(monkeypatch):
    def detector(frame):
        left = 100 if frame[0, 0, 0] == 0 else 650
        return np.array([[left, 100, left + 200, 800]])

    def pose(frame, bboxes):
        points = np.zeros((len(bboxes), 26, 2))
        for i, (x0, y0, x1, y1) in enumerate(bboxes):
            points[i, :, 0] = np.linspace(x0 + 30, x1 - 30, 26)
            points[i, :, 1] = np.linspace(y0 + 30, y1 - 30, 26)
        return points, np.full((len(bboxes), 26), 0.9)

    install_factory(monkeypatch, lambda **kw: SimpleNamespace(det_model=detector, pose_model=pose))
    a = RTMPoseEngine(det_stride=1)
    frame_a = np.zeros((1000, 1000, 3), dtype=np.uint8)
    frame_b = np.ones_like(frame_a)
    first = a.process(frame_a)
    b = RTMPoseEngine(det_stride=1)
    assert b._frame_index == 0 and b._last_landmarks is None and b._identity_box is None
    second = b.process(frame_b)
    again = a.process(frame_a)
    assert a._models is b._models
    assert first[0].x < 0.5 and second[0].x > 0.5 and again[0].x < 0.5
    assert a._frame_index == 2 and b._frame_index == 1
    a.close()
    assert b.process(frame_b)[0].x > 0.5


def test_inference_is_serialized_and_releases_lock_after_failure(monkeypatch):
    active = 0
    peak = 0
    calls = 0

    def detector(frame):
        nonlocal active, peak, calls
        active += 1
        peak = max(peak, active)
        calls += 1
        try:
            time.sleep(0.02)
            if calls == 1:
                raise RuntimeError("inference failed")
            return None
        finally:
            active -= 1

    install_factory(monkeypatch, lambda **kw: SimpleNamespace(det_model=detector, pose_model=None))
    engines = [RTMPoseEngine() for _ in range(3)]
    barrier = threading.Barrier(3)

    def process(engine):
        barrier.wait(timeout=5)
        try:
            return engine.process(np.zeros((8, 8, 3), dtype=np.uint8))
        except RuntimeError:
            return "failed"

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(process, engines))
    assert results.count("failed") == 1 and results.count(None) == 2
    assert peak == 1 and calls == 3


def test_configuration_switch_disable_and_failed_load(monkeypatch):
    calls = []

    def factory(**kwargs):
        calls.append(kwargs["mode"])
        if len(calls) == 1:
            raise RuntimeError("load failed")
        return SimpleNamespace(det_model=object(), pose_model=object())

    install_factory(monkeypatch, factory)
    with pytest.raises(RuntimeError):
        RTMPoseEngine(mode="balanced")
    first = RTMPoseEngine(mode="balanced")
    assert RTMPoseEngine(mode="balanced")._models is first._models
    second = RTMPoseEngine(mode="performance")
    assert second._models is not first._models
    monkeypatch.setenv("RIDERLENS_REUSE_POSE_MODELS", "0")
    assert RTMPoseEngine(mode="performance")._models is not second._models
    assert RTMPoseEngine(mode="performance")._models is not second._models
    assert calls == ["balanced", "balanced", "performance", "performance", "performance"]
