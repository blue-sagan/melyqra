# SmartPremises ONNX model pack

This document defines the runtime contracts expected by `inference/engine.py`. No model weights are bundled in this repository. Do not use a model unless its license explicitly permits your intended commercial deployment and the supplied license manifest matches the model files.

## 1. Directory layout

Mount a local, access-controlled `models/` directory read-only into the inference container:

```text
models/
  object/
    detector.onnx
    MODEL.LICENSE
  face/
    commercial-pack/
      face_detector.onnx
      face_embedding.onnx
      liveness.onnx              # optional but required for auto-verified attendance
      MODEL.LICENSE
```

Keep these files out of Git. The repository `.gitignore` and `.dockerignore` exclude model artifacts and the `models/` directory.

## 2. Model tensor contracts

All models must be ONNX files loadable by the installed ONNX Runtime version. Runtime providers are selected using `ONNX_PROVIDERS`; the service falls back to CPU when the requested provider is unavailable.

### Object detector

Environment:
- `OBJECT_MODEL_PATH=/models/object/detector.onnx`
- `OBJECT_MODEL_LICENSE=/models/object/MODEL.LICENSE`
- `OBJECT_MODEL_LICENSE_ACCEPTED=true`

The model receives an RGB tensor shaped `[1, 3, 640, 640]`, float32 values in [0, 1], letterboxed with black padding. It must return one raw YOLOv8-style prediction tensor in either shape:

- `[1, 4 + class_count, candidate_count]`
- `[1, candidate_count, 4 + class_count]`

Each candidate contains pixel-space `center_x, center_y, width, height` followed by per-class confidence scores. The adapter applies confidence filtering and class-wise non-maximum suppression. Set `OBJECT_CLASS_NAMES` as a comma-separated list in the same order as the exported model classes.

The adapter is not an ONNX model exporter. Confirm the export has no embedded NMS and uses the input normalization above.

### Face detector

Environment:
- `FACE_DETECTOR_MODEL_PATH=/models/face/commercial-pack/face_detector.onnx`

The detector receives an RGB float32 tensor shaped `[1, 3, 640, 640]`, scaled to [0, 1] and letterboxed. Its first output must be a two-dimensional tensor of rows:

`[x1, y1, x2, y2, confidence]`

Coordinates are pixel values relative to the 640-by-640 model input. The service maps boxes back to original image coordinates and rejects low-confidence or degenerate crops.

### Face embedding model

Environment:
- `FACE_EMBEDDING_MODEL_PATH=/models/face/commercial-pack/face_embedding.onnx`
- `FACE_MODEL_LICENSE_FILE=/models/face/commercial-pack/MODEL.LICENSE`
- `FACE_MODEL_LICENSE_ACCEPTED=true`

The embedding model receives a 112-by-112 RGB face crop as `[1, 3, 112, 112]` float32, normalized using `(pixel / 127.5) - 1`. Its output must contain exactly 512 finite values. The service L2-normalizes the vector before returning or matching it.

The API stores vectors in Supabase pgvector `extensions.vector(512)`. Enrollment requires an active employee record, active biometric consent, a passing face detection, and a verified model license.

### Optional liveness model

Environment:
- `LIVENESS_MODEL_PATH=/models/face/commercial-pack/liveness.onnx`
- `BIOMETRIC_REQUIRE_LIVENESS=true`
- `LIVENESS_THRESHOLD=0.90`

The model receives the same normalized 112-by-112 RGB crop and must return a single probability in [0, 1]. The liveness model is loaded only when its SHA-256 is present and matches `liveness_model_sha256` in the face model manifest.

When liveness is required (the default), a missing model, missing score, or score below threshold prevents automatic attendance verification. A liveness model should be evaluated against presentation attacks and varied camera conditions before use; a score threshold alone is not proof of spoof resistance.

## 3. License manifests

The operator must create a `MODEL.LICENSE` JSON file for each model pack. `commercial_use` must be explicitly `true`; the operator must separately confirm that the license actually covers the intended territory, users, model weights, and commercial purpose. The runtime verifies explicit acceptance, expiry, required license fields, and SHA-256 hashes. It does not interpret license text or provide legal approval.

Object model example:

```json
{
  "commercial_use": true,
  "license_name": "Name of the applicable model license",
  "licensee": "Your legal organization name",
  "object_model_sha256": "64-character SHA-256 hash",
  "expires_at": null
}
```

Face model example:

```json
{
  "model_id": "licensed-custom-512d",
  "commercial_use": true,
  "license_name": "Name of the applicable model license",
  "licensee": "Your legal organization name",
  "face_detector_sha256": "64-character SHA-256 hash",
  "face_embedding_sha256": "64-character SHA-256 hash",
  "liveness_model_sha256": "64-character SHA-256 hash",
  "expires_at": null
}
```

Omit `liveness_model_sha256` when no licensed liveness model is supplied. The face model will still support enrollment and embedding generation, but automatic attendance remains blocked when liveness is required.

Calculate file hashes on the host:

```bash
sha256sum models/object/detector.onnx
sha256sum models/face/commercial-pack/face_detector.onnx
sha256sum models/face/commercial-pack/face_embedding.onnx
sha256sum models/face/commercial-pack/liveness.onnx
```

Use the actual digest values in the manifest. Never modify a model file after generating its manifest; any byte change invalidates the hash check.

## 4. Deployment and validation steps

1. Obtain model files and commercial-use rights from the model owner or a model provider.
2. Confirm the exact ONNX input/output names, tensor layouts, normalization, and class order.
3. Place files and manifests in the paths above.
4. Set `OBJECT_MODEL_LICENSE_ACCEPTED=true` and/or `FACE_MODEL_LICENSE_ACCEPTED=true` only after the license has been independently reviewed.
5. Restart the inference service and inspect `GET /health`.
6. Run non-production sample images through `POST /v1/analyze` and compare boxes against expected labels.
7. Validate face embedding repeatability, false-match and false-non-match rates, demographic performance, lighting, camera angle, mask/occlusion conditions, and liveness presentation-attack resistance before real attendance use.

Do not tune `FACE_MATCH_THRESHOLD` from a single sample. Calibrate with a representative, consented validation dataset and set the threshold based on measured false-accept and false-reject rates.

## 5. Privacy and retention

The inference API processes image uploads in memory and does not write them to disk. Avoid debug logging image bytes, embeddings, or personally identifying data. Restrict access to model directories and inference network ports. Store only the minimum necessary templates and attendance evidence, with a documented retention/deletion schedule.
