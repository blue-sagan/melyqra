from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timezone
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from PIL import Image


@dataclass(frozen=True)
class FaceLicense:
    model_id: str
    license_name: str
    licensee: str
    embedding_sha256: str
    detector_sha256: str
    liveness_sha256: str | None


@dataclass
class FaceObservation:
    bbox: dict[str, float]
    embedding: list[float]
    detection_confidence: float
    live_score: float | None


def available_providers() -> list[str]:
    requested = os.getenv("ONNX_PROVIDERS", "CPUExecutionProvider").split(",")
    available = set(ort.get_available_providers())
    selected = [provider.strip() for provider in requested if provider.strip() in available]
    return selected or ["CPUExecutionProvider"]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _manifest_is_current(manifest: dict[str, Any]) -> bool:
    expires_at = manifest.get("expires_at")
    if expires_at in (None, ""):
        return True
    if not isinstance(expires_at, str):
        return False
    try:
        expiry = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
        if expiry.tzinfo is None:
            expiry = expiry.replace(tzinfo=timezone.utc)
        return expiry > datetime.now(timezone.utc)
    except ValueError:
        return False


def _read_manifest(path: Path, accepted: bool) -> dict[str, Any] | None:
    if not accepted or not path.is_file():
        return None
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(manifest, dict):
        return None
    if manifest.get("commercial_use") is not True:
        return None
    if not isinstance(manifest.get("license_name"), str) or not manifest["license_name"].strip():
        return None
    if not isinstance(manifest.get("licensee"), str) or not manifest["licensee"].strip():
        return None
    if not _manifest_is_current(manifest):
        return None
    return manifest


def load_commercial_object_license(
    license_path: Path,
    model_path: Path,
    accepted: bool,
) -> bool:
    manifest = _read_manifest(license_path, accepted)
    if not manifest or not model_path.is_file():
        return False
    expected = str(manifest.get("object_model_sha256", "")).lower()
    return bool(expected) and sha256_file(model_path) == expected


def load_commercial_face_license(
    license_path: Path,
    detector_path: Path,
    embedding_path: Path,
    accepted: bool,
    liveness_path: Path | None = None,
) -> FaceLicense | None:
    """Verify explicit operator acceptance and the model-file hashes.

    This is a technical gate, not a legal determination. The operator must
    obtain a license that actually grants the intended commercial use.
    """
    manifest = _read_manifest(license_path, accepted)
    if not manifest or not detector_path.is_file() or not embedding_path.is_file():
        return None
    model_id = manifest.get("model_id")
    if not isinstance(model_id, str) or not model_id.strip():
        return None

    detector_hash = sha256_file(detector_path)
    embedding_hash = sha256_file(embedding_path)
    expected_detector = str(manifest.get("face_detector_sha256", "")).lower()
    expected_embedding = str(manifest.get("face_embedding_sha256", "")).lower()
    if detector_hash != expected_detector or embedding_hash != expected_embedding:
        return None

    liveness_hash: str | None = None
    if liveness_path and liveness_path.is_file():
        expected_liveness = str(manifest.get("liveness_model_sha256", "")).lower()
        actual_liveness = sha256_file(liveness_path)
        if expected_liveness and actual_liveness == expected_liveness:
            liveness_hash = actual_liveness

    return FaceLicense(
        model_id=model_id.strip(),
        license_name=manifest["license_name"].strip(),
        licensee=manifest["licensee"].strip(),
        embedding_sha256=embedding_hash,
        detector_sha256=detector_hash,
        liveness_sha256=liveness_hash,
    )

def letterbox_rgb(image: Image.Image, size: int) -> tuple[np.ndarray, tuple[float, float, float, float]]:
    """Resize to a square and pad with black, returning scale and offsets."""
    image = image.convert("RGB")
    width, height = image.size
    scale = min(size / width, size / height)
    resized_w = max(1, round(width * scale))
    resized_h = max(1, round(height * scale))
    resized = image.resize((resized_w, resized_h), Image.Resampling.BILINEAR)
    canvas = Image.new("RGB", (size, size), (0, 0, 0))
    offset_x = (size - resized_w) // 2
    offset_y = (size - resized_h) // 2
    canvas.paste(resized, (offset_x, offset_y))
    array = np.asarray(canvas, dtype=np.float32) / 255.0
    return array, (scale, float(offset_x), float(offset_y), float(size))


