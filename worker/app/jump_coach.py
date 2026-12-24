"""AI Jump Coach (Gemini MP4 @ 10 FPS) and longitudinal evolution synthesis.

Design principles (from Dec 2026 benchmarks):
- Keep RTMPose for continuous local skeleton; send video-only MP4 at 10 FPS to Gemini.
- Never estimate numeric airtime/height or joint degrees from vision AI alone.
- Abstain honestly when lateral angle or slow-motion makes a trick ambiguous.
- Never criticize an intentional whip/scrub/tabletop/absorption as a mistake.
"""

from __future__ import annotations

import base64
import json
import os
import ssl
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

try:
    import certifi
except ImportError:  # pragma: no cover
    certifi = None

DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
KNOWLEDGE_PATH = Path(__file__).resolve().parent / "knowledge" / "regular_jump.md"

JumpCoachType = Literal[
    "straight_jump",
    "absorption",
    "drop",
    "bunnyhop",
    "whip",
    "scrub",
    "tabletop",
    "style_or_off_plane",
    "crash",
    "no_jump",
    "unclear",
]
CoachConfidence = Literal["high", "medium", "low"]
CameraAngle = Literal["side", "three_quarter", "front_rear", "unclear"]
CoachPhaseName = Literal["approach", "takeoff", "air", "landing", "crash"]
EvolutionTrend = Literal["improving", "consistent", "mixed", "needs_more_runs"]


class JumpCoachError(Exception):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class JumpCoachPhaseNote(BaseModel):
    model_config = ConfigDict(extra="ignore")

    phase: CoachPhaseName
    note: str = Field(min_length=1, max_length=260)


class JumpCoachReview(BaseModel):
    model_config = ConfigDict(extra="ignore")

    jumpType: JumpCoachType
    confidence: CoachConfidence
    cameraAngle: CameraAngle
    slowMotionSuspected: bool = False
    summary: str = Field(min_length=1, max_length=600)
    phases: list[JumpCoachPhaseNote] = Field(default_factory=list, max_length=6)
    positives: list[str] = Field(default_factory=list, max_length=4)
    nextFocus: str = Field(min_length=1, max_length=280)
    caveat: str | None = Field(default=None, max_length=280)
    model: str | None = None


class EvolutionRunInput(BaseModel):
    model_config = ConfigDict(extra="ignore")

    date: str = Field(min_length=1, max_length=40)
    jumpType: JumpCoachType
    confidence: CoachConfidence = "medium"
    summary: str = Field(min_length=1, max_length=600)
    positives: list[Annotated[str, StringConstraints(min_length=1, max_length=240)]] = Field(
        default_factory=list, max_length=4
    )
    nextFocus: str = Field(min_length=1, max_length=280)


class EvolutionRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    tag: str | None = Field(default=None, max_length=48)
    runs: list[EvolutionRunInput] = Field(min_length=2, max_length=15)


class EvolutionReport(BaseModel):
    model_config = ConfigDict(extra="ignore")

    trend: EvolutionTrend
    summary: str = Field(min_length=1, max_length=700)
    improved: list[str] = Field(default_factory=list, max_length=4)
    repeatingPattern: str | None = Field(default=None, max_length=300)
    nextSessionFocus: str = Field(min_length=1, max_length=300)
    runCount: int = Field(ge=2)
    tag: str | None = None
    model: str | None = None


JUMP_COACH_RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "required": [
        "jumpType",
        "confidence",
        "cameraAngle",
        "slowMotionSuspected",
        "summary",
        "phases",
        "positives",
        "nextFocus",
    ],
    "properties": {
        "jumpType": {
            "type": "STRING",
            "enum": [
                "straight_jump",
                "absorption",
                "drop",
                "bunnyhop",
                "whip",
                "scrub",
                "tabletop",
                "style_or_off_plane",
                "crash",
                "no_jump",
                "unclear",
            ],
        },
        "confidence": {"type": "STRING", "enum": ["high", "medium", "low"]},
        "cameraAngle": {"type": "STRING", "enum": ["side", "three_quarter", "front_rear", "unclear"]},
        "slowMotionSuspected": {"type": "BOOLEAN"},
        "summary": {"type": "STRING"},
        "phases": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["phase", "note"],
                "properties": {
                    "phase": {"type": "STRING", "enum": ["approach", "takeoff", "air", "landing", "crash"]},
                    "note": {"type": "STRING"},
                },
            },
        },
        "positives": {"type": "ARRAY", "items": {"type": "STRING"}},
        "nextFocus": {"type": "STRING"},
        "caveat": {"type": "STRING", "nullable": True},
    },
}

