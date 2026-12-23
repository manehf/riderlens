"""Pose engine abstraction: one interface, two implementations.

Every consumer in the worker reads 33 MediaPipe-indexed landmarks with
normalized ``.x``/``.y`` and a ``.visibility`` score. ``MediaPipeEngine``
wraps the legacy BlazePose pipeline unchanged; ``RTMPoseEngine`` runs a
person detector (YOLOX, re-run every ``det_stride`` frames, pose-tracked
between) and RTMPose-halpe26 on the detected crop, then remaps its 26
keypoints into the same 33-slot layout.

Selection: ``POSE_ENGINE=rtmpose|mediapipe``. RTMPose is the default since
it shipped to production (July 2026); set ``POSE_ENGINE=mediapipe`` to
revert to the legacy engine.

The honesty gate lives here: when no rider clears the confidence floor the
engine returns ``None`` and the caller draws nothing — a missing skeleton
reads as honest, a hallucinated one reads as broken.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from .performance import stage


class _ModelPair:
    def __init__(self, factory, mode):
        with stage("model_load"):
            solution = factory(mode=mode, backend="onnxruntime", device="cpu")
        self.detector = solution.det_model
        self.pose = solution.pose_model
        # RTMLib wrappers mutate preprocessing buffers. All call sites, including
        # dev endpoints outside the capture queue, share this inference lock.
        self.lock = threading.RLock()


_models_lock = threading.Lock()
_models_key = None
_models = None


def _get_models(factory, mode):
    global _models, _models_key
    if os.getenv("RIDERLENS_REUSE_POSE_MODELS", "1") == "0":
        return _ModelPair(factory, mode)
    # One cache entry, not a growing collection of model modes. An existing
    # request retains its pair if configuration changes during development.
    key = (factory, mode)
    with _models_lock:
        if _models is None or _models_key != key:
            pair = _ModelPair(factory, mode)
            _models, _models_key = pair, key
        return _models


@dataclass
class Landmark:
    x: float
    y: float
    z: float = 0.0
    visibility: float = 0.0
    # Research exports must distinguish a new estimate from display stabilization.
    source: str = "detected"


# MediaPipe slot <- halpe26 keypoint. Slots without a source stay at
# visibility 0 (below every drawing/metric threshold in the worker).
MP_FROM_HALPE = {
    0: 0,   # nose
    2: 1,   # left eye
    5: 2,   # right eye
    7: 3,   # left ear
    8: 4,   # right ear
    11: 5,  # left shoulder
    12: 6,  # right shoulder
    13: 7,  # left elbow
    14: 8,  # right elbow
    15: 9,  # left wrist
    16: 10, # right wrist
    23: 11, # left hip
    24: 12, # right hip
    25: 13, # left knee
    26: 14, # right knee
    27: 15, # left ankle
    28: 16, # right ankle
    29: 24, # left heel
    30: 25, # right heel
    31: 20, # left foot index <- left big toe
    32: 21, # right foot index <- right big toe
}

# Cosmetic fills (position only, visibility 0): inner/outer eyes from the eye,
# mouth from the nose, hand points from the wrists.
MP_DERIVED = {1: 2, 3: 2, 4: 5, 6: 5, 9: 0, 10: 0, 17: 15, 19: 15, 21: 15, 18: 16, 20: 16, 22: 16}


# --- Temporal stabilization ---------------------------------------------------
# Streaming constraint: frames arrive one at a time, so "interpolation" means
# holding the last confident pose briefly (flicker kill) and vetoing joints
# that move impossibly far in one frame (teleport kill). Both decay
# visibility so held data fades out of drawing and metrics naturally.

HOLD_DECAY = 0.7
TELEPORT_FLOOR = 0.06  # normalized units: generous for real rider motion
MIN_TRACK_IOU = 0.1
REACQUIRE_AFTER_MISSES = 5


def _nearby_after_gap(previous, candidate, frame_width):
    """Allow lateral travel behind an obstacle, but not a jump across the frame."""
    x0, y0, x1, y1 = previous
    a, b, c, d = candidate
    height = y1 - y0
    return (
        0 < height and 0.5 * height <= d - b <= 2 * height
        and abs((a + c - x0 - x1) / 2) <= min(0.35 * frame_width, 2 * (x1 - x0))
        and abs((b + d - y0 - y1) / 2) <= height
    )


def _jersey_color(frame, points, scores):
    """Small central torso sample from confident Halpe shoulders and hips."""
    torso = [5, 6, 11, 12]
    if not (scores[torso] >= 0.5).all():
        return None
    joints = points[torso]
    x, y = joints.mean(axis=0).astype(int)
    if not (0 <= x < frame.shape[1] and 0 <= y < frame.shape[0]):
        return None
    radius = max(2, int(abs(joints[:2, 1].mean() - joints[2:, 1].mean()) * 0.2))
    sample = frame[max(0, y - radius):y + radius + 1, max(0, x - radius):x + radius + 1]
    return sample.mean(axis=(0, 1))


def box_iou(first, second) -> float:
    left, top = max(first[0], second[0]), max(first[1], second[1])
    right, bottom = min(first[2], second[2]), min(first[3], second[3])
    intersection = max(0.0, right - left) * max(0.0, bottom - top)
    first_area = max(0.0, first[2] - first[0]) * max(0.0, first[3] - first[1])
    second_area = max(0.0, second[2] - second[0]) * max(0.0, second[3] - second[1])
    union = first_area + second_area - intersection
    return float(intersection / union) if union > 0 else 0.0


def fade_landmarks(previous: list[Landmark]) -> list[Landmark]:
    """A briefly-missed detection re-emits the last pose at decayed
    visibility; two misses in a row fall below drawing thresholds."""
    return [Landmark(lm.x, lm.y, lm.z, lm.visibility * HOLD_DECAY, "held") for lm in previous]


def suppress_teleports(previous: list[Landmark], current: list[Landmark]) -> list[Landmark]:
    """Joints moving far beyond the body's own frame-to-frame motion get the
    previous position at half visibility instead of the outlier."""
    displacements: list[float] = []
    per_joint: dict[int, float] = {}
    for index in MP_FROM_HALPE:
        before, after = previous[index], current[index]
        if before.visibility < 0.3 or after.visibility < 0.3:
            continue
        distance = ((after.x - before.x) ** 2 + (after.y - before.y) ** 2) ** 0.5
        per_joint[index] = distance
        displacements.append(distance)
    if len(displacements) < 6:
        return current
    displacements.sort()
    median = displacements[len(displacements) // 2]
    allowed = max(TELEPORT_FLOOR, median * 3 + 0.02)
    adjusted = list(current)
    for index, distance in per_joint.items():
        if distance > allowed:
            held = previous[index]
            adjusted[index] = Landmark(held.x, held.y, held.z, held.visibility * 0.5, "held")
    return adjusted


class MediaPipeEngine:
    def __init__(self, min_detection_confidence: float = 0.3, min_tracking_confidence: float = 0.3):
        import mediapipe as mp

        self._mp = mp
        self._pose = mp.solutions.pose.Pose(
            static_image_mode=False,
            model_complexity=2,
            enable_segmentation=False,
            min_detection_confidence=min_detection_confidence,
            min_tracking_confidence=min_tracking_confidence,
        )

    def process(self, frame_bgr) -> list[Landmark] | None:
        import cv2

        result = self._pose.process(cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB))
        if not result.pose_landmarks:
            return None
        return [
            Landmark(lm.x, lm.y, getattr(lm, "z", 0.0), getattr(lm, "visibility", 0.0))
            for lm in result.pose_landmarks.landmark
        ]

    def close(self) -> None:
        self._pose.close()


class RTMPoseEngine:
    """YOLOX person detection every ``det_stride`` frames, RTMPose in between
    on the box tracked from the previous frame's keypoints. Detection
    bootstraps tracking (pose-only tracking measured useless on this footage);
    periodic re-detection recovers from drift."""

    def __init__(
        self, det_stride: int = 5, min_score: float = 0.3, mode: str | None = None, hold_frames: int = 2
    ):
        from rtmlib import BodyWithFeet

        with stage("model_acquire"):
            self._models = _get_models(BodyWithFeet, mode or os.getenv("RTMPOSE_MODE", "balanced"))
        self._det = self._models.detector
        self._pose = self._models.pose
        self._det_stride = max(1, det_stride)
        self._min_score = min_score
        self._frame_index = 0
        self._tracked_box: list[float] | None = None
        # Preserve identity through missed poses; clearing the crop must not
        # silently bootstrap a different person on the next detector pass.
        self._identity_box: list[float] | None = None
        self._jersey = None
        self._candidate_box = None
        self._hold_frames = max(0, hold_frames)
        self._last_landmarks: list[Landmark] | None = None
        self._missed_frames = 0

    def process(self, frame_bgr) -> list[Landmark] | None:
        with stage("inference_wait"):
            self._models.lock.acquire()
        try:
            return self._process_frame(frame_bgr)
        finally:
            self._models.lock.release()

    def _process_frame(self, frame_bgr) -> list[Landmark] | None:
        import numpy as np

        height, width = frame_bgr.shape[:2]
        run_detector = self._tracked_box is None or self._frame_index % self._det_stride == 0
        self._frame_index += 1

        boxes = None
        candidate, self._candidate_box = self._candidate_box, None
        reacquiring = False
        if run_detector:
            with stage("person_detection"):
                detected = self._det(frame_bgr)
            if detected is not None and len(detected) > 0:
                if self._identity_box is None:
                    boxes = detected
                else:
                    overlaps = [box_iou(self._identity_box, box) for box in detected]
                    nearest = int(np.argmax(overlaps))
                    if overlaps[nearest] >= MIN_TRACK_IOU:
                        boxes = np.asarray([detected[nearest]])
                    elif (
                        self._missed_frames >= REACQUIRE_AFTER_MISSES
                        and self._jersey is not None and len(detected) == 1
                        and _nearby_after_gap(self._identity_box, detected[0], width)
                    ):
                        boxes = detected
                        reacquiring = True
        if boxes is None:
            if self._tracked_box is None:
                return self._miss()
            boxes = np.asarray([self._tracked_box])

        with stage("pose_inference"):
            keypoints, scores = self._pose(frame_bgr, bboxes=boxes)
        if len(scores) == 0:
            self._tracked_box = None
            return self._miss()

        best = int(np.argmax(np.median(scores, axis=1)))
        points, confidences = keypoints[best], scores[best]
        if float(np.median(confidences)) < self._min_score:
            self._tracked_box = None
            return self._miss()

        jersey = _jersey_color(frame_bgr, points, confidences)
        if reacquiring:
            # Keep the last known rider until two consecutive detections agree.
            if (jersey is None or float(np.median(confidences)) < 0.5
                    or np.max(np.abs(jersey - self._jersey)) > 60):
                return self._miss()
            if candidate is None or box_iou(candidate, boxes[0]) < 0.5:
                self._candidate_box = list(boxes[0])
                return self._miss()
        if jersey is not None:
            self._jersey = jersey

        confident = points[confidences > self._min_score]
        if len(confident) >= 4:
            x0, y0 = confident.min(axis=0)
            x1, y1 = confident.max(axis=0)
            margin_x, margin_y = 0.35 * (x1 - x0), 0.35 * (y1 - y0)
            self._tracked_box = [
                max(0.0, float(x0 - margin_x)),
                max(0.0, float(y0 - margin_y)),
                min(float(width), float(x1 + margin_x)),
                min(float(height), float(y1 + margin_y)),
            ]
            self._identity_box = self._tracked_box

        landmarks = [Landmark(0.0, 0.0) for _ in range(33)]
        for mp_index, halpe_index in MP_FROM_HALPE.items():
            landmarks[mp_index] = Landmark(
                float(points[halpe_index][0]) / width,
                float(points[halpe_index][1]) / height,
                0.0,
                float(confidences[halpe_index]),
            )
        for mp_index, source_index in MP_DERIVED.items():
            source = landmarks[source_index]
            landmarks[mp_index] = Landmark(source.x, source.y, 0.0, 0.0)
        if self._last_landmarks is not None and self._missed_frames == 0:
            landmarks = suppress_teleports(self._last_landmarks, landmarks)
        self._last_landmarks = landmarks
        self._missed_frames = 0
        return landmarks

    def _miss(self) -> list[Landmark] | None:
        self._missed_frames += 1
        if self._last_landmarks is not None and self._missed_frames <= self._hold_frames:
            self._last_landmarks = fade_landmarks(self._last_landmarks)
            return self._last_landmarks
        self._last_landmarks = None
        return None

    def close(self) -> None:
        pass


def create_pose_engine(
    min_detection_confidence: float = 0.3,
    min_tracking_confidence: float = 0.3,
):
    """Factory honoring POSE_ENGINE; per-call confidences apply to MediaPipe,
    RTMPose uses its own score floor."""
    if os.getenv("POSE_ENGINE", "rtmpose").strip().lower() == "rtmpose":
        recovery = os.getenv("RIDERLENS_POSE_RECOVERY", "off").strip().lower()
        if recovery in ("failure", "low"):
            from .pose_recovery import RecoveryEngine

            return RecoveryEngine(recovery)
        return RTMPoseEngine()
    return MediaPipeEngine(min_detection_confidence, min_tracking_confidence)
