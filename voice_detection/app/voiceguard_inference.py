import argparse
import json
import os
import sys
from math import gcd
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from scipy.signal import resample_poly

BASE_DIR = Path(__file__).resolve().parent.parent
AASIST_DIR = BASE_DIR / "aasist_source"
CONFIG_PATH = AASIST_DIR / "config" / "AASIST.conf"
CHECKPOINT_PATH = AASIST_DIR / "models" / "weights" / "AASIST.pth"

# Import the original AASIST model without modifying its repository.
sys.path.insert(0, str(AASIST_DIR))
from models.AASIST import Model


class VoiceGuard:
    def __init__(self):
        if not CONFIG_PATH.is_file():
            raise FileNotFoundError(f"Missing AASIST config: {CONFIG_PATH}")
        if not CHECKPOINT_PATH.is_file():
            raise FileNotFoundError(f"Missing AASIST checkpoint: {CHECKPOINT_PATH}")

        # VOICEGUARD_DEVICE = auto (default) | cpu | cuda. On a small GPU shared with the image models, "cpu" avoids
        # competing for video memory; AASIST is small and fast on the CPU. The model and weights are the same.
        requested = os.environ.get("VOICEGUARD_DEVICE", "auto").strip().lower()
        use_cuda = torch.cuda.is_available() and requested in ("auto", "cuda")
        self.device = torch.device("cuda" if use_cuda else "cpu")

        with CONFIG_PATH.open("r", encoding="utf-8") as file:
            config = json.load(file)

        self.sample_length = int(config["model_config"]["nb_samp"])
        self.model = Model(config["model_config"]).to(self.device)

        try:
            state_dict = torch.load(
                CHECKPOINT_PATH, map_location=self.device, weights_only=True
            )
        except TypeError:  # Compatibility with older PyTorch versions
            state_dict = torch.load(CHECKPOINT_PATH, map_location=self.device)

        self.model.load_state_dict(state_dict)
        self.model.eval()

        print(f"AASIST checkpoint loaded. Device: {self.device}")

    def preprocess_audio(self, audio_path):
        audio_path = Path(audio_path)
        if not audio_path.is_file():
            raise FileNotFoundError(f"Audio file not found: {audio_path}")

        waveform, sample_rate = sf.read(
            str(audio_path), dtype="float32", always_2d=True
        )
        if waveform.size == 0:
            raise ValueError("The audio file is empty.")

        # Convert multichannel audio to mono.
        waveform = waveform.mean(axis=1)

        if not np.isfinite(waveform).all():
            raise ValueError("Audio contains NaN or infinite values.")

        if sample_rate != 16000:
            divisor = gcd(int(sample_rate), 16000)
            waveform = resample_poly(
                waveform, 16000 // divisor, int(sample_rate) // divisor
            ).astype(np.float32)

        # Match the official AASIST evaluation preprocessing: first 64,600
        # samples for long audio; repeat short audio to reach that length.
        if len(waveform) >= self.sample_length:
            waveform = waveform[: self.sample_length]
        else:
            repeats = self.sample_length // len(waveform) + 1
            waveform = np.tile(waveform, repeats)[: self.sample_length]

        return torch.from_numpy(
            np.ascontiguousarray(waveform, dtype=np.float32)
        ).unsqueeze(0)

    def _move_to_cpu(self):
        self.model.to("cpu")
        self.device = torch.device("cpu")
        torch.cuda.empty_cache()
        print("VoiceGuard: GPU memory is full, continuing on the CPU.", file=sys.stderr)

    def predict(self, audio_path):
        waveform = self.preprocess_audio(audio_path)

        try:
            with torch.inference_mode():
                _, logits = self.model(waveform.to(self.device))
        except torch.cuda.OutOfMemoryError:
            # The GPU is shared with other models. Same model and weights, same input: only the device changes.
            self._move_to_cpu()
            with torch.inference_mode():
                _, logits = self.model(waveform.to(self.device))
        probabilities = F.softmax(logits, dim=1)[0]

        # Official AASIST evaluation uses output column 1 as the bona-fide score.
        spoof_score = float(probabilities[0].item())
        bonafide_score = float(probabilities[1].item())
        prediction = "BONAFIDE" if bonafide_score >= spoof_score else "SPOOF"

        return {
            "audio_file": str(Path(audio_path)),
            "prediction": prediction,
            "bonafide_score": bonafide_score,
            "spoof_score": spoof_score,
            "device": str(self.device),
        }


def main():
    parser = argparse.ArgumentParser(
        description="VoiceGuard: AASIST audio spoof-detection inference"
    )
    parser.add_argument("--audio", help="Path to a WAV/FLAC audio file")
    parser.add_argument(
        "--help-model",
        action="store_true",
        help="Load the model and report its device without analysing audio",
    )
    args = parser.parse_args()

    if not args.audio and not args.help_model:
        parser.error("provide --audio PATH (or use --help for usage)")

    try:
        detector = VoiceGuard()
        if args.help_model:
            return

        result = detector.predict(args.audio)
        print("\n========== VOICEGUARD ANALYSIS ==========")
        print(f"Audio:          {result['audio_file']}")
        print(f"Device:         {result['device']}")
        print(f"Prediction:     {result['prediction']}")
        print(f"Bona fide score:{result['bonafide_score']:.4f}")
        print(f"Spoof score:    {result['spoof_score']:.4f}")
        print("=========================================")
        print(
            "Note: These are model scores, not proof of authenticity. "
            "Performance can vary on audio unlike the training data."
        )
    except Exception as exc:
        print(f"\nVoiceGuard error: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
