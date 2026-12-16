import contextlib
import io
import json
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("guard-incident-smoke-test.py")


def load_smoke_module(monkeypatch, *, allow_notifications=True):
    values = {
        "GUARD_API_URL": "https://guard-api.example.test",
        "GUARD_ADMIN_API_KEY": "sp_test_admin_key",
        "GUARD_TENANT_ID": "11111111-1111-4111-8111-111111111111",
        "GUARD_TEST_SITE_ID": "22222222-2222-4222-8222-222222222222",
        "GUARD_TEST_CAMERA_ID": "33333333-3333-4333-8333-333333333333",
        "GUARD_TEST_ZONE_ID": "44444444-4444-4444-8444-444444444444",
        "ALLOW_REAL_NOTIFICATIONS": "true" if allow_notifications else "false",
        "TEST_SITE_ACKNOWLEDGED": "true" if allow_notifications else "false",
        "TEST_CONTACTS_ONLY": "true" if allow_notifications else "false",
        "REQUIRE_WEB_PUSH_DELIVERY": "true",
    }
    for key, value in values.items():
        monkeypatch.setenv(key, value)
    namespace = {"__name__": "guard_smoke_test_module", "__file__": str(SCRIPT)}
    exec(SCRIPT.read_text(encoding="utf-8"), namespace)
    return namespace


def test_smoke_script_requires_explicit_real_notification_safety_acknowledgements(monkeypatch):
    module = load_smoke_module(monkeypatch, allow_notifications=False)
    try:
        module["require_config"]()
    except SystemExit as error:
        assert "Safety stop" in str(error)
    else:
        raise AssertionError("smoke test must refuse to run without all safety acknowledgements")


def test_smoke_script_checks_ingestion_incident_snapshot_and_operator_delivery(monkeypatch):
    module = load_smoke_module(monkeypatch)
    calls = []
    incident_id = None
    jpeg = b"\xff\xd8synthetic-jpeg\xff\xd9"

    def fake_request(path, method="GET", payload=None):
        nonlocal incident_id
        calls.append((path, method))
        if method == "POST":
            incident_id = payload["id"]
            assert payload["metadata"]["synthetic"] is True
            assert payload["snapshot_base64"]
            return 202, {}, b""
        if path.startswith("/api/v1/incidents?"):
            return 200, {}, json.dumps([{"id": incident_id}]).encode()
        if path.endswith("/evidence"):
            return 200, {"Content-Type": "image/jpeg"}, jpeg
        if path.endswith("/deliveries"):
            return 200, {}, json.dumps([
                {"channel": "web_push", "status": "sent", "attempts": 1}
            ]).encode()
        raise AssertionError(f"unexpected request: {method} {path}")

    module["request"] = fake_request
    output = io.StringIO()
    with patch("time.sleep", return_value=None), contextlib.redirect_stdout(output):
        module["main"]()

    report = output.getvalue()
    assert "PASS event accepted" in report
    assert "PASS incident visible in operator API" in report
    assert "PASS incident snapshot retrievable and JPEG-typed" in report
    assert "PASS required notification channel(s) delivered" in report
    assert "SMOKE TEST PASSED" in report
    assert any(path.endswith("/evidence") for path, _ in calls)
    assert any(path.endswith("/deliveries") for path, _ in calls)
