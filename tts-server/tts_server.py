"""
AI Video Batch Studio — Vietnamese Edge-TTS Server v2.1 (Production Ready).

Deployable in 1 click on Render.com (via render.yaml) or Hugging Face Spaces
(via Dockerfile), and runnable locally on port 5050.

Features:
  - OpenAI-compatible POST /v1/audio/speech (MP3 bytes)
  - Precision word-timings POST /v1/audio/speech-with-timings (JSON: audioBase64 + timings)
  - Health check GET / (version 2.1, supportsTimings: true, 6 Vietnamese voice presets)
  - Vietnamese phonetic pronunciation map (Flyco, 3D, IPX7, Flash Sale, Review, ...)
  - Resilient asyncio.Lock() serialization + 4-attempt retry backoff (0s, 0.6s, 1.5s, 2.8s)
    dropping pitch from retry #2 onwards to overcome Edge-TTS ConnectionClosedBeforeAudio (1006)
"""

from __future__ import annotations

import asyncio
import base64
import os
import re
from typing import Any

import edge_tts
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

APP_VERSION = 2.1

VOICE_PRESETS: dict[str, dict[str, str | int]] = {
    "nova": {"voice": "vi-VN-HoaiMyNeural", "rate_offset": 5, "pitch": "+2Hz"},
    "shimmer": {"voice": "vi-VN-HoaiMyNeural", "rate_offset": -3, "pitch": "-3Hz"},
    "alloy": {"voice": "vi-VN-HoaiMyNeural", "rate_offset": 0, "pitch": "+0Hz"},
    "onyx": {"voice": "vi-VN-NamMinhNeural", "rate_offset": -4, "pitch": "-4Hz"},
    "echo": {"voice": "vi-VN-NamMinhNeural", "rate_offset": 6, "pitch": "+2Hz"},
    "fable": {"voice": "vi-VN-NamMinhNeural", "rate_offset": 0, "pitch": "+0Hz"},
}

PRONUNCIATION_MAP: dict[str, str] = {
    "flash sale": "phờ lát sêu",
    "type-c": "tai xi",
    "flyco": "flai cô",
    "3d": "ba đê",
    "4d": "bốn đê",
    "ipx7": "ai pi ích bảy",
    "ipx6": "ai pi ích sáu",
    "led": "lét",
    "deal": "điu",
    "combo": "com bô",
    "sale": "sêu",
    "review": "ri viu",
    "unbox": "ăn bóc",
    "usb": "u ét bê",
    "pro": "pờ rô",
    "vip": "víp",
}

# Precompile case-insensitive word-boundary patterns longest-first so "flash sale" matches before "sale".
_PRONUNCIATION_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(rf"(?i)(?<![A-Za-z0-9À-ỹ]){re.escape(src)}(?![A-Za-z0-9À-ỹ])"),
        dst,
    )
    for src, dst in sorted(PRONUNCIATION_MAP.items(), key=lambda kv: len(kv[0]), reverse=True)
]

RETRY_BACKOFF_SECONDS: tuple[float, ...] = (0.0, 0.6, 1.5, 2.8)
_edge_tts_lock = asyncio.Lock()

app = FastAPI(title="AI Video Batch Vietnamese TTS Server", version=str(APP_VERSION))


@app.middleware("http")
async def permissive_cors_and_pna_middleware(request: Request, call_next: Any) -> Response:
    """Enables open CORS + Chrome Private Network Access preflight for localhost/cloud access."""
    cors_headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "Access-Control-Allow-Private-Network": "true",
    }
    if request.method == "OPTIONS":
        return Response(status_code=204, headers=cors_headers)

    response: Response = await call_next(request)
    for key, value in cors_headers.items():
        response.headers[key] = value
    return response


class SpeechRequest(BaseModel):
    model: str = Field(default="tts-1")
    input: str = Field(min_length=1, max_length=4000)
    voice: str = Field(default="nova")
    speed: float = Field(default=1.05, ge=0.5, le=2.0)
    response_format: str = Field(default="mp3")


