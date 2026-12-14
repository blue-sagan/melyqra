# melyqra
High-throughput Rust &amp; AI CCTV analytics platform that turns existing IP cameras into an active security, automated voice-escalation, and biometric staff attendance system—featuring RTSP stream ingestion, polygon intrusion zones, InsightFace clock-in/out, and VoIP/GSM call escalation.
# 🛡️ SmartPremises AI — Rust-Powered CCTV Security, Voice Escalation & Biometric Attendance

An end-to-end, plug-and-play AI video analytics platform that connects directly to a business's existing IP cameras and NVRs via RTSP—eliminating the need for new camera hardware or standalone fingerprint clock-in terminals.

Built with a **hybrid Rust + GPU Inference architecture**, the system pairs Rust's high-concurrency, zero-GC stream ingestion and offline resilience with ONNX/TensorRT computer vision and 512-D facial embeddings.

---

## ✨ Key Capabilities

* **🔌 Plug-and-Play RTSP Ingestion (Rust):** Multi-camera async stream reader (`tokio` + FFmpeg/GStreamer) with automatic reconnection, configurable FPS throttling (2–5 FPS), and SQLite local offline buffering when site internet drops.
* **🚨 Real-Time Intrusion & Safety Analytics:** Polygon restricted zones, virtual tripwires, and after-hours movement detection using commercial-permissive detectors (`RT-DETR` / `YOLOv8` + `ByteTrack`).
* **📞 Hybrid Free-First Voice Call Escalation:**
  * **Primary (Zero-Cost VoIP):** Places an instant VoIP call via Telegram / WebRTC while dispatching an annotated snapshot and 5-second video clip.
  * **Fallback (GSM Cellular IVR):** Automatically escalates to sequential cellular phone calls (Africa's Talking / Twilio with DTMF keypad prompts) if the primary VoIP call goes unanswered during armed/quiet hours.
* **👤 Biometric Staff Time & Attendance:** Two-stage facial recognition (`InsightFace` / ArcFace 512-D embeddings stored in PostgreSQL `pgvector`) with shift clock-in/clock-out debounce windows, passive anti-spoofing, and automated 8:30 AM daily roll-call summaries.
* **📊 Multi-Tenant Admin Dashboard:** Configure camera polygon zones, armed schedules, staff biometric enrollment (with consent tracking), incident logs, and CSV/Excel payroll exports.

---

## 🏗️ System Architecture

```text
[Existing IP Cameras / NVR (RTSP)]
               │
               ▼
┌─────────────────────────────────────────┐
│  Rust Edge / Ingestion Worker           │
│  • Async RTSP Frame Sampler (2–5 FPS)   │
│  • Polygon Zone & Cooldown Engine       │
│  • SQLite Offline Sync Queue            │
└──────────────┬──────────────────────────┘
               │
       ┌───────┴───────┐
       ▼               ▼
[Object/Zone AI]  [InsightFace 512-D]
 (RT-DETR/YOLO)    (Attendance Match)
       │               │
       └───────┬───────┘
               ▼
┌─────────────────────────────────────────┐
│  Backend API & Escalation Orchestrator  │
│  • PostgreSQL + pgvector Storage        │
│  • Free VoIP Call + WhatsApp Snapshot   │
│  • Sequential GSM Call Fallback (IVR)   │
└─────────────────────────────────────────┘