EVOLUTION_RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "required": ["trend", "summary", "improved", "nextSessionFocus"],
    "properties": {
        "trend": {"type": "STRING", "enum": ["improving", "consistent", "mixed", "needs_more_runs"]},
        "summary": {"type": "STRING"},
        "improved": {"type": "ARRAY", "items": {"type": "STRING"}},
        "repeatingPattern": {"type": "STRING", "nullable": True},
        "nextSessionFocus": {"type": "STRING"},
    },
}


def _coach_system_prompt() -> str:
    base = """You are an expert, honest mountain-bike (MTB) jump coach reviewing a short 10 FPS clip for RiderLens.

Pay VERY close attention to wheel-to-ground contact across every frame (including short 0.3s-0.8s airtime over lips, wooden features, step-ups, and gaps where both wheels leave the ground briefly):
1. CRASH FIRST: If the rider and bike separate, or the rider goes down / loses control on takeoff or landing, you MUST set jumpType="crash". Do not coach air style on a crash, and never classify a crash as a clean jump.
2. CHECK FOR AIRTIME CAREFULLY: Watch the gap under BOTH tires frame by frame. Even a brief jump, step-up, drop, or bunnyhop onto/over a dirt or wooden feature where the tires clear the ground IS a jump (straight_jump, drop, bunnyhop, absorption, whip, scrub, or tabletop). Only set jumpType="no_jump" if both tires stay rolling continuously on the trail/surface for the ENTIRE clip with zero airborne phase.
3. RESPECT INTENTIONAL TRICKS & ABSORPTION:
   - Smoothly absorbing a lip to stay low ("absorption") is intentional technique, NOT a failed pop — unless the rider gets bucked or loses control.
   - Intentional lateral style tricks ("whip", "scrub", "tabletop") often look compressed, tilted, or off-plane. NEVER criticize a controlled trick as a body-position error.
   - From a pure side view (cameraAngle="side"), subtle whip/scrub/tabletop motion can be ambiguous. When off-plane motion is present but the exact trick cannot be confirmed from the camera angle, use jumpType="style_or_off_plane" (or "unclear") with confidence="low" or "medium" and explain the angle limitation in caveat.
4. HONESTY OVER FALSE PRECISION:
   - Do NOT invent numerical joint angles, airtime seconds, or jump heights.
   - Do NOT output 0-100 scores.
   - If playback appears slowed down, set slowMotionSuspected=true and mention it in caveat.
5. ACTIONABLE COACHING:
   - Keep summary to 2-3 clear sentences.
   - Include only phases actually visible in the clip (approach, takeoff, air, landing, crash), 1 crisp sentence each.
   - Give 1-3 concrete positives you actually observed.
   - Give exactly ONE practical, focused cue in nextFocus for the rider's next run (safety/control note for a crash, filming tip for no_jump)."""
    if KNOWLEDGE_PATH.exists():
        knowledge = KNOWLEDGE_PATH.read_text(encoding="utf-8").strip()
        if knowledge:
            return base + "\n\nReference MTB coaching concepts:\n" + knowledge[:6000]
    return base


EVOLUTION_SYSTEM_PROMPT = """You are an expert mountain-bike coach reviewing a rider's chronological series of analyzed jumps (oldest to newest) in RiderLens.

Rules:
- Focus strictly on progression patterns across the provided run notes. Never invent details that are not in the runs.
- Identify 1-3 concrete improvements over time (empty list if none clearly visible yet).
- Identify at most 1 repeating pattern worth working on (null if none stands out).
- Give ONE clear, actionable focus cue for the rider's next session.
- If the runs are mixed across very different jump types (e.g. drops vs tabletops) or only 2 noisy runs exist, be honest and reflect that in trend ("mixed" or "needs_more_runs") and summary.
- Keep language concise, encouraging, grounded, and free of scores or fabricated metrics."""


