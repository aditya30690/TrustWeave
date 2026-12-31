<p align="center">
  <img src="docs/assets/trustweave-banner.png" alt="TrustWeave — digital trust infrastructure" width="100%">
</p>

<h3 align="center">An AI-powered digital content authenticity verification and deepfake detection system</h3>

<p align="center">
  <img alt="React" src="https://img.shields.io/badge/React-19-20232a?logo=react&logoColor=61dafb">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white">
  <img alt="Three.js" src="https://img.shields.io/badge/three.js-r186-000000?logo=threedotjs&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.141-009688?logo=fastapi&logoColor=white">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.13-3776ab?logo=python&logoColor=white">
  <img alt="PyTorch" src="https://img.shields.io/badge/PyTorch-2.x-ee4c2c?logo=pytorch&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/Supabase-PostgreSQL-3ecf8e?logo=supabase&logoColor=white">
  <img alt="Tests" src="https://img.shields.io/badge/tests-512%20backend%20%7C%2014%20frontend-2fd6e6">
</p>

<p align="center">
  <a href="#overview">Overview</a> ·
  <a href="#key-features">Features</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#system-architecture">Architecture</a> ·
  <a href="#ai-models">AI models</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#testing">Testing</a> ·
  <a href="#research-contributions">Research</a>
</p>

---

## Overview

**TrustWeave** is a web platform that helps people decide how much they can trust a digital file — a photo, a
video, a voice recording, a payment screenshot or a document. It brings three kinds of evidence together in one
place and explains each result in plain language:

1. **Cryptographic integrity** — SHA-256 fingerprints and Ed25519 digital signatures show whether a file is
   byte-for-byte the same as a recorded original.
2. **Provenance** — C2PA Content Credentials, metadata and a per-file timeline show where a file came from and
   what happened to it.
3. **AI authenticity analysis** — several independent, pretrained detectors look for traces of AI generation or
   manipulation in images, video frames, faces and voices.

TrustWeave never presents a model score as proof. Every result states what was measured, how the detectors agreed
or disagreed, and what the check *cannot* tell you.

### Research motivation

Generative models (GANs, diffusion models, voice cloning) now produce media that people cannot reliably tell apart
from real recordings, and single detectors are known to generalise poorly to generators they were not trained on.
At the same time, cryptographic tools that *can* give certainty — hashes, signatures, provenance manifests — are
rarely available to ordinary users. TrustWeave studies how these complementary approaches can be combined in one
explainable, privacy-conscious system:

- **Ensemble instead of a single verdict** — three independent image detectors vote, and disagreement is reported
  instead of being averaged away.
- **Certainty where it exists** — integrity and signatures are exact; AI analysis is explicitly probabilistic.
- **Explainability** — rule-based scores (risk assessment, payment screenshots) show exactly which evidence added
  points.

> **Status.** Functional research prototype. The detectors are used as published by their authors; a scientific
> accuracy evaluation of TrustWeave's combined decisions is **still pending**, so no accuracy figures are claimed.

---

## Key features

