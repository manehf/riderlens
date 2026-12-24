"""Single-process Fly entry point. Exit cleanly once HTTP and both queues are idle."""

import asyncio
import logging
import os
import time

import uvicorn

from . import main


class WorkerServer(uvicorn.Server):
    def __init__(self, idle_seconds: int):
        super().__init__(uvicorn.Config(
            self.handle, host="0.0.0.0", port=8080, interface="asgi3", lifespan="on",
        ))
        self.idle_seconds = idle_seconds
        self.last_request = time.monotonic()

    async def handle(self, scope, receive, send):
        try:
            await main.app(scope, receive, send)
        finally:
            # Fly probes /health every minute, and stray bot 404 probes or
            # /app/version checks shouldn't prevent scale-to-zero shutdown.
            if scope["type"] == "http":
                path = scope.get("path", "")
                if path.startswith(("/capture", "/coach", "/share", "/s/", "/analytics", "/dev", "/analysis", "/jobs")):
                    self.last_request = time.monotonic()

    def http_idle(self) -> bool:
        return (not self.server_state.tasks
                and time.monotonic() - self.last_request >= self.idle_seconds)

    async def on_tick(self, counter: int) -> bool:
        if await super().on_tick(counter):
            return True
        if self.idle_seconds <= 0 or counter % 10 or not self.http_idle():
            return False
        try:
            queue = main.CAPTURE_QUEUE
            if queue and await asyncio.to_thread(queue.has_recent_work, self.idle_seconds):
                return False
            if main.MOTION_JOBS.has_recent_work(self.idle_seconds):
                return False
        except Exception:
            logging.getLogger("uvicorn.error").exception("Could not check worker activity")
            self.last_request = time.monotonic()
            return False
        # A request may have started or finished during the SQLite read.
        # Return directly into Uvicorn's normal listener close and shutdown.
        if not self.http_idle() or main.CAPTURE_JOB_LOCK.locked():
            return False
        logging.getLogger("uvicorn.error").info("Worker idle for %ss, stopping", self.idle_seconds)
        return True


if __name__ == "__main__":
    server = WorkerServer(int(os.getenv("RIDERLENS_IDLE_SECONDS", "0")))
    server.run()
    if not server.started:
        raise SystemExit(3)
