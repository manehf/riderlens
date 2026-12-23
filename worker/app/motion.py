"""Image-plane motion measurements for public shares; no physical calibration.

Preserve raw coordinates and confidence. Derivatives use a centered seven-sample
quadratic fit on uninterrupted reliable observations, never held/interpolated poses.
"""
from __future__ import annotations

import math
import time

JOINTS = {
    "nose": 0,
    "left_shoulder": 11, "right_shoulder": 12,
    "left_elbow": 13, "right_elbow": 14,
    "left_wrist": 15, "right_wrist": 16,
    "left_hip": 23, "right_hip": 24,
    "left_knee": 25, "right_knee": 26,
    "left_ankle": 27, "right_ankle": 28,
    "left_heel": 29, "right_heel": 30,
    "left_toe": 31, "right_toe": 32,
}
EDGES = [
    ["left_shoulder", "right_shoulder"], ["left_hip", "right_hip"],
    *[[f"{side}_{a}", f"{side}_{b}"] for side in ("left", "right") for a, b in (
        ("shoulder", "elbow"), ("elbow", "wrist"), ("shoulder", "hip"),
        ("hip", "knee"), ("knee", "ankle"), ("ankle", "heel"), ("heel", "toe"),
    )],
]
THRESHOLD = 0.5
VERSION = 1

# Public data is a measurement contract, not an implementation/diagnostics dump.
PUBLIC_FIELDS = (
    "schemaVersion", "width", "height", "duration", "sourceFps", "sampleStride",
    "timestampBasis", "sourceKind", "joints", "edges", "frames", "method",
)


def public_motion_data(data: dict) -> dict:
    """Also sanitize legacy stored results before returning/exporting them."""
    return {key: data[key] for key in PUBLIC_FIELDS if key in data}


def observation(landmark, width: int, height: int) -> dict:
    confidence = float(landmark.visibility)
    finite = all(math.isfinite(float(v)) for v in (landmark.x, landmark.y, confidence))
    source = getattr(landmark, "source", "detected")
    valid = finite and confidence >= THRESHOLD and source == "detected"
    # Do not clamp out-of-frame detections onto the image boundary.
    valid = valid and 0 <= landmark.x <= 1 and 0 <= landmark.y <= 1
    return {
        "x": round(float(landmark.x) * width, 3) if valid else None,
        "y": round((1 - float(landmark.y)) * height, 3) if valid else None,
        "confidence": round(max(0.0, min(1.0, confidence)), 4) if finite else 0,
        "status": "detected" if valid else ("held" if source == "held" else "unreliable"),
    }


def add_kinematics(frames: list[dict]) -> None:
    import numpy as np

    intervals = [b["t"] - a["t"] for a, b in zip(frames, frames[1:])]
    max_gap = max(0.001, float(np.median(intervals)) * 1.8) if intervals else 0
    for name in JOINTS:
        for i, frame in enumerate(frames):
            point = frame["joints"][name]
            point.update({key: None for key in ("smoothX", "smoothY", "vx", "vy", "speed", "ax", "ay", "acceleration")})
            if i < 3 or i + 3 >= len(frames):
                continue
            window = frames[i - 3:i + 4]
            if any(row["joints"][name]["x"] is None for row in window):
                continue
            if any(b["t"] - a["t"] > max_gap or b["t"] <= a["t"] for a, b in zip(window, window[1:])):
                continue
            times = np.array([row["t"] - frame["t"] for row in window])
            # Scaling the time axis prevents poor conditioning for high FPS clips.
            scale = max(abs(times[0]), abs(times[-1]))
            matrix = np.column_stack((np.ones(7), times / scale, (times / scale) ** 2))
            values = np.array([[row["joints"][name]["x"], row["joints"][name]["y"]] for row in window])
            coefficients = np.linalg.lstsq(matrix, values, rcond=None)[0]
            position, velocity, acceleration = coefficients[0], coefficients[1] / scale, 2 * coefficients[2] / scale ** 2
            for key, value in zip(("smoothX", "smoothY", "vx", "vy", "ax", "ay"), (*position, *velocity, *acceleration)):
                point[key] = round(float(value), 3)
            point["speed"] = round(float(np.linalg.norm(velocity)), 3)
            point["acceleration"] = round(float(np.linalg.norm(acceleration)), 3)
    for frame in frames:
        angles = {}
        for side in ("left", "right"):
            for name, triplet in {"elbow": ("shoulder", "elbow", "wrist"), "knee": ("hip", "knee", "ankle"), "hip": ("shoulder", "hip", "knee")}.items():
                points = [frame["joints"][f"{side}_{part}"] for part in triplet]
                value = None
                if all(p["x"] is not None for p in points):
                    a, b, c = [np.array([p["x"], p["y"]]) for p in points]
                    u, v = a - b, c - b
                    denominator = float(np.linalg.norm(u) * np.linalg.norm(v))
                    if denominator > 1e-8:
                        value = round(math.degrees(math.acos(max(-1, min(1, float(np.dot(u, v)) / denominator)))), 2)
                angles[f"{side}_{name}"] = value
        frame["angles"] = angles