def non_max_suppression(
    boxes: np.ndarray,
    scores: np.ndarray,
    threshold: float = 0.45,
    limit: int = 100,
) -> list[int]:
    if boxes.size == 0:
        return []
    x1, y1, x2, y2 = boxes.T
    areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    order = np.argsort(scores)[::-1]
    selected: list[int] = []
    while order.size and len(selected) < limit:
        current = int(order[0])
        selected.append(current)
        if order.size == 1:
            break
        rest = order[1:]
        xx1 = np.maximum(x1[current], x1[rest])
        yy1 = np.maximum(y1[current], y1[rest])
        xx2 = np.minimum(x2[current], x2[rest])
        yy2 = np.minimum(y2[current], y2[rest])
        intersection = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        union = areas[current] + areas[rest] - intersection
        iou = np.divide(intersection, union, out=np.zeros_like(intersection), where=union > 0)
        order = rest[iou <= threshold]
    return selected


def parse_yolo_output(
    output: np.ndarray,
    image_width: int,
    image_height: int,
    confidence_threshold: float = 0.35,
) -> list[dict[str, Any]]:
    """Decode a YOLOv8-style raw output tensor (xywh + class scores).

    The exported ONNX graph must return a single raw prediction tensor shaped
    [1, 4 + classes, candidates] or [1, candidates, 4 + classes], without NMS.
    """
    prediction = np.asarray(output, dtype=np.float32)
    if prediction.ndim == 3:
        prediction = prediction[0]
    if prediction.ndim != 2:
        raise ValueError("object model output must be a rank-2 prediction tensor")
    if prediction.shape[0] >= 6 and (
        prediction.shape[1] < 6 or prediction.shape[0] < prediction.shape[1]
    ):
        # YOLOv8's common export is [channels, candidates], including
        # the small-candidate case where the second dimension is < 6.
        prediction = prediction.T
    if prediction.shape[1] < 5:
        raise ValueError("object model output must include box coordinates and class scores")

    xywh = prediction[:, :4]
    class_scores = prediction[:, 4:]
    class_ids = np.argmax(class_scores, axis=1)
    scores = class_scores[np.arange(class_scores.shape[0]), class_ids]
    valid = np.isfinite(scores) & np.isfinite(xywh).all(axis=1) & (scores >= confidence_threshold)
    xywh = xywh[valid]
    scores = scores[valid]
    class_ids = class_ids[valid]
    if not len(scores):
        return []

    boxes = np.empty((len(xywh), 4), dtype=np.float32)
    boxes[:, 0] = xywh[:, 0] - xywh[:, 2] / 2
    boxes[:, 1] = xywh[:, 1] - xywh[:, 3] / 2
    boxes[:, 2] = xywh[:, 0] + xywh[:, 2] / 2
    boxes[:, 3] = xywh[:, 1] + xywh[:, 3] / 2

    labels = os.getenv("OBJECT_CLASS_NAMES", "person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic_light,fire_hydrant,stop_sign,parking_meter,bench,bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports_ball,kite,baseball_bat,baseball_glove,skateboard,surfboard,tennis_racket,bottle,wine_glass,cup,fork,knife,spoon,bowl,banana,apple,sandwich,orange,broccoli,carrot,hot_dog,pizza,donut,cake,chair,couch,potted_plant,bed,dining_table,toilet,tv,laptop,mouse,remote,keyboard,cell_phone,microwave,oven,toaster,sink,refrigerator,book,clock,vase,scissors,teddy_bear,hair_drier,toothbrush").split(",")
    detections: list[dict[str, Any]] = []
    for class_id in np.unique(class_ids):
        indices = np.flatnonzero(class_ids == class_id)
        for index in non_max_suppression(boxes[indices], scores[indices]):
            box = boxes[indices[index]]
            left = float(np.clip(box[0] / image_width, 0.0, 1.0))
            top = float(np.clip(box[1] / image_height, 0.0, 1.0))
            right = float(np.clip(box[2] / image_width, 0.0, 1.0))
            bottom = float(np.clip(box[3] / image_height, 0.0, 1.0))
            if left >= right or top >= bottom:
                continue
            class_number = int(class_id)
            detections.append({
                "class_name": labels[class_number] if class_number < len(labels) else f"class_{class_number}",
                "confidence": float(scores[indices[index]]),
                "bbox": {"left": left, "top": top, "right": right, "bottom": bottom},
                "track_id": None,
            })
    return detections


