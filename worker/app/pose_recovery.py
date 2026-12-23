"""Experimental, output-only RTMPose retries. The first pass owns identity and tracking."""
from __future__ import annotations

from math import hypot

import numpy as np

from .performance import stage
from .pose_engine import Landmark, MP_FROM_HALPE, RTMPoseEngine

SIDES = ((11, 23, 25, 27), (12, 24, 26, 28))


def observed(point, floor=0.5):
    return (point.source == "detected" and point.visibility >= floor
            and 0 <= point.x <= 1 and 0 <= point.y <= 1)


def best_side(pose):
    def rank(side):
        return (sum(observed(pose[i]) for i in side),
                sum(pose[i].visibility for i in side if observed(pose[i], 0)))
    return max(SIDES, key=rank)


def complete(pose):
    return bool(pose) and any(all(observed(pose[i]) for i in side) for side in SIDES)


def pixels(point, w, h):
    return np.array([point.x * w, point.y * h])


def crop(points, w, h):
    lo = np.min(points, axis=0)
    hi = np.max(points, axis=0)
    span = float(max(hi - lo))
    if span < 16:
        return None
    return np.array([np.maximum(lo - 0.35 * span, 0),
                     np.minimum(hi + 0.35 * span, [w, h])]).reshape(4)


class RecoveryEngine(RTMPoseEngine):
    def __init__(self, mode):
        super().__init__()
        self.recovery_mode = mode
        self.attempts = 0

    def _process_frame(self, frame):
        original = super()._process_frame(frame)
        return self.refine(frame, original, self.recovery_mode)

    def refine(self, frame, pose, mode):
        """B retries incomplete sides. C also revisits weak observations."""
        if not pose:
            return pose
        side = best_side(pose)
        if any(pose[i].source != "detected" for i in side):
            return pose
        floor = 0.6 if mode == "low" else 0.5
        if all(observed(pose[i], floor) for i in side):
            return pose
        h, w = frame.shape[:2]
        strong = sum(observed(pose[i]) for i in side)
        if strong < 3 and (mode != "low" or strong < 2
                           or sum(observed(pose[i], 0.35) for i in side) < 3):
            return pose
        # A crop around the three strongest joints can cut off the foot.
        # Use the extent of both sides for framing only.
        anchors = [pixels(pose[i], w, h) for chain in SIDES for i in chain if observed(pose[i], 0.35)]
        return self._retry(frame, pose, side, anchors, floor)

    def bounded_retry(self, frame, pose, before, after, fraction):
        """Offline D. Two direct observations guide the crop, never supply new joints."""
        if not pose or complete(pose) or not before or not after or not 0 < fraction < 1:
            return pose
        h, w = frame.shape[:2]
        for side in SIDES:
            if (not all(observed(p[i]) for p in (before, after) for i in side)
                    or any(pose[i].source != "detected" for i in side)
                    or sum(observed(pose[i]) for i in side) < 2):
                continue
            left, right = [np.array([pixels(p[i], w, h) for i in side]) for p in (before, after)]
            span = max(np.ptp(left, axis=0))
            if np.linalg.norm(right - left, axis=1).max() > span:
                continue
            predicted = left + fraction * (right - left)
            return self._retry(frame, pose, side, predicted, 0.5, bounded=True)
        return pose

    def _retry(self, frame, pose, side, anchors, floor, bounded=False):
        h, w = frame.shape[:2]
        box = crop(anchors, w, h)
        if box is None:
            return pose
        self.attempts += 1
        with self._models.lock, stage("pose_recovery"):
            points, scores = self._pose(frame, bboxes=[box])
        if len(scores) != 1 or not np.isfinite(scores).all() or np.median(scores[0]) < self._min_score:
            return pose
        # Reject the entire crop if it disagrees with a visible anchor. Keep
        # high-confidence points exactly as measured in the original frame.
        tolerance = max(4.0, 0.12 * max(np.ptp(anchors, axis=0)))
        result = list(pose)
        changed = False
        for j, i in enumerate(side):
            k = MP_FROM_HALPE[i]
            x, y = points[0, k]
            score = float(scores[0, k])
            if not (0 <= x < w and 0 <= y < h and score >= 0.5):
                return pose
            if bounded and hypot(x - anchors[j][0], y - anchors[j][1]) > tolerance:
                return pose
            old = pose[i]
            distance = hypot(x - old.x * w, y - old.y * h)
            if observed(old, 0.35) and distance > tolerance:
                return pose
            # The worker's normal 0.5 drawing floor is sufficient when two
            # estimates agree on a missing point. Demand a larger gain to
            # move an already drawable point, or when the first pass is lost.
            agrees = observed(old, 0.35) and distance <= tolerance * 0.5
            required = 0.5 if agrees and old.visibility < 0.5 else max(0.55, old.visibility + 0.08)
            if old.visibility < floor and score >= required:
                result[i] = Landmark(float(x / w), float(y / h), visibility=score)
                changed = True
        return result if changed and all(observed(result[i]) for i in side) else pose
