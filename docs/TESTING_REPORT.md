# TrustWeave — testing report (2026-12-28)

All results below come from runs on 2026-12-28 (Windows 11, Python 3.13 backend venv, Node 23). These are
software tests. They do not measure detection accuracy; see `docs/research/PHASE8_REPORT.md` for that.

## Automated checks

| Check | Command | Result |
|---|---|---|
| Backend test suite | `cd backend && .venv\Scripts\python -m pytest tests -q` | **637 passed**, 0 failed (3 warnings) |
| Phase 8 research tests | `pytest tests/test_research_phase8.py -q` | **7 passed**; with the memory tests `tests/test_model_memory.py`: **21 passed** |
| Frontend tests | `cd frontend && npm test` | **55 passed**, 0 failed |
| Lint | `cd frontend && npx eslint .` | 0 problems |
| Production build + deployment guard | `cd frontend && npm run build` | passed (no localhost URLs; API proxy and SPA fallback configured) |
| Python syntax | `python -m compileall -q app scripts` | OK |
| PowerShell parsing | `deploy/tunnel/demo.ps1`, `backend/scripts/run_phase8.ps1` | 0 parse errors |
| Static API/link audit | every `/api/...` path in `frontend/src` vs the backend OpenAPI routes; every in-app link vs the router | 51 API paths, 0 missing; 21 links, 0 unresolved |

**Not part of the suite:** running `pytest` from the `backend/` root also collects two stray scripts and errors:
`test_detectra.py` (a manual model script that needs an offline Hugging Face file) and
`univfd/options/test_options.py` (third-party option code, `No module named 'util'`). These are not project test
failures. Always run `pytest tests`.

The backend tests use mocked databases and detectors, so they need no `.env`, network or model weights.

## Live checks (no browser)

| Check | Result |
|---|---|
| `https://trust-weave.vercel.app/`, `/research` | 200 |
| Wrong-credential login through Vercel → tunnel → backend → database | 401 "Invalid email or password." (2.3 s): the database lookup works |
| `/api/research/experiments` signed out | 401 (auth enforced) |
| `/health/ready` | 403 without the origin secret (intended gate) |
| Demo status | watchdog, backend and tunnel running; live check ok |

## Not verified by Claude (needs the user)
Visual and device checks were not performed: no browser was opened and no real phone, tablet or monitor was
used. Layouts were checked at code level only (media queries, fixed widths). Still to check by hand: sign-in with
a real account and a passkey, 2FA, history, PDF downloads, Weave AI, the registration email, and the three themes
on Android, iPhone, a tablet and a desktop.
