import asyncio
import time

import pytest
from fastapi.testclient import TestClient

from app import main
from app.capture_jobs import CaptureJobQueue
from app.motion_jobs import MotionJobs
from app.serve import WorkerServer


@pytest.fixture
def server(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "CAPTURE_QUEUE", CaptureJobQueue(tmp_path, lambda job: None))
    monkeypatch.setattr(main, "MOTION_JOBS", MotionJobs())
    worker = WorkerServer(300)
    worker.last_request -= 301
    return worker


def should_stop(server):
    return asyncio.run(server.on_tick(10))


def test_health_does_not_keep_machine_running(server):
    client = TestClient(server.handle)
    assert client.get("/health").json()["captureJobsEnabled"]
    assert should_stop(server)
    client.get("/s/invalid")
    assert not should_stop(server)
    server.last_request -= 301
    assert should_stop(server)


def test_active_http_and_capture_slot_block_shutdown(server):
    server.server_state.tasks.add(object())
    assert not should_stop(server)
    server.server_state.tasks.clear()
    with main.CAPTURE_JOB_LOCK:
        assert not should_stop(server)
    assert should_stop(server)


def test_capture_survives_disconnect_then_gets_full_idle_period(server):
    queue = main.CAPTURE_QUEUE
    source = queue.upload_dir / "video.mp4"
    source.write_bytes(b"fixture")
    queue.submit("capture-idle-01", source, {})

    def age_job():
        with queue._connection() as db:
            db.execute("UPDATE capture_jobs SET updated_at=?", (time.time() - 301,))

    age_job()
    assert not should_stop(server)
    job = queue._claim()
    age_job()
    assert not should_stop(server)
    queue._finish(job)
    assert not should_stop(server)
    age_job()
    assert should_stop(server)
    assert queue.get(job.request_id).status == "ready"


def test_motion_has_its_own_idle_period(server):
    job = {"status": "queued", "updated": time.monotonic() - 301}
    main.MOTION_JOBS.jobs["share"] = job
    assert not should_stop(server)
    job["status"] = "processing"
    assert not should_stop(server)
    job.update(status="ready", updated=time.monotonic())
    assert not should_stop(server)
    job["updated"] -= 301
    assert should_stop(server)


def test_request_during_queue_read_resets_timer(server, monkeypatch):
    def check(seconds):
        server.last_request = time.monotonic()
        return False
    monkeypatch.setattr(main.CAPTURE_QUEUE, "has_recent_work", check)
    assert not should_stop(server)


def test_unreadable_queue_does_not_stop_machine(server, monkeypatch):
    def check(seconds):
        raise OSError("disk unavailable")
    monkeypatch.setattr(main.CAPTURE_QUEUE, "has_recent_work", check)
    assert not should_stop(server)


def test_disabled_and_external_shutdown(server):
    server.idle_seconds = 0
    assert not should_stop(server)
    server.should_exit = True
    assert should_stop(server)
