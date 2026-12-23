"""Selected preprocessing must retain frame identity and original timestamps."""
import json
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from fastapi import HTTPException

from app import main


@pytest.fixture
def enabled(monkeypatch):
    monkeypatch.setenv("RIDERLENS_WINDOW_NORMALIZATION", "1")


def test_disabled_does_no_probe(monkeypatch, tmp_path):
    monkeypatch.delenv("RIDERLENS_WINDOW_NORMALIZATION", raising=False)
    monkeypatch.setattr(main.subprocess, "run", lambda *a, **k: pytest.fail("unexpected subprocess"))
    assert main._prepare_capture_window(tmp_path / "video.mp4", str(tmp_path), 1, 2) is None


def fake_probe(monkeypatch, tmp_path, fields=None, duration=2, error=None):
    stream = {"avg_frame_rate": "30/1", "r_frame_rate": "30/1", "start_time": "0",
              "duration": "10", "width": 320, "height": 180}
    stream.update(fields or {})
    commands = []

    def run(command, **kwargs):
        commands.append(command)
        if command[0] == "ffprobe":
            return SimpleNamespace(stdout=json.dumps({"streams": [stream]}))
        (tmp_path / "selected-window.mp4").write_bytes(b"export")
        if error:
            raise error
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(main.shutil, "which", lambda name: name)
    monkeypatch.setattr(main.subprocess, "run", run)
    monkeypatch.setattr(main, "video_duration_seconds", lambda _: duration)
    return commands


@pytest.mark.parametrize("fields", [
    {"avg_frame_rate": "299/10"}, {"start_time": None}, {"start_time": "nan"},
    {"start_time": "1"}, {"duration": "N/A"}, {"duration": "nan"},
    {"avg_frame_rate": "0/0"}, {"r_frame_rate": "0/0"},
])
def test_ambiguous_source_falls_back(enabled, monkeypatch, tmp_path, fields):
    commands = fake_probe(monkeypatch, tmp_path, fields)
    assert main._prepare_capture_window(tmp_path / "source.mp4", str(tmp_path), 3, 4) is None
    assert len(commands) == 1


@pytest.mark.parametrize("duration", [0, float("nan"), 0.2])
def test_incomplete_export_is_removed(enabled, monkeypatch, tmp_path, duration):
    fake_probe(monkeypatch, tmp_path, duration=duration)
    assert main._prepare_capture_window(tmp_path / "source.mp4", str(tmp_path), 3, 4) is None
    assert not (tmp_path / "selected-window.mp4").exists()


def test_undecodable_export_falls_back(enabled, monkeypatch, tmp_path):
    fake_probe(monkeypatch, tmp_path)

    def invalid(_):
        raise HTTPException(422, "Cannot open video")

    monkeypatch.setattr(main, "video_duration_seconds", invalid)
    assert main._prepare_capture_window(tmp_path / "source.mp4", str(tmp_path), 3, 4) is None
    assert not (tmp_path / "selected-window.mp4").exists()


def test_failed_export_falls_back(enabled, monkeypatch, tmp_path):
    fake_probe(monkeypatch, tmp_path, error=subprocess.TimeoutExpired("ffmpeg", 240))
    assert main._prepare_capture_window(tmp_path / "source.mp4", str(tmp_path), 3, 4) is None
    assert not (tmp_path / "selected-window.mp4").exists()


def test_queue_translates_local_bounds_without_changing_admitted_source(monkeypatch, tmp_path):
    source = tmp_path / "admitted.mp4"
    source.write_bytes(b"immutable original")
    parameters = {"start_seconds": 4.4, "end_seconds": 5.4, "rotate_degrees": 90,
                  "events_json": '[{"type":"takeoff","t":4.6}]'}
    job = SimpleNamespace(upload_path=str(source), request_id="analysis-window-test", parameters=parameters.copy())
    monkeypatch.setattr(main, "CAPTURE_DIR", tmp_path)
    monkeypatch.setattr(main, "_load_capture_result", lambda _: None)
    monkeypatch.setattr(main, "_prepare_capture_window", lambda *a, **kw: (tmp_path / "selected.mp4", 3.9, 4.4, 5.4))
    monkeypatch.setattr(main, "_normalize_upload", lambda *a: pytest.fail("must not normalize twice"))
    calls = []
    monkeypatch.setattr(main, "_process_capture_source", lambda *a, **kw: calls.append((a, kw)))
    main._run_capture_job(job)
    args, kwargs = calls[0]
    assert args[1:3] == pytest.approx((0.5, 1.5))
    assert args[3:] == (parameters["events_json"], 0, job.request_id)
    assert kwargs == {"time_offset": 3.9}
    assert source.read_bytes() == b"immutable original" and job.parameters == parameters


MEDIA_TOOLS = shutil.which("ffmpeg") and shutil.which("ffprobe")