| Area | Feature | What it does |
|---|---|---|
| **Digital integrity** | Digital fingerprint | Computes a SHA-256 hash of an uploaded file on the server and saves only the name, type, size, hash and time — never the file. |
| | Compare with saved record | Re-hashes a copy and reports **MATCH** / **MISMATCH** against a saved fingerprint. |
| | Digital signature | Signs a saved record with an **Ed25519** key; anyone can later verify a file against it (**VALID** / **INVALID**) and download a PDF receipt. |
| | Digital provenance | Searchable history of records with a timeline of every related event and an exportable PDF provenance report. |
| **AI content detection** | AI image detection | Detectra-OpenFake, Smaug and UnivFD score the image independently; a majority vote gives the label, with agreement and C2PA results shown. |
| | AI video detection | Samples frames and runs the three image detectors on each; optional **DeepGuard** face-deepfake analysis on detected faces. |
| | VoiceGuard | **AASIST** classifies a recording as bona fide or spoofed (synthetic) speech, with both scores. |
| **Visual & fraud analysis** | Smart Photo Comparison | Pixel-level change map, similarity, SSIM, metadata/EXIF diff, Content Credentials and the three AI detectors for two photos side by side. |
| | Payment screenshot check | OCR (Tesseract) plus transparent rules: contradictory status text, impossible dates/times, unreadable or ambiguous amounts, metadata and editing traces. |
| | Risk assessment | A 0–100 score from a fixed, readable rule table; shows which answers added points and what remains unknown. |
| | Email analysis | Rule-based phishing indicators (keyword patterns, links, header mismatches) for pasted email text; no links are visited. |
| **Assistant** | Weave AI | A Gemini-powered assistant that explains TrustWeave's checks and reports in plain language. |
| **Accounts & security** | Security Center | Argon2id passwords, email verification, TOTP two-factor authentication, passkeys (WebAuthn), session management and a transparent security status page. |

### SHA-256, Ed25519 and C2PA verification

- **SHA-256 (FIPS 180-4)** — any change to a file, even one byte, produces a completely different fingerprint.
  A match proves the bytes are identical; it does not prove the content is true.
- **Ed25519 (RFC 8032)** — the server signs the record (file hash, size, type, timestamps) with a private key
  that lives only in the backend environment. Verification recomputes the file hash and checks the signature with
  the public key, so a signed record cannot be altered without detection.
- **C2PA Content Credentials** — images that carry a C2PA manifest (for example from cameras or generative tools
  that add Content Credentials) are validated with `c2pa-python`; the claim generator and validation state are shown
  next to the AI analysis.

### Smart Photo Comparison

Compares two photos in the browser first (nothing is uploaded until the user asks for the server analysis):
a colour-coded change map with adjustable sensitivity, visual similarity, changed-pixel share, a side-by-side
technical table (format, dimensions, EXIF, GPS, ICC, XMP), then on the server SHA-256 fingerprints, SSIM, Content
Credentials and the three AI detectors for each image. Pixel differences are never presented as a "fake percentage".

### Payment screenshot verification

Payment fraud often uses edited UPI or banking screenshots. TrustWeave reads the screenshot with OCR and applies
explainable rules: contradictory success/failure text, dates in the future, impossible times, suspicious metadata
or editing software, and amounts that OCR could not read reliably (reported as *inconclusive*, never guessed). It
uses rules, not a trained model, and it cannot confirm that a payment actually happened.

### Risk assessment and digital provenance

The risk assessment turns what a user knows about a piece of content (source, pressure to act, requests for money,
technical checks) into a score with a full breakdown, positive deductions and an information-coverage measure.
Digital provenance links every saved record of the same file (by SHA-256) into a timeline and exports it as a PDF.

### Weave AI assistant

A floating assistant available on every page. It answers questions about TrustWeave's tools and helps users
interpret results, using the Google Gemini API from the backend (the API key never reaches the browser). It is
instructed to describe results as evidence, not proof.

---

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/verify-hub.jpg" alt="Verification hub"><br><sub><b>Verification hub</b> — all tools with their real implementation status</sub></td>
    <td width="50%"><img src="docs/screenshots/dashboard-weave-ai.jpg" alt="Dashboard with Weave AI"><br><sub><b>Dashboard and Weave AI assistant</b></sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/smart-photo-comparison.jpg" alt="Smart Photo Comparison"><br><sub><b>Smart Photo Comparison</b> — two photos side by side</sub></td>
    <td><img src="docs/screenshots/smart-photo-comparison-details.jpg" alt="Technical comparison"><br><sub><b>Fingerprints and technical comparison</b></sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/ai-video-analysis.jpg" alt="AI video analysis"><br><sub><b>AI video analysis</b> — per-detector flags, agreement and DeepGuard</sub></td>
    <td><img src="docs/screenshots/voice-check.jpg" alt="VoiceGuard"><br><sub><b>VoiceGuard</b> — AASIST bona fide / spoof scores</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/payment-screenshot-check.jpg" alt="Payment screenshot check"><br><sub><b>Payment screenshot check</b></sub></td>
    <td><img src="docs/screenshots/risk-assessment.jpg" alt="Risk assessment"><br><sub><b>Risk assessment</b> — explainable score breakdown</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/provenance-report.jpg" alt="Provenance report"><br><sub><b>Digital provenance</b> — timeline and PDF report</sub></td>
    <td><img src="docs/screenshots/digital-signature.jpg" alt="Digital signature verification"><br><sub><b>Ed25519 signature verification</b> and receipt</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/security-center.jpg" alt="Security Center" width="50%"><br><sub><b>Security Center</b> — what protects the account today</sub></td>
  </tr>
