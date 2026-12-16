# Controlled incident-to-operator smoke test

`scripts/guard-incident-smoke-test.py` submits a synthetic event through the
same authenticated endpoint used by edge camera nodes, then verifies that the
incident appears in the operator API, its JPEG evidence is retrievable, and
at least one notification delivery is recorded as sent.

## Safety

**This test can send real alerts.** It deliberately refuses to run unless all
three acknowledgements are set:

- `ALLOW_REAL_NOTIFICATIONS=true`
- `TEST_SITE_ACKNOWLEDGED=true`
- `TEST_CONTACTS_ONLY=true`

Before running, create a dedicated test site, camera and zone. Ensure every
enabled escalation contact for that site points only to test devices, inboxes
or WhatsApp test recipients. Do not use a live security site or real emergency
contacts. The test does not create or modify cameras, zones, contacts, or tenant
records.

## Required environment

- `GUARD_API_URL`: HTTPS base URL for the Rust API.
- `GUARD_ADMIN_API_KEY`: administrator key for the dedicated test tenant.
- `GUARD_TENANT_ID`: tenant UUID.
- `GUARD_TEST_SITE_ID`: dedicated test site UUID.
- `GUARD_TEST_CAMERA_ID`: camera record UUID assigned to the test site.
- `GUARD_TEST_ZONE_ID`: zone record UUID assigned to the test camera.
- The three safety acknowledgements above.

Optional: `SMOKE_TIMEOUT_SECONDS` (default 120).

To require a specific provider during the test, set one or more of:
- `REQUIRE_WEB_PUSH_DELIVERY=true`
- `REQUIRE_ANDROID_FCM_DELIVERY=true`
- `REQUIRE_EMAIL_DELIVERY=true`
- `REQUIRE_WHATSAPP_DELIVERY=true`

When set, the test fails unless that channel records a delivery with status `sent`. Use only channels configured to dedicated test endpoints.

Run:

```bash
python scripts/guard-incident-smoke-test.py
```

## What it verifies

1. Authenticated edge event ingestion accepts the synthetic event.
2. The incident is visible through the operator incidents API.
3. The associated JPEG snapshot can be retrieved with the expected content type.
4. At least one notification delivery is recorded as `sent`.

This verifies the backend ingestion-to-notification path with a synthetic event.
It does **not** prove physical RTSP camera detection, Android FCM delivery, or
production reliability. Those require a connected camera, a configured FCM
project/device, and a separately approved live test.
