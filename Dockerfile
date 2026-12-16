# TrustWeave backend: FastAPI API + all AI detectors + VoiceGuard (AASIST) in ONE container, CPU inference.
# Works on any Docker host (Hugging Face Docker Space, a VM, Cloud Run, Render, ...). Needs >= 12 GB RAM with all
# models loaded (16 GB recommended). No secrets are baked in: configure them as the host's secret environment variables
# (see backend/.env.example). Persistent data lives in Supabase PostgreSQL, so restarts lose nothing.
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HOME=/home/user \
    HF_HOME=/home/user/.cache/huggingface \
    TORCH_HOME=/home/user/.cache/torch \
    TRUSTWEAVE_TEMP_DIR=/tmp/trustweave \
    VOICEGUARD_PYTHON=/usr/local/bin/python \
    VOICEGUARD_DIR=/home/user/app/voice_detection \
    APP_ENV=production \
    DEBUG=false \
    SESSION_COOKIE_SECURE=true \
    AI_MODEL_PRELOAD=light \
    PORT=7860

# tesseract: payment-screenshot OCR; libsndfile: audio decoding; libgl/glib: OpenCV (used by Ultralytics/DeepGuard)
RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates tesseract-ocr libsndfile1 libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 user
WORKDIR /home/user/app

# Dependencies first (cached between code changes). CPU-only PyTorch keeps the image ~2 GB smaller than CUDA.
COPY --chown=user backend/requirements.txt backend/requirements.txt
COPY --chown=user voice_detection/requirements.txt voice_detection/requirements.txt
RUN pip install --index-url https://download.pytorch.org/whl/cpu torch==2.14.1 torchvision==0.29.2 \
 && pip install -r backend/requirements.txt soundfile==0.14.0 scipy==1.18.1

COPY --chown=user . .
USER user

# Third-party model code at pinned commits + every model weight, downloaded at BUILD time so the running server
# never waits for (or fails on) a download. The build fails if any model cannot be loaded.
RUN sh scripts/setup_third_party.sh \
 && cd backend \
 && SUPABASE_DB_URL=postgresql+asyncpg://build:build@localhost:5432/build APP_ENV=development \
    python scripts/prefetch_models.py

WORKDIR /home/user/app/backend
EXPOSE 7860
HEALTHCHECK --interval=60s --timeout=10s --start-period=180s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/health" || exit 1
# One worker: the models are held in memory once and inference is serialised (app/services/inference_guard.py).
# Proxy headers: the real client IP comes from the platform's proxy (rate limiting needs it).
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --workers 1 --proxy-headers --forwarded-allow-ips='*' --timeout-keep-alive 75"]
