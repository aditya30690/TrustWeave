"""Model cards (roadmap W.3): one card per production detector, for the Research Lab.

Every statement has a source. Three kinds of content are kept apart:

- "Reported by the authors": copied from the authors' own model card / README in the local model cache (paths
  below). TrustWeave has not reproduced these numbers.
- "How TrustWeave uses it": read from the production code (thresholds, preprocessing, version actually installed).
- "Measured by TrustWeave": taken only from saved Research Lab result files. A measurement is marked current only
  when the result file recorded the same model version that is installed now; otherwise it is shown with its
  status (another version / version not recorded) or not at all.

Nothing here loads a model: versions come from the Hugging Face cache refs and sha256 hashes of small weight files.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Callable

from app.research import evaluate

AUTHORS = "Reported by the authors (not reproduced by TrustWeave)"


def voiceguard_weights_path() -> Path:
    from app.core.config import get_settings

    return Path(get_settings().voiceguard_dir) / "aasist_source" / "models" / "weights" / "AASIST.pth"


def _sha256(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


CARDS: dict[str, dict] = {
    "detectra": {
        "name": "Detectra-OpenFake",
        "modality": "image",
        "role": "Primary image detector; one of the three votes in the production majority vote.",
        "architecture": "ViT-S/16 binary classifier at 384 px, exported to ONNX with 8-bit quantised weights.",
        "base_model": "Detectra v3 (TensorFold, MIT), a fine-tune of the Community Forensics ViT-S (OwensLab, MIT).",
        "training_data": "3 epochs on about 60,000 OpenFake core/train images (half real, half from many generators), "
                         "plus Met Open Access artworks, COCO photos and ChartQA charts as negatives, and 10,348 "
                         "self-generated FLUX.2 klein, Qwen-Image 2.1 and Z-Image images; newest generators weighted "
                         "higher; every image randomly downscaled and JPEG-recompressed.",
        "licence": "CC BY-NC 4.0 (non-commercial), inherited from OpenFake.",
        "reported": [
            "AUC 0.97-0.98 on held-out test data (OpenFake test split with unseen generators and photo sources, "
            "OpenFake Reddit, newer generators, COCO, YouTube thumbnails, paintings, charts), downscaled and "
            "recompressed.",
            "70-76 % of AI images detected at 1 % flagged real photos.",
            "65-71 % of the newest generators' images detected at the add-on's threshold (FLUX.2, GPT-Image 2, "
            "Qwen-Image 2.1, Gemini 3.1 Flash Image).",
        ],
        "weaknesses": [
            {"source": "authors", "text": "The raw probability is poorly calibrated for real photos."},
            {"source": "authors", "text": "The output is a hint, not proof; not to be used as the sole basis for "
                                          "decisions about people or their work."},
            {"source": "TrustWeave", "text": "TrustWeave applies the authors' Platt scaling, sigmoid(0.552 * logit + "
                                             "0.1933), but decides at 0.50 on a single centre crop, not with the "
                                             "add-on's 0.95 threshold and second pass on larger crops. The authors' "
                                             "1 % false-alarm figure therefore does not describe TrustWeave's setting."},
        ],
        "input": "Shorter edge resized to 440 px (bilinear), centre crop 384 px, ImageNet mean/std normalisation.",
        "sources": ["https://huggingface.co/s-gehring/detectra-openfake",
                    "local cache: models--s-gehring--detectra-openfake/snapshots/<revision>/README.md"],
    },
    "smaug": {
        "name": "Smaug-AI-Image-Detector",
        "modality": "image",
        "role": "Second image detector; one of the three votes in the production majority vote.",
        "architecture": "EmbeddingGemma-2 image encoder (audio tower removed, 439 M parameters) with a linear "
                        "classifier; bfloat16 weights.",
        "base_model": "google/embeddinggemma-2 (full fine-tune by Abacus.AI).",
        "training_data": "Not itemised by the authors. They describe native-resolution crops, robustness training "
                         "with resizing, recompression and blur, and hard negatives from professional photography.",
        "licence": "Apache 2.0.",
        "reported": [
            "0.973 AUC on OpenFake Reddit, 0.991 AUC on OpenFake Core, 0.982 AUC averaged over three benchmarks.",
            "86.7 % of AI images caught at 5 % false alarms on Reddit.",
            "Flags 3.0 % of real Reddit photos, 1.4 % of real OpenFake photos and 0.4 % of real CommunityForensics "
            "photos as AI.",
        ],
        "weaknesses": [
            {"source": "authors", "text": "Brand-new generators, or ones built to evade detectors, may get through."},
            {"source": "authors", "text": "A real photo with a small AI-edited region may be scored as real."},
            {"source": "authors", "text": "A score is evidence, not proof."},
            {"source": "TrustWeave", "text": "The largest of the three image models: on the 15.4 GB test laptop it "
                                             "needs about 4.8 GB of free commit memory, so the memory safeguard "
                                             "often refuses to load it."},
        ],
        "input": "Any image, scored as three 528 x 528 crops at native resolution (the authors' default, crops=3).",
        "sources": ["https://huggingface.co/abacusai/Smaug-AI-Image-Detector",
                    "local cache: models--abacusai--Smaug-AI-Image-Detector/snapshots/<revision>/README.md"],
    },
    "univfd": {
        "name": "UnivFD",
        "modality": "image",
        "role": "Third image detector; one of the three votes in the production majority vote.",
        "architecture": "Frozen CLIP ViT-L/14 image encoder with one trained linear layer (fc_weights.pth). "
                        "TrustWeave releases the unused CLIP text encoder after loading; scores are unchanged.",
        "base_model": "OpenAI CLIP ViT-L/14 (frozen).",
        "training_data": "ProGAN real/fake images of 20 object categories (the Wang et al. 2020 CNNDetection "
                         "training set); only the linear layer is trained.",
        "licence": "MIT (Wisconsin AI and Vision Lab).",
        "reported": [
            "Ojha, Li and Lee, 'Towards Universal Fake Image Detectors that Generalize Across Generative Models', "
            "CVPR 2023: trained on one generator family (ProGAN) and evaluated on 19 generative models (GANs and "
            "diffusion). Per-domain numbers are in the paper; they are not copied here.",
        ],
        "weaknesses": [
            {"source": "authors", "text": "Trained only on ProGAN images (one GAN family); the diffusion and "
                                          "autoregressive generators in use today were not in its training data."},
            {"source": "TrustWeave", "text": "Needs about 5.6 GB of free commit memory on the test laptop (the most "
                                             "of the three), so it is often refused by the memory safeguard."},
        ],
        "input": "Centre crop 224 px, CLIP mean/std normalisation (no resizing).",
        "sources": ["https://github.com/WisconsinAIVision/UniversalFakeDetect", "https://arxiv.org/abs/2302.10174",
                    "local: backend/univfd/README.md"],
    },
    "voiceguard": {
        "name": "VoiceGuard (AASIST)",
        "modality": "voice",
        "role": "Voice deepfake (spoof) detector for voice verification, run in its own worker process.",
        "architecture": "AASIST: raw-waveform encoder with spectro-temporal graph attention (NAVER, Jung et al. 2022).",
        "base_model": "Pre-trained AASIST weights published with the AASIST repository.",
        "training_data": "ASVspoof 2019 Logical Access (LA) training set.",
        "licence": "MIT (NAVER Corp.).",
        "reported": ["EER 0.83 %, min t-DCF 0.0275 on the ASVspoof 2019 LA evaluation set."],
        "weaknesses": [
            {"source": "TrustWeave", "text": "Trained on a single studio-quality corpus (ASVspoof 2019 LA); real-world "
                                             "recordings are out of domain. TrustWeave's pilot on In-the-Wild clips "
                                             "measures this gap directly (see the measured section)."},
            {"source": "TrustWeave", "text": "Only the first 4.04 s of audio (mono, 16 kHz) is analysed, as in "
                                             "production voice verification."},
            {"source": "TrustWeave", "text": "The decision rule is the worker's own: spoof when the spoof probability "
                                             "exceeds the bona fide probability (no tuned threshold)."},
        ],
        "input": "First 4.04 s, mono 16 kHz WAV, raw waveform.",
        "sources": ["https://github.com/clovaai/aasist", "local: voice_detection/aasist_source/README.md"],
    },
}


def installed_versions() -> dict[str, dict]:
    """The model version production would use now, without loading anything."""
    details = evaluate.production_model_details()
    out = {}
    for key in ("detectra", "smaug", "univfd"):
        d = details[key]
        out[key] = {"model_id": d.get("model_id"), "revision": d.get("revision"),
                    "weights_sha256": d.get("weights_sha256"), "threshold": d.get("threshold"), "rule": d.get("rule")}
    out["voiceguard"] = {"model_id": "AASIST (ASVspoof 2019 LA)", "revision": None,
                         "weights_sha256": _sha256(voiceguard_weights_path()),
                         "threshold": None, "rule": "spoof if spoof probability > bona fide probability"}
    return out


def _version_of(entry: dict | None) -> str | None:
    if not isinstance(entry, dict):
        return None
    return entry.get("revision") or entry.get("weights_sha256")


def _value(block: dict | None, *path):
    for key in path:
        if not isinstance(block, dict):
            return None
        block = block.get(key)
    return block


def measurements(key: str, installed: dict, results: list[dict]) -> list[dict]:
    """The detector's measured metrics from saved result files (newest first). `results` are result dicts that
    already carry their "statistics" block (stored or computed on request)."""
    out = []
    now = _version_of(installed)
    for data in results:
        metrics = (data.get("metrics") or {}).get(key)
        if data.get("mock") or not metrics or not metrics.get("decided"):
            continue  # not run, or every answer was an abstention: nothing was measured
        recorded = _version_of((data.get("models") or {}).get(key))
        if recorded is None:
            version_status = "not_recorded"
        elif recorded == now:
            version_status = "current"
        else:
            version_status = "other_version"
        stats = _value(data, "statistics", "methods", key) or {}
        out.append({
            "experiment_id": data.get("id"), "experiment": data.get("name"), "created_at": data.get("created_at"),
            "dataset": _value(data, "dataset", "description"), "samples": metrics.get("samples"),
            "version_status": version_status, "recorded_version": recorded,
            "metrics": {k: metrics.get(k) for k in ("coverage", "accuracy", "precision", "recall", "specificity",
                                                    "false_positive_rate", "false_negative_rate")},
            "accuracy_ci": _value(stats, "threshold_metrics", "accuracy", "ci"),
            "roc_auc": _value(stats, "score_metrics", "roc_auc"),
            "ece": _value(stats, "score_metrics", "ece"),
            "mean_ms": _value(metrics, "inference_ms", "mean"),
        })
    return out


def build(results: list[dict]) -> dict:
    installed = installed_versions()
    cards = []
    for key, card in CARDS.items():
        cards.append({"key": key, **card, "reported_label": AUTHORS, "installed": installed[key],
                      "measured": measurements(key, installed[key], results)})
    return {
        "cards": cards,
        "notes": [
            "Author-reported figures come from each model's own card; TrustWeave has not reproduced them.",
            "A TrustWeave measurement is marked current only if its result file recorded the installed model version.",
            "TrustWeave measurements are small pilots on one machine; see the confidence intervals.",
        ],
    }


def load_results(loader: Callable[[Path], dict | None], with_statistics: Callable[[dict, Path], dict]) -> list[dict]:
    if not evaluate.RESULTS_DIR.is_dir():
        return []
    out = []
    for path in sorted(evaluate.RESULTS_DIR.glob("*.json"), reverse=True):
        data = loader(path)
        if data:
            out.append(with_statistics(data, path))
    return out
