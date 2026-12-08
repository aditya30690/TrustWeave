# Deploying TrustWeave

TrustWeave has two deployable parts:

| Part | Where | Notes |
|---|---|---|
| Frontend (React + Vite, static) | **Vercel** | Root directory `frontend`, configuration in `frontend/vercel.json`. |
| Backend (FastAPI + AI models) + VoiceGuard | A Python host with **≥ 8 GB RAM** (VM, container platform or GPU server) | Not suitable for Vercel serverless functions: the models need several GB of memory and long-running processes. |

## 1. Backend

1. Provision the host, clone the repository, run `scripts/setup_third_party.ps1` (or the equivalent `git clone`
   commands from `third_party/README.md`) and install `backend/requirements.txt`.
2. Set the environment variables from `backend/.env.example` in the host's secret store. For production:
   - `APP_ENV=production`, `DEBUG=false`, `SESSION_COOKIE_SECURE=true`
   - `ALLOWED_ORIGINS=https://<your-frontend-domain>`
   - `FRONTEND_URL=https://<your-frontend-domain>`
   - `WEBAUTHN_RP_ID=<your-frontend-domain>` (host name only) and `WEBAUTHN_ORIGIN=https://<your-frontend-domain>`
   - a **new** `SIGNING_PRIVATE_KEY` and `TOTP_ENCRYPTION_KEY` for production (never reuse development keys)
3. Apply `backend/sql/*.sql` to the production database in numerical order.
4. Serve over HTTPS, e.g. `uvicorn app.main:app --host 0.0.0.0 --port 8000` behind a TLS reverse proxy.
5. Check `https://<api-host>/health/ready`.

## 2. Session cookies across domains (important)

The login cookie is `SameSite=Lax`. Browsers only send it when the frontend and the API are on the **same site**.
A frontend on `*.vercel.app` calling an API on a different domain would log users out on every request. Use one
of these setups:

**Option A — custom domain (recommended).** Frontend `https://app.example.com` (Vercel custom domain) and API
`https://api.example.com`. Both belong to the same site, so the cookie works.
Set `VITE_API_BASE_URL=https://api.example.com`.

**Option B — proxy the API through Vercel.** Keep a single origin by forwarding API paths to the backend.
Edit `frontend/vercel.json` so the API rules come **before** the SPA fallback:

```json
"rewrites": [
  { "source": "/api/:path*", "destination": "https://YOUR-BACKEND-HOST/api/:path*" },
  { "source": "/health/:path*", "destination": "https://YOUR-BACKEND-HOST/health/:path*" },
  { "source": "/(.*)", "destination": "/index.html" }
]
```

Then set `VITE_API_BASE_URL` to the Vercel site's own URL (for example `https://trustweave.vercel.app`) and add
that URL to the backend's `ALLOWED_ORIGINS`. Check Vercel's current limits on proxied request size and duration:
video uploads (up to 50 MB) and long model runs may exceed them, in which case use Option A.

## 3. Frontend on Vercel

1. Import the GitHub repository in Vercel.
2. **Root Directory:** `frontend`. Framework preset: Vite (build `npm run build`, output `dist` — already in `vercel.json`).
3. **Environment Variables:** `VITE_API_BASE_URL` (Production and Preview). Nothing else — every `VITE_` value is
   public in the browser bundle; never add database URLs, API keys or passwords.
4. Deploy. `vercel.json` rewrites every route to `index.html`, so React Router deep links such as
   `/verify/ai-image` or `/dashboard` load correctly on refresh, and hashed assets and the 3D model are cached
   long-term.

## 4. After deployment

- Register a test account, verify email delivery, sign in, refresh a deep link and run one tool per category.
- Confirm the Security Center reports HTTPS for both the page and the API.