</table>

---

## System architecture

```mermaid
flowchart LR
    subgraph Client["Browser — React 19 + Vite (Vercel)"]
        UI["Pages & verification tools<br/>React Router"]
        PC["Smart Photo Comparison<br/>(in-browser pixel diff)"]
        R3F["3D landing scene<br/>React Three Fiber (lazy)"]
    end

    subgraph API["FastAPI backend (Python)"]
        AUTH["Auth & sessions<br/>Argon2id · TOTP · WebAuthn"]
        INT["Integrity & provenance<br/>SHA-256 · Ed25519 · C2PA"]
        DET["AI detection service<br/>sequential inference lock"]
        RULES["Rule engines<br/>payment OCR · risk · email"]
        WEAVE["Weave AI proxy"]
    end

    subgraph Models["Local AI models"]
        D1["Detectra-OpenFake (ONNX)"]
        D2["Smaug"]
        D3["UnivFD (CLIP ViT-L/14)"]
        D4["DeepGuard (faces in video)"]
    end

    VG["VoiceGuard service<br/>AASIST (separate Python env)"]
    DB[("Supabase PostgreSQL<br/>users · records · signatures")]
    GEM["Google Gemini API"]
    SMTP["SMTP email"]

    UI -->|HTTPS + session cookie| AUTH
    UI --> INT
    UI --> DET
    UI --> RULES
    UI --> WEAVE
    PC -->|optional server analysis| DET
    DET --> D1 & D2 & D3 & D4
    DET -->|audio| VG
    AUTH --> DB
    INT --> DB
    AUTH --> SMTP
    WEAVE --> GEM
```

The frontend is a static single-page application. All secrets, database access and AI inference stay on the
backend. Detectors run one at a time behind a shared lock so that concurrent requests cannot exhaust GPU or system
memory.

More detail (request security chain, memory-guarded detection pipeline, research pipeline, data model):
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Technology stack

| Layer | Technologies |
|---|---|
| Frontend | React 19, Vite 8, React Router 7, Three.js r186, React Three Fiber, drei, jsPDF, SimpleWebAuthn |
| Backend | FastAPI, Uvicorn, Pydantic Settings, SQLAlchemy 2 (async) + asyncpg, cryptography, argon2-cffi, PyOTP, webauthn, c2pa-python |
| AI / ML | PyTorch, torchvision, ONNX Runtime, Hugging Face Hub, transformers, timm, OpenCV, Ultralytics (face detection), Tesseract OCR |
| Data | Supabase PostgreSQL (SQL migrations in `backend/sql/`) |
| Services | Google Gemini API (Weave AI), SMTP (email verification, password reset, notifications) |
| Tooling | ESLint, Node test runner, pytest, NumPy/Pillow offline renderers for the 3D character |
| Deployment | Vercel (frontend); the backend needs a Python host with enough memory for the models |

---

## AI models

All detectors are pretrained models published by their authors. TrustWeave integrates them, runs them
independently and explains their outputs; it does not retrain them.