def apply_vietnamese_pronunciation(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    for pattern, replacement in _PRONUNCIATION_PATTERNS:
        cleaned = pattern.sub(replacement, cleaned)
    return cleaned


def resolve_rate_string(speed: float, preset_offset_pct: int) -> str:
    clamped = max(0.5, min(2.0, float(speed)))
    pct = int(round((clamped - 1.0) * 100)) + preset_offset_pct
    pct = max(-50, min(100, pct))
    return f"+{pct}%" if pct >= 0 else f"{pct}%"


async def synthesize_edge_tts(
    raw_text: str,
    voice_key: str,
    speed: float,
) -> tuple[bytes, list[dict[str, Any]], float]:
    """
    Serializes Edge-TTS websocket synthesis with asyncio.Lock() and retries up to 4 times
    (0s, 0.6s, 1.5s, 2.8s). Drops pitch parameter from retry #2 onwards for 99% reliability.
    """
    spoken_text = apply_vietnamese_pronunciation(raw_text)
    preset = VOICE_PRESETS.get(voice_key.lower(), VOICE_PRESETS["nova"])
    edge_voice = str(preset["voice"])
    rate_str = resolve_rate_string(speed, int(preset["rate_offset"]))
    pitch_str = str(preset["pitch"])

    last_error: Exception | None = None

    async with _edge_tts_lock:
        for attempt_idx, delay_sec in enumerate(RETRY_BACKOFF_SECONDS):
            if delay_sec > 0:
                await asyncio.sleep(delay_sec)

            # Drop pitch from the 2nd retry onwards (attempt_idx >= 2) to prevent 1006 drops.
            use_pitch = attempt_idx < 2 and pitch_str != "+0Hz"
            try:
                kwargs: dict[str, Any] = {
                    "text": spoken_text,
                    "voice": edge_voice,
                    "rate": rate_str,
                }
                if use_pitch:
                    kwargs["pitch"] = pitch_str

                communicator = edge_tts.Communicate(**kwargs)
                audio_chunks: list[bytes] = []
                word_timings: list[dict[str, Any]] = []
                sentence_timings: list[dict[str, Any]] = []

                async for chunk in communicator.stream():
                    chunk_type = chunk.get("type")
                    if chunk_type == "audio":
                        data = chunk.get("data")
                        if isinstance(data, (bytes, bytearray)) and data:
                            audio_chunks.append(bytes(data))
                    elif chunk_type in ("WordBoundary", "SentenceBoundary"):
                        token_text = str(chunk.get("text", "")).strip()
                        offset_ticks = float(chunk.get("offset", 0))
                        duration_ticks = float(chunk.get("duration", 0))
                        if token_text and duration_ticks > 0:
                            start_sec = round(offset_ticks / 10_000_000.0, 3)
                            end_sec = round((offset_ticks + duration_ticks) / 10_000_000.0, 3)
                            entry = {
                                "text": token_text,
                                "startSec": start_sec,
                                "endSec": max(round(start_sec + 0.04, 3), end_sec),
                            }
                            if chunk_type == "WordBoundary":
                                word_timings.append(entry)
                            else:
                                sentence_timings.append(entry)

                audio_bytes = b"".join(audio_chunks)
                if not audio_bytes:
                    raise RuntimeError("Edge-TTS returned empty audio stream.")

                timings = word_timings if word_timings else sentence_timings
                duration_sec = timings[-1]["endSec"] if timings else 0.0
                return audio_bytes, timings, float(duration_sec)
            except Exception as exc:  # noqa: BLE001
                last_error = exc

    raise HTTPException(
        status_code=503,
        detail=f"Edge-TTS failed after {len(RETRY_BACKOFF_SECONDS)} attempts: {last_error}",
    )


@app.get("/")
async def health_check() -> dict[str, Any]:
    return {
        "status": "ok",
        "version": APP_VERSION,
        "supportsTimings": True,
        "voices": list(VOICE_PRESETS.keys()),
    }


@app.post("/v1/audio/speech")
async def create_speech(req: SpeechRequest) -> Response:
    audio_bytes, _timings, _duration = await synthesize_edge_tts(
        raw_text=req.input,
        voice_key=req.voice,
        speed=req.speed,
    )
    return Response(content=audio_bytes, media_type="audio/mpeg")


@app.post("/v1/audio/speech-with-timings")
async def create_speech_with_timings(req: SpeechRequest) -> JSONResponse:
    audio_bytes, timings, duration_sec = await synthesize_edge_tts(
        raw_text=req.input,
        voice_key=req.voice,
        speed=req.speed,
    )
    audio_b64 = base64.b64encode(audio_bytes).decode("ascii")
    return JSONResponse(
        content={
            "audioBase64": audio_b64,
            "mimeType": "audio/mpeg",
            "durationSec": round(duration_sec, 3),
            "timings": timings,
        }
    )


if __name__ == "__main__":
    import uvicorn

    default_port = int(os.environ.get("PORT", "5050"))
    uvicorn.run(app, host="0.0.0.0", port=default_port)
