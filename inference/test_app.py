import asyncio

import pytest
from fastapi import HTTPException

from inference.app import app, health


class FakeEngine:
    def __init__(self, payload):
        self.payload = payload

    def health(self):
        return self.payload


def test_health_is_unavailable_when_required_object_model_is_missing(monkeypatch):
    monkeypatch.setattr(
        app.state,
        "engine",
        FakeEngine(
            {
                "ok": False,
                "service": "smartpremises-inference",
                "object_model_loaded": False,
                "licensed_face_model_loaded": False,
                "liveness_model_loaded": False,
                "providers": ["CPUExecutionProvider"],
            }
        ),
        raising=False,
    )

    with pytest.raises(HTTPException) as error:
        asyncio.run(health())

    assert error.value.status_code == 503


def test_health_is_unavailable_when_engine_did_not_initialize(monkeypatch):
    monkeypatch.setattr(app.state, "engine", None, raising=False)
    monkeypatch.setattr(app.state, "startup_error", "RuntimeError", raising=False)

    with pytest.raises(HTTPException) as error:
        asyncio.run(health())

    assert error.value.status_code == 503


def test_health_returns_readiness_details_when_object_model_is_loaded(monkeypatch):
    expected = {
        "ok": True,
        "service": "smartpremises-inference",
        "object_model_loaded": True,
        "licensed_face_model_loaded": False,
        "liveness_model_loaded": False,
        "providers": ["CPUExecutionProvider"],
    }
    monkeypatch.setattr(app.state, "engine", FakeEngine(expected), raising=False)

    result = asyncio.run(health())

    assert result == expected


def test_health_is_live_when_model_pack_is_not_installed(monkeypatch):
    expected = {
        "ok": True,
        "service": "smartpremises-inference",
        "object_model_loaded": False,
        "licensed_face_model_loaded": False,
        "liveness_model_loaded": False,
        "providers": ["CPUExecutionProvider"],
    }
    monkeypatch.setattr(app.state, "engine", FakeEngine(expected), raising=False)

    result = asyncio.run(health())

    assert result == expected


def test_ready_is_unavailable_when_required_object_model_is_missing(monkeypatch):
    from inference.app import ready

    monkeypatch.setattr(
        app.state,
        "engine",
        FakeEngine({"ok": False, "object_model_loaded": False}),
        raising=False,
    )

    with pytest.raises(HTTPException) as error:
        asyncio.run(ready())

    assert error.value.status_code == 503


def test_ready_returns_details_when_required_model_is_loaded(monkeypatch):
    from inference.app import ready

    expected = {
        "ok": True,
        "service": "smartpremises-inference",
        "object_model_loaded": True,
        "licensed_face_model_loaded": False,
        "liveness_model_loaded": False,
        "providers": ["CPUExecutionProvider"],
    }
    monkeypatch.setattr(app.state, "engine", FakeEngine(expected), raising=False)

    assert asyncio.run(ready()) == expected
