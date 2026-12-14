import numpy as np
import pytest

from inference.engine import non_max_suppression, parse_yolo_output


def test_nms_keeps_highest_confidence_overlapping_box():
    boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11], [30, 30, 40, 40]], dtype=np.float32)
    scores = np.array([0.9, 0.7, 0.8], dtype=np.float32)
    assert non_max_suppression(boxes, scores, threshold=0.4) == [0, 2]


def test_yolo_decoder_outputs_normalized_box_and_label(monkeypatch):
    monkeypatch.setenv("OBJECT_CLASS_NAMES", "person,car")
    raw = np.array([[[50.0], [50.0], [20.0], [20.0], [0.9], [0.1]]], dtype=np.float32)
    result = parse_yolo_output(raw, image_width=100, image_height=100, confidence_threshold=0.3)
    assert len(result) == 1
    assert result[0]["class_name"] == "person"
    assert result[0]["bbox"]["left"] == pytest.approx(0.4)
    assert result[0]["bbox"]["top"] == pytest.approx(0.4)
    assert result[0]["bbox"]["right"] == pytest.approx(0.6)
    assert result[0]["bbox"]["bottom"] == pytest.approx(0.6)


def test_yolo_decoder_rejects_wrong_output_rank():
    with pytest.raises(ValueError):
        parse_yolo_output(np.zeros((1, 3, 4), dtype=np.float32), 640, 480)


def test_object_model_requires_explicit_acceptance_and_matching_sha256(tmp_path):
    import hashlib
    import json

    from inference.engine import load_commercial_object_license

    model = tmp_path / "detector.onnx"
    model.write_bytes(b"licensed-object-model")
    manifest = {
        "commercial_use": True,
        "license_name": "Example commercial license",
        "licensee": "Melyqra Tech",
        "object_model_sha256": hashlib.sha256(model.read_bytes()).hexdigest(),
    }
    license_file = tmp_path / "MODEL.LICENSE"
    license_file.write_text(json.dumps(manifest), encoding="utf-8")

    assert not load_commercial_object_license(license_file, model, accepted=False)
    assert load_commercial_object_license(license_file, model, accepted=True)

    model.write_bytes(b"changed-model-bytes")
    assert not load_commercial_object_license(license_file, model, accepted=True)


def test_face_license_binds_both_face_models_to_manifest(tmp_path):
    import hashlib
    import json

    from inference.engine import load_commercial_face_license

    detector = tmp_path / "face_detector.onnx"
    embedder = tmp_path / "face_embedding.onnx"
    detector.write_bytes(b"licensed-face-detector")
    embedder.write_bytes(b"licensed-face-embedding")
    manifest = {
        "model_id": "licensed-custom-512d",
        "commercial_use": True,
        "license_name": "Example commercial face license",
        "licensee": "Melyqra Tech",
        "face_detector_sha256": hashlib.sha256(detector.read_bytes()).hexdigest(),
        "face_embedding_sha256": hashlib.sha256(embedder.read_bytes()).hexdigest(),
    }
    license_file = tmp_path / "MODEL.LICENSE"
    license_file.write_text(json.dumps(manifest), encoding="utf-8")

    assert load_commercial_face_license(
        license_file, detector, embedder, accepted=True
    ).model_id == "licensed-custom-512d"

    embedder.write_bytes(b"tampered-face-embedding")
    assert load_commercial_face_license(
        license_file, detector, embedder, accepted=True
    ) is None
