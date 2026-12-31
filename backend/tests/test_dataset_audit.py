"""Dataset Quality & Bias Monitor: duplicates, leakage across classes and splits, and format/size confounds."""

import csv
import json

import numpy as np
import pytest
from PIL import Image

from app.research import dataset_audit as da
from app.research import evaluate


def _picture(seed: int, size: int = 256) -> Image.Image:
    """A random 8x8 block pattern scaled up: distinct per seed, stable under resizing and JPEG."""
    blocks = np.random.default_rng(seed).integers(0, 256, (8, 8, 3), dtype=np.uint8)
    return Image.fromarray(blocks).resize((size, size), Image.NEAREST)


def _dataset(tmp_path, items, splits=None):
    """items: (relative path, label, PIL image or bytes, save kwargs). Writes the files and a manifest."""
    rows = []
    for i, (rel, label, image, kwargs) in enumerate(items):
        path = tmp_path / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(image, bytes):
            path.write_bytes(image)
        else:
            image.save(path, **kwargs)
        rows.append({"path": rel, "label": label, **({"split": splits[i]} if splits else {})})
    manifest = tmp_path / "manifest.csv"
    with manifest.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    return manifest


def _run(manifest):
    rows = evaluate.read_manifest(manifest)
    return da.audit(rows, manifest.parent, da.read_metadata(manifest, manifest.parent / "sources.csv"))


def _codes(report):
    return {w["code"]: w["severity"] for w in report["warnings"]}


def _balanced(n=6):
    """Half PNG, half JPEG in both classes: no format shortcut."""
    items = []
    for i in range(n):
        for label, offset in (("ai", 0), ("real", 100)):
            fmt = "png" if i % 2 else "jpg"
            items.append((f"{label}/{i}.{fmt}", label, _picture(offset + i), {"quality": 90} if fmt == "jpg" else {}))
    return items


def test_an_exact_duplicate_in_both_classes_is_cross_class_leakage(tmp_path):
    items = _balanced()
    items.append(("real/copy.png", "real", _picture(0), {}))
    manifest = _dataset(tmp_path, items)
    (tmp_path / "real/copy.png").write_bytes((tmp_path / "ai/0.jpg").read_bytes())  # byte-identical to ai/0.jpg
    report = _run(manifest)
    group = report["duplicates"]["exact_groups"]
    assert len(group) == 1 and group[0]["cross_class"] is True
    assert {m["path"] for m in group[0]["members"]} == {"ai/0.jpg", "real/copy.png"}
    assert _codes(report)["exact_duplicate_cross_class"] == "high"
    assert report["warnings"][0]["severity"] == "high"  # most severe first


def test_a_resized_reencoded_copy_is_a_near_duplicate(tmp_path):
    items = _balanced()
    items.append(("real/near.jpg", "real", _picture(1, size=180), {"quality": 70}))  # ai/1 smaller, recompressed
    report = _run(_dataset(tmp_path, items))
    pairs = report["duplicates"]["near_pairs"]
    assert len(pairs) == 1
    pair = pairs[0]
    assert {pair["a"]["path"], pair["b"]["path"]} == {"ai/1.png", "real/near.jpg"}
    assert pair["phash_distance"] <= da.NEAR_DUPLICATE_MAX_DISTANCE and pair["cross_class"] is True
    assert _codes(report)["near_duplicate_cross_class"] == "high"
    assert report["duplicates"]["exact_groups"] == []


def test_a_duplicate_across_splits_is_flagged_even_within_one_class(tmp_path):
    items = _balanced(4)
    items.append(("ai/again.png", "ai", _picture(2), {}))
    splits = ["train" if i < 4 else "test" for i in range(len(items) - 1)] + ["test"]
    splits[4] = "train"  # ai/2.jpg in train, its copy ai/again.png in test
    report = _run(_dataset(tmp_path, items, splits))
    leaking = [p for p in report["duplicates"]["near_pairs"] if p["cross_split"]]
    assert len(leaking) == 1 and leaking[0]["cross_class"] is False
    assert _codes(report)["near_duplicate_cross_split"] == "high"
    assert report["counts"]["splits"] and report["dataset"]["has_splits"] is True


def test_a_format_and_size_gap_between_classes_is_a_shortcut_warning(tmp_path):
    items = [(f"ai/{i}.png", "ai", _picture(i, 640), {}) for i in range(10)]
    items += [(f"real/{i}.jpg", "real", _picture(100 + i, 320), {"quality": 85}) for i in range(10)]
    report = _run(_dataset(tmp_path, items))
    codes = _codes(report)
    assert codes["shortcut_format"] == "high" and codes["shortcut_resolution"] == "high"
    assert report["attributes"]["format"]["accuracy"] == 1.0
    assert report["attributes"]["format"]["per_class"] == {"ai": {"PNG": 10}, "real": {"JPEG": 10}}
    assert report["attributes"]["resolution"]["per_class"]["real"] == {"<512 px": 10}
    assert report["class_summary"]["real"]["short_side_median_px"] == 320