def analyze_motion(path: str, engine_factory, source_kind: str, progress=lambda _: None) -> dict:
    import cv2

    capture = cv2.VideoCapture(path)
    engine = None
    started = time.monotonic()
    try:
        if not capture.isOpened():
            raise ValueError("The shared video could not be opened.")
        fps = capture.get(cv2.CAP_PROP_FPS)
        count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        if not math.isfinite(fps) or fps <= 0 or not math.isfinite(count) or count <= 0:
            raise ValueError("The video has no reliable frame clock.")
        duration = count / fps
        if duration > 30 or count > 18000:
            raise ValueError("Technical analysis supports shared clips up to 30 seconds.")
        # Select real decoded frames, retaining their own timestamps (no synthetic
        # constant-rate resampling, which would invent pauses in derivatives).
        stride = max(1, math.ceil(fps / 60), math.ceil(count / 480))
        engine = engine_factory()
        frames, fallback = [], False
        last_t, origin = None, None
        width = height = 0
        for index in range(min(int(count) + 1, 18000)):
            ok, image = capture.read()
            if not ok:
                break
            if time.monotonic() - started > 240:
                raise ValueError("Analysis took too long. Please try a shorter shared clip.")
            if index % stride:
                continue
            if len(frames) >= 480:
                break
            height, width = image.shape[:2]
            t = capture.get(cv2.CAP_PROP_POS_MSEC) / 1000
            if not math.isfinite(t) or t < 0 or (last_t is not None and t <= last_t):
                t, fallback = index / fps, True
            if last_t is not None and t <= last_t:
                raise ValueError("The video timestamps are inconsistent.")
            origin = t if origin is None else origin
            last_t = t
            # Keep coordinates in original oriented-image pixels while bounding inference.
            scale = min(1, 1280 / max(width, height))
            model_image = cv2.resize(image, (round(width * scale), round(height * scale))) if scale < 1 else image
            landmarks = engine.process(model_image)
            joints = {name: observation(landmarks[index], width, height) if landmarks else {
                "x": None, "y": None, "confidence": 0, "status": "missing",
            } for name, index in JOINTS.items()}
            frames.append({"t": round(t - origin, 6), "frame": index, "joints": joints})
            progress(min(95, round(100 * (index + 1) / count)))
        if not frames:
            raise ValueError("The shared video contains no readable frames.")
        add_kinematics(frames)
        return {
            "schemaVersion": VERSION, "width": width, "height": height,
            "duration": frames[-1]["t"], "sourceFps": fps, "sampleStride": stride,
            "timestampBasis": "frame_rate_fallback" if fallback else "presentation_timestamps",
            "sourceKind": source_kind,
            "joints": list(JOINTS), "edges": EDGES, "frames": frames,
            "method": {
                "coordinates": "Oriented image pixels; origin bottom-left; X right, Y up. No world calibration or camera-motion compensation.",
                "positionUnit": "px", "velocityUnit": "px/s", "accelerationUnit": "px/s²",
                "confidenceThreshold": THRESHOLD,
                "derivatives": "Experimental centered 7-sample quadratic least-squares fit. Unavailable at segment edges, across gaps, or around held/unreliable detections. Raw coordinates are also exported.",
                "height": "Joint Y is height above the image bottom, not height above the ground or jump height.",
            },
        }
    finally:
        capture.release()
        if engine is not None:
            engine.close()