class ObjectDetector:
    def __init__(self, model_path: Path):
        self.session = ort.InferenceSession(str(model_path), providers=available_providers())
        self.input_name = self.session.get_inputs()[0].name
        shape = self.session.get_inputs()[0].shape
        self.input_size = int(shape[-1]) if isinstance(shape[-1], int) else 640
        self.confidence_threshold = float(os.getenv("OBJECT_CONFIDENCE_THRESHOLD", "0.35"))

    def detect(self, image: Image.Image) -> list[dict[str, Any]]:
        original_width, original_height = image.size
        array, (scale, offset_x, offset_y, _) = letterbox_rgb(image, self.input_size)
        tensor = np.transpose(array, (2, 0, 1))[None, ...].astype(np.float32)
        output = self.session.run(None, {self.input_name: tensor})[0]
        predictions = parse_yolo_output(
            output,
            self.input_size,
            self.input_size,
            self.confidence_threshold,
        )
        converted: list[dict[str, Any]] = []
        for item in predictions:
            box = item["bbox"]
            # Convert normalized model-square coordinates back through the
            # letterbox transform to original-frame normalized coordinates.
            left = (box["left"] * self.input_size - offset_x) / scale / original_width
            top = (box["top"] * self.input_size - offset_y) / scale / original_height
            right = (box["right"] * self.input_size - offset_x) / scale / original_width
            bottom = (box["bottom"] * self.input_size - offset_y) / scale / original_height
            left = float(np.clip(left, 0.0, 1.0))
            top = float(np.clip(top, 0.0, 1.0))
            right = float(np.clip(right, 0.0, 1.0))
            bottom = float(np.clip(bottom, 0.0, 1.0))
            if left < right and top < bottom:
                item["bbox"] = {"left": left, "top": top, "right": right, "bottom": bottom}
                converted.append(item)
        return converted


class FaceEngine:
    def __init__(
        self,
        detector_path: Path,
        embedding_path: Path,
        license: FaceLicense,
        liveness_path: Path | None,
    ):
        providers = available_providers()
        self.detector = ort.InferenceSession(str(detector_path), providers=providers)
        self.embedder = ort.InferenceSession(str(embedding_path), providers=providers)
        self.detector_input = self.detector.get_inputs()[0].name
        self.embedding_input = self.embedder.get_inputs()[0].name
        self.model_id = license.model_id
        self.liveness = None
        if liveness_path and liveness_path.is_file():
            self.liveness = ort.InferenceSession(str(liveness_path), providers=providers)
            self.liveness_input = self.liveness.get_inputs()[0].name

    def _face_boxes(self, image: Image.Image) -> list[tuple[float, float, float, float, float]]:
        width, height = image.size
        array, (scale, offset_x, offset_y, _) = letterbox_rgb(image, 640)
        tensor = np.transpose(array, (2, 0, 1))[None, ...].astype(np.float32)
        output = np.asarray(self.detector.run(None, {self.detector_input: tensor})[0], dtype=np.float32)
        if output.ndim == 3:
            output = output[0]
        if output.ndim != 2:
            raise ValueError("face detector output must be a rank-2 Nx5 tensor")
        if output.shape[1] != 5 and output.shape[0] == 5:
            output = output.T
        if output.shape[1] != 5:
            raise ValueError("face detector output contract is Nx5: x1,y1,x2,y2,confidence")

        found: list[tuple[float, float, float, float, float]] = []
        for row in output:
            if not np.isfinite(row).all() or float(row[4]) < 0.55:
                continue
            left, top, right, bottom, confidence = map(float, row)
            left = (left - offset_x) / scale
            right = (right - offset_x) / scale
            top = (top - offset_y) / scale
            bottom = (bottom - offset_y) / scale
            left = max(0.0, min(float(width), left))
            right = max(0.0, min(float(width), right))
            top = max(0.0, min(float(height), top))
            bottom = max(0.0, min(float(height), bottom))
            if right > left and bottom > top:
                found.append((left, top, right, bottom, confidence))
        return found

    def _embed(self, crop: Image.Image) -> np.ndarray:
        resized = crop.convert("RGB").resize((112, 112), Image.Resampling.BILINEAR)
        array = np.asarray(resized, dtype=np.float32)
        tensor = ((array / 127.5) - 1.0).transpose(2, 0, 1)[None, ...].astype(np.float32)
        result = np.asarray(self.embedder.run(None, {self.embedding_input: tensor})[0], dtype=np.float32).reshape(-1)
        if result.size != 512 or not np.isfinite(result).all():
            raise ValueError("face embedding model must return exactly 512 finite values")
        norm = float(np.linalg.norm(result))
        if norm <= 1e-8:
            raise ValueError("face embedding model returned a zero vector")
        return result / norm

    def _liveness_score(self, crop: Image.Image) -> float | None:
        if self.liveness is None:
            return None
        resized = crop.convert("RGB").resize((112, 112), Image.Resampling.BILINEAR)
        array = np.asarray(resized, dtype=np.float32)
        tensor = ((array / 127.5) - 1.0).transpose(2, 0, 1)[None, ...].astype(np.float32)
        value = float(np.asarray(self.liveness.run(None, {self.liveness_input: tensor})[0]).reshape(-1)[0])
        if not np.isfinite(value) or not 0.0 <= value <= 1.0:
            raise ValueError("liveness model must return a probability between 0 and 1")
        return value

    def extract(self, image: Image.Image) -> list[FaceObservation]:
        faces: list[FaceObservation] = []
        for left, top, right, bottom, confidence in self._face_boxes(image):
            crop = image.crop((int(left), int(top), int(right), int(bottom)))
            if crop.width < 32 or crop.height < 32:
                continue
            embedding = self._embed(crop)
            faces.append(FaceObservation(
                bbox={
                    "left": left / image.width,
                    "top": top / image.height,
                    "right": right / image.width,
                    "bottom": bottom / image.height,
                },
                embedding=[float(value) for value in embedding],
                detection_confidence=float(confidence),
                live_score=self._liveness_score(crop),
            ))
        return faces

    def extract_one(self, image: Image.Image) -> FaceObservation:
        faces = self.extract(image)
        if len(faces) != 1:
            raise ValueError("enrollment image must contain exactly one detectable face")
        if faces[0].detection_confidence < 0.70:
            raise ValueError("face detection quality is too low for enrollment")
        return faces[0]


