#!/usr/bin/env python3
"""Controlled synthetic incident-to-operator smoke test for Melyqra Guard.

This test submits an event through the same authenticated edge-ingestion API used
by camera edge nodes. It can trigger real configured notification channels.
Run only against a dedicated test site whose enabled escalation contacts are
test devices/inboxes and only after explicitly setting all safety acknowledgements.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

BASE_URL = os.environ.get("GUARD_API_URL", "").rstrip("/")
API_KEY = os.environ.get("GUARD_ADMIN_API_KEY", "")
TENANT_ID = os.environ.get("GUARD_TENANT_ID", "")
SITE_ID = os.environ.get("GUARD_TEST_SITE_ID", "")
CAMERA_ID = os.environ.get("GUARD_TEST_CAMERA_ID", "")
ZONE_ID = os.environ.get("GUARD_TEST_ZONE_ID", "")
ALLOW_NOTIFICATIONS = os.environ.get("ALLOW_REAL_NOTIFICATIONS") == "true"
TEST_SITE_ACK = os.environ.get("TEST_SITE_ACKNOWLEDGED") == "true"
TEST_CONTACTS_ONLY = os.environ.get("TEST_CONTACTS_ONLY") == "true"
REQUIRED_CHANNELS = {
    channel for channel in ("web_push", "android_fcm", "email", "whatsapp")
    if os.environ.get(f"REQUIRE_{channel.upper()}_DELIVERY") == "true"
}
TIMEOUT_SECONDS = int(os.environ.get("SMOKE_TIMEOUT_SECONDS", "120"))

# A tiny valid JPEG used only as synthetic evidence; no real camera image is needed.
TEST_JPEG = (
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////"
    "2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/"
    "xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/AP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8Af//"
    "EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Af//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Af//"
    "EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEABj8Af//Z"
)


def request(path: str, method: str = "GET", payload: dict | None = None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        BASE_URL + path,
        data=data,
        method=method,
        headers={"Authorization": f"Bearer {API_KEY}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            return response.status, response.headers, response.read()
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")
        raise RuntimeError(f"{method} {path} returned HTTP {exc.code}: {body}") from exc


def require_config():
    missing = [name for name, value in {
        "GUARD_API_URL": BASE_URL,
        "GUARD_ADMIN_API_KEY": API_KEY,
        "GUARD_TENANT_ID": TENANT_ID,
        "GUARD_TEST_SITE_ID": SITE_ID,
        "GUARD_TEST_CAMERA_ID": CAMERA_ID,
        "GUARD_TEST_ZONE_ID": ZONE_ID,
    }.items() if not value]
    if missing:
        raise SystemExit("Missing required environment variables: " + ", ".join(missing))
    for label, value in {
        "GUARD_TENANT_ID": TENANT_ID,
        "GUARD_TEST_SITE_ID": SITE_ID,
        "GUARD_TEST_CAMERA_ID": CAMERA_ID,
        "GUARD_TEST_ZONE_ID": ZONE_ID,
    }.items():
        try:
            uuid.UUID(value)
        except ValueError as exc:
            raise SystemExit(f"{label} must be a UUID") from exc
    if not (ALLOW_NOTIFICATIONS and TEST_SITE_ACK and TEST_CONTACTS_ONLY):
        raise SystemExit(
            "Safety stop: set ALLOW_REAL_NOTIFICATIONS=true, TEST_SITE_ACKNOWLEDGED=true, "
            "and TEST_CONTACTS_ONLY=true only after confirming the site and all enabled "
            "escalation contacts are dedicated test endpoints."
        )


def main():
    require_config()
    incident_id = str(uuid.uuid4())
    event = {
        "id": incident_id,
        "tenant_id": TENANT_ID,
        "site_id": SITE_ID,
        "camera_id": CAMERA_ID,
        "zone_id": ZONE_ID,
        "severity": "high",
        "event_type": "synthetic_smoke_test",
        "description": "Synthetic Melyqra Guard incident flow verification.",
        "confidence": 0.99,
        "detected_at": datetime.now(timezone.utc).isoformat(),
        "snapshot_base64": base64.b64encode(base64.b64decode(TEST_JPEG)).decode(),
        "metadata": {"synthetic": True, "test_run": "incident-to-operator-smoke"},
    }

    status, _, _ = request("/api/v1/edge/events", "POST", event)
    if status not in (200, 202, 204):
        raise RuntimeError(f"Unexpected event-ingestion status: {status}")
    print(f"PASS event accepted: {incident_id}")

    deadline = time.time() + TIMEOUT_SECONDS
    incident_found = False
    evidence_ok = False
    deliveries = []
    while time.time() < deadline:
        _, _, body = request("/api/v1/incidents?status=open&limit=200")
        rows = json.loads(body)
        incident_found = any(row.get("id") == incident_id for row in rows)
        if incident_found:
            print("PASS incident visible in operator API")
            try:
                _, headers, evidence = request(f"/api/v1/incidents/{incident_id}/evidence")
                evidence_ok = evidence.startswith(b"\xff\xd8") and "image/jpeg" in headers.get("Content-Type", "")
            except RuntimeError:
                evidence_ok = False
            if evidence_ok:
                print("PASS incident snapshot retrievable and JPEG-typed")
            _, _, delivery_body = request(f"/api/v1/incidents/{incident_id}/deliveries")
            deliveries = json.loads(delivery_body)
            sent_channels = {
                row.get("channel") for row in deliveries if row.get("status") == "sent"
            }
            if sent_channels and REQUIRED_CHANNELS.issubset(sent_channels):
                print("PASS required notification channel(s) delivered")
                break
            if sent_channels and not REQUIRED_CHANNELS:
                print("PASS at least one operator notification delivery recorded as sent")
                break
        time.sleep(3)

    if not incident_found:
        raise RuntimeError("Incident was not visible to the operator API before timeout")
    if not evidence_ok:
        raise RuntimeError("Incident snapshot could not be retrieved as a JPEG")
    sent_channels = {
        row.get("channel") for row in deliveries if row.get("status") == "sent"
    }
    if not sent_channels:
        raise RuntimeError(
            "No successful notification delivery was recorded. Check the escalator, "
            "test contact configuration, provider credentials and delivery logs."
        )
    missing_channels = REQUIRED_CHANNELS - sent_channels
    if missing_channels:
        raise RuntimeError(
            "Required notification channel(s) did not report a successful delivery: "
            + ", ".join(sorted(missing_channels))
        )
    print("PASS sent notification channel(s): " + ", ".join(sorted(sent_channels)))
    print("SMOKE TEST PASSED")
    print(json.dumps({"incident_id": incident_id, "deliveries": deliveries}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"SMOKE TEST FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
