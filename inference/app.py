from __future__ import annotations

import hmac
import os
from contextlib import asynccontextmanager
from io import BytesIO
from typing import AsyncIterator

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError

from .engine import InferenceEngine


MAX_IMAGE_BYTES = 8 * 1024 * 1024


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.engine = None
    app.state.startup_error = None
    try:
        app.state.engine = InferenceEngine()
    except Exception as exc:
        app.state.startup_error = type(exc).__name__
    yield


app = FastAPI(
    title="SmartPremises AI Inference",
    version="0.1.0",
    docs_url=None,
    redoc_url=None,
    lifespan=lifespan,
)


def require_token(authorization: str | None) -> None:
    configured = os.getenv("INFERENCE_API_TOKEN", "")
    if len(configured) < 32:
        raise HTTPException(status_code=503, detail="inference service token is not configured")
    supplied = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not hmac.compare_digest(supplied.encode("utf-8"), configured.encode("utf-8")):
        raise HTTPException(status_code=401, detail="invalid inference token")


async def read_image(file: UploadFile) -> Image.Image:
    content = await file.read(MAX_IMAGE_BYTES + 1)
    if len(content) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="image exceeds the 8 MiB limit")
    if not content:
        raise HTTPException(status_code=400, detail="image is empty")
    try:
        with Image.open(BytesIO(content)) as image:
            image.verify()
        with Image.open(BytesIO(content)) as image:
            if image.format not in {"JPEG", "PNG"}:
                raise HTTPException(status_code=415, detail="only JPEG and PNG images are supported")
            return image.convert("RGB")
    except UnidentifiedImageError as exc:
        raise HTTPException(status_code=400, detail="uploaded file is not a valid image") from exc
    except OSError as exc:
        raise HTTPException(status_code=400, detail="uploaded image could not be decoded") from exc


def get_engine() -> InferenceEngine:
    engine = getattr(app.state, "engine", None)
    if engine is None:
        raise HTTPException(status_code=503, detail="inference models could not be initialized")
    return engine


@app.get("/health")
async def health() -> dict:
    """Liveness probe: the process is alive even before optional models are installed."""
    engine = getattr(app.state, "engine", None)
    readiness = engine.health() if engine is not None else {}
    return {
        "ok": True,
        "service": "smartpremises-inference",
        "engine_initialized": engine is not None,
        "object_model_loaded": bool(readiness.get("object_model_loaded", False)),
        "licensed_face_model_loaded": bool(readiness.get("licensed_face_model_loaded", False)),
        "liveness_model_loaded": bool(readiness.get("liveness_model_loaded", False)),
        "providers": readiness.get("providers", []),
    }


@app.get("/ready")
async def ready() -> dict:
    """Readiness probe: required licensed object model must be available."""
    engine = getattr(app.state, "engine", None)
    if engine is None:
        raise HTTPException(
            status_code=503,
            detail={
                "ok": False,
                "service": "smartpremises-inference",
                "startup_error": getattr(app.state, "startup_error", "not_initialized"),
            },
        )

    readiness = engine.health()
    if not readiness.get("ok", False):
        raise HTTPException(
            status_code=503,
            detail={
                **readiness,
                "detail": "required licensed object-detection model is unavailable",
            },
        )
    return readiness


@app.post("/v1/analyze")
async def analyze(
    frame: UploadFile = File(...),
    include_faces: bool = Form(default=False),
    authorization: str | None = Header(default=None),
) -> dict:
    require_token(authorization)
    image = await read_image(frame)
    try:
        return get_engine().analyze(image, include_faces)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/face-embedding")
async def face_embedding(
    frame: UploadFile = File(...),
    model_id: str = Form(...),
    authorization: str | None = Header(default=None),
) -> dict:
    require_token(authorization)
    image = await read_image(frame)
    try:
        return get_engine().enroll_face(image, model_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