class InferenceEngine:
    def __init__(self):
        self.object_detector: ObjectDetector | None = None
        self.face_engine: FaceEngine | None = None
        self.load_error: str | None = None
        object_path = Path(os.getenv("OBJECT_MODEL_PATH", "/models/object/detector.onnx"))
        object_license_path = Path(os.getenv("OBJECT_MODEL_LICENSE", "/models/object/MODEL.LICENSE"))
        object_accepted = os.getenv("OBJECT_MODEL_LICENSE_ACCEPTED", "false").lower() == "true"
        if load_commercial_object_license(object_license_path, object_path, object_accepted):
            self.object_detector = ObjectDetector(object_path)

        face_dir = Path(os.getenv("FACE_MODEL_DIR", "/models/face/commercial-pack"))
        detector_path = Path(os.getenv("FACE_DETECTOR_MODEL_PATH", str(face_dir / "face_detector.onnx")))
        embedding_path = Path(os.getenv("FACE_EMBEDDING_MODEL_PATH", str(face_dir / "face_embedding.onnx")))
        license_path = Path(os.getenv("FACE_MODEL_LICENSE_FILE", str(face_dir / "MODEL.LICENSE")))
        accepted = os.getenv("FACE_MODEL_LICENSE_ACCEPTED", "false").lower() == "true"
        liveness_value = os.getenv("LIVENESS_MODEL_PATH", "").strip()
        liveness_path = Path(liveness_value) if liveness_value else None
        license = load_commercial_face_license(
            license_path, detector_path, embedding_path, accepted, liveness_path
        )
        if license:
            if not license.liveness_sha256:
                liveness_path = None
            self.face_engine = FaceEngine(detector_path, embedding_path, license, liveness_path)

    def health(self) -> dict[str, Any]:
        return {
            "ok": self.object_detector is not None,
            "service": "smartpremises-inference",
            "object_model_loaded": self.object_detector is not None,
            "licensed_face_model_loaded": self.face_engine is not None,
            "liveness_model_loaded": bool(self.face_engine and self.face_engine.liveness),
            "providers": available_providers(),
        }

    def analyze(self, image: Image.Image, include_faces: bool) -> dict[str, Any]:
        if self.object_detector is None:
            raise RuntimeError("licensed object detector ONNX model is not installed")
        detections = self.object_detector.detect(image)
        faces = self.face_engine.extract(image) if include_faces and self.face_engine else []
        return {
            "detections": detections,
            "faces": [face.__dict__ for face in faces],
        }

    def enroll_face(self, image: Image.Image, model_id: str) -> dict[str, Any]:
        if self.face_engine is None:
            raise RuntimeError("commercially licensed face model pack is not accepted or installed")
        if model_id != self.face_engine.model_id:
            raise ValueError("requested model ID does not match the verified model license")
        face = self.face_engine.extract_one(image)
        return {
            "embedding": face.embedding,
            "quality_score": face.detection_confidence,
            "model_id": self.face_engine.model_id,
            "license_verified": True,
        }
