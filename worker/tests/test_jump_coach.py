"""Unit tests for AI Jump Coach and longitudinal evolution endpoints."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import jump_coach, main

client = TestClient(main.app)


@pytest.fixture(autouse=True)
def reset_security(monkeypatch):
    monkeypatch.delenv("RIDERLENS_CLIENT_KEY", raising=False)
    main.RATE_BUCKETS.clear()


def test_coach_jump_returns_503_when_gemini_not_configured(monkeypatch, tmp_path):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setattr(
        jump_coach,
        "transcode_clip_for_gemini",
        lambda _src, dst, **_kw: dst.write_bytes(b"mp4-bytes") and dst or dst,
    )

    response = client.post(
        "/coach/jump",
        files={"video": ("jump.mp4", b"raw-video", "video/mp4")},
    )

    assert response.status_code == 503
    assert "not configured" in response.json()["detail"].lower()


def test_coach_jump_parses_structured_review_and_passes_user_intent(monkeypatch):
    captured: dict = {}

    def fake_transcode(_src: Path, dst: Path, **_kw) -> Path:
        dst.write_bytes(b"fake-10fps-mp4")
        return dst

    def fake_gemini(**kwargs):
        captured["parts"] = kwargs["parts"]
        return (
            {
                "jumpType": "scrub",
                "confidence": "medium",
                "cameraAngle": "side",
                "slowMotionSuspected": False,
                "summary": "Rider stayed low over the lip with a controlled scrub.",
                "phases": [
                    {"phase": "takeoff", "note": "Compressed early and leaned the bike into the lip."},
                    {"phase": "landing", "note": "Wheels aligned cleanly with the downslope."},
                ],
                "positives": ["Kept trajectory low and controlled."],
                "nextFocus": "Keep eyes further down the landing transition.",
                "caveat": "Side view limits visibility of full lateral lean.",
            },
            "gemini-3.8-flash",
        )

    monkeypatch.setattr(jump_coach, "transcode_clip_for_gemini", fake_transcode)
    monkeypatch.setattr(jump_coach, "_call_gemini_json", fake_gemini)

    response = client.post(
        "/coach/jump",
        files={"video": ("jump.mp4", b"raw-video", "video/mp4")},
        data={"user_intent": "scrub", "skill_type": "regular_jump"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["jumpType"] == "scrub"
    assert body["confidence"] == "medium"
    assert body["model"] == "gemini-3.8-flash"
    assert len(body["phases"]) == 2
    assert captured["parts"][0]["videoMetadata"] == {"fps": 10}
    assert "scrub" in captured["parts"][1]["text"]


def test_coach_evolution_synthesizes_trend(monkeypatch):
    def fake_gemini(**kwargs):
        assert "#Sintra" in kwargs["parts"][0]["text"]
        return (
            {
                "trend": "improving",
                "summary": "Your takeoff timing became noticeably smoother across these three runs.",
                "improved": ["More consistent front-wheel match on landing."],
                "repeatingPattern": "Arms still tense slightly just after leaving the lip.",
                "nextSessionFocus": "Stay tall through the lip, then relax elbows at the apex.",
            },
            "gemini-3.8-flash",
        )

    monkeypatch.setattr(jump_coach, "_call_gemini_json", fake_gemini)

    response = client.post(
        "/coach/evolution",
        json={
            "tag": "Sintra",
            "runs": [
                {
                    "date": "2026-12-10",
                    "jumpType": "straight_jump",
                    "confidence": "high",
                    "summary": "Nose slightly low on landing.",
                    "positives": ["Good approach speed."],
                    "nextFocus": "Finish extension through the lip.",
                },
                {
                    "date": "2026-12-20",
                    "jumpType": "straight_jump",
                    "confidence": "high",
                    "summary": "Balanced mid-air arc and clean landing.",
                    "positives": ["Smooth takeoff pop.", "Matched landing slope."],
                    "nextFocus": "Keep elbows relaxed at apex.",
                },
            ],
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["trend"] == "improving"
    assert body["runCount"] == 2
    assert body["tag"] == "Sintra"
    assert body["model"] == "gemini-3.8-flash"


def test_coach_evolution_rejects_single_run():
    response = client.post(
        "/coach/evolution",
        json={
            "runs": [
                {
                    "date": "2026-12-20",
                    "jumpType": "straight_jump",
                    "summary": "One jump.",
                    "nextFocus": "Film another.",
                }
            ]
        },
    )
    assert response.status_code == 422
