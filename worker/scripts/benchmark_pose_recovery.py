"""One shared tracking pass, independent timed retries. Run locally on complete clips."""
import argparse
import json
from pathlib import Path
import sys
from time import perf_counter

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.pose_engine import RTMPoseEngine
from app.pose_recovery import RecoveryEngine, complete, observed, SIDES

JOINTS = (11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28)


def pack(pose):
    if not pose:
        return {}
    return {i: [p.x, p.y, p.visibility, p.source] for i in JOINTS if (p := pose[i])}


def metrics(poses, baseline, w, h):
    valid = [complete(p) for p in poses]
    hits = np.flatnonzero(valid)
    gaps = np.diff(hits) - 1
    # Proxy for jitter: distance from the midpoint of adjacent observations,
    # normalized to a 960px long edge. Compare only common direct triples.
    errors = []
    for i in range(1, len(poses)-1):
        for joint in SIDES[0] + SIDES[1]:
            if not all(p and observed(p[joint]) for p in baseline[i-1:i+2]):
                continue
            a, b, c = [p[joint] for p in poses[i-1:i+2]]
            errors.append(np.hypot((b.x-(a.x+c.x)/2)*w, (b.y-(a.y+c.y)/2)*h) * 960/max(w, h))
    return dict(complete=sum(valid), gaps=int(sum(gaps > 0)),
                missing_inside=int(sum(gaps)), longest=int(max(gaps, default=0)),
                residual_sum=float(sum(errors)), triples=len(errors),
                drawn=sum(bool(p) and any(p[i].visibility >= .5 for i in JOINTS) for p in poses))


def run(path, scale, output):
    cap = cv2.VideoCapture(str(path))
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not cap.isOpened() or fps <= 0:
        raise ValueError(f"Cannot read {path}")
    base = RTMPoseEngine()
    retries = [RecoveryEngine(mode) for mode in ("failure", "low", "low")]
    poses = [[], [], [], []]
    elapsed = [0.] * 4
    prev = None
    pending = []
    stamps = []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if scale != 1:
            frame = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        h, w = frame.shape[:2]
        n = len(stamps)
        stamps.append(cap.get(cv2.CAP_PROP_POS_MSEC))
        start = perf_counter()
        first = base.process(frame)
        elapsed[0] += perf_counter() - start
        poses[0].append(first)
        for k, engine in enumerate(retries[:2], 1):
            start = perf_counter()
            result = engine.refine(frame, first, engine.recovery_mode)
            elapsed[k] += perf_counter() - start
            poses[k].append(result)
        # D = C plus short gaps bounded on both sides by direct first-pass
        # observations. Never propagate retry results to adjacent frames.
        start = perf_counter()
        poses[3].append(poses[2][-1])
        if complete(first):
            if prev is not None:
                for j, image in pending:
                    poses[3][j] = retries[2].bounded_retry(
                        image, poses[2][j], poses[0][prev], first, (j - prev) / (n - prev))
            prev, pending = n, []
        elif prev is not None:
            if n - prev > 3 or not first or all(first[i].source == "held" for i in JOINTS):
                prev, pending = None, []
            elif not complete(poses[2][-1]):
                pending.append((n, frame))
        elapsed[3] += perf_counter() - start
    cap.release()
    if not stamps:
        raise ValueError(f"Empty video {path}")
    costs = [elapsed[0], elapsed[0]+elapsed[1], elapsed[0]+elapsed[2], elapsed[0]+sum(elapsed[2:])]
    attempts = [0] + [e.attempts for e in retries]
    attempts[3] += attempts[2]
    stats = []
    for k, track in enumerate(poses):
        summary = metrics(track, poses[0], w, h)
        summary.update(ms=1000 * costs[k] / len(stamps), attempts=attempts[k],
                       changed=[j for j, p in enumerate(track) if p is not poses[0][j]])
        stats.append(summary)
    report = dict(file=path.name, scale=scale, fps=fps, w=w, h=h, stamps=stamps, stats=stats,
                  tracks=[[pack(p) for p in track] for track in poses])
    output.write_text(json.dumps(report, separators=(",", ":"), allow_nan=False))
    print(path, scale, len(stamps), stats, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clips", nargs="+", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--half", action="store_true", help="Repeat at half resolution as a stress test")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    for scale in ([1, 0.5] if args.half else [1]):
        for i, path in enumerate(args.clips):
            run(path, scale, args.out / f"clip-{i}-{scale}.json")
