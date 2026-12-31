# TrustWeave architecture

This document describes how TrustWeave is built: how a request reaches the API, which protections it passes, how
the AI detectors are scheduled within a fixed memory budget, how the offline research pipeline produces the
results shown in the Research Lab, and what the database stores. The README has a one-picture overview
([System architecture](../README.md#system-architecture)); the diagrams below go one level deeper. Every component
named here exists in the repository. File paths are given so each claim can be checked.

Diagrams are written in Mermaid and render on GitHub.

## 1. Deployment and request path

```mermaid
flowchart LR
    B["Browser"] -->|"HTTPS: pages, assets"| V["Vercel<br/>trust-weave.vercel.app<br/>static React build"]
    B -->|"HTTPS: /api/*, /health"| V
    V -->|"proxy + X-Origin-Secret header<br/>(vercel.json routes, ORIGIN_SECRET on Vercel)"| H{{"Backend host"}}
    H -->|"demo: Cloudflare Quick Tunnel<br/>to the development laptop"| A["FastAPI (Uvicorn)<br/>127.0.0.1:8000"]
    H -.->|"prepared, not yet created:<br/>Oracle Always Free VM, Caddy, Docker"| A
    A --> DB[("Supabase PostgreSQL")]
    A --> VG["VoiceGuard worker<br/>(separate Python 3.11 process)"]
    A --> GEM["Google Gemini API<br/>(Weave AI)"]
    A --> SMTP["SMTP"]
```

* **One origin for the browser.** The browser only ever talks to `trust-weave.vercel.app`. Vercel forwards `/api/*`
  and `/health*` to the backend (`frontend/vercel.json`), so the HttpOnly session cookie is first-party, no CORS
  pre-flight is needed in production, and the backend address is not in the JavaScript bundle.
* **Only Vercel may call the API.** Vercel adds a secret header to each proxied request. On the laptop the
  `OriginGateMiddleware` (`backend/app/core/origin_gate.py`) checks it; on the prepared Oracle server Caddy does the
  same check (`deploy/oracle/`). Everything else gets 403, except the bare liveness check `/health`.
* **Current hosting is a demonstration.** The backend runs on the development laptop behind a Cloudflare Quick
  Tunnel (`deploy/tunnel/demo.ps1`). A watchdog restarts the backend if it stops answering, and commits the new
  tunnel address to `vercel.json` when the tunnel changes. The site works only while the laptop is on. Permanent
  free hosting is prepared but not created (see [DEPLOYMENT.md](DEPLOYMENT.md)).

## 2. What every request passes through

Middleware runs outermost first (`backend/app/main.py`):

```mermaid
flowchart TB
    R["Incoming request"] --> G{"Origin gate<br/>X-Origin-Secret valid?<br/>(only when ORIGIN_SECRET is set)"}
    G -->|no| R403a["403 (only /health is public)"]
    G -->|yes| C["CORS<br/>configured front-end origins only"]
    C --> L{"Body size<br/>≤ 60 MB?"}
    L -->|"no (Content-Length or counted while streaming)"| R413["413"]
    L -->|yes| O{"State-changing request<br/>with a foreign Origin?"}
    O -->|yes| R403b["403 (CSRF defence)"]
    O -->|no| RT["Route"]
    RT --> D{"Dependencies"}
    D -->|"session cookie → user<br/>(login-required routes)"| AU["401 if missing"]
    D -->|"per-IP analysis budget<br/>model routes 20 / light routes 60 per 10 min"| RL["429 + Retry-After"]
    D --> H["Handler"]
    H -->|"uploads: content sniffed from first bytes,<br/>never trusted from the extension"| W["Work"]
```

| Layer | Where | Purpose |
|---|---|---|
| Origin gate | `app/core/origin_gate.py` | Nothing runs (CORS, routes, database) without Vercel's secret; makes `X-Forwarded-For` trustworthy for rate limiting |
| Body limit | `app/core/body_limit.py` | Refuses oversized uploads before they reach temporary storage |
| CSRF check | `app/main.py` | State-changing browser requests must come from TrustWeave's own origins (on top of `SameSite=Lax`) |
| Sessions | `app/core/session.py` | Server-side sessions; HttpOnly, Secure (production), SameSite=Lax cookie |
| Login and e-mail limits | `app/api/auth.py` | Failed logins: 5 per IP + e-mail and 20 per IP in 15 min; e-mail sending: 3 per address and 10 per IP per hour |
| Analysis limits | `app/api/analysis_limits.py` | Per-IP budgets so one visitor cannot keep the models busy |
| Upload checks | `app/api/voice_analysis.py`, `app/services/video_frame_extractor.py` | ffmpeg reads only real local media (`-protocol_whitelist file`, container chosen from the file's bytes) |
| Production check | `app/core/production_check.py` | With `APP_ENV=production` the API refuses to start with settings that cannot work online |

Database access uses the service role from the backend only. The `anon` and `authenticated` Supabase roles have no
grants on any public table (`backend/sql/015_…`), and row-level security is enabled.

## 3. AI detection within a memory budget

The detectors are pretrained models published by their authors; TrustWeave runs them unchanged (see
[README → AI models](../README.md#ai-models)). The engineering problem is running several multi-GB models on a
16 GB laptop without exhausting memory.

```mermaid
flowchart TB
    U["Image upload<br/>/api/ai-image/analyze"] --> RL["Model analysis budget<br/>(20 per IP per 10 min)"]
    RL --> LOCK["Server-wide inference lock<br/>app/services/inference_guard.py<br/>one model job at a time"]
    LOCK --> DT["Detectra-OpenFake<br/>ONNX Runtime"]
    LOCK --> HG{"Free commit memory ≥ headroom?<br/>Smaug 3 GB · UnivFD 4 GB<br/>app/services/model_memory.py"}
    HG -->|yes| SM["Smaug (PyTorch)"]
    HG -->|yes| UF["UnivFD (CLIP ViT-L/14 probe)"]
    HG -->|no| NA["That model reports 'temporarily unavailable';<br/>the others still answer"]
    DT & SM & UF --> VOTE["Majority vote<br/>≥ 2 agreeing detectors, else inconclusive;<br/>every score shown separately"]
    VOTE --> RESP["Response: verdict, per-model scores,<br/>SHA-256, file inspection (EXIF / C2PA)"]
    RESP -->|"logged in"| HIST[("image_analysis_reports<br/>summary only, never the file")]
```

* **Sequential inference.** All model work takes one re-entrant lock, so a lazily loaded model is never loaded twice
  at once and two PyTorch thread pools never compete (`app/services/inference_guard.py`).
* **Headroom check.** Before Smaug or UnivFD load, the free *commit* memory (RAM plus page file) is compared with an
  estimated need. If it is too low the load is skipped and reported, instead of failing inside another program.
* **Idle release.** `MODEL_IDLE_UNLOAD_MINUTES` (off by 0) frees a large model after a period of disuse, under the
  same lock.
* **No score blending in production.** The production verdict is a majority vote. Experimental fusion methods exist
  only in the research pipeline (`app/research/fusion.py`).

**Video** (`/api/ai-video/analyze`, MP4/WebM ≤ 50 MB, ≤ 120 s): 8 frames are sampled by default (at most 16), each
frame goes through the image detectors, and the share of flagged frames is reported. A verdict needs at least 3
readable frames. After 150 s the analysis starts no new frames and reports what it has as a partial result. DeepGuard (faces) is an
optional separate reading.

**Voice** (`/api/voice/analyze`): the backend converts the audio with ffmpeg and passes it to the VoiceGuard worker,
a separate Python 3.11 process (`app/services/voiceguard_client.py`) running AASIST. The two communicate over
stdin/stdout, so the audio model's dependencies never mix with the backend's.

## 4. Offline research pipeline

Research results are produced offline from the command line and are only *read* by the website. The API never runs
an experiment.

```mermaid
flowchart LR
    DS["Dataset<br/>manifest.csv (path,label)<br/>+ sources.csv provenance"] --> AUD["Dataset audit<br/>app/research/dataset_audit.py<br/>duplicates, balance, shortcuts"]
    DS --> EV["Evaluation<br/>app/research/evaluate.py<br/>production model code, read-only"]
    EV -->|"--robustness"| RB["Degradations in memory<br/>robustness.py"]
    EV --> RES["Result JSON<br/>research_results/&lt;id&gt;.json<br/>fingerprint, model revisions,<br/>thresholds, environment, samples"]
    RB --> RES
    RES --> ST["Statistics<br/>statistical.py<br/>AUC, AP, Brier, ECE/MCE,<br/>bootstrap CIs, McNemar + Holm"]
    RES --> EA["Error analysis<br/>error_analysis.py<br/>FP/FN by property, Fisher + Holm"]
    AUD --> AJ["dataset_audits/&lt;id&gt;.json"]
    EA --> EJ["error_analysis/&lt;id&gt;.json"]
    RES & ST & AJ & EJ --> API["Read-only, login-required<br/>/api/research/*"]
    API --> LAB["Research Lab page<br/>charts, tables, CSV / PDF export"]
```

* **Reproducibility.** Each result records the dataset fingerprint (SHA-256 over each sample's path, label and file
  size), model ids and
  revisions, decision thresholds, seeds and the software environment. Analyses that read a result recompute the
  fingerprint and warn if the dataset changed since the run.
* **Older results stay valid.** Results saved before the statistics module existed get their statistics computed
  on request from the recorded samples; the file is not modified (`app/api/research.py`, `_with_statistics`).
* **Memory.** `evaluate.py` loads the large models, so it can be run one model per process with a shared answer
  cache (`--only`, `--cache`). Everything after the result file (statistics, audit, error analysis, the web view)
  loads no model.

The methods behind these steps are described in [research/METHODOLOGY.md](research/METHODOLOGY.md).

## 5. Data model

Tables created by the migrations in `backend/sql/` (001–015). `verification_records` pre-dates the numbered
migrations and is extended by them.

```mermaid
erDiagram
    users ||--o{ auth_sessions : "signs in"
    users ||--o{ verification_records : owns
    users ||--o{ verification_history : "checks"
    verification_records ||--o{ verification_history : "checked in"
    verification_records ||--o{ record_signatures : "signed by"
    users ||--o{ image_analysis_reports : "saves results"
    users ||--o{ auth_tokens : "e-mail verify / reset"
    users ||--o{ passkey_credentials : registers
    users ||--o{ webauthn_challenges : "passkey ceremony"
    users ||--o| two_factor_auth : "TOTP (encrypted)"
    users ||--o{ totp_recovery_codes : "hashed codes"
    users ||--o{ login_challenges : "2FA step"
    users ||--o| user_avatars : "3D avatar"
    users ||--o{ security_events : "audit trail"
```

* `image_analysis_reports` holds one summary per saved analysis: `report_type` is `metadata`, `visual_comparison`,
  `ai_image_detection`, `ai_video_detection` or `voice_detection` (the last two since migration 014), with the file
  name, size, SHA-256 and a bounded JSON `details` object (≤ 4 KB). Uploaded media is never stored.
* Secrets at rest are protected: passwords with Argon2id, TOTP secrets with Fernet encryption, recovery codes
  hashed, signatures with an Ed25519 key that lives only in the backend environment.

## 6. Front end

* React 19 + Vite; pages are loaded on demand (`frontend/src/AppRoutes.jsx`, `lazyPage`), routed with React Router 7. The 3D landing scene (Three.js / React Three Fiber)
  loads only on the landing page.
* All API calls go through small modules in `frontend/src/api/`. Formatting and calculations for the Research Lab
  are pure functions in `frontend/src/api/researchFormat.js`, tested with the Node test runner
  (`frontend/scripts/`).
* Reports (provenance, forensics, Research Lab) are built in the browser as PDFs; the forensics report is a PDF
  built directly without a library, the Research Lab report uses jsPDF loaded on demand.
