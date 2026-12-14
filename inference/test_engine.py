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