def test_no_shortcut_warning_when_formats_are_balanced(tmp_path):
    report = _run(_dataset(tmp_path, _balanced()))
    assert not [w for w in report["warnings"] if w["code"].startswith("shortcut_")]
    assert report["attributes"]["format"]["lift"] == 0


def test_shortcut_strength_ignores_constant_and_rare_values():
    constant = [{"label": l, "v": "RGB"} for l in ("ai", "real") * 5]
    assert da.shortcut_strength(constant, "v")["accuracy"] == 0.5  # same as guessing
    unique = [{"label": l, "v": i} for i, l in enumerate(("ai", "real") * 5)]  # every value seen once
    assert da.shortcut_strength(unique, "v")["accuracy"] == 0.5


def test_jpeg_quality_and_camera_metadata(tmp_path):
    for quality in (50, 75, 90):
        _picture(7).save(tmp_path / f"q{quality}.jpg", quality=quality)
        with Image.open(tmp_path / f"q{quality}.jpg") as image:
            assert abs(da.estimate_jpeg_quality(image.quantization) - quality) <= 2
    exif = Image.Exif()
    exif[0x010F] = "CameraMaker"
    _picture(8).save(tmp_path / "camera.jpg", exif=exif)
    _picture(8).save(tmp_path / "plain.tif")
    assert da.inspect_image(tmp_path / "camera.jpg")["exif"] is True
    assert da.inspect_image(tmp_path / "plain.tif")["exif"] is False  # structural TIFF tags do not count
    assert da.quality_bucket(None) == "not JPEG" and da.quality_bucket(96) == "95-100"


def test_sources_metadata_groups_and_report_shape(tmp_path):
    manifest = _dataset(tmp_path, _balanced())
    with (tmp_path / "sources.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["path", "label", "generator", "architecture", "real_source"])
        for i in range(6):
            fmt = "png" if i % 2 else "jpg"
            writer.writerow([f"ai/{i}.{fmt}", "ai", f"gen{i % 2}", "GAN", "coco"])
            writer.writerow([f"real/{i}.{fmt}", "real", "", "", "LAION"])
    (tmp_path / "real/broken.png").write_bytes(b"not an image")
    with manifest.open("a", newline="", encoding="utf-8") as handle:
        handle.write("real/broken.png,real\n")
    report = _run(manifest)
    assert report["counts"]["generators"] == {"gen0": 3, "gen1": 3}
    assert report["counts"]["real_sources"] == {"LAION": 6}
    assert _codes(report)["small_generators"] == "info"
    assert report["dataset"]["unreadable"][0]["path"] == "real/broken.png"
    assert report["schema_version"] == 1 and evaluate.RESULT_ID.match(report["id"])
    assert report["method"]["models_loaded"] is False
    text = json.dumps(report)  # JSON-ready, and no absolute local paths
    assert str(tmp_path) not in text and str(tmp_path).replace("\\", "/") not in text


def test_cli_saves_the_report(tmp_path, monkeypatch, capsys):
    manifest = _dataset(tmp_path / "data", _balanced(2))
    monkeypatch.setattr(da, "AUDITS_DIR", tmp_path / "audits")
    da.main(["--manifest", str(manifest)])
    saved = list((tmp_path / "audits").glob("*.json"))
    assert len(saved) == 1 and json.loads(saved[0].read_text())["dataset"]["audited"] == 4
    assert "images audited" in capsys.readouterr().out


@pytest.mark.parametrize("hashes, expected", [([0, 0b111], [3]), ([0, 2**64 - 1], [64])])
def test_popcount(hashes, expected):
    values = np.array(hashes[1:], dtype=np.uint64) ^ np.uint64(hashes[0])
    assert da._popcount(values).tolist() == expected


def test_audit_endpoints_are_read_only_and_for_signed_in_users(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api import research

    monkeypatch.setattr(da, "AUDITS_DIR", tmp_path)
    report = _run(_dataset(tmp_path / "data", _balanced(2)))
    da.save(report)
    (tmp_path / "20260101T000000Z-bbbb2222.json").write_text(json.dumps({"id": "20260101T000000Z-bbbb2222"}))  # not an audit
    app = FastAPI()
    app.include_router(research.router)
    client = TestClient(app)
    assert client.get("/api/research/dataset-audits").status_code == 401
    assert client.get(f"/api/research/dataset-audits/{report['id']}").status_code == 401
    app.dependency_overrides[research.current_user] = lambda: type("U", (), {"id": "u1"})()
    listed = client.get("/api/research/dataset-audits").json()["audits"]
    assert [a["id"] for a in listed] == [report["id"]] and listed[0]["dataset"]["audited"] == 4
    assert client.get(f"/api/research/dataset-audits/{report['id']}").json()["kind"] == "dataset_audit"
    assert client.get("/api/research/dataset-audits/20260101T000000Z-bbbb2222").status_code == 404
    assert client.get("/api/research/dataset-audits/..%2F..%2Fsecret").status_code == 404