def make_clip(path, rate="30", duration=4):
    # Every frame has a distinctive brightness. A one-frame seek error is much
    # larger than compression error, including at fractional frame rates.
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i",
        f"nullsrc=size=320x180:rate={rate}:duration={duration},geq=lum='16+mod(N*37,220)':cb=128:cr=128",
        "-f", "lavfi", "-i", f"sine=frequency=440:duration={duration}",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path),
    ], check=True, capture_output=True, timeout=30)


def sample(path, start, end):
    capture = cv2.VideoCapture(str(path))
    try:
        fps = capture.get(cv2.CAP_PROP_FPS)
        capture.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
        return [(t, float(np.mean(frame))) for t, frame in main.sample_window_frames(capture, start, end, fps, min(fps, 60))]
    finally:
        capture.release()


@pytest.mark.skipif(not MEDIA_TOOLS, reason="ffmpeg/ffprobe required")
@pytest.mark.parametrize("rate", ["24", "30", "30000/1001", "60000/1001", "120"])
@pytest.mark.parametrize("bounds", [(1.137, 2.321), (3.413, 3.99)])
def test_selected_frames_keep_original_clock(enabled, tmp_path, rate, bounds):
    source = tmp_path / "source.mp4"
    make_clip(source, rate)
    original = source.read_bytes()
    prepared = main._prepare_capture_window(source, str(tmp_path), *bounds)
    assert prepared is not None
    selected, offset, start, end = prepared
    # Compare against the existing full normalization, including the source's
    # fractional clock and a selection that is not on a frame boundary.
    baseline = tmp_path / "baseline.mp4"
    baseline.write_bytes(original)
    main._normalize_upload(baseline)
    before = sample(baseline, start, end)
    after = sample(selected, start - offset, end - offset)
    assert len(before) == len(after) > 0
    assert [t for t, _ in before] == pytest.approx([t + offset for t, _ in after], abs=1e-6)
    assert [v for _, v in before] == pytest.approx([v for _, v in after], abs=3)
    assert source.read_bytes() == original
    streams = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "json", str(selected),
    ]))["streams"]
    assert any(stream["codec_type"] == "audio" for stream in streams)


@pytest.mark.skipif(not MEDIA_TOOLS, reason="ffmpeg/ffprobe required")
def test_payload_restores_original_times_and_events(enabled, monkeypatch, tmp_path):
    source = tmp_path / "source.mp4"
    make_clip(source)
    selected, offset, start, end = main._prepare_capture_window(source, str(tmp_path), 1.137, 2.321)
    # Real decoding/encoding/measurement; replace only model inference.
    monkeypatch.setattr(main, "create_pose_engine", lambda **kw: SimpleNamespace(process=lambda frame: None, close=lambda: None))
    events = [{"name": "takeoff", "time_seconds": 1.3}, {"name": "landing", "time_seconds": 2.1}]
    payload = main._process_capture_source(str(selected), start-offset, end-offset, json.dumps(events), 0, None, time_offset=offset)
    assert payload["window"] == {"start": 1.14, "end": 2.32}
    assert payload["events"] == events
    assert payload["flight"]["airtimeSeconds"] == pytest.approx(0.8)
    assert payload["flight"]["takeoffTime"] == 1.3
    assert payload["flight"]["landingTime"] == 2.1
    assert payload["series"][0]["t"] == 1.137
    assert payload["filmstrip"][0]["t"] == 1.14
    assert len(payload["filmstrip"]) == len(payload["series"]) == 36
    assert all(start - 0.001 <= frame["t"] < end for frame in payload["series"])


@pytest.mark.skipif(not MEDIA_TOOLS, reason="ffmpeg/ffprobe required")
@pytest.mark.parametrize("metadata_rotation,manual_rotation", [(0, 90), (90, 90), (90, 180), (0, 0)])
def test_orientation_matches_full_normalization(enabled, tmp_path, metadata_rotation, manual_rotation):
    from test_normalize import display_rotation

    original = tmp_path / "original.mp4"
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i",
        "testsrc2=size=320x180:rate=30:duration=3", "-c:v", "libx264", str(original),
    ], check=True, capture_output=True, timeout=30)
    source = tmp_path / "source.mp4"
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-display_rotation", str(metadata_rotation),
        "-i", str(original), "-c", "copy", str(source),
    ], check=True, capture_output=True, timeout=30)
    selected, offset, start, end = main._prepare_capture_window(source, str(tmp_path), 1, 2, manual_rotation)
    main._normalize_upload(source)
    baseline = main._rotated_source(str(source), manual_rotation) if manual_rotation else str(source)

    def frame_at(path, seconds):
        capture = cv2.VideoCapture(str(path))
        try:
            capture.set(cv2.CAP_PROP_POS_MSEC, seconds * 1000)
            ok, frame = capture.read()
            assert ok
            return frame
        finally:
            capture.release()

    before, after = frame_at(baseline, start), frame_at(selected, start - offset)
    assert before.shape == after.shape
    assert np.abs(before.astype(float) - after.astype(float)).mean() < 5
    assert display_rotation(selected) is None
