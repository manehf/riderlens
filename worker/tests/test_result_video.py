"""Large 60 fps captures must fit the mobile result without dropping frames."""

import json
import shutil
import subprocess

import pytest

import app.main as main


@pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="Requires FFmpeg")
def test_large_result_clips_keep_timing_and_source_audio(tmp_path):
    source = tmp_path / "source.mp4"
    subprocess.run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
        "testsrc2=size=640x360:rate=60:duration=1.5,noise=alls=24:allf=t+u",
        "-f", "lavfi", "-i", "sine=duration=1.5", "-c:v", "libx264",
        "-preset", "ultrafast", "-crf", "12", "-c:a", "aac", str(source),
    ], check=True)
    assert source.stat().st_size > 3_000_000
    clean = main.crop_clip(str(source), 0.25, 1.25)
    frames = main.cv2.VideoCapture(str(source))
    overlay = main.OverlayClipWriter(60)
    try:
        for _ in range(60):
            ok, frame = frames.read()
            assert ok
            main.draw_watermark(frame)
            overlay.add(frame)
        skeleton = overlay.finalize()
    finally:
        frames.release()
        overlay.close()

    for name, data in [("clean", clean), ("skeleton", skeleton)]:
        assert data and len(data) < 1_600_000
        path = tmp_path / f"{name}.mp4"
        path.write_bytes(data)
        streams = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path),
        ]))["streams"]
        video = next(s for s in streams if s["codec_type"] == "video")
        assert (video["width"], video["height"]) == (640, 360)
        assert video["avg_frame_rate"] == "60/1"
        assert int(video["nb_frames"]) == 60
        assert any(s["codec_type"] == "audio" for s in streams) == (name == "clean")
