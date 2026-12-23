"""Small bounded on-demand queue. Results live in share storage, not RAM.

Restarted work is explicitly retryable: a missing in-memory job and no stored
result means `available`. One production machine shares its CPU lock with capture.
"""
from __future__ import annotations

import logging
import threading
import time


class MotionJobs:
    def __init__(self, capacity=2):
        self.capacity = capacity
        self.lock = threading.Lock()
        self.jobs = {}

    def has_recent_work(self, seconds: int) -> bool:
        with self.lock:
            cutoff = time.monotonic() - seconds
            return any(job["status"] in ("queued", "processing") or job["updated"] > cutoff
                       for job in self.jobs.values())

    def status(self, key):
        with self.lock:
            job = self.jobs.get(key)
            if job and time.monotonic() - job["updated"] < 600:
                return {k: v for k, v in job.items() if k != "updated"}
            return None

    def start(self, key, work):
        with self.lock:
            now = time.monotonic()
            self.jobs = {k: v for k, v in self.jobs.items() if now - v["updated"] < 600}
            current = self.jobs.get(key)
            if current and (current["status"] in ("queued", "processing", "ready") or now - current["updated"] < 30):
                return {k: v for k, v in current.items() if k != "updated"}
            if sum(j["status"] in ("queued", "processing") for j in self.jobs.values()) >= self.capacity:
                return {"status": "busy", "message": "The analysis server is busy. Please try again shortly."}
            if len(self.jobs) >= 128:
                # Keep active jobs; evict the oldest completed status only.
                completed = [k for k, v in self.jobs.items() if v["status"] not in ("queued", "processing")]
                if completed:
                    del self.jobs[completed[0]]
            self.jobs[key] = {"status": "queued", "progress": 0, "updated": now}
        thread = threading.Thread(target=self._run, args=(key, work), daemon=True, name="share-motion")
        try:
            thread.start()
        except Exception:
            self._update(key, status="failed", message="Could not start analysis. Please retry.")
            raise
        return self.status(key)

    def _update(self, key, **values):
        with self.lock:
            self.jobs[key].update(values, updated=time.monotonic())

    def _run(self, key, work):
        try:
            work(lambda value: self._update(key, status="processing", progress=value))
            self._update(key, status="ready", progress=100)
        except ValueError as error:
            self._update(key, status="failed", message=str(error))
        except Exception:
            logging.getLogger("uvicorn.error").exception("share motion failed share_id=%s", key)
            self._update(key, status="failed", message="Technical analysis failed. Please try again shortly.")
