from types import SimpleNamespace
import sys

import numpy as np
import pytest

from app import pose_engine
from app.pose_engine import Landmark, MP_FROM_HALPE, RTMPoseEngine, create_pose_engine, fade_landmarks
from app.pose_recovery import RecoveryEngine, SIDES, complete

FRAME = np.zeros((200, 300, 3), dtype=np.uint8)


def sample(ankle=0.4):
    p = [Landmark(0, 0) for _ in range(33)]
    for i, y in zip(SIDES[0], (0.25, 0.45, 0.55, 0.75)):
        p[i] = Landmark(.4, y, visibility=ankle if i == 27 else .8)
    return p


@pytest.fixture
def model(monkeypatch):
    state = SimpleNamespace(shift=0, confidence=.8, median=.8, calls=0)

    def infer(frame, bboxes):
        state.calls += 1
        points = np.zeros((1, 26, 2))
        scores = np.full((1, 26), state.median)
        for i in SIDES[0]:
            p = sample()[i]
            points[0, MP_FROM_HALPE[i]] = [p.x * 300 + state.shift, p.y * 200]
            scores[0, MP_FROM_HALPE[i]] = state.confidence
        return points, scores

    def factory(**kwargs):
        return SimpleNamespace(det_model=lambda frame: None, pose_model=infer)

    monkeypatch.setitem(sys.modules, "rtmlib", SimpleNamespace(BodyWithFeet=factory))
    monkeypatch.setenv("RIDERLENS_REUSE_POSE_MODELS", "0")
    monkeypatch.setenv("POSE_ENGINE", "rtmpose")
    monkeypatch.delenv("RIDERLENS_POSE_RECOVERY", raising=False)
    return state


def test_opt_in_and_output_only(monkeypatch, model):
    assert type(create_pose_engine()) is RTMPoseEngine
    monkeypatch.setenv("RIDERLENS_POSE_RECOVERY", "failure")
    engine = create_pose_engine()
    p = sample()
    monkeypatch.setattr(RTMPoseEngine, "_process_frame", lambda self, frame: p)
    engine._last_landmarks = p
    out = engine.process(FRAME)
    assert complete(out) and model.calls == 1
    assert out[25] is p[25]
    assert engine._last_landmarks is p and not complete(p)
    assert engine._identity_box is None


def test_no_retry_without_reliable_anchors(model):
    engine = RecoveryEngine("low")
    for p in (None, fade_landmarks(sample(.9)), sample(.8), [Landmark(0, 0)] * 33):
        assert engine.refine(FRAME, p, "low") is p
    p = sample()
    p[27].source = "held"
    assert engine.refine(FRAME, p, "low") is p
    assert model.calls == 0


@pytest.mark.parametrize("attr, value", [("shift", 30), ("confidence", .48), ("median", .2),
                                         ("confidence", float("nan"))])
def test_bad_crop_does_not_replace_first_pass(model, attr, value):
    setattr(model, attr, value)
    p = sample()
    assert RecoveryEngine("failure").refine(FRAME, p, "failure") is p
    assert model.calls == 1


def test_low_mode_only_revisits_weak_point(model):
    engine = RecoveryEngine("low")
    p = sample(.54)
    assert engine.refine(FRAME, p, "failure") is p
    assert engine.refine(FRAME, p, "low")[27].visibility == .8
    assert model.calls == 1


def test_future_anchor_never_supplies_coordinates_or_overrides_missing_identity(model):
    engine = RecoveryEngine("low")
    p, before, after = sample(), sample(.9), sample(.9)
    assert engine.bounded_retry(FRAME, p, before, None, .5) is p
    assert engine.bounded_retry(FRAME, None, before, after, .5) is None
    assert model.calls == 0
    after[27].x += .2
    assert engine.bounded_retry(FRAME, p, before, after, .5) is p
    after[27].x = .41
    result = engine.bounded_retry(FRAME, p, before, after, .5)
    assert result[27].x == .4 and result[27].visibility == .8
