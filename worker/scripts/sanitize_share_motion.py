"""Remove implementation metadata from existing public motion objects.

Run on the worker (or in its configured environment):
  python scripts/sanitize_share_motion.py          # read-only report
  python scripts/sanitize_share_motion.py --apply  # sanitize matching objects

Measurements, timestamps, confidence and methodology remain byte-equivalent as
JSON values. Never prints video data, storage credentials, or the removed values.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def sanitize_shares(bucket, public_data, share_pattern, apply=False):
    counts = {"sharesScanned": 0, "analysesFound": 0, "needsUpdate": 0, "updated": 0}
    offset = 0
    while True:
        folders = bucket.list("", {"limit": 100, "offset": offset, "sortBy": {"column": "name", "order": "asc"}})
        for folder in folders:
            share_id = folder.get("name", "")
            if not share_pattern.fullmatch(share_id):
                continue
            counts["sharesScanned"] += 1
            objects = bucket.list(share_id, {"limit": 100, "search": "motion-v1.json"})
            if not any(item.get("name") == "motion-v1.json" for item in objects):
                continue
            counts["analysesFound"] += 1
            path = f"{share_id}/motion-v1.json"
            original = json.loads(bucket.download(path))
            if not isinstance(original, dict) or original.get("schemaVersion") != 1 or not isinstance(original.get("frames"), list):
                raise ValueError("Unexpected motion schema; no changes made to that object.")
            sanitized = public_data(original)
            if sanitized == original:
                continue
            counts["needsUpdate"] += 1
            if apply:
                bucket.upload(path, json.dumps(sanitized, allow_nan=False, separators=(",", ":")).encode(), {
                    "content-type": "application/json", "upsert": "true", "cache-control": "60",
                })
                if json.loads(bucket.download(path)) != sanitized:
                    raise RuntimeError("Stored motion data did not match the sanitized result.")
                counts["updated"] += 1
        if len(folders) < 100:
            return counts
        offset += len(folders)


if __name__ == "__main__":
    from app.main import SHARE_ID_PATTERN, _share_storage
    from app.motion import public_motion_data

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    print(json.dumps(sanitize_shares(_share_storage(), public_motion_data, SHARE_ID_PATTERN, args.apply)))
