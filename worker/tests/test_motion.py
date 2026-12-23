"""Numerical correctness and measurement provenance, independent of model weights."""
import copy

import pytest

from app.motion import JOINTS, add_kinematics, analyze_motion, observation
from app.pose_engine import Landmark, fade_landmarks, suppress_teleports


def trajectory(count=25, gap=None):
    frames = []
    for i in range(count):
        # Deliberately irregular timestamps: fitting must use time, not index.
        t = i / 30 + (0.002 if i % 2 else 0)
        point = {"x": 100 + 20 * t, "y": 200 + 50 * t - 40 * t * t, "confidence": .9, "status": "detected"}
        if i == gap:
            point.update(x=None, y=None, status="missing")
        frames.append({"t": t, "frame": i, "joints": {name: copy.copy(point) for name in JOINTS}})
    return frames


def test_known_projectile_velocity_and_acceleration_on_irregular_clock():
    frames = trajectory()
    add_kinematics(frames)
    for row in frames[3:-3]:
        p = row["joints"]["left_knee"]
        assert p["vx"] == pytest.approx(20, abs=.001)
        assert p["vy"] == pytest.approx(50 - 80 * row["t"], abs=.001)
        assert p["ax"] == pytest.approx(0, abs=.001)
        assert p["ay"] == pytest.approx(-80, abs=.001)
        assert p["acceleration"] == pytest.approx(80, abs=.001)
        assert p["smoothY"] == pytest.approx(p["y"], abs=.001)
    assert frames[0]["joints"]["left_knee"]["acceleration"] is None
    assert frames[-1]["joints"]["left_knee"]["speed"] is None


def test_derivatives_do_not_bridge_missing_observations_or_timestamp_gaps():
    frames = trajectory(gap=12)
    add_kinematics(frames)
    assert all(row["joints"]["left_knee"]["speed"] is None for row in frames[9:16])
    assert frames[8]["joints"]["left_knee"]["speed"] is not None
    frames = trajectory()
    for row in frames[12:]:
        row["t"] += 2
    add_kinematics(frames)
    assert all(row["joints"]["left_knee"]["acceleration"] is None for row in frames[9:15])


def test_observations_exclude_held_nonfinite_low_confidence_and_out_of_image_points():
    point = Landmark(.2, .3, 0, .95)
    assert observation(point, 1000, 500) == {"x": 200, "y": 350, "confidence": .95, "status": "detected"}
    held = fade_landmarks([point])[0]
    assert held.visibility > .5  # Confidence alone would falsely include this.
    assert observation(held, 1000, 500)["status"] == "held"
    assert observation(held, 1000, 500)["x"] is None
    for invalid in (Landmark(float('nan'), .2, 0, .9), Landmark(.2, .2, 0, .1), Landmark(1.1, .2, 0, .9)):
        assert observation(invalid, 1000, 500)["x"] is None
    before = [Landmark(.2, .3, 0, .9) for _ in range(33)]
    after = copy.deepcopy(before)
    after[15].x = .9
    assert suppress_teleports(before, after)[15].source == "held"


def test_joint_angles_use_pixel_aspect_and_missing_joints():
    frames = trajectory(1)
    joints = frames[0]["joints"]
    joints['left_hip'].update(x=100, y=200)
    joints['left_knee'].update(x=100, y=100)
    joints['left_ankle'].update(x=200, y=100)
    joints['right_knee'].update(x=None, y=None)
    add_kinematics(frames)
    assert frames[0]['angles']['left_knee'] == 90
    assert frames[0]['angles']['right_knee'] is None


def test_real_video_decode_preserves_frame_clock_and_closes_engine(tmp_path):
    import cv2
    import numpy as np

    path = tmp_path / 'clip.mp4'
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*'mp4v'), 25, (160, 100))
    for _ in range(20):
        writer.write(np.zeros((100, 160, 3), dtype=np.uint8))
    writer.release()

    class Engine:
        closed = False
        def process(self, _frame):
            return [Landmark(.25, .4, 0, .9) for _ in range(33)]
        def close(self):
            self.closed = True

    engine = Engine()
    data = analyze_motion(str(path), lambda: engine, 'clean_video')
    assert engine.closed
    assert len(data['frames']) == 20
    assert data['frames'][10]['t'] == pytest.approx(.4)
    assert data['frames'][10]['joints']['left_knee']['x'] == 40
    assert data['frames'][10]['joints']['left_knee']['y'] == 60
    assert data['frames'][10]['joints']['left_knee']['acceleration'] == 0
    assert 'engine' not in data
