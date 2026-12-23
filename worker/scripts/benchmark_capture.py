"""Bounded LOCAL capture benchmark, with a fresh process per configuration.

Run from worker: .venv/bin/python scripts/benchmark_capture.py --output ../tmp/capture-benchmark.json
Uses the repository's short video by default. No production requests, telemetry,
or persistent capture writes. Model weights must already be cached locally.
Timings are inclusive; nested stages must not be added together.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import resource
import subprocess
import sys
import tempfile
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
VARIANTS = {"baseline": ("0", "0"), "reuse": ("1", "0"), "selected": ("1", "1")}


def run_variant(args):
    # Set before app.main loads .env. Benchmarking must not send telemetry.
    os.environ.update(SENTRY_DSN="", ANTHROPIC_API_KEY="", POSE_ENGINE="rtmpose")
    reuse, selected = VARIANTS[args.variant]
    os.environ.update(RIDERLENS_REUSE_POSE_MODELS=reuse, RIDERLENS_WINDOW_NORMALIZATION=selected)
    sys.path.insert(0, str(ROOT / "worker"))
    from app import main
    from app.performance import capture_profile

    measurements = []
    with tempfile.TemporaryDirectory(prefix="riderlens-benchmark-") as directory:
        main.CAPTURE_DIR = Path(directory)
        main.CAPTURE_RESULT_DIR = Path(directory) / "results"
        for index in range(args.runs):
            job = SimpleNamespace(
                upload_path=str(args.clip.resolve()),
                request_id=f"analysis-benchmark-{index:08d}",
                parameters={"start_seconds": args.start, "end_seconds": args.end,
                            "rotate_degrees": args.rotation, "events_json": None},
            )
            with capture_profile() as profile:
                main._run_capture_job(job)
            payload = json.loads(main._load_capture_result(job.request_id))
            assert payload["skeletonClip"] and payload["clip"]
            assert len(payload["series"]) == len(payload["filmstrip"]) > 0
            assert payload["window"] == {"start": round(args.start, 2), "end": round(args.end, 2)}
            measurements.append({
                "run": index + 1, "cold": index == 0,
                "seconds": profile["total"]["seconds"], "stages": profile,
                "frames": len(payload["series"]), "window": payload["window"],
                "series_sha256": hashlib.sha256(json.dumps(payload["series"], sort_keys=True).encode()).hexdigest(),
                "filmstrip_sha256": hashlib.sha256(json.dumps(payload["filmstrip"], sort_keys=True).encode()).hexdigest(),
                "selected_path_used": "normalize_selected_encode" in profile and "normalize_full_source" not in profile,
            })
    # ru_maxrss is bytes on macOS, KiB on Linux; this is process high water, not end-of-job RSS.
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 * 1024 if sys.platform == "darwin" else 1024)
    return {"variant": args.variant, "peak_process_rss_mib": peak, "measurements": measurements}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clip", type=Path, default=ROOT / "clips/regular_jump/fail/jump_fail.mp4")
    parser.add_argument("--start", type=float, default=4.4)
    parser.add_argument("--end", type=float, default=5.4)
    parser.add_argument("--rotation", type=int, choices=[0, 90, 180, 270], default=0)
    parser.add_argument("--runs", type=int, choices=range(2, 6), default=3)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--variant", choices=VARIANTS, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not args.clip.is_file() or not 0 <= args.start < args.end or args.end - args.start > 8:
        parser.error("Choose an existing local clip and a window of at most eight seconds")
    if args.variant:
        result = run_variant(args)
    else:
        result = {"platform": platform.platform(), "cpu": platform.processor(), "logical_cpus": os.cpu_count(),
                  "window_seconds": args.end - args.start, "input_sha256": hashlib.sha256(args.clip.read_bytes()).hexdigest(),
                  "scope": "Local queued processing only; excludes upload, queue wait and response download",
                  "variants": []}
        with tempfile.TemporaryDirectory(prefix="riderlens-benchmark-results-") as directory:
            for variant in VARIANTS:
                path = Path(directory) / f"{variant}.json"
                subprocess.run([
                    sys.executable, __file__, "--clip", str(args.clip.resolve()), "--start", str(args.start),
                    "--end", str(args.end), "--rotation", str(args.rotation), "--runs", str(args.runs),
                    "--variant", variant, "--output", str(path),
                ], check=True, timeout=1800)
                result["variants"].append(json.loads(path.read_text()))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(f"Saved local benchmark: {args.output}", flush=True)


if __name__ == "__main__":
    main()
