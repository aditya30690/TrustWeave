# Deploying TrustWeave

```
Browser ──► https://trust-weave.vercel.app  (Vercel: static React app)
              │  /api/*  and  /health*   ──►  https://<backend-host>   (Docker: FastAPI + AI models + VoiceGuard)
              │                                         │
              └──────── same origin for the browser ────┴──► Supabase PostgreSQL (users, records, avatars, sessions)
```

## Why the API goes through the Vercel site

The session cookie is `HttpOnly; Secure; SameSite=Lax`. Browsers (Safari/iPhone in particular) do not send such a
cookie to a *different* site, so calling a backend on another domain directly would log users out on every request.
`frontend/vercel.json` therefore forwards `/api/*` and `/health*` to the backend. To the browser everything is
`trust-weave.vercel.app`: the cookie is first-party, no CORS is involved and the backend address never appears in the
JavaScript bundle. The frontend needs **no** `VITE_API_BASE_URL` in production (leave it unset in Vercel).

Vercel limits for proxied requests: a response must start within **120 s** (Vercel limits page). Long video analyses
must finish inside that window.

## 1. Backend (Docker)

The repository root `Dockerfile` builds one image with the API, all detectors (CPU) and VoiceGuard. During the build
it clones the third-party model code at pinned commits and downloads **every** model weight
(`backend/scripts/prefetch_models.py`); the build fails if any model cannot be loaded.

Resources on CPU: roughly 5.5–6.5 GB RAM with every model and VoiceGuard loaded (partly measured, partly estimated
from the weights; 8 GB minimum), ~10 GB disk for the image. No GPU is needed.

### Oracle Cloud Always Free (the free host used for trust-weave.vercel.app)

One Ampere A1 VM (ARM64, 2 OCPU / 12 GB, Ubuntu 24.04, 50 GB boot volume) in the account's home region. Every pinned
dependency ships ARM64 wheels. `deploy/oracle/setup_server.sh` installs Docker and Caddy, opens ports 80/443 in the
VM's firewall, builds the image and serves the API over HTTPS on the VM's public IP (Let's Encrypt IP certificate,
renewed automatically). The container port is bound to `127.0.0.1`, so the API is reachable only through Caddy.
Secrets live only in `/etc/trustweave/backend.env` (mode 600), created from `deploy/oracle/backend.env.template`.

```
bash setup.sh install    # once
sudo nano /etc/trustweave/backend.env
bash setup.sh start      # then: bash setup.sh status
bash setup.sh update     # after every push that changes the backend
```

Use Supabase's **session pooler** connection string (IPv4); the direct connection host is IPv6-only.

**Only Vercel may call the API.** `setup.sh` creates a random secret in `/etc/trustweave/proxy_secret`. Caddy forwards a
request only when its `X-Origin-Secret` header equals that secret; everything else gets 403 (a bare `/health` check is
allowed, with forwarded headers stripped). Store the same value in Vercel as the environment variable `ORIGIN_SECRET`
(`bash setup.sh proxy-secret` prints it on the server); `vercel.json` adds the header to proxied requests with a
`routes` transform, so the value is never in the repository or the browser bundle. Because only Vercel can reach the
API, the visitor address in `X-Forwarded-For` (overwritten by Vercel) can be trusted for rate limiting.

**Passkeys** are bound to the website's domain (`WEBAUTHN_RP_ID`). Passkeys created while testing on `localhost` cannot
be used on `trust-weave.vercel.app`; sign in with the password once and add a new passkey. Accounts, passwords and 2FA
are unaffected.

Set these as **secret** environment variables on the host (never in the repository or in Vercel):

| Variable | Production value |
|---|---|
| `SUPABASE_DB_URL` | existing Supabase connection string (same database as local development) |
| `ALLOWED_ORIGINS` | `https://trust-weave.vercel.app` |
| `FRONTEND_URL` | `https://trust-weave.vercel.app` |
| `WEBAUTHN_RP_ID` | `trust-weave.vercel.app` |
| `WEBAUTHN_ORIGIN` | `https://trust-weave.vercel.app` |
| `SIGNING_PRIVATE_KEY` | the **same** key as before, otherwise existing signatures stop verifying |
| `TOTP_ENCRYPTION_KEY` | the **same** key as before, otherwise existing 2FA setups cannot be decrypted |
| `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL` | email account (Gmail App Password) |
| `GEMINI_API_KEY` | Weave AI |