| Model | Modality | Approach | Source |
|---|---|---|---|
| **Detectra-OpenFake** | Image | Real-vs-generated image classifier published as `detectra-openfake` in ONNX format; run with ONNX Runtime. | [`s-gehring/detectra-openfake`](https://huggingface.co/s-gehring/detectra-openfake) |
| **Smaug** | Image | AI-generated image detector published by Abacus.AI. | [`abacusai/Smaug-AI-Image-Detector`](https://huggingface.co/abacusai/Smaug-AI-Image-Detector) |
| **UnivFD** | Image | "Universal fake detector": a linear probe on frozen CLIP ViT-L/14 features, designed to generalise to unseen generators (Ojha et al., CVPR 2023). | [WisconsinAIVision/UniversalFakeDetect](https://github.com/WisconsinAIVision/UniversalFakeDetect) |
| **DeepGuard** | Video (faces) | Multi-scale EfficientNet + Global-Context ViT (`ms_eff_gcvit_b0`) trained on Celeb-DF v2; YOLO face detection on sampled frames. Optional and reported separately from the image-detector vote. | [HanMoonSub/DeepGuard](https://github.com/HanMoonSub/DeepGuard) |
| **AASIST** | Audio | Spectro-temporal graph attention network for audio anti-spoofing (ASVspoof 2019 LA). | [clovaai/aasist](https://github.com/clovaai/aasist) |

**How results are combined.** For images and video frames the three image detectors vote independently; TrustWeave
reports the majority label, the agreement level and every individual score, and never merges the scores into a
single "AI probability". DeepGuard and AASIST results are shown as their own model predictions.

---

## Security and privacy

- **Secrets stay on the server** — database URL, signing key, TOTP encryption key, SMTP and Gemini credentials are
  read from environment variables (`backend/.env`, gitignored). The frontend only receives the public API URL.
- **Accounts** — Argon2id password hashing, email verification, password reset, TOTP two-factor authentication
  (secrets encrypted at rest with Fernet), passkeys (WebAuthn) and login rate limiting.
- **Sessions** — server-side sessions in an HttpOnly, SameSite=Lax cookie (Secure in production) plus an origin
  check for state-changing requests; CORS restricted to configured frontend origins.
- **Data minimisation** — fingerprints store only metadata and the hash, never the file; analysis uploads are
  processed and deleted; Smart Photo Comparison works in the browser unless the user starts the server analysis.
- **Honest limits** — the in-app Security Center lists what is implemented and what is not. The prototype has not
  been penetration-tested.

---

## Project structure

```text
TrustWeave/
├── backend/                    FastAPI application
│   ├── app/
│   │   ├── api/                REST endpoints (auth, verification, AI image/video, voice, payment, risk, signatures, Weave AI …)
│   │   ├── core/               configuration, security helpers, database, temp storage
│   │   ├── models/             SQLAlchemy models
│   │   ├── schemas/            Pydantic request/response schemas
│   │   └── services/           detectors, C2PA, signing, OCR, rule engines, email
│   ├── sql/                    PostgreSQL migrations (001 … 015)
│   ├── scripts/                generate_signing_key.py
│   ├── tests/                  pytest suite (512 tests)
│   ├── docs/                   digital signature design notes
│   ├── requirements.txt
│   └── .env.example            configuration template (placeholders only)
├── frontend/                   React + Vite single-page application
│   ├── src/
│   │   ├── pages/  features/   verification tools, dashboard, auth pages
│   │   ├── components/         landing page, 3D character, Weave AI
│   │   ├── api/                backend clients (VITE_API_BASE_URL)
│   │   └── auth/ hooks/ theme/ utils/
│   ├── public/                 brand icons, 3D character (CC0)
│   ├── scripts/                frontend tests and 3D geometry validator
│   ├── vercel.json             SPA routing, caching and security headers
│   └── .env.example
├── voice_detection/            VoiceGuard service (AASIST) with its own requirements
├── scripts/                    3D character build pipeline, brand assets, third-party setup
├── third_party/                pinned third-party sources (not vendored) and TrustWeave's patch
└── docs/                       README images and deployment guide
```

---

## Installation

### Prerequisites

- **Python 3.13** (backend) and **Python 3.11** (VoiceGuard), **Node.js 22 LTS or newer** (tested with 23.9), **Git**
- A **Supabase** project (free tier works) — or any PostgreSQL database
- Optional: **Tesseract OCR** (payment screenshots), an NVIDIA GPU with CUDA (faster detectors; CPU works),
  a Gmail App Password (emails), a Gemini API key (Weave AI)
- Disk/RAM: the AI models need several GB of disk and about 8 GB of free RAM when all are loaded

### 1. Clone and fetch third-party model code

```powershell
git clone https://github.com/aditya30690/TrustWeave.git
cd TrustWeave
.\scripts\setup_third_party.ps1     # DeepGuard, UnivFD, AASIST at pinned commits + DeepGuard checkpoint
```

### 2. Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\activate
# install PyTorch for your hardware first: https://pytorch.org/get-started/locally/
pip install -r requirements.txt
copy .env.example .env               # then edit .env (see "Environment variables")
python scripts\generate_signing_key.py
python scripts\prefetch_models.py   # downloads every model once (needs the VoiceGuard env from step 3 for AASIST)
```

The detectors load local files only, so the prefetch step is required before the first analysis.

Apply the SQL migrations in `backend/sql/` in numerical order (Supabase → SQL editor), then start the API:

```powershell
uvicorn app.main:app --reload --port 8000
```

`GET http://localhost:8000/health/ready` reports database and model warm-up status.

### 3. VoiceGuard (optional)

```powershell
cd voice_detection
py -3.11 -m venv .venv
.\.venv\Scripts\activate
pip install -r requirements.txt
```

The backend starts the VoiceGuard worker itself using `VOICEGUARD_PYTHON` and `VOICEGUARD_DIR`.

### 4. Frontend

```powershell
cd frontend
npm ci
copy .env.example .env.development.local   # optional; defaults to http://localhost:8000
npm run dev                          # http://localhost:5173
```

---

## Environment variables

Backend (`backend/.env`, never committed — full template in [`backend/.env.example`](backend/.env.example)):

| Variable | Required | Purpose |
|---|---|---|
| `SUPABASE_DB_URL` | yes | `postgresql+asyncpg://postgres:YOUR-DATABASE-PASSWORD@YOUR-PROJECT-REF.supabase.co:5432/postgres` |
| `ALLOWED_ORIGINS` | yes | Comma-separated frontend origins, e.g. `https://your-project.vercel.app` |
| `SIGNING_PRIVATE_KEY` | for signatures | Base64 Ed25519 key from `scripts/generate_signing_key.py` |
| `TOTP_ENCRYPTION_KEY` | for 2FA | Fernet key used to encrypt TOTP secrets |
| `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL` | for emails | SMTP account (Gmail: App Password) |
| `FRONTEND_URL`, `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN` | production | Public site URL and passkey domain |
| `SESSION_COOKIE_SECURE` | production | `true` when served over HTTPS |
| `GEMINI_API_KEY` | for Weave AI | Google Gemini API key |
| `AI_MODEL_PRELOAD` | no | `none`, `light` (default) or `all` |

Frontend (`frontend/.env.local` locally, Vercel project settings in production):

| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | Public URL of the backend. Values prefixed with `VITE_` are embedded in the public bundle — **never put secrets in frontend variables.** |

---

## Testing

Automated checks on 2026-12-30 (Windows 11, Python 3.13, Node 23). Full details: [`docs/TESTING_REPORT.md`](docs/TESTING_REPORT.md).

| Check | Command | Result |
|---|---|---|
| Backend unit and API tests | `cd backend && pytest tests -q` | **733 passed** |
| Frontend tests | `cd frontend && npm test` | **81 passed** |
| Linting | `cd frontend && npx eslint .` | **0 problems** |
| Production build + deployment guard | `cd frontend && npm run build` | **succeeded** |

Run pytest on `tests/` only: the backend root also holds manual model scripts that are not part of the suite. The
backend tests use mocked databases and detectors, so they need no `.env`, network or model weights. These are
software tests; they do not measure detection accuracy (see the research status below).

## Research status

Details: [`docs/research/RESEARCH_PROGRESS.md`](docs/research/RESEARCH_PROGRESS.md),
[`docs/research/PHASE8_REPORT.md`](docs/research/PHASE8_REPORT.md) and the methodology chapter
[`docs/research/METHODOLOGY.md`](docs/research/METHODOLOGY.md). Measured on small, balanced, legally accessible
pilots:

| Evaluation | Data | Result |
|---|---|---|
| Detectra-OpenFake | 30 real + 30 AI images (Community Forensics CompEval) | accuracy 78.3%, F1 78.0%, specificity 80.0% |
| VoiceGuard (AASIST) | 20 bona fide + 20 spoof clips (In-the-Wild) | accuracy 62.5%, F1 66.7%, specificity 50% |
| Lip-sync check | 36 GRID videos | shifted audio flagged 21/24; aligned falsely flagged 3/6 |
| Manipulation regions | 15 spliced + 15 unedited | top patch on the splice 13/15 |

**Incomplete:** Smaug and UnivFD have not been evaluated yet (not enough free memory on the development laptop),
so the three-detector comparison, majority-vote, fusion and multi-detector robustness results do not exist yet.
Cached answers carry the exact model version and are reused only for that version.

## Deployment

The frontend is deployed on **Vercel** (root directory `frontend`, configuration in
[`frontend/vercel.json`](frontend/vercel.json)). For the current **temporary demo**, the FastAPI backend, its models
and VoiceGuard run on the developer's laptop. Vercel forwards `/api/*` through a free Cloudflare Quick Tunnel,
and requests without the origin secret are rejected. A watchdog started at Windows sign-in restarts the backend and
opens a new tunnel when needed (`deploy/tunnel/demo.ps1`; `disable-autostart.cmd` turns it off). **The live site's
sign-in and analysis work only while the laptop is on and online.** This is not 24/7 hosting. Permanent hosting
needs a server with roughly 8–16 GB RAM. See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Research contributions

- **An integrated trust pipeline** that places exact cryptographic evidence (SHA-256, Ed25519, C2PA) next to
  probabilistic AI analysis, and keeps the two clearly separated in every report.
- **A disagreement-aware detector ensemble** — three independent image detectors with majority voting, explicit
  agreement levels and no fabricated combined probability; extended to video frames and complemented by a
  face-specific detector (DeepGuard) and a voice anti-spoofing model (AASIST).
- **Explainable rule engines** for payment-screenshot fraud and content risk, where every point in a score can be
  traced to a rule and unknown information is reported instead of guessed.
- **Privacy-conscious design** — local inference, metadata-only fingerprints, in-browser photo comparison and
  deletion of analysed uploads.
- **Human-centred reporting** — plain-language results, uncertainty statements and exportable PDF reports.

## Limitations

- Evaluation so far uses small pilots (60 images, 40 clips, 36 videos). Smaug, UnivFD and the fused decisions are
  not yet evaluated. Detector outputs can be wrong, especially for generators, compressions or edits that were not
  in their training data. Measured weaknesses: heavy noise and strong JPEG compression lower Detectra's recall.
- The lip-sync check is a heuristic (mouth motion vs speech energy). In the pilot it falsely flagged 3 of 6
  aligned videos.
- C2PA results depend on the file carrying Content Credentials; most files today carry none.
- The payment check cannot confirm that a payment happened; OCR quality limits what can be read.
- The models need substantial memory, so the demo backend runs on a laptop that must stay on.
- Prototype security: not penetration-tested. Responsive layouts were reviewed in code; real-device testing is
  pending.

## Future scope

- Complete the Smaug/UnivFD evaluation, then the fusion and robustness comparison; larger pilots with confidence
  intervals, ROC/AUC and calibration.
- Calibrated fusion of detector scores and per-detector reliability estimates.
- Signing and embedding C2PA manifests for verified content, not only reading them.
- Model quantisation or a managed inference service for cheaper, permanent hosting.
- Browser extension and mobile capture flow for verification at the point of sharing.

## Academic project details

| | |
|---|---|
| **Title** | TrustWeave: An AI-Powered Digital Content Authenticity Verification and Deepfake Detection System |
| **Developer** | Aditya Das |
| **Degree** | Master of Technology, Computer Science and Engineering |
| **Supervisor** | Dr. Poulami Das |
| **Institute** | Heritage Institute of Technology, Kolkata (Dept. of Computer Science and Engineering) |
| **University** | Maulana Abdul Kalam Azad University of Technology (MAKAUT) |
| **Year** | 2026 |

## Third-party components and licences

- **3D landing character** — built from **CC0** MakeHuman assets; see [`ASSETS.md`](ASSETS.md) and
  `frontend/public/models/trustweave-head/LICENSE.txt`.
- **DeepGuard, UnivFD, AASIST** — MIT-licensed; not stored in this repository, fetched at pinned commits
  (see [`third_party/README.md`](third_party/README.md)).
- **Detectra-OpenFake, Smaug** — downloaded from Hugging Face at runtime; see each model card for its licence.
- Brand mark and icons are generated by `scripts/build_brand.py`.

No licence has been chosen for TrustWeave's own code yet; until a `LICENSE` file is added, all rights are reserved by
the author.

## References

1. I. Goodfellow et al., "Generative adversarial nets," *NeurIPS*, 2014.
2. R. Rombach et al., "High-resolution image synthesis with latent diffusion models," *CVPR*, 2022.
3. L. Verdoliva, "Media forensics and deepfakes: An overview," *IEEE J. Sel. Topics Signal Process.*, 14(5), 2020.
4. R. Tolosana et al., "Deepfakes and beyond: A survey of face manipulation and fake detection," *Information Fusion*, 64, 2020.
5. A. Rössler et al., "FaceForensics++: Learning to detect manipulated facial images," *ICCV*, 2019.
6. Y. Li et al., "Celeb-DF: A large-scale challenging dataset for DeepFake forensics," *CVPR*, 2020.
7. S.-Y. Wang et al., "CNN-generated images are surprisingly easy to spot… for now," *CVPR*, 2020.
8. U. Ojha, Y. Li and Y. J. Lee, "Towards universal fake image detectors that generalize across generative models," *CVPR*, 2023.
9. A. Radford et al., "Learning transferable visual models from natural language supervision," *ICML*, 2021.
10. M. Tan and Q. V. Le, "EfficientNet: Rethinking model scaling for convolutional neural networks," *ICML*, 2019.
11. A. Hatamizadeh et al., "Global context vision transformers," *ICML*, 2023.
12. J.-w. Jung et al., "AASIST: Audio anti-spoofing using integrated spectro-temporal graph attention networks," *ICASSP*, 2022.
13. X. Wang et al., "ASVspoof 2019: A large-scale public database of synthesized, converted and replayed speech," *Computer Speech & Language*, 64, 2020.
14. Coalition for Content Provenance and Authenticity, *C2PA Technical Specification*, https://c2pa.org/specifications/
15. NIST, *Secure Hash Standard (SHS)*, FIPS PUB 180-4, 2015.
16. S. Josefsson and I. Liusvaara, *Edwards-Curve Digital Signature Algorithm (EdDSA)*, RFC 8032, 2017.
17. A. Biryukov et al., *Argon2 Memory-Hard Function for Password Hashing and Proof-of-Work Applications*, RFC 9106, 2021.
18. D. M'Raihi et al., *TOTP: Time-Based One-Time Password Algorithm*, RFC 6238, 2011.
19. W3C, *Web Authentication: An API for Accessing Public Key Credentials, Level 2*, 2021.
20. R. Smith, "An overview of the Tesseract OCR engine," *ICDAR*, 2007.