MAX_COACH_CLIP_DURATION_SECONDS = 10.0
MAX_COACH_INPUT_DURATION_SECONDS = 10.5
MAX_COACH_TRANSCODED_BYTES = 12 * 1024 * 1024


def probe_video_duration_seconds(input_path: Path) -> float | None:
    """Return video duration in seconds via ffprobe, or None if unreadable."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(input_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
    except Exception:
        return None
    if proc.returncode != 0:
        return None
    try:
        value = float((proc.stdout or "").strip())
        return value if value > 0 else None
    except ValueError:
        return None


def transcode_clip_for_gemini(
    input_path: Path,
    output_path: Path,
    fps: int = 10,
    max_edge: int = 720,
    max_duration_seconds: float = MAX_COACH_CLIP_DURATION_SECONDS,
) -> Path:
    """Downsample a trimmed jump clip to 10 FPS muted MP4 capped on the longest
    edge and hard-bounded by max_duration_seconds so video token cost stays bounded."""
    duration = probe_video_duration_seconds(input_path)
    if duration is not None and duration > MAX_COACH_INPUT_DURATION_SECONDS:
        raise JumpCoachError(
            "Clip is too long for AI review. Trim to 8 seconds or less.",
            status_code=422,
        )
    scale_filter = (
        f"fps={fps},"
        f"scale='if(gte(iw,ih),min({max_edge},iw),-2)':'if(gte(iw,ih),-2,min({max_edge},ih))'"
    )
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(input_path),
        "-t",
        f"{max_duration_seconds:.2f}",
        "-vf",
        scale_filter,
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
    if proc.returncode != 0 or not output_path.exists() or output_path.stat().st_size == 0:
        raise JumpCoachError("Could not prepare this clip for AI review.", status_code=422)
    return output_path


def _gemini_model() -> str:
    return (os.getenv("RIDERLENS_GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip()


def _gemini_api_key() -> str:
    key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    if not key:
        raise JumpCoachError(
            "AI Jump Coach is not configured on this server yet.",
            status_code=503,
        )
    return key


def _call_gemini_json(
    *,
    system_instruction: str,
    parts: list[dict],
    response_schema: dict,
    model: str | None = None,
    timeout_seconds: int = 60,
    usage_out: dict | None = None,
) -> tuple[dict, str]:
    api_key = _gemini_api_key()
    selected_model = (model or _gemini_model()).strip()
    endpoint = f"{GEMINI_API_BASE}/{urllib.parse.quote(selected_model, safe='')}:generateContent"
    thinking_level = (os.getenv("RIDERLENS_GEMINI_THINKING_LEVEL") or "LOW").strip().upper()
    generation_config: dict = {
        "temperature": 0.1,
        "maxOutputTokens": int(os.getenv("RIDERLENS_GEMINI_MAX_OUTPUT_TOKENS", "1024")),
        "responseMimeType": "application/json",
        "responseSchema": response_schema,
    }
    if thinking_level and thinking_level != "OFF":
        generation_config["thinkingConfig"] = {"thinkingLevel": thinking_level}
    body = {
        "systemInstruction": {"parts": [{"text": system_instruction}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": generation_config,
    }
    encoded = json.dumps(body, separators=(",", ":")).encode("utf-8")
    request = urllib.request.Request(
        endpoint,
        data=encoded,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
    )
    ssl_context = ssl.create_default_context(cafile=certifi.where()) if certifi is not None else None
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds, context=ssl_context) as response:
            raw = response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            raise JumpCoachError("AI Jump Coach credentials are invalid.", status_code=503) from error
        if error.code == 429:
            raise JumpCoachError("AI Jump Coach is busy right now. Try again in a moment.", status_code=429) from error
        raise JumpCoachError(f"AI service returned {error.code}.", status_code=502) from error
    except Exception as error:
        raise JumpCoachError("Could not reach the AI Jump Coach service.", status_code=502) from error

    try:
        envelope = json.loads(raw)
        if usage_out is not None and isinstance(envelope.get("usageMetadata"), dict):
            meta = envelope["usageMetadata"]
            prompt_tokens = int(meta.get("promptTokenCount") or 0)
            candidates_tokens = int(meta.get("candidatesTokenCount") or 0)
            thoughts_tokens = int(meta.get("thoughtsTokenCount") or 0)
            usage_out["promptTokens"] = prompt_tokens
            usage_out["outputTokens"] = candidates_tokens + thoughts_tokens
        candidates = envelope.get("candidates") or []
        text_parts = (candidates[0].get("content") or {}).get("parts") or []
        text = "".join(part.get("text", "") for part in text_parts if isinstance(part, dict))
        parsed = json.loads(text)
    except Exception as error:
        raise JumpCoachError("AI Jump Coach returned an unreadable response.", status_code=502) from error

    if not isinstance(parsed, dict):
        raise JumpCoachError("AI Jump Coach returned an unexpected format.", status_code=502)
    return parsed, selected_model


def analyze_jump_video(
    video_path: Path,
    *,
    user_intent: str | None = None,
    skill_type: str | None = None,
    model: str | None = None,
    usage_out: dict | None = None,
) -> JumpCoachReview:
    """Transcode a trimmed jump clip to 10 FPS MP4 and return a structured coaching review."""
    with tempfile.TemporaryDirectory(prefix="riderlens-coach-") as tmp:
        downsampled = transcode_clip_for_gemini(video_path, Path(tmp) / "clip_10fps.mp4")
        video_bytes = downsampled.read_bytes()

    if len(video_bytes) > MAX_COACH_TRANSCODED_BYTES:
        raise JumpCoachError("Clip is too large for AI review. Trim to 8 seconds or less.", status_code=422)

    prompt_lines = [
        "Inspect wheel-to-ground contact frame by frame across the entire 10 FPS clip (especially over ramps, lips, and wooden features). Identify the jump type honestly, break down the visible phases, list observed positives, and give one practical focus cue for the next run."
    ]
    if skill_type:
        prompt_lines.append(f"Selected skill context: {skill_type}.")
    if user_intent:
        prompt_lines.append(
            f"The rider indicated they intended a '{user_intent}'. Judge execution against that intent unless a crash or non-jump clearly occurred."
        )

    parts = [
        {
            "inlineData": {
                "mimeType": "video/mp4",
                "data": base64.b64encode(video_bytes).decode("ascii"),
            },
            # Gemini defaults to 1 FPS unless videoMetadata.fps is explicitly set,
            # which misses short 0.5-1.0s MTB jumps.
            "videoMetadata": {"fps": 10},
        },
        {"text": "\n".join(prompt_lines)},
    ]

    parsed, used_model = _call_gemini_json(
        system_instruction=_coach_system_prompt(),
        parts=parts,
        response_schema=JUMP_COACH_RESPONSE_SCHEMA,
        model=model,
        usage_out=usage_out,
    )
    review = JumpCoachReview.model_validate(parsed)
    review.model = used_model
    return review


def synthesize_evolution(
    request: EvolutionRequest,
    *,
    model: str | None = None,
    usage_out: dict | None = None,
) -> EvolutionReport:
    """Synthesize longitudinal progression across 2–15 chronological AI-reviewed jumps."""
    tag_context = f"Tag / spot filter: #{request.tag}" if request.tag else "Scope: all reviewed runs"
    lines = [tag_context, f"Total runs (oldest to newest): {len(request.runs)}", ""]
    for idx, run in enumerate(request.runs, start=1):
        positives = "; ".join(run.positives) if run.positives else "none noted"
        lines.append(
            f"Run {idx} ({run.date}) | type={run.jumpType} ({run.confidence} conf)\n"
            f"  Summary: {run.summary}\n"
            f"  Positives: {positives}\n"
            f"  Next focus: {run.nextFocus}"
        )

    parsed, used_model = _call_gemini_json(
        system_instruction=EVOLUTION_SYSTEM_PROMPT,
        parts=[{"text": "\n".join(lines)}],
        response_schema=EVOLUTION_RESPONSE_SCHEMA,
        model=model,
        timeout_seconds=35,
        usage_out=usage_out,
    )
    report = EvolutionReport.model_validate(
        {
            **parsed,
            "runCount": len(request.runs),
            "tag": request.tag,
            "model": used_model,
        }
    )
    return report
