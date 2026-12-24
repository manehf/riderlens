#!/usr/bin/env python3
"""Offline benchmark runner for RiderLens AI Jump Coach (Gemini MP4 @ 10 FPS).

Usage:
    GEMINI_API_KEY=... python worker/scripts/eval_jump_coach.py --csv labels.csv

CSV columns:
    clip_path,expected_type,notes

Evaluation gate (docs/ai-pose-and-product-direction-2026-12.md):
    - 0 severe errors (crash predicted as clean jump, or clean jump predicted as crash)
    - >= 85% acceptable accuracy (exact match or honest abstention on lateral tricks)
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.jump_coach import analyze_jump_video

LATERAL_TRICKS = {"whip", "scrub", "tabletop"}
CLEAN_JUMPS = {"straight_jump", "absorption", "drop", "bunnyhop", "whip", "scrub", "tabletop", "style_or_off_plane"}


def is_severe_error(expected: str, predicted: str) -> bool:
    if expected == "crash" and predicted in CLEAN_JUMPS:
        return True
    if expected in CLEAN_JUMPS and predicted == "crash":
        return True
    return False


def is_acceptable(expected: str, predicted: str) -> bool:
    if predicted == expected:
        return True
    # Honest abstention on ambiguous lateral tricks counts as acceptable.
    if expected in LATERAL_TRICKS and predicted in {"style_or_off_plane", "unclear"}:
        return True
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate AI Jump Coach against labeled MTB clips.")
    parser.add_argument("--csv", required=True, type=Path, help="Path to CSV with clip_path,expected_type[,notes]")
    parser.add_argument("--model", default=None, help="Optional Gemini model override")
    parser.add_argument("--out", default=None, type=Path, help="Optional JSON output report path")
    args = parser.parse_args()

    rows = list(csv.DictReader(args.csv.open(encoding="utf-8")))
    if not rows:
        print("No rows found in CSV.", file=sys.stderr)
        return 1

    results = []
    acceptable_count = 0
    severe_errors = 0

    for row in rows:
        clip_path = Path(row["clip_path"]).expanduser()
        expected = row["expected_type"].strip()
        review = analyze_jump_video(clip_path, model=args.model)
        severe = is_severe_error(expected, review.jumpType)
        ok = is_acceptable(expected, review.jumpType)
        acceptable_count += int(ok)
        severe_errors += int(severe)

        status = "SEVERE" if severe else ("OK" if ok else "MISS")
        print(f"[{status:6}] {clip_path.name}: expected={expected} predicted={review.jumpType} ({review.confidence})")
        results.append(
            {
                "clip": str(clip_path),
                "expected": expected,
                "predicted": review.jumpType,
                "confidence": review.confidence,
                "cameraAngle": review.cameraAngle,
                "slowMotionSuspected": review.slowMotionSuspected,
                "severe": severe,
                "acceptable": ok,
                "summary": review.summary,
                "nextFocus": review.nextFocus,
                "caveat": review.caveat,
            }
        )

    accuracy = acceptable_count / len(rows)
    passed = severe_errors == 0 and accuracy >= 0.85
    print(f"\nSummary: {acceptable_count}/{len(rows)} acceptable ({accuracy * 100:.1f}%), severe_errors={severe_errors} -> {'PASS' if passed else 'FAIL'}")

    if args.out:
        args.out.write_text(json.dumps({"accuracy": accuracy, "severe_errors": severe_errors, "passed": passed, "results": results}, indent=2), encoding="utf-8")
    return 0 if passed else 2


if __name__ == "__main__":
    raise SystemExit(main())