`APP_ENV=production`, `DEBUG=false` and `SESSION_COOKIE_SECURE=true` are already set in the image. With
`APP_ENV=production` the API **refuses to start** when a setting cannot work online (localhost origins, http URLs,
non-secure cookie, passkeys bound to localhost) — see `backend/app/core/production_check.py`. The reason is printed in
the host's logs.

Check after deployment: `https://<backend-host>/health` (process up) and `/health/ready` (database + model warm-up).

## 2. Connect Vercel to the backend

Add the two proxy rules **before** the single-page-app fallback in `frontend/vercel.json`:

```json
"rewrites": [
  { "source": "/api/:path*", "destination": "https://<backend-host>/api/:path*" },
  { "source": "/health/:path*", "destination": "https://<backend-host>/health/:path*" },
  { "source": "/health", "destination": "https://<backend-host>/health" },
  { "source": "/(.*)", "destination": "/index.html" }
]
```

`npm run build` (also on Vercel) runs `scripts/check-dist.mjs`, which **fails the deployment** if the bundle
contains a localhost URL, the proxy rules are missing, come after the fallback, or do not use https. A failed build
leaves the previous deployment online.

In the Vercel project settings: Root Directory `frontend`; **remove** `VITE_API_BASE_URL` if it was ever set.

## 3. Verify

```
curl https://trust-weave.vercel.app/health          -> {"status": ...} from the backend (through the proxy)
curl https://trust-weave.vercel.app/health/ready    -> database and models
curl -i https://trust-weave.vercel.app/api/auth/me  -> 401 JSON when not signed in (not index.html)
```

Then follow the manual checklist in `docs/TESTING-CHECKLIST.md` on a phone and a desktop.

## Temporary demonstration hosting (this laptop + Cloudflare Quick Tunnel)

**This is not production hosting.** It runs the existing local backend (same Python environments, AI models and
Supabase database) and publishes it through a free, account-less Cloudflare Quick Tunnel. The website works only while
the laptop is on, awake and connected, and Cloudflare gives Quick Tunnels no uptime guarantee.

How it stays secure:

- The backend listens on 127.0.0.1 only; the tunnel is the only way in.
- With `ORIGIN_SECRET` set, the backend itself refuses every request without Vercel's secret header
  (`backend/app/core/origin_gate.py`, the same rule Caddy applies on the Oracle server). Only `GET /health` is public.
- X-Forwarded-For is used for rate limiting only on requests that carry the secret.
- The script starts the backend with production settings for its own processes (HTTPS-only cookie, CORS, CSRF origin
  check and passkeys bound to `trust-weave.vercel.app`), overriding `backend/.env` without changing it.
- The secret lives in `.demo-tunnel/origin_secret` (gitignored, readable by your Windows user only) and in Vercel.

One-time setup:

1. `powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 secret` copies the secret to the clipboard.
2. Vercel → trust-weave → Settings → Environment Variables → add `ORIGIN_SECRET` (Production) with that value.
   Never add it as a `VITE_` variable.

Every demo:

- **Start:** double-click `deploy\tunnel\start-demo.cmd`, roughly 20 minutes before you need the site. It starts the
  backend and the tunnel, waits until Cloudflare publishes the new tunnel address (often 5–15 minutes), commits the
  address into `frontend/vercel.json`, pushes, and waits until the live site answers from the backend.
- **Stop:** double-click `deploy\tunnel\stop-demo.cmd`.
- **Status:** `powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 status`.
- **Free memory / apply backend changes:** `... demo.ps1 restart-backend` (keeps the tunnel and its address).
- **Site answers 530 / "Tunnel not found"** (after a Wi-Fi drop Cloudflare deletes the quick tunnel): `... demo.ps1 restart-tunnel` opens a new one, keeps the backend running, and pushes the new address.
- **Memory:** the demo releases Smaug and UnivFD after 15 idle minutes, and a model is not loaded when free commit memory is too low (the request reports it as temporarily unavailable instead of exhausting Windows memory).

Logs are in `.demo-tunnel\` on E:. Stop any development backend on port 8000 first.
