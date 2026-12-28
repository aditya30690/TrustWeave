
"""UnivFD third-party AI image detector for TrustWeave."""

import logging
import sys
import threading
from pathlib import Path


from app.services import model_memory
from PIL import Image

logger = logging.getLogger(__name__)

UNIVFD_ROOT = Path(__file__).resolve().parents[2] / "univfd"
AI_THRESHOLD = 0.50  # AI probability at or above this -> likely AI-generated
BACKBONE = "CLIP:ViT-L/14"
CHECKPOINT_PATH = (
    UNIVFD_ROOT / "pretrained_weights" / "fc_weights.pth"
)

_detector = None
_detector_lock = threading.Lock()


def drop_text_encoder(clip_model) -> int:
    """UnivFD classifies CLIP *image* features only (encode_image -> linear layer), so CLIP's text transformer
    (~123 M parameters, ~0.49 GB in float32 for ViT-L/14) is never used. Releasing it after loading leaves the
    image path, and therefore every score, bit-identical. Returns the number of parameters released."""
    released = 0
    for name in ("transformer", "token_embedding", "ln_final"):
        module = getattr(clip_model, name, None)
        if module is not None:
            released += sum(p.numel() for p in module.parameters())
            setattr(clip_model, name, None)
    for name in ("positional_embedding", "text_projection"):
        param = getattr(clip_model, name, None)
        if param is not None:
            released += param.numel()
            setattr(clip_model, name, None)
    return released


class UnivFDImageDetector:
    def __init__(self):
        self.model = None
        self.device = "cpu"
        self.inference_lock = threading.Lock()

        from torchvision import transforms  # PyTorch loads only when UnivFD is first used

        self.transform = transforms.Compose([
            transforms.CenterCrop(224),
            transforms.ToTensor(),
            transforms.Normalize(
                mean=[0.48145466, 0.4578275, 0.40821073],
                std=[0.26862954, 0.26130258, 0.27577711],
            ),
        ])

    def load(self):
        if self.model is not None:
            return

        with _detector_lock:
            if self.model is not None:
                return

            model_memory.require_headroom("UnivFD")

            if not CHECKPOINT_PATH.is_file():
                raise FileNotFoundError(
                    f"UnivFD checkpoint not found: {CHECKPOINT_PATH}"
                )

            if str(UNIVFD_ROOT) not in sys.path:
                sys.path.insert(0, str(UNIVFD_ROOT))

            import torch  # ~1.2 GB of commit on first import, so the headroom is checked again after it

            model_memory.require_headroom("UnivFD")

            from models import get_model

            self.model = get_model(BACKBONE)
            drop_text_encoder(self.model.model)

            state_dict = torch.load(
                CHECKPOINT_PATH,
                map_location=self.device,
                weights_only=False,
            )

            self.model.fc.load_state_dict(state_dict)
            self.model.to(self.device)
            self.model.eval()

            logger.info("UnivFD detector loaded on CPU")

    def is_loaded(self):
        return self.model is not None

    def unload(self):
        """Release the model (it loads again on next use). Called by model_memory under the inference lock."""
        with _detector_lock, self.inference_lock:
            self.model = None

    def analyse(self, image):
        self.load()
        model_memory.touch("UnivFD")

        if isinstance(image, bytes):
            import io
            image = Image.open(io.BytesIO(image))

        if isinstance(image, (str, Path)):
            image = Image.open(image)

        image = image.convert("RGB")
        tensor = self.transform(image).unsqueeze(0).to(self.device)

        import torch  # already loaded by load(); this only binds the name

        with self.inference_lock, torch.no_grad():
            logit = self.model(tensor)
            ai_score = torch.sigmoid(logit).flatten()[0].item()

        if not 0.0 <= ai_score <= 1.0:
            raise ValueError("UnivFD returned an invalid probability.")

        prediction = (
            "LIKELY_AI_GENERATED"
            if ai_score >= AI_THRESHOLD
            else "LIKELY_AUTHENTIC"
        )

        return {
            "available": True,
            "status": "success",
            "model": "UnivFD",
            "model_id": "UniversalFakeDetect",
            "prediction": prediction,
            "ai_score": ai_score,
            "ai_score_percent": round(ai_score * 100, 2),
            "authentic_score": 1.0 - ai_score,
            "device": self.device,
        }


def get_univfd_detector():
    global _detector

    if _detector is None:
        with _detector_lock:
            if _detector is None:
                _detector = UnivFDImageDetector()
                model_memory.register("UnivFD", _detector.is_loaded, _detector.unload)

    return _detector
