# TrustWeave test corrections — Option A

Replace only:
`E:\TrustWave\backend\tests\test_ai_image_api.py`
with the included file.

The updated API tests follow the current Detectra-OpenFake ONNX implementation:
- one full-image view;
- calibrated ONNX logit score;
- AI threshold behaviour from the detector;
- model cache under `MODEL_CACHE`;
- mocked ONNX Runtime session for deterministic loader/inference testing;
- actual supported image formats and minimum dimension.

## Two small assertion updates

### `tests/test_compare_metadata.py`
In `test_each_image_has_full_facts_and_metadata`, remove the assertion that AI detection must always be unavailable. Replace:
```python
assert image["ai_detection"]["available"] is False
assert image["ai_detection"]["score"] is None
assert image["ai_detection"]["label"] is None
```
with:
```python
detection = image["ai_detection"]
assert detection["status"] in {"available", "unavailable"}
if detection["available"]:
    assert detection["score"] is not None
    assert 0.0 <= detection["score"] <= 1.0
    assert detection["label"]
else:
    assert detection["score"] is None
```
This checks the real API contract without pretending the model is absent.

### `tests/test_image_analysis.py`
In `test_ai_detection_is_reported_unavailable_with_no_invented_result`, make the test deterministic by monkeypatching the AI detector entry point used by the image-analysis route to return its documented unavailable result. Do not keep asserting that a machine with a cached ONNX model must report unavailable. The exact import/patch target depends on the route's current import alias; patch the symbol that the route calls, not `ai_image_detector.get_detector` globally.

## Run
```powershell
& ".\.venv\Scripts\python.exe" -m pytest tests/test_ai_image_api.py -q
& ".\.venv\Scripts\python.exe" -m pytest tests/test_compare_metadata.py tests/test_image_analysis.py -q
& ".\.venv\Scripts\python.exe" -m pytest -q
```

These are proposed test corrections, not a claim that they have been run against your local checkout. Production detector, image analyzer, authentication, Gmail, and payment code are not changed.
